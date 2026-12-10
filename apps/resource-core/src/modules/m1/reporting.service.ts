import { BadRequestException, Injectable } from '@nestjs/common';
import { isUUID } from 'class-validator';
import type { components } from '@campus/contracts/api';
import { PrismaService } from '../../platform/prisma.service.js';
import { M1ManagementService } from './management.service.js';
import type { Identity } from '../d/identity.service.js';
import type { ReportDto } from './scheduling.dto.js';

export function reportInterval(query: ReportDto): [Date, Date] {
  const start = new Date(query.startsAt),
    end = new Date(query.endsAt);
  if (
    ![query.startsAt, query.endsAt].every((v) => /(?:Z|[+-]\d{2}:\d{2})$/i.test(v)) ||
    !Number.isFinite(+start) ||
    !Number.isFinite(+end) ||
    +end <= +start ||
    +end - +start > 31 * 86400000
  )
    throw new BadRequestException(
      'Report requires a timezone-qualified interval of at most 31 days',
    );
  return [start, end];
}
type Reason = components['schemas']['ResourceReason'];
const sourceKey = (reason: Reason) =>
  reason.sourceModule === 'D'
    ? `${reason.seatId ? 'seat' : 'room'}:${reason.sourceId}`
    : reason.sourceId;
type Metrics = {
  seatId: string;
  bookedHours: number;
  checkedInHours: number;
  bookingCount: number;
  cancelledCount: number;
  noShowCount: number;
};
const emptyMetrics = {
  bookedHours: 0,
  checkedInHours: 0,
  bookingCount: 0,
  cancelledCount: 0,
  noShowCount: 0,
};

@Injectable()
export class M1ReportingService {
  constructor(
    private readonly db: PrismaService,
    private readonly management: M1ManagementService,
  ) {}
  async reasons(identity: Identity, roomId: string, query: ReportDto) {
    const [start, end] = reportInterval(query);
    let afterModule = '',
      afterId = '';
    if (query.cursor) {
      try {
        const decoded: unknown = JSON.parse(
          Buffer.from(query.cursor, 'base64url').toString('utf8'),
        );
        if (
          !Array.isArray(decoded) ||
          decoded.length !== 2 ||
          !['D', 'M1', 'M2', 'M3'].includes(decoded[0]) ||
          typeof decoded[1] !== 'string' ||
          decoded[1].length > 110
        )
          throw new Error();
        [afterModule, afterId] = decoded as [string, string];
      } catch {
        throw new BadRequestException('Invalid source cursor');
      }
    }
    return this.db.$transaction(async (tx) => {
      const room = await this.management.room(
        tx,
        identity,
        roomId,
        'm1.resource-reasons.read',
      );
      const items: Reason[] = [];
      if (!afterModule || afterModule === 'D') {
        const disabled: Reason[] = [
          ...(!room.enabled
            ? [
                {
                  sourceModule: 'D' as const,
                  sourceId: room.id,
                  reason: '教室停用',
                  state: 'DISABLED',
                  startsAt: null,
                  endsAt: null,
                },
              ]
            : []),
          ...room.seats
            .filter((seat) => !seat.enabled)
            .map((seat) => ({
              sourceModule: 'D' as const,
              sourceId: seat.id,
              seatId: seat.id,
              reason: '座位停用',
              state: 'DISABLED',
              startsAt: null,
              endsAt: null,
            })),
        ];
        items.push(
          ...disabled
            .sort((a, b) =>
              sourceKey(a) < sourceKey(b) ? -1 : sourceKey(a) > sourceKey(b) ? 1 : 0,
            )
            .filter((r) => !afterModule || sourceKey(r) > afterId)
            .slice(0, query.limit + 1),
        );
      }
      if (afterModule <= 'M1' && items.length <= query.limit) {
        if (afterModule === 'M1' && !isUUID(afterId))
          throw new BadRequestException('Invalid booking source cursor');
        const rows = await tx.m1Booking.findMany({
          where: {
            roomId,
            startsAt: { lt: end },
            endsAt: { gt: start },
            ...(afterModule === 'M1' ? { id: { gt: afterId } } : {}),
          },
          orderBy: { id: 'asc' },
          take: query.limit + 1,
        });
        items.push(
          ...rows.map((row) => ({
            sourceModule: 'M1' as const,
            sourceId: row.id,
            seatId: row.seatId,
            reason: '个人预约',
            state: row.status,
            startsAt: row.startsAt.toISOString(),
            endsAt: row.endsAt.toISOString(),
          })),
        );
      }
      for (const sourceModule of ['M2', 'M3'] as const) {
        if (afterModule > sourceModule || items.length > query.limit) continue;
        const rows = await tx.m1ResourceEffect.findMany({
          where: {
            roomId,
            sourceModule,
            startsAt: { lt: end },
            OR: [{ endsAt: null }, { endsAt: { gt: start } }],
            ...(afterModule === sourceModule ? { sourceId: { gt: afterId } } : {}),
          },
          orderBy: { sourceId: 'asc' },
          take: query.limit + 1,
        });
        items.push(
          ...rows.map((row) => ({
            sourceModule,
            sourceId: row.sourceId,
            reason: sourceModule === 'M2' ? '整室申请' : '维修封锁',
            state: row.state,
            startsAt: row.startsAt?.toISOString() ?? null,
            endsAt: row.endsAt?.toISOString() ?? null,
            revision: row.revision,
            operationId: row.operationId,
          })),
        );
      }
      const page = items.slice(0, query.limit),
        last = page.at(-1);
      return {
        items: page,
        nextCursor:
          items.length > query.limit && last
            ? Buffer.from(JSON.stringify([last.sourceModule, sourceKey(last)])).toString(
                'base64url',
              )
            : null,
      };
    });
  }
  async statistics(identity: Identity, query: ReportDto) {
    const [start, end] = reportInterval(query);
    return this.db.$transaction(
      async (tx) => {
        const rooms = await this.management.rooms(
          tx,
          identity,
          'm1.statistics.read',
          query.roomId,
          query.cursor,
          query.limit + 1,
        );
        const items: components['schemas']['BookingStatistics'][] = [];
        for (const room of rooms.slice(0, query.limit)) {
          const metrics = await tx.$queryRaw<Metrics[]>`
          SELECT "seatId",
            COALESCE(SUM(EXTRACT(EPOCH FROM (LEAST("endsAt",${end})-GREATEST("startsAt",${start})))/3600)
              FILTER (WHERE status IN ('BOOKED','CHECKED_IN','COMPLETED')),0)::float8 AS "bookedHours",
            COALESCE(SUM(EXTRACT(EPOCH FROM (LEAST("endsAt",${end})-GREATEST("startsAt",${start})))/3600)
              FILTER (WHERE status IN ('CHECKED_IN','COMPLETED')),0)::float8 AS "checkedInHours",
            COUNT(*)::int AS "bookingCount", COUNT(*) FILTER (WHERE status='CANCELLED')::int AS "cancelledCount",
            COUNT(*) FILTER (WHERE status='NO_SHOW')::int AS "noShowCount"
          FROM m1_bookings WHERE "roomId"=${room.id} AND "startsAt"<${end} AND "endsAt">${start} GROUP BY "seatId"`;
          const bySeat = new Map(metrics.map((row) => [row.seatId, row]));
          const seats = room.seats.map((seat) => ({
            ...emptyMetrics,
            ...bySeat.get(seat.id),
            seatId: seat.id,
            enabled: seat.enabled,
          }));
          const totals = { ...emptyMetrics };
          for (const row of seats)
            for (const key of Object.keys(totals) as (keyof typeof totals)[])
              totals[key] += row[key];
          const ranges: [number, number][] = [];
          const firstDay = Math.floor((+start + 8 * 3600000) / 86400000) * 86400000 - 8 * 3600000;
          for (let day = firstDay; day < +end; day += 86400000) {
            const weekday = new Date(day + 8 * 3600000).getUTCDay();
            for (const rule of room.openingRules.filter((r) => r.weekday === weekday)) {
              const a = Math.max(+start, day + rule.opensHour * 3600000),
                b = Math.min(+end, day + rule.closesHour * 3600000);
              if (a < b) ranges.push([a, b]);
            }
          }
          ranges.sort((a, b) => a[0] - b[0]);
          let hours = 0,
            previousEnd = -Infinity;
          for (const [a, b] of ranges) {
            hours += Math.max(0, b - Math.max(a, previousEnd)) / 3600000;
            previousEnd = Math.max(previousEnd, b);
          }
          const enabledSeatCount = room.seats.filter((s) => s.enabled).length;
          const openSeatHours = room.enabled ? hours * enabledSeatCount : 0;
          items.push({
            roomId: room.id,
            roomEnabled: room.enabled,
            ...totals,
            openSeatHours,
            enabledSeatCount,
            disabledSeatCount: room.seats.length - enabledSeatCount,
            utilization: openSeatHours > 0 ? totals.bookedHours / openSeatHours : null,
            seats,
          });
        }
        return {
          items,
          nextCursor: rooms.length > query.limit ? rooms[query.limit - 1]!.id : null,
        };
      },
      { isolationLevel: 'RepeatableRead', timeout: 15000 },
    );
  }
}
