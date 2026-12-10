import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
const root = fileURLToPath(new URL('../', import.meta.url));
const requireCore = createRequire(new URL('../apps/resource-core/package.json', import.meta.url));
const { Client } = requireCore('pg');
const { parse } = requireCore('dotenv');
const config = parse(readFileSync(resolve(root, 'apps/resource-core/.env'), 'utf8'));
assert.equal(new URL(config.DATABASE_URL).hostname, '127.0.0.1');
const pnpm = process.env.npm_execpath;
assert.ok(pnpm && /pnpm\.(cjs|mjs|js)$/i.test(pnpm), 'Run through pnpm test:m1:data');
const client = new Client({ connectionString: config.DATABASE_URL });
const schema = `it_m1_data_${randomBytes(8).toString('hex')}`;
const digest = (value) => createHash('sha256').update(value).digest('hex');
await client.connect();
try {
  await client.query(`CREATE SCHEMA "${schema}"`);
  await client.query(`SET search_path TO "${schema}",public`);
  const directory = resolve(root, 'apps/resource-core/prisma/migrations');
  const migrations = readdirSync(directory)
    .filter((name) => /^\d{14}_/.test(name))
    .sort();
  const preservedBooking = '00000000-0000-4000-8000-000000000001';
  for (const name of migrations) {
    if (name === '20261210000200_m1_inline_violation') {
      await client.query(
        "INSERT INTO d_users(id,username,\"displayName\",\"passwordHash\") VALUES('migration-owner','migration-owner','Migration test','unused')",
      );
      await client.query(
        "INSERT INTO d_rooms(id,code,name) VALUES('migration-room','migration-room','Migration test')",
      );
      await client.query(
        "INSERT INTO d_seats(id,\"roomId\",code,\"powerType\") VALUES('migration-seat','migration-room','S1','NONE')",
      );
      await client.query(
        `INSERT INTO m1_bookings(id,"roomId","seatId","userId","startsAt","endsAt",status)
        VALUES($1,'migration-room','migration-seat','migration-owner','2031-05-10T02:00:00Z','2031-05-10T03:00:00Z','NO_SHOW')`,
        [preservedBooking],
      );
      await client.query('INSERT INTO m1_violations("bookingId","occurredAt") VALUES($1,$2)', [
        preservedBooking,
        '2031-05-10T02:15:00Z',
      ]);
    }
    await client.query(readFileSync(resolve(directory, name, 'migration.sql'), 'utf8'));
  }
  const preserved = (
    await client.query('SELECT "violationAt" FROM m1_bookings WHERE id=$1', [preservedBooking])
  ).rows[0];
  assert.equal(preserved.violationAt.toISOString(), '2031-05-10T02:15:00.000Z');
  assert.equal(
    (
      await client.query(
        "SELECT count(*)::int AS n FROM pg_tables WHERE schemaname=$1 AND tablename='m1_violations'",
        [schema],
      )
    ).rows[0].n,
    0,
  );
  assert.equal(
    (await client.query('SELECT count(*)::int AS n FROM pg_tables WHERE schemaname=$1', [schema]))
      .rows[0].n,
    21,
  );
  await client.query('SET search_path TO public');
  const tables = (
    await client.query(
      "SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename <> '_prisma_migrations' ORDER BY tablename",
    )
  ).rows;
  async function snapshot() {
    const value = {};
    for (const { tablename } of tables) {
      const name = '"' + tablename.replaceAll('"', '""') + '"';
      const result = await client.query(
        `SELECT row_to_json(t)::text AS row FROM ${name} t ORDER BY row_to_json(t)::text`,
      );
      value[tablename] = digest(JSON.stringify(result.rows));
    }
    for (const file of [
      'infra/local/.env',
      'apps/resource-core/.env',
      'apps/workflow/.env',
      'apps/web/.env',
      '.local/demo-accounts.json',
    ])
      value[file] = digest(readFileSync(resolve(root, file)));
    return value;
  }
  const before = await snapshot();
  for (const script of ['db:migrate', 'db:seed', 'db:seed:demo', 'db:seed:demo']) {
    const result = spawnSync(process.execPath, [pnpm, script], {
      cwd: root,
      env: process.env,
      encoding: 'utf8',
      timeout: 120000,
    });
    assert.equal(result.status, 0, `${script} failed; private output suppressed`);
  }
  assert.deepEqual(await snapshot(), before);
  console.log(
    `PASS: ${migrations.length} core migrations replayed into 21 isolated tables; repeated migration/seeds preserved all core data and five private files.`,
  );
} finally {
  await client.query('ROLLBACK');
  await client.query('SET search_path TO public');
  await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  await client.end();
}
