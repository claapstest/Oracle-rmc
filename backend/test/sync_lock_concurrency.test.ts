/**
 * VEYRA-302: Cross-Process Single-Run Lock & Bounded Concurrency Test Suite
 *
 * Verifies all VEYRA-302 acceptance criteria & test scenarios:
 *   1. Two-worker lock contention prevents duplicate concurrent runs
 *   2. Full vs domain lock overlap is denied in both directions (full->domain, domain->full)
 *   3. Stale lease crash recovery cleans up expired locks and allows new owner acquisition
 *   4. Bounded wait (`waitMs`) acquires lock once active holder releases within timeout
 *   5. DB disconnect behavior: in-memory fallback by default vs fail-closed (`strictDbRequired: true`)
 *   6. BoundedConcurrencyLimiter & resolveSyncConcurrencyConfig enforce caps & preserve >=60% read pool
 *   7. Admin sync endpoints (`POST /api/admin/sync/full`, `/domain/:domain`) return 409 SYNC_IN_PROGRESS
 *      when a cross-process distributed lock is held
 *
 * Usage:
 *   npm --prefix backend run test:sync-lock
 */

process.env.TEST_OFFLINE = 'true';

import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';

import { distributedLockService } from '../src/services/distributedLockService.js';
import {
  BoundedConcurrencyLimiter,
  resolveSyncConcurrencyConfig,
  oracleRequestLimiter,
  dbWriteLimiter
} from '../src/services/syncConcurrencyLimiter.js';
import { authService } from '../src/services/authService.js';
import { piiPolicyService } from '../src/pii/piiPolicyService.js';
import { apiRouter } from '../src/routes/api.js';

async function httpPost(url: string, token: string, body: any): Promise<{ status: number; json: any }> {
  const payload = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request(
      url,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload)
        }
      },
      (res) => {
        let raw = '';
        res.on('data', (c) => (raw += c));
        res.on('end', () => resolve({ status: res.statusCode || 0, json: raw ? JSON.parse(raw) : {} }));
      }
    );
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

async function runTests() {
  console.log('=== VEYRA-302: Cross-Process Lock & Bounded Concurrency Tests ===\n');

  await distributedLockService.releaseAllHeldLocks();

  // 1. Two-worker lock contention (duplicate triggers)
  {
    const w1 = await distributedLockService.acquireLock(
      'sync-roles',
      'worker-1',
      { tenantId: 't-dup', domain: 'roles' },
      { ttlSeconds: 60, waitMs: 0 }
    );
    assert.equal(w1.acquired, true, 'Worker 1 should acquire roles lock');

    const w2 = await distributedLockService.acquireLock(
      'sync-roles',
      'worker-2',
      { tenantId: 't-dup', domain: 'roles' },
      { ttlSeconds: 60, waitMs: 40 }
    );
    assert.equal(w2.acquired, false, 'Worker 2 should be blocked by Worker 1');
    assert.equal(w2.existingHolder?.holderId, w1.holderId, 'Existing holder should identify worker 1');

    await distributedLockService.releaseLock(w1);
    console.log('PASS [1]: Two-worker lock contention prevents duplicate concurrent runs');
  }

  // 2. Full vs domain overlap denial in both directions
  {
    const fullLock = await distributedLockService.acquireLock(
      'sync-full',
      'worker-full',
      { tenantId: 't-overlap', domain: 'full' },
      { ttlSeconds: 60 }
    );
    assert.equal(fullLock.acquired, true, 'Full lock should be acquired');

    const domainWhileFull = await distributedLockService.acquireLock(
      'sync-roles',
      'worker-roles',
      { tenantId: 't-overlap', domain: 'roles' },
      { ttlSeconds: 60 }
    );
    assert.equal(domainWhileFull.acquired, false, 'Domain lock must be denied while full lock is active');
    assert.equal(domainWhileFull.errorReason, 'FULL_SYNC_LOCK_ACTIVE');

    const conflictForDomain = await distributedLockService.hasConflictingLock({
      tenantId: 't-overlap',
      domain: 'roles'
    });
    assert.equal(conflictForDomain?.holderId, fullLock.holderId, 'hasConflictingLock should report full lock holder');

    await distributedLockService.releaseLock(fullLock);

    const domainLock = await distributedLockService.acquireLock(
      'sync-controls',
      'worker-controls',
      { tenantId: 't-overlap', domain: 'controls' },
      { ttlSeconds: 60 }
    );
    assert.equal(domainLock.acquired, true, 'Domain lock should be acquired after full lock release');

    const fullWhileDomain = await distributedLockService.acquireLock(
      'sync-full',
      'worker-full-2',
      { tenantId: 't-overlap', domain: 'full' },
      { ttlSeconds: 60 }
    );
    assert.equal(fullWhileDomain.acquired, false, 'Full lock must be denied while domain lock is active');
    assert.equal(fullWhileDomain.errorReason, 'OVERLAPPING_DOMAIN_LOCK_ACTIVE');

    // Non-overlapping sibling domain can still run concurrently
    const siblingDomain = await distributedLockService.acquireLock(
      'sync-roles',
      'worker-roles-2',
      { tenantId: 't-overlap', domain: 'roles' },
      { ttlSeconds: 60 }
    );
    assert.equal(siblingDomain.acquired, true, 'Non-overlapping domain lock should succeed');

    await distributedLockService.releaseLock(domainLock);
    await distributedLockService.releaseLock(siblingDomain);
    console.log('PASS [2]: Full vs domain overlap denied in both directions while sibling domains remain independent');
  }

  // 3. Stale lease crash recovery
  {
    const crashed = await distributedLockService.acquireLock(
      'sync-crashed',
      'crashed-worker',
      { tenantId: 't-stale', domain: 'full' },
      { ttlSeconds: 1 }
    );
    assert.equal(crashed.acquired, true, 'Initial lock should succeed');

    await new Promise((r) => setTimeout(r, 1100));

    const cleaned = await distributedLockService.recoverStaleLocks();
    assert.ok(cleaned >= 1, 'recoverStaleLocks should clean up expired lease');

    const recovered = await distributedLockService.acquireLock(
      'sync-healthy',
      'healthy-worker',
      { tenantId: 't-stale', domain: 'full' },
      { ttlSeconds: 60 }
    );
    assert.equal(recovered.acquired, true, 'Healthy worker should acquire lock after stale lease expiry');

    await distributedLockService.releaseLock(recovered);
    console.log('PASS [3]: Stale lease crash recovery cleans up expired locks');
  }

  // 4. Bounded wait (`waitMs`) acquires lock once active holder releases
  {
    const first = await distributedLockService.acquireLock(
      'sync-first',
      'holder-first',
      { tenantId: 't-wait', domain: 'full' },
      { ttlSeconds: 60 }
    );
    assert.equal(first.acquired, true);

    setTimeout(() => {
      void distributedLockService.releaseLock(first);
    }, 100);

    const waiter = await distributedLockService.acquireLock(
      'sync-waiter',
      'holder-waiter',
      { tenantId: 't-wait', domain: 'full' },
      { ttlSeconds: 60, waitMs: 500 }
    );
    assert.equal(waiter.acquired, true, 'Waiter should acquire lock after first holder releases within waitMs');
    assert.ok(waiter.holderId.includes('holder-waiter'), 'Waiter holderId should reflect holder-waiter');

    await distributedLockService.releaseLock(waiter);
    console.log('PASS [4]: Bounded wait acquires lock when active holder releases in time');
  }

  // 5. DB disconnect behavior: fallback vs fail-closed (`strictDbRequired`)
  {
    const fallbackLock = await distributedLockService.acquireLock(
      'sync-fallback',
      'fallback-worker',
      { tenantId: 't-strict', domain: 'roles' },
      { ttlSeconds: 60, strictDbRequired: false }
    );
    assert.equal(fallbackLock.acquired, true, 'Default mode should fall back to in-memory lock when DB is offline');
    await distributedLockService.releaseLock(fallbackLock);

    const strictLock = await distributedLockService.acquireLock(
      'sync-strict',
      'strict-worker',
      { tenantId: 't-strict', domain: 'roles' },
      { ttlSeconds: 60, strictDbRequired: true }
    );
    assert.equal(strictLock.acquired, false, 'Strict mode must fail closed when DB is unavailable');
    assert.equal(strictLock.errorReason, 'DB_LOCK_UNAVAILABLE');
    console.log('PASS [5]: DB disconnect fallback vs strict fail-closed mode verified');
  }

  // 6. BoundedConcurrencyLimiter & pool reserve ratio
  {
    const limiter = new BoundedConcurrencyLimiter('test-oracle', 2);
    let inFlight = 0;
    let maxObserved = 0;

    await Promise.all(
      Array.from({ length: 6 }, (_, idx) =>
        limiter.run(async () => {
          inFlight++;
          if (inFlight > maxObserved) maxObserved = inFlight;
          await new Promise((r) => setTimeout(r, 25));
          inFlight--;
          return idx;
        })
      )
    );

    assert.equal(maxObserved, 2, 'Concurrency limiter must never exceed maxConcurrent=2');
    const stats = limiter.getStats();
    assert.equal(stats.totalExecuted, 6);
    assert.equal(stats.peakActive, 2);
    assert.equal(stats.active, 0);

    const origPool = process.env.POSTGRES_POOL_MAX;
    const origOracle = process.env.SYNC_MAX_ORACLE_CONCURRENCY;
    const origDb = process.env.SYNC_MAX_DB_WRITE_CONCURRENCY;
    try {
      process.env.POSTGRES_POOL_MAX = '10';
      process.env.SYNC_MAX_ORACLE_CONCURRENCY = '99';
      process.env.SYNC_MAX_DB_WRITE_CONCURRENCY = '99';
      const cfg = resolveSyncConcurrencyConfig();
      assert.equal(cfg.maxOracleRequests, 6, 'Oracle concurrency should cap at 6');
      assert.equal(cfg.maxDbWrites, 4, 'DB write concurrency should cap at 40% of pool (4/10)');
      assert.ok(cfg.poolReserveRatio >= 0.6, 'At least 60% of DB pool must remain reserved for interactive reads');
      assert.ok(oracleRequestLimiter.getStats().maxConcurrency >= 1);
      assert.ok(dbWriteLimiter.getStats().maxConcurrency >= 1);
    } finally {
      if (origPool === undefined) delete process.env.POSTGRES_POOL_MAX;
      else process.env.POSTGRES_POOL_MAX = origPool;
      if (origOracle === undefined) delete process.env.SYNC_MAX_ORACLE_CONCURRENCY;
      else process.env.SYNC_MAX_ORACLE_CONCURRENCY = origOracle;
      if (origDb === undefined) delete process.env.SYNC_MAX_DB_WRITE_CONCURRENCY;
      else process.env.SYNC_MAX_DB_WRITE_CONCURRENCY = origDb;
    }
    console.log('PASS [6]: BoundedConcurrencyLimiter & >=60% interactive read pool reserve verified');
  }

  // 7. HTTP 409 SYNC_IN_PROGRESS when cross-process distributed lock is held
  {
    const origValidateSession = authService.validateSession.bind(authService);
    const origIsReady = piiPolicyService.isReady.bind(piiPolicyService);

    (authService as any).validateSession = async () => ({
      valid: true,
      session: {
        userId: 'admin-1',
        email: 'admin@veyra.test',
        displayName: 'Admin User',
        role: 'SITE_ADMIN',
        permissions: ['ALL'],
        isAdmin: true
      }
    });
    (piiPolicyService as any).isReady = () => true;

    const app = express();
    app.use(express.json());
    app.use('/api', apiRouter);

    const server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const addr = server.address() as { port: number };
      const baseUrl = `http://127.0.0.1:${addr.port}/api`;

      // Hold a cross-process lock directly (simulating another worker process)
      const heldFull = await distributedLockService.acquireLock(
        'external-worker-full',
        'remote-worker-pid-999',
        { domain: 'full' },
        { ttlSeconds: 60 }
      );
      assert.equal(heldFull.acquired, true);

      const fullResp = await httpPost(`${baseUrl}/admin/sync/full`, 'admin-session-token', {});
      assert.equal(fullResp.status, 409, 'POST /api/admin/sync/full must return 409 when cross-process lock is held');
      assert.equal(fullResp.json.code, 'SYNC_IN_PROGRESS');
      assert.equal(fullResp.json.activeHolder?.holderId, heldFull.holderId);

      const domainResp = await httpPost(`${baseUrl}/admin/sync/domain/roles`, 'admin-session-token', {});
      assert.equal(domainResp.status, 409, 'POST /api/admin/sync/domain/roles must return 409 while full lock is held');
      assert.equal(domainResp.json.code, 'SYNC_IN_PROGRESS');

      await distributedLockService.releaseLock(heldFull);

      // Hold roles-only lock: roles sync returns 409, unrelated controls sync is not blocked by roles lock
      const heldRoles = await distributedLockService.acquireLock(
        'external-worker-roles',
        'remote-roles-worker',
        { domain: 'roles' },
        { ttlSeconds: 60 }
      );
      assert.equal(heldRoles.acquired, true);

      const rolesConflict = await httpPost(`${baseUrl}/admin/sync/roles`, 'admin-session-token', {});
      assert.equal(rolesConflict.status, 409);
      assert.equal(rolesConflict.json.code, 'SYNC_IN_PROGRESS');

      const origExternal = process.env.SYNC_WORKER_EXTERNAL;
      process.env.SYNC_WORKER_EXTERNAL = 'true';
      const controlsOk = await httpPost(`${baseUrl}/admin/sync/domain/controls`, 'admin-session-token', {});
      if (origExternal === undefined) delete process.env.SYNC_WORKER_EXTERNAL;
      else process.env.SYNC_WORKER_EXTERNAL = origExternal;

      assert.equal(controlsOk.status, 202, 'Non-overlapping domain sync should return 202');

      await distributedLockService.releaseLock(heldRoles);
      console.log('PASS [7]: Admin sync endpoints return 409 SYNC_IN_PROGRESS on cross-process lock conflict');
    } finally {
      (authService as any).validateSession = origValidateSession;
      (piiPolicyService as any).isReady = origIsReady;
      await distributedLockService.releaseAllHeldLocks();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  console.log('\nALL VEYRA-302 TESTS PASSED (7/7 scenarios)');
}

runTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('VEYRA-302 test suite failed:', err);
    process.exit(1);
  });
