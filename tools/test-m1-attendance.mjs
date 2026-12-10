import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync, readdirSync, writeFileSync, mkdirSync, unlinkSync } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { hashToken } from '../apps/resource-core/dist/modules/d/identity.service.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const requireCore = createRequire(new URL('../apps/resource-core/package.json', import.meta.url));
const { Client } = requireCore('pg');
const { parse } = requireCore('dotenv');
const config = parse(readFileSync(resolve(root, 'apps/resource-core/.env'), 'utf8'));
assert.equal(new URL(config.DATABASE_URL).hostname, '127.0.0.1');
const db = new Client({ connectionString: config.DATABASE_URL });
const prefix = `it-att-${randomUUID().slice(0, 12)}`;
const ownedSchema = `it_m1_${randomBytes(8).toString('hex')}`;
const testUrl = new URL(config.DATABASE_URL);
testUrl.searchParams.set('schema', ownedSchema);
testUrl.searchParams.set('options', `-csearch_path=${ownedSchema},public`);
mkdirSync(resolve(root, '.local'), { recursive: true });
const clockFile = resolve(root, `.local/${prefix}-clock.txt`);
const room = `${prefix}-room-a`,
  foreignRoom = `${prefix}-room-b`;
const seat = (n) => `${room}-seat-${n}`;
const tokens = Object.fromEntries(
  ['student', 'other', 'manager', 'department', 'empty', 'admin'].map((name) => [
    name,
    randomBytes(32).toString('base64url'),
  ]),
);
const children = new Set();
let active,
  currentDay = '2031-05-10',
  passed = 0;
const at = (time, day = currentDay) => `${day}T${time}+08:00`;
function clock(time) {
  writeFileSync(clockFile, at(time));
}
function pass(message) {
  console.log(`PASS ${++passed}: ${message}`);
}
async function call(path, { method = 'GET', body, who = 'student', key, server = active } = {}) {
  const headers = {};
  if (who) headers.authorization = `Bearer ${tokens[who]}`;
  if (key) headers['idempotency-key'] = key;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(`http://127.0.0.1:${server.port}${path}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(15000),
  });
  return { status: response.status, body: await response.json(), headers: response.headers };
}
async function expect(path, options, status = 200) {
  const result = await call(path, options);
  assert.equal(result.status, status, `${options?.method ?? 'GET'} ${path}`);
  return result.body;
}
async function start(worker = false) {
  const reserve = createServer();
  await new Promise((done) => reserve.listen(0, '127.0.0.1', done));
  const port = reserve.address().port;
  await new Promise((done) => reserve.close(done));
  const child = spawn(
    process.execPath,
    ['--import', pathToFileURL(resolve(root, 'tools/fixtures/m1-clock.mjs')).href, 'dist/main.js'],
    {
      cwd: resolve(root, 'apps/resource-core'),
      env: {
        ...process.env,
        DATABASE_URL: testUrl.href,
        NODE_ENV: 'test',
        HOST: '127.0.0.1',
        PORT: String(port),
        LOG_LEVEL: 'silent',
        API_DOCS_ENABLED: 'false',
        M1_WORKER_ENABLED: String(worker),
        M1_WORKER_INTERVAL_MS: '100',
        M1_TEST_CLOCK_FILE: clockFile,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  const server = { child, port };
  children.add(server);
  let output = '';
  child.stdout.on('data', (c) => {
    output = (output + c).slice(-2000);
  });
  child.stderr.on('data', (c) => {
    output = (output + c).slice(-2000);
  });
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null)
      throw new Error(
        `Owned test service exited: ${output.replaceAll(testUrl.href, '[REDACTED]').replaceAll(config.DATABASE_URL, '[REDACTED]')}`,
      );
    try {
      if ((await call('/health/ready', { server, who: null })).status === 200) return server;
    } catch {
      /* startup */
    }
    await delay(100);
  }
  throw new Error('Owned test server not ready');
}
async function stop(server = active) {
  if (!server) return;
  if (server.child.exitCode === null) {
    const closed = new Promise((done) => server.child.once('close', done));
    server.child.kill('SIGTERM');
    const timer = setTimeout(() => server.child.kill('SIGKILL'), 3000);
    await closed;
    clearTimeout(timer);
  }
  children.delete(server);
}
async function fresh(day) {
  await stop();
  currentDay = day;
  clock('08:00:00.000');
  active = await start();
}
const book = (n = 0, startTime = '10:00:00', endTime = '11:00:00') =>
  expect(
    '/api/v1/bookings',
    {
      method: 'POST',
      key: randomUUID(),
      body: { seatId: seat(n), startsAt: at(startTime), endsAt: at(endTime) },
    },
    201,
  );
const check = (booking, code, options = {}) =>
  call(`/api/v1/bookings/${booking.id}/check-in`, {
    method: 'POST',
    key: randomUUID(),
    body: { code },
    ...options,
  });
const get = (id) => expect(`/api/v1/bookings/${id}`);
const roomCode = (id = room, who = 'manager') =>
  expect(`/api/v1/rooms/${id}/check-in-code`, { who });
const cancel = (id) =>
  expect(`/api/v1/bookings/${id}/cancel`, {
    method: 'POST',
    key: randomUUID(),
    body: { reason: 'Owned test' },
  });
async function until(probe, predicate) {
  for (let i = 0; i < 100; i++) {
    const result = await probe();
    if (predicate(result)) return result;
    await delay(100);
  }
  throw new Error('Durable worker did not reach expected state');
}
async function setup() {
  await db.query('INSERT INTO d_booking_policy(id,"maxHours") VALUES(\'default\',4)');
  await db.query(
    "INSERT INTO d_service_metadata(key,value) VALUES('service-name','resource-core')",
  );
  for (const suffix of ['a', 'b'])
    await db.query('INSERT INTO d_departments(id,name) VALUES($1,$1)', [`${prefix}-dep-${suffix}`]);
  const management = ['m1.checkin-code.display', 'm1.statistics.read', 'm1.resource-reasons.read'];
  for (const permission of [...management, 'm1.bookings.create', 'd.rooms.read'])
    await db.query(
      'INSERT INTO d_permissions(id,description) VALUES($1,$1) ON CONFLICT DO NOTHING',
      [permission],
    );
  for (const [role, scope, permissions] of [
    ['student', 'SELF', ['m1.bookings.create']],
    ['manager', 'MANAGED_ROOMS', management],
    ['department', 'DEPARTMENT', management],
    ['empty', 'SELF', management],
    ['admin', 'ALL', management],
    ['irrelevant', 'ALL', ['d.rooms.read']],
  ]) {
    await db.query('INSERT INTO d_roles(id,name,scope) VALUES($1,$1,$2)', [
      `${prefix}-role-${role}`,
      scope,
    ]);
    for (const permission of permissions)
      await db.query('INSERT INTO d_role_permissions("roleId","permissionId") VALUES($1,$2)', [
        `${prefix}-role-${role}`,
        permission,
      ]);
  }
  for (const who of Object.keys(tokens)) {
    const id = `${prefix}-${who}`;
    await db.query(
      'INSERT INTO d_users(id,username,"displayName","passwordHash","departmentId") VALUES($1,$1,$1,$2,$3)',
      [id, 'unused-test-session-password', `${prefix}-dep-a`],
    );
    await db.query('INSERT INTO d_user_roles("userId","roleId") VALUES($1,$2)', [
      id,
      `${prefix}-role-${who === 'other' ? 'student' : who}`,
    ]);
    await db.query('INSERT INTO d_sessions("tokenHash","userId","expiresAt") VALUES($1,$2,$3)', [
      hashToken(tokens[who]),
      id,
      new Date(Date.now() + 3600000),
    ]);
  }
  await db.query('INSERT INTO d_user_roles("userId","roleId") VALUES($1,$2)', [
    `${prefix}-department`,
    `${prefix}-role-irrelevant`,
  ]);
  for (const [id, dep] of [
    [room, 'a'],
    [foreignRoom, 'b'],
  ]) {
    await db.query(
      'INSERT INTO d_rooms(id,code,name,"departmentId","restrictedToDepartment") VALUES($1,$1,$1,$2,false)',
      [id, `${prefix}-dep-${dep}`],
    );
    for (let n = 0; n < 8; n++)
      await db.query(
        'INSERT INTO d_seats(id,"roomId",code,"powerType") VALUES($1,$2,$3,\'NONE\')',
        [`${id}-seat-${n}`, id, `S${n}`],
      );
    for (let weekday = 0; weekday < 7; weekday++)
      await db.query(
        'INSERT INTO d_opening_rules("roomId",weekday,"opensHour","closesHour") VALUES($1,$2,0,24)',
        [id, weekday],
      );
  }
  await db.query('INSERT INTO d_managed_rooms("userId","roomId") VALUES($1,$2)', [
    `${prefix}-manager`,
    room,
  ]);
}
async function cleanup() {
  for (const [table, column] of [
    ['m1_commands', 'sourceId'],
    ['m1_resource_effects', 'sourceId'],
    ['m1_write_receipts', 'id'],
    ['m1_bookings', 'userId'],
    ['d_audit_events', 'actorId'],
    ['d_users', 'id'],
    ['d_roles', 'id'],
    ['d_opening_rules', 'roomId'],
    ['d_seats', 'roomId'],
    ['d_rooms', 'id'],
    ['d_departments', 'id'],
  ])
    await db.query(`DELETE FROM ${table} WHERE "${column}" LIKE $1`, [`${prefix}-%`]);
}
await db.connect();
try {
  await db.query(`CREATE SCHEMA "${ownedSchema}"`);
  await db.query(`SET search_path TO "${ownedSchema}",public`);
  const migrations = resolve(root, 'apps/resource-core/prisma/migrations');
  for (const name of readdirSync(migrations)
    .filter((n) => /^\d{14}_/.test(n))
    .sort())
    await db.query(readFileSync(resolve(migrations, name, 'migration.sql'), 'utf8'));
  await setup();
  await fresh('2031-05-10');
  const a = await book(0),
    cutoff = await book(1),
    other = await book(2),
    cancelled = await book(3);
  const code = await roomCode();
  assert.equal((await call(`/api/v1/rooms/${room}/check-in-code`, { who: null })).status, 401);
  assert.equal((await call(`/api/v1/rooms/${room}/check-in-code`)).status, 403);
  assert.equal(
    (await call(`/api/v1/rooms/${foreignRoom}/check-in-code`, { who: 'department' })).status,
    404,
  );
  assert.equal((await call(`/api/v1/rooms/${room}/check-in-code`, { who: 'empty' })).status, 404);
  assert.match(
    (await call(`/api/v1/rooms/${room}/check-in-code`, { who: 'manager' })).headers.get(
      'cache-control',
    ),
    /no-store/,
  );
  const foreignCode = await roomCode(foreignRoom, 'admin');
  assert.notEqual(code.code, foreignCode.code);
  await cancel(cancelled.id);
  clock('09:44:59.999');
  assert.equal((await check(a, code.code)).status, 422);
  clock('09:45:00.000');
  assert.equal((await check(a, foreignCode.code)).status, 400);
  assert.equal((await check(a, code.code, { who: 'other' })).status, 404);
  assert.equal((await check(a, code.code, { body: { code: code.code, extra: true } })).status, 400);
  assert.equal((await check(a, code.code, { key: undefined })).status, 400);
  assert.equal((await check(cancelled, code.code)).status, 422);
  const key = randomUUID();
  const checked = await check(a, code.code, { key });
  assert.equal(checked.status, 200);
  assert.equal(checked.body.checkedInAt, new Date(at('09:45:00.000')).toISOString());
  assert.deepEqual((await check(a, code.code, { key })).body, checked.body);
  assert.equal((await check(a, foreignCode.code, { key })).status, 409);
  assert.equal((await check(a, code.code)).status, 422);
  clock('10:14:59.999');
  assert.equal((await check(other, code.code)).status, 200);
  clock('10:15:00.000');
  assert.equal((await check(cutoff, code.code)).status, 422, 'Exact deadline rejects check-in');
  pass(
    'owner/scope validation, room code separation, exact window boundaries and persistent write idempotency',
  );
  if (!process.argv.includes('--boundary-only')) {
    await stop();
    active = await start(true);
    await until(
      () => get(cutoff.id),
      (r) => r.status === 'NO_SHOW',
    );
    assert.equal((await get(a.id)).violationAt, null);
    assert.equal((await get(cutoff.id)).reminders.filter((r) => r.kind === 'NO_SHOW').length, 1);
    const secondWorker = await start(true);
    await delay(300);
    await stop(secondWorker);
    assert.equal(
      (
        await db.query(
          'SELECT count(*)::int AS n FROM m1_bookings WHERE id=$1 AND "violationAt" IS NOT NULL',
          [cutoff.id],
        )
      ).rows[0].n,
      1,
    );
    clock('11:00:00.000');
    await until(
      () => get(a.id),
      (r) => r.status === 'COMPLETED',
    );
    await stop();
    active = await start();
    assert.equal((await roomCode()).code, code.code);
    assert.deepEqual((await check(a, code.code, { key })).body, checked.body);
    pass(
      'timeout records one violation, multiple workers/restart deduplicate, checked-in bookings complete',
    );

    await fresh('2031-05-11');
    const reminded = await book(0),
      cancelledReminder = await book(1);
    clock('09:45:00.000');
    await stop();
    active = await start(true);
    await until(
      () => get(reminded.id),
      (r) => r.reminders.length === 1,
    );
    await until(
      () => get(cancelledReminder.id),
      (r) => r.reminders.length === 1,
    );
    await cancel(cancelledReminder.id);
    await stop();
    active = await start(true);
    assert.equal((await get(reminded.id)).reminders.length, 1);
    clock('10:09:59.999');
    await delay(250);
    assert.equal((await get(reminded.id)).reminders.length, 1);
    clock('10:10:00.000');
    await until(
      () => get(reminded.id),
      (r) => r.reminders.some((e) => e.kind === 'MISSING_CHECK_IN'),
    );
    assert.equal((await check(reminded, (await roomCode()).code)).status, 200);
    assert.ok((await get(reminded.id)).reminders.every((e) => e.state === 'CANCELLED'));
    clock('10:15:00.000');
    await delay(250);
    assert.equal((await get(cancelledReminder.id)).status, 'CANCELLED');
    assert.equal((await get(cancelledReminder.id)).violationAt, null);
    assert.ok((await get(cancelledReminder.id)).reminders.every((e) => e.state === 'CANCELLED'));
    pass('durable -15/+10 reminder stages, cancellation/check-in suppression and restart replay');

    await fresh('2031-05-12');
    const race = await book(0);
    const raceCode = (await roomCode()).code;
    clock('10:14:59.999');
    await db.query('SELECT pg_advisory_lock(hashtextextended($1,0))', [`room:${room}`]);
    let settled = false;
    const pending = check(race, raceCode).then((r) => {
      settled = true;
      return r;
    });
    try {
      await delay(250);
      assert.equal(settled, false);
      clock('10:15:00.000');
    } finally {
      await db.query('SELECT pg_advisory_unlock(hashtextextended($1,0))', [`room:${room}`]);
    }
    assert.equal((await pending).status, 422);
    await stop();
    active = await start(true);
    await until(
      () => get(race.id),
      (r) => r.status === 'NO_SHOW',
    );
    assert.deepEqual(
      (await get(race.id)).reminders.map((r) => r.kind),
      ['NO_SHOW'],
    );
    pass('check-in reads time after the common room lock; late restart skips obsolete reminders');

    await fresh('2031-05-13');
    assert.equal(
      (
        await call('/api/v1/bookings', {
          method: 'POST',
          key: randomUUID(),
          body: { seatId: seat(0), startsAt: at('00:00:00'), endsAt: at('01:00:00') },
        })
      ).status,
      400,
    );
    const nextDay = '2031-05-14';
    const night = await expect(
      '/api/v1/bookings',
      {
        method: 'POST',
        key: randomUUID(),
        body: {
          seatId: seat(0),
          startsAt: at('00:00:00', nextDay),
          endsAt: at('01:00:00', nextDay),
        },
      },
      201,
    );
    clock('23:45:00.000');
    const yesterdayCode = (await roomCode()).code;
    currentDay = nextDay;
    clock('00:00:00.000');
    const todayCode = (await roomCode()).code;
    assert.notEqual(todayCode, yesterdayCode);
    assert.equal((await check(night, yesterdayCode)).status, 400);
    assert.equal((await check(night, todayCode)).status, 200);
    pass('Shanghai midnight rotates the persisted room code and rejects the prior day');

    await fresh('2031-05-15');
    const original = await book(0);
    await cancel(original.id);
    const repeatPath = `/api/v1/bookings/${original.id}/repeat`;
    const input = { startsAt: at('12:00:00'), endsAt: at('13:00:00') },
      repeatKey = randomUUID();
    const responses = await Promise.all(
      [0, 1].map(() => call(repeatPath, { method: 'POST', key: repeatKey, body: input })),
    );
    assert.ok(responses.every((r) => r.status === 200));
    assert.deepEqual(responses[0].body, responses[1].body);
    assert.equal(responses[0].body.seatId, original.seatId);
    assert.equal(
      (await call(repeatPath, { method: 'POST', key: randomUUID(), body: input, who: 'other' }))
        .status,
      404,
    );
    assert.equal(
      (
        await call(repeatPath, {
          method: 'POST',
          key: randomUUID(),
          body: { ...input, seatId: seat(1) },
        })
      ).status,
      400,
    );
    assert.equal(
      (await call(repeatPath, { method: 'POST', key: randomUUID(), body: input })).status,
      409,
    );
    assert.equal(
      (
        await call(repeatPath, {
          method: 'POST',
          key: repeatKey,
          body: { ...input, endsAt: at('14:00:00') },
        })
      ).status,
      409,
    );
    await db.query('UPDATE d_seats SET enabled=false WHERE id=$1', [seat(0)]);
    assert.equal(
      (
        await call(repeatPath, {
          method: 'POST',
          key: randomUUID(),
          body: { startsAt: at('14:00:00'), endsAt: at('15:00:00') },
        })
      ).status,
      409,
    );
    await db.query('UPDATE d_seats SET enabled=true WHERE id=$1', [seat(0)]);
    await db.query('DELETE FROM d_role_permissions WHERE "roleId"=$1', [`${prefix}-role-student`]);
    assert.equal(
      (await call(repeatPath, { method: 'POST', key: randomUUID(), body: input })).status,
      403,
    );
    await db.query(
      'INSERT INTO d_role_permissions("roleId","permissionId") VALUES($1,\'m1.bookings.create\')',
      [`${prefix}-role-student`],
    );
    pass(
      'repeat uses the original seat, current permissions and resource checks with durable concurrent replay',
    );

    await fresh('2031-05-16');
    const attended = await book(0, '09:00:00', '11:00:00'),
      noShow = await book(1, '09:00:00', '11:00:00'),
      removed = await book(2, '09:00:00', '11:00:00');
    await cancel(removed.id);
    clock('09:00:00.000');
    assert.equal((await check(attended, (await roomCode()).code)).status, 200);
    const sourceId = `${prefix}-maintenance`;
    await db.query(
      'INSERT INTO m1_resource_effects("sourceModule","sourceId","roomId","startsAt",state,revision,"operationId","actorId",reason) VALUES(\'M3\',$1,$2,$3,\'ACTIVE\',1,$4,$5,\'private fixture note\')',
      [sourceId, room, at('08:00:00'), randomUUID(), `${prefix}-manager`],
    );
    clock('09:15:00.000');
    await stop();
    active = await start(true);
    await until(
      () => get(noShow.id),
      (r) => r.status === 'NO_SHOW',
    );
    await stop();
    active = await start();
    const query = new URLSearchParams({
      startsAt: at('09:30:00'),
      endsAt: at('10:30:00'),
      roomId: room,
    });
    const report = (await expect(`/api/v1/statistics/bookings?${query}`, { who: 'manager' }))
      .items[0];
    assert.equal(report.bookedHours, 1);
    assert.equal(report.checkedInHours, 1);
    assert.equal(report.noShowCount, 1);
    assert.equal(report.cancelledCount, 1);
    assert.equal(report.bookingCount, 3);
    assert.equal(report.openSeatHours, 8);
    assert.equal(report.utilization, 0.125);
    assert.equal(report.seats.find((s) => s.seatId === seat(0)).bookedHours, 1);
    assert.equal((await call(`/api/v1/statistics/bookings?${query}`)).status, 403);
    query.set('roomId', foreignRoom);
    assert.equal(
      (await call(`/api/v1/statistics/bookings?${query}`, { who: 'department' })).status,
      404,
    );
    query.delete('roomId');
    assert.equal(
      (await expect(`/api/v1/statistics/bookings?${query}`, { who: 'empty' })).items.length,
      0,
    );
    const scoped = await expect(`/api/v1/statistics/bookings?${query}`, { who: 'department' });
    assert.ok(scoped.items.every((r) => r.roomId === room));
    query.set('limit', '1');
    const firstPage = await expect(`/api/v1/statistics/bookings?${query}`, { who: 'admin' });
    assert.equal(firstPage.items.length, 1);
    assert.ok(firstPage.nextCursor);
    query.set('cursor', firstPage.nextCursor);
    const secondPage = await expect(`/api/v1/statistics/bookings?${query}`, { who: 'admin' });
    assert.equal(secondPage.items.length, 1);
    assert.equal(secondPage.nextCursor, null);
    assert.notEqual(firstPage.items[0].roomId, secondPage.items[0].roomId);
    assert.equal(
      (
        await call(
          '/api/v1/statistics/bookings?startsAt=2031-05-01T00:00:00Z&endsAt=2031-07-01T00:00:00Z',
          { who: 'admin' },
        )
      ).status,
      400,
    );
    const reasonsQuery = new URLSearchParams({
      startsAt: at('09:00:00'),
      endsAt: at('11:00:00'),
      limit: '1',
    });
    const all = [];
    let cursor;
    do {
      if (cursor) reasonsQuery.set('cursor', cursor);
      const page = await expect(`/api/v1/rooms/${room}/resource-reasons?${reasonsQuery}`, {
        who: 'manager',
      });
      all.push(...page.items);
      cursor = page.nextCursor;
    } while (cursor);
    assert.equal(all.length, 4);
    assert.equal(new Set(all.map((r) => `${r.sourceModule}:${r.sourceId}`)).size, 4);
    assert.ok(all.every((r) => !('userId' in r) && r.reason !== 'private fixture note'));
    assert.ok(all.some((r) => r.sourceId === noShow.id && r.state === 'NO_SHOW'));
    assert.equal(
      (await db.query('SELECT state FROM m1_resource_effects WHERE "sourceId"=$1', [sourceId]))
        .rows[0].state,
      'ACTIVE',
    );
    const reasonPath = `/api/v1/rooms/${foreignRoom}/resource-reasons?${reasonsQuery}`;
    assert.equal((await call(reasonPath, { who: 'department' })).status, 404);
    reasonsQuery.set(
      'cursor',
      Buffer.from(JSON.stringify(['M1', '-'.repeat(36)])).toString('base64url'),
    );
    assert.equal(
      (await call(`/api/v1/rooms/${room}/resource-reasons?${reasonsQuery}`, { who: 'manager' }))
        .status,
      400,
    );
    reasonsQuery.delete('cursor');
    await db.query('UPDATE d_rooms SET enabled=false WHERE id=$1', [room]);
    await db.query('UPDATE d_seats SET enabled=false WHERE id=$1', [seat(3)]);
    const disabledPage = await expect(`/api/v1/rooms/${room}/resource-reasons?${reasonsQuery}`, {
      who: 'manager',
    });
    assert.equal(disabledPage.items[0].sourceModule, 'D');
    assert.ok(disabledPage.nextCursor);
    reasonsQuery.set('cursor', disabledPage.nextCursor);
    const disabledNext = await expect(`/api/v1/rooms/${room}/resource-reasons?${reasonsQuery}`, {
      who: 'manager',
    });
    assert.equal(disabledNext.items[0].seatId, seat(3));
    const longSeatId = `${prefix}-long-seat-`.padEnd(100, 'x');
    await db.query(
      'INSERT INTO d_seats(id,"roomId",code,"powerType",enabled) VALUES($1,$2,\'LONG\',\'NONE\',false)',
      [longSeatId, room],
    );
    reasonsQuery.delete('cursor');
    const longIdSources = [];
    let sawLongCursor = false;
    do {
      const page = await expect(`/api/v1/rooms/${room}/resource-reasons?${reasonsQuery}`, {
        who: 'manager',
      });
      longIdSources.push(...page.items);
      cursor = page.nextCursor;
      if (cursor) {
        sawLongCursor ||= cursor.length > 100;
        reasonsQuery.set('cursor', cursor);
      }
    } while (cursor);
    assert.ok(sawLongCursor, 'Maximum-length source IDs produce a longer encoded cursor');
    assert.ok(longIdSources.some((source) => source.seatId === longSeatId));
    assert.equal(new Set(longIdSources.map((r) => `${r.sourceModule}:${r.sourceId}`)).size, 7);
    const disabledStats = (
      await expect(
        `/api/v1/statistics/bookings?${new URLSearchParams({ startsAt: at('09:30:00'), endsAt: at('10:30:00'), roomId: room })}`,
        { who: 'manager' },
      )
    ).items[0];
    assert.equal(disabledStats.openSeatHours, 0);
    assert.equal(disabledStats.utilization, null);
    await db.query(
      'DELETE FROM d_role_permissions WHERE "roleId"=$1 AND "permissionId"=\'m1.checkin-code.display\'',
      [`${prefix}-role-manager`],
    );
    assert.equal(
      (await call(`/api/v1/rooms/${room}/check-in-code`, { who: 'manager' })).status,
      403,
    );
    pass(
      'scoped statistics with exact clipped seat hours, source pagination/privacy, no cross-permission scope borrowing and live revocation',
    );
  }
} finally {
  await Promise.all([...children].map(stop));
  try {
    await cleanup();
  } finally {
    await db.query('ROLLBACK');
    await db.query('SET search_path TO public');
    await db.query(`DROP SCHEMA IF EXISTS "${ownedSchema}" CASCADE`);
    await db.end();
    unlinkSync(clockFile);
  }
}
console.log(`${passed} M1 attendance groups passed; owned data and processes cleaned.`);
