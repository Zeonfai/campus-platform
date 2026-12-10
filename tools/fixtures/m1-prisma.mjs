import { createRequire } from 'node:module';
import { PrismaClient } from '../../apps/resource-core/dist/generated/prisma/client.js';
const requireCore = createRequire(
  new URL('../../apps/resource-core/package.json', import.meta.url),
);
const { Injectable } = requireCore('@nestjs/common');
const { PrismaPg } = requireCore('@prisma/adapter-pg');
const connectionString = process.env.DATABASE_URL;
const schema = new URL(connectionString).searchParams.get('schema');
if (process.env.NODE_ENV !== 'test' || !/^it_m1_[a-f0-9]{16}$/.test(schema ?? ''))
  throw new Error('M1 integration provider requires an owned test schema');
export class PrismaService extends PrismaClient {
  constructor() {
    super({
      adapter: new PrismaPg(
        { connectionString, connectionTimeoutMillis: 3000, query_timeout: 3000, max: 5 },
        { schema },
      ),
    });
  }
  async onModuleDestroy() {
    await this.$disconnect();
  }
}
Injectable()(PrismaService);
