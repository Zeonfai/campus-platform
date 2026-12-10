import { Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import { ResourceDirectoryService, type CoreTransaction } from '../d/resource-directory.service.js';
import type { Identity } from '../d/identity.service.js';

@Injectable()
export class M1ManagementService {
  constructor(private readonly directory: ResourceDirectoryService) {}
  private scope(identity: Identity, permission: string): Prisma.DRoomWhereInput {
    const scopes = identity.grants.filter((g) => g.permission === permission).map((g) => g.scope);
    if (scopes.includes('ALL')) return {};
    const alternatives: Prisma.DRoomWhereInput[] = [];
    if (scopes.includes('DEPARTMENT') && identity.user.departmentId)
      alternatives.push({ departmentId: identity.user.departmentId });
    if (scopes.includes('MANAGED_ROOMS') && identity.managedRoomIds.length)
      alternatives.push({ id: { in: identity.managedRoomIds } });
    return alternatives.length ? { OR: alternatives } : { id: { in: [] } };
  }
  async room(tx: CoreTransaction, identity: Identity, id: string, permission: string) {
    const rows = await this.directory.resources(
      tx,
      { AND: [{ id }, this.scope(identity, permission)] },
      1,
    );
    if (!rows[0]) throw new NotFoundException('Room not found in management scope');
    return rows[0];
  }
  async rooms(
    tx: CoreTransaction,
    identity: Identity,
    permission: string,
    roomId: string | undefined,
    cursor: string | undefined,
    limit: number,
  ) {
    if (roomId) await this.room(tx, identity, roomId, permission);
    return this.directory.resources(
      tx,
      {
        AND: [
          this.scope(identity, permission),
          ...(roomId ? [{ id: roomId }] : []),
          ...(cursor ? [{ id: { gt: cursor } }] : []),
        ],
      },
      limit,
    );
  }
}
