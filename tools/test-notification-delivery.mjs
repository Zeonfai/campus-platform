import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync, readdirSync } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { PrismaService } from '../apps/resource-core/dist/platform/prisma.service.js';
import { NotificationDeliveryService } from '../apps/resource-core/dist/modules/d/notification-delivery.service.js';
import { NotificationDeliveryWorker } from '../apps/resource-core/dist/modules/d/notification-delivery.worker.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const requireCore = createRequire(new URL('../apps/resource-core/package.json', import.meta.url));
const { Client } = requireCore('pg');
const { parse } = requireCore('dotenv');
const coreConfig = parse(readFileSync(resolve(root, 'apps/resource-core/.env'), 'utf8'));
const localConfig = parse(readFileSync(resolve(root, 'infra/local/.env'), 'utf8'));
assert.ok(coreConfig.DATABASE_URL && localConfig.POSTGRES_ADMIN_PASSWORD);

const sourceUrl = new URL(coreConfig.DATABASE_URL);
assert.equal(sourceUrl.hostname, '127.0.0.1');
const applicationRole = decodeURIComponent(sourceUrl.username);
assert.match(applicationRole, /^[A-Za-z_][A-Za-z0-9_]*$/);
const databaseName = 'it_delivery_' + randomBytes(8).toString('hex');
assert.match(databaseName, /^it_delivery_[a-f0-9]{16}$/);
const testUrl = new URL(sourceUrl);
testUrl.pathname = '/' + databaseName;
const adminUrl = new URL(sourceUrl);
adminUrl.username = 'campus_local_admin';
adminUrl.password = localConfig.POSTGRES_ADMIN_PASSWORD;
adminUrl.pathname = '/postgres';

const admin = new Client({ connectionString: adminUrl.href, connectionTimeoutMillis: 3000 });
const seed = new Client({ connectionString: testUrl.href, connectionTimeoutMillis: 3000 });
const prefix = randomUUID();
const userId = prefix;
const prisma = new PrismaService({ getOrThrow: () => testUrl.href });
const deliveries = new NotificationDeliveryService(prisma);
let createdDatabase = false;
let passed = 0;

function pass(description) {
  console.log('PASS ' + ++passed + ': ' + description);
}

async function createNotification(eventKey) {
  const notification = await prisma.dNotification.create({
    data: {
      id: randomUUID(),
      userId,
      eventKey,
      title: 'Delivery test',
      body: 'Isolated notification delivery test',
    },
  });
  return notification.id;
}

async function deliveryFor(notificationId) {
  return prisma.dNotificationDelivery.findUniqueOrThrow({ where: { notificationId } });
}

async function main() {
  let unconfiguredScanCount = 0;
  const unconfiguredWorker = new NotificationDeliveryWorker({
    async processDue() {
      unconfiguredScanCount++;
      return 0;
    },
  });
  unconfiguredWorker.onModuleInit();
  await delay(20);
  await unconfiguredWorker.onModuleDestroy();
  assert.equal(unconfiguredScanCount, 0);
  pass('unconfigured adapters leave queued work untouched');

  await admin.connect();
  await admin.query('CREATE DATABASE "' + databaseName + '" OWNER "' + applicationRole + '"');
  createdDatabase = true;
  await seed.connect();

  const migrations = resolve(root, 'apps/resource-core/prisma/migrations');
  for (const name of readdirSync(migrations)
    .filter((entry) => /^\d{14}_/.test(entry))
    .sort()) {
    await seed.query(readFileSync(resolve(migrations, name, 'migration.sql'), 'utf8'));
  }
  await seed.query(
    'INSERT INTO d_users (id, username, "displayName", "passwordHash") VALUES ($1, $1, $1, $2)',
    [userId, 'not-a-real-password-hash'],
  );
  await prisma.$connect();

  const rollbackNotificationId = randomUUID();
  await assert.rejects(
    prisma.$transaction(async (tx) => {
      await tx.dNotification.create({
        data: {
          id: rollbackNotificationId,
          userId,
          eventKey: 'rollback',
          title: 'Rollback',
          body: 'Must not persist',
        },
      });
      await deliveries.enqueue(tx, rollbackNotificationId);
      throw new Error('Force transaction rollback');
    }),
  );
  assert.equal(
    await prisma.dNotification.findUnique({ where: { id: rollbackNotificationId } }),
    null,
  );
  assert.equal(
    await prisma.dNotificationDelivery.findUnique({
      where: { notificationId: rollbackNotificationId },
    }),
    null,
  );
  pass('notification and delivery intent roll back atomically');

  const idempotentNotificationId = await createNotification('idempotent');
  await prisma.$transaction((tx) => deliveries.enqueue(tx, idempotentNotificationId));
  const firstDelivery = await deliveryFor(idempotentNotificationId);
  await prisma.$transaction((tx) => deliveries.enqueue(tx, idempotentNotificationId));
  assert.equal((await deliveryFor(idempotentNotificationId)).id, firstDelivery.id);
  await prisma.dNotificationDelivery.update({
    where: { id: firstDelivery.id },
    data: { status: 'DEAD' },
  });
  pass('repeated enqueue preserves one delivery identity');

  const concurrentNotificationId = await createNotification('concurrent');
  await prisma.$transaction((tx) => deliveries.enqueue(tx, concurrentNotificationId));
  let sendCount = 0;
  const provider = {
    async deliver(input) {
      sendCount++;
      assert.equal(input.idempotencyKey, (await deliveryFor(concurrentNotificationId)).id);
      await delay(100);
    },
  };
  const resolver = {
    async resolve(id) {
      assert.equal(id, userId);
      return 'opaque-test-recipient';
    },
  };
  const claimed = await Promise.all([
    deliveries.processDue(resolver, provider),
    deliveries.processDue(resolver, provider),
  ]);
  assert.equal(
    claimed.reduce((total, count) => total + count, 0),
    1,
  );
  assert.equal(sendCount, 1);
  assert.equal((await deliveryFor(concurrentNotificationId)).status, 'DELIVERED');
  assert.equal(
    await prisma.dNotificationDeliveryAttempt.count({
      where: { delivery: { notificationId: concurrentNotificationId }, status: 'DELIVERED' },
    }),
    1,
  );
  pass('parallel workers deliver a row once with a stable idempotency key');

  const staleNotificationId = await createNotification('stale-lease');
  await prisma.$transaction((tx) => deliveries.enqueue(tx, staleNotificationId));
  let releaseFirstSend;
  const firstSendFinished = new Promise((resolveSend) => {
    releaseFirstSend = resolveSend;
  });
  let firstSendStarted;
  const firstStarted = new Promise((resolveStarted) => {
    firstSendStarted = resolveStarted;
  });
  const slowProvider = {
    async deliver() {
      firstSendStarted();
      await firstSendFinished;
    },
  };
  const firstAttempt = deliveries.processDue(resolver, slowProvider);
  await firstStarted;
  await prisma.$executeRaw`
    UPDATE d_notification_deliveries
    SET "leaseUntil" = CURRENT_TIMESTAMP - INTERVAL '1 second'
    WHERE "notificationId" = ${staleNotificationId}::uuid
  `;
  await deliveries.processDue(resolver, { async deliver() {} });
  releaseFirstSend();
  await firstAttempt;
  assert.equal((await deliveryFor(staleNotificationId)).status, 'DELIVERED');
  pass('expired lease can be reclaimed and stale completion cannot overwrite it');

  const retryNotificationId = await createNotification('retry-limit');
  await prisma.$transaction((tx) => deliveries.enqueue(tx, retryNotificationId));
  let failures = 0;
  const failingProvider = {
    async deliver() {
      failures++;
      throw new Error('Sensitive provider response must not be stored');
    },
  };
  for (let attempt = 0; attempt < 8; attempt++) {
    await prisma.$executeRaw`
      UPDATE d_notification_deliveries
      SET "nextAttemptAt" = CURRENT_TIMESTAMP - INTERVAL '1 second'
      WHERE "notificationId" = ${retryNotificationId}::uuid
    `;
    await deliveries.processDue(resolver, failingProvider);
  }
  const exhausted = await deliveryFor(retryNotificationId);
  assert.equal(failures, 8);
  assert.equal(exhausted.status, 'DEAD');
  assert.equal(exhausted.lastErrorCode, 'DELIVERY_FAILED');
  assert.equal(exhausted.attemptCount, 8);
  assert.equal(
    await prisma.dNotificationDeliveryAttempt.count({
      where: { delivery: { notificationId: retryNotificationId }, status: 'FAILED' },
    }),
    8,
  );
  pass('provider errors retry to a bounded dead state without storing error text');
}

try {
  await main();
  console.log('PASS ' + passed + ' notification delivery checks');
} finally {
  await prisma.$disconnect();
  await seed.end().catch(() => {});
  if (createdDatabase) {
    await admin.query('DROP DATABASE "' + databaseName + '" WITH (FORCE)');
  }
  await admin.end();
}
