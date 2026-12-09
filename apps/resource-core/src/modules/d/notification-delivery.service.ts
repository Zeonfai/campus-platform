import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../platform/prisma.service.js';

const MAX_ATTEMPTS = 8;
const LEASE_DURATION_MS = 5 * 60 * 1000;
const NOTIFICATION_RECIPIENT_RESOLVER = Symbol('NOTIFICATION_RECIPIENT_RESOLVER');
const NOTIFICATION_DELIVERY_PROVIDER = Symbol('NOTIFICATION_DELIVERY_PROVIDER');

export { NOTIFICATION_DELIVERY_PROVIDER, NOTIFICATION_RECIPIENT_RESOLVER };

export interface NotificationRecipientResolver {
  resolve(userId: string): Promise<string>;
}

export interface NotificationDeliveryProvider {
  deliver(input: {
    recipient: string;
    title: string;
    body: string;
    idempotencyKey: string;
  }): Promise<void>;
}

export class NotificationDeliveryError extends Error {
  constructor(readonly code: string) {
    super('Notification delivery failed');
  }
}

interface ClaimedDelivery {
  id: string;
  notificationId: string;
  leaseToken: string;
  attemptCount: number;
  attemptId: string;
}

type Tx = Prisma.TransactionClient;

@Injectable()
export class NotificationDeliveryService {
  constructor(private readonly db: PrismaService) {}

  async processDue(
    recipientResolver: NotificationRecipientResolver,
    provider: NotificationDeliveryProvider,
    limit = 10,
  ): Promise<number> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new RangeError('Delivery batch size must be between 1 and 100');
    }

    const claimed = await this.claim(limit);
    for (const delivery of claimed) {
      await this.deliverOne(delivery, recipientResolver, provider);
    }
    return claimed.length;
  }

  private async claim(limit: number): Promise<ClaimedDelivery[]> {
    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw`
        UPDATE d_notification_deliveries
        SET status = 'DEAD',
            "leaseToken" = NULL,
            "leaseUntil" = NULL,
            "lastErrorCode" = 'ATTEMPTS_EXHAUSTED',
            "updatedAt" = CURRENT_TIMESTAMP
        WHERE status = 'PROCESSING'
          AND "leaseUntil" <= CURRENT_TIMESTAMP
          AND "attemptCount" >= ${MAX_ATTEMPTS}
      `;
      const eligible = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id
        FROM d_notification_deliveries
        WHERE (
          status IN ('PENDING', 'RETRY_WAIT')
          AND "nextAttemptAt" <= CURRENT_TIMESTAMP
        ) OR (
          status = 'PROCESSING'
          AND "leaseUntil" <= CURRENT_TIMESTAMP
        )
        ORDER BY "nextAttemptAt", "createdAt"
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      `;

      const claimed: ClaimedDelivery[] = [];
      for (const row of eligible) {
        const leaseToken = randomUUID();
        const [delivery] = await tx.$queryRaw<ClaimedDelivery[]>`
          UPDATE d_notification_deliveries
          SET status = 'PROCESSING',
              "attemptCount" = "attemptCount" + 1,
              "leaseToken" = ${leaseToken}::uuid,
              "leaseUntil" = CURRENT_TIMESTAMP + (${LEASE_DURATION_MS} * INTERVAL '1 millisecond'),
              "updatedAt" = CURRENT_TIMESTAMP
          WHERE id = ${row.id}::uuid
          RETURNING id, "notificationId", "leaseToken", "attemptCount"
        `;
        if (!delivery) throw new Error('Locked notification delivery disappeared');
        const attemptId = randomUUID();
        await tx.dNotificationDeliveryAttempt.create({
          data: {
            id: attemptId,
            deliveryId: delivery.id,
            attempt: delivery.attemptCount,
            leaseToken: delivery.leaseToken,
            status: 'PROCESSING',
          },
        });
        claimed.push({ ...delivery, attemptId });
      }
      await tx.$executeRaw`
        UPDATE d_notification_delivery_attempts AS attempt
        SET status = 'FAILED',
            "errorCode" = CASE
              WHEN delivery.status = 'DEAD' THEN 'ATTEMPTS_EXHAUSTED'
              ELSE 'LEASE_EXPIRED'
            END,
            "completedAt" = CURRENT_TIMESTAMP
        FROM d_notification_deliveries AS delivery
        WHERE attempt."deliveryId" = delivery.id
          AND attempt.status = 'PROCESSING'
          AND (
            delivery.status <> 'PROCESSING'
            OR attempt."leaseToken" IS DISTINCT FROM delivery."leaseToken"
          )
      `;
      return claimed;
    });
  }

  private async deliverOne(
    delivery: ClaimedDelivery,
    recipientResolver: NotificationRecipientResolver,
    provider: NotificationDeliveryProvider,
  ): Promise<void> {
    try {
      const notification = await this.db.dNotification.findUniqueOrThrow({
        where: { id: delivery.notificationId },
        select: { userId: true, title: true, body: true },
      });
      const recipient = await recipientResolver.resolve(notification.userId);
      await provider.deliver({
        recipient,
        title: notification.title,
        body: notification.body,
        idempotencyKey: delivery.id,
      });
      await this.db.$transaction(async (tx) => {
        await tx.dNotificationDeliveryAttempt.update({
          where: { id: delivery.attemptId },
          data: { status: 'DELIVERED', completedAt: new Date() },
        });
        await tx.$executeRaw`
          UPDATE d_notification_deliveries
          SET status = 'DELIVERED',
              "deliveredAt" = CURRENT_TIMESTAMP,
              "leaseToken" = NULL,
              "leaseUntil" = NULL,
              "lastErrorCode" = NULL,
              "updatedAt" = CURRENT_TIMESTAMP
          WHERE id = ${delivery.id}::uuid
            AND status = 'PROCESSING'
            AND "leaseToken" = ${delivery.leaseToken}::uuid
        `;
      });
    } catch (error) {
      const errorCode =
        error instanceof NotificationDeliveryError && /^[A-Z0-9_.-]{1,80}$/.test(error.code)
          ? error.code
          : 'DELIVERY_FAILED';
      const dead = delivery.attemptCount >= MAX_ATTEMPTS;
      const status = dead ? 'DEAD' : 'RETRY_WAIT';
      const delay = this.retryDelay(delivery.attemptCount);
      await this.db.$transaction(async (tx) => {
        await tx.dNotificationDeliveryAttempt.update({
          where: { id: delivery.attemptId },
          data: { status: 'FAILED', errorCode, completedAt: new Date() },
        });
        await tx.$executeRaw`
          UPDATE d_notification_deliveries
          SET status = ${status},
              "nextAttemptAt" = CURRENT_TIMESTAMP + (${delay} * INTERVAL '1 millisecond'),
              "leaseToken" = NULL,
              "leaseUntil" = NULL,
              "lastErrorCode" = ${errorCode},
              "updatedAt" = CURRENT_TIMESTAMP
          WHERE id = ${delivery.id}::uuid
            AND status = 'PROCESSING'
            AND "leaseToken" = ${delivery.leaseToken}::uuid
        `;
      });
    }
  }

  private retryDelay(attemptCount: number): number {
    return Math.min(60_000 * 2 ** Math.max(attemptCount - 1, 0), 60 * 60 * 1000);
  }

  async enqueue(tx: Tx, notificationId: string): Promise<void> {
    await tx.dNotificationDelivery.upsert({
      where: { notificationId },
      create: { id: randomUUID(), notificationId },
      update: {},
    });
  }
}
