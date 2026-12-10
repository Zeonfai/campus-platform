// Only integration test child processes import this hook. Production has no clock override.
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { M1Clock } from '../../apps/resource-core/dist/modules/m1/m1-clock.js';
if (process.env.NODE_ENV !== 'test' || !process.env.M1_TEST_CLOCK_FILE)
  throw new Error('The clock hook requires an owned test process');
M1Clock.prototype.now = function () {
  const now = new Date(readFileSync(process.env.M1_TEST_CLOCK_FILE, 'utf8'));
  if (!Number.isFinite(+now)) throw new Error('Invalid test clock');
  return now;
};
// Redirect only the test process's database provider to the real PostgreSQL test schema.
// This keeps schema isolation out of the production Prisma service.
const provider = new URL(
  '../../apps/resource-core/dist/platform/prisma.service.js',
  import.meta.url,
).href;
const fixture = new URL('./m1-prisma.mjs', import.meta.url).href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    const result = nextResolve(specifier, context);
    return result.url === provider ? { ...result, url: fixture } : result;
  },
});
