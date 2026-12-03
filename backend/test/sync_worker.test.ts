/**
 * VEYRA-301: Independent Oracle Synchronization Worker Test Suite
 *
 * Verifies all VEYRA-301 acceptance criteria & test scenarios:
 *   1. Worker entrypoint is decoupled from Express and parses CLI args cleanly
 *   2. Startup fails safely on missing/invalid config without leaking secrets
 *   3. Independent full sync executes `ingestionPipeline.run` outside Express
 *   4. Concurrent API reads (`GET /api/admin/sync/status`, catalog reads) remain responsive
 *   5. `SYNC_WORKER_EXTERNAL=true` prevents inline sync in `POST /api/admin/sync/full`
 *   6. Graceful `SIGTERM` during active run releases locks and cleans up resources
 *
 * Usage:
 *   npm --prefix backend run test:sync-worker
 */

process.env.TEST_OFFLINE = 'true';

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import express from 'express';

import {
  validateWorkerStartupConfig,
  parseWorkerCliArgs,
  runOracleSyncWorker
} from '../src/worker/oracleSyncWorker.js';
import { config } from '../src/config.js';
import { ingestionPipeline } from '../src/services/ingestionPipelineService.js';
import { distributedLockService } from '../src/services/distributedLockService.js';
import { oracleSyncService } from '../src/services/oracleSyncService.js';
import { authService } from '../src/services/authService.js';
import { piiPolicyService } from '../src/pii/piiPolicyService.js';
import { apiRouter } from '../src/routes/api.js';

async function httpGet(url: string, token: string): Promise<{ status: number; json: any }> {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: 'GET', headers: { Authorization: `Bearer ${token}` } }, (res) => {
      let raw = '';
      res.on('data', (c) => (raw += c));
      res.on('end', () => resolve({ status: res.statusCode || 0, json: raw ? JSON.parse(raw) : {} }));
    });
    req.on('error', reject);
    req.end();
  });
}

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
  console.log('\n============================================================================');
  console.log('  VEYRA-301: Independent Oracle Sync Worker Verification');
  console.log('============================================================================\n');

  // 1. Worker source independence from Express + CLI arg parsing
  {
    const workerSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/worker/oracleSyncWorker.ts'), 'utf8');
    assert.equal(workerSrc.includes("from 'express'"), false, 'Worker must not import Express');
    const parsed = parseWorkerCliArgs(['--domains=controls,audit', '--triggered-by=CRON_WORKER', '--check-config']);
    assert.deepEqual(parsed.domains, ['controls', 'audit']);
    assert.equal(parsed.triggeredBy, 'CRON_WORKER');
    assert.equal(parsed.checkConfigOnly, true);
    console.log('  [PASS] 1. Worker decoupled from Express & CLI args parsed cleanly');
  }

  // 2. Startup validation fails safely on missing/invalid config without leaking secrets
  {
    const savedUrl = config.oracle.baseUrl;
    const savedUser = config.oracle.username;
    const savedPass = config.oracle.password;
    const savedToken = config.oracle.token;
    const savedMode = config.environmentMode;

    try {
      config.environmentMode = 'ORACLE_FUSION';
      config.oracle.baseUrl = 'invalid-url';
      config.oracle.username = 'sync_admin';
      config.oracle.password = 'SuperSecretOraclePass301';
      config.oracle.token = '';

      const invalidRes = await validateWorkerStartupConfig({
        checkDbReachable: false,
        oracleSvc: { isConfigured: () => false }
      });
      assert.equal(invalidRes.valid, false);
      assert.ok(invalidRes.errors.length >= 1);
      assert.equal(JSON.stringify(invalidRes).includes('SuperSecretOraclePass301'), false);

      // Child process CLI check-config fails cleanly with exitCode 1 when invalid
      const proc = spawnSync(
        process.execPath,
        [path.resolve(process.cwd(), 'node_modules/tsx/dist/cli.mjs'), 'src/worker/oracleSyncWorker.ts', '--check-config'],
        {
          cwd: process.cwd(),
          env: {
            ...process.env,
            ORACLE_FUSION_BASE_URL: 'not-a-valid-url',
            ORACLE_USERNAME: '',
            ORACLE_PASSWORD: 'SuperSecretOraclePass301',
            ORACLE_TOKEN: ''
          },
          encoding: 'utf8'
        }
      );
      assert.notEqual(proc.status, 0, 'Invalid startup config must exit non-zero');
      assert.equal((proc.stdout + proc.stderr).includes('SuperSecretOraclePass301'), false);

      console.log('  [PASS] 2. Invalid startup config fails safely with exitCode=1 and 0 secret leaks');
    } finally {
      config.oracle.baseUrl = savedUrl;
      config.oracle.username = savedUser;
      config.oracle.password = savedPass;
      config.oracle.token = savedToken;
      config.environmentMode = savedMode;
    }
  }

  // 3. Full sync execution, concurrent API reads, external delegation & SIGTERM graceful shutdown
  {
    const saved = {
      pipelineRun: ingestionPipeline.run,
      releaseAll: distributedLockService.releaseAllHeldLocks,
      syncStatus: oracleSyncService.getStatus,
      isRunning: ingestionPipeline.isRunning,
      validateSession: authService.validateSession,
      piiReady: piiPolicyService.isReady,
      url: config.oracle.baseUrl,
      user: config.oracle.username,
      pass: config.oracle.password,
      externalFlag: process.env.SYNC_WORKER_EXTERNAL
    };

    let server: http.Server | null = null;
    try {
      config.oracle.baseUrl = 'https://test-fusion.oraclecloud.com';
      config.oracle.username = 'sync_svc';
      config.oracle.password = 'dummy_pass_301';

      let workerRunCount = 0;
      let locksReleased = 0;
      let recreatedClient = false;

      (distributedLockService as any).releaseAllHeldLocks = async () => {
        locksReleased++;
      };
      (oracleSyncService as any).getStatus = () => ({ isSyncing: true, currentTask: 'Full Oracle Sync' });
      (ingestionPipeline as any).isRunning = () => false;
      (authService as any).validateSession = async () => ({
        valid: true,
        session: {
          userId: 'u-admin-301',
          email: 'admin@veyra.example',
          displayName: 'Admin',
          role: 'SITE_ADMIN',
          permissions: ['ALL'],
          isAdmin: true
        }
      });
      (piiPolicyService as any).isReady = () => true;

      // Start Express API concurrently to prove API reads don't block during worker run
      const app = express();
      app.use(express.json());
      app.use('/api', apiRouter);
      await new Promise<void>((resolve) => {
        server = app.listen(0, '127.0.0.1', () => resolve());
      });
      const port = (server!.address() as { port: number }).port;
      const baseUrl = `http://127.0.0.1:${port}/api`;

      // 3a. Concurrent API reads succeed while worker executes a simulated active sync
      (ingestionPipeline as any).run = async (opts: any) => {
        workerRunCount++;
        assert.deepEqual(opts.domains, ['controls', 'usersRoles']);
        const statusRead = await httpGet(`${baseUrl}/admin/sync/status`, 'tok_admin');
        assert.equal(statusRead.status, 200);
        assert.equal(statusRead.json.status?.isSyncing, true);
        return {
          success: true,
          message: 'OK',
          triggeredBy: opts.triggeredBy,
          startedAt: new Date().toISOString(),
          completedAt: new Date().toISOString(),
          durationMs: 10,
          domains: []
        };
      };

      const runOutcome = await runOracleSyncWorker({
        domains: ['controls', 'usersRoles'],
        triggeredBy: 'TEST_WORKER',
        validateDbConnection: false,
        skipPoolClose: true,
        exitOnSignal: false,
        oracleServiceOverride: {
          isConfigured: () => true,
          recreateClient: () => {
            recreatedClient = true;
          }
        }
      });
      assert.equal(runOutcome.success, true);
      assert.equal(runOutcome.exitCode, 0);
      assert.equal(workerRunCount, 1);
      assert.equal(recreatedClient, true);

      // 3b. External worker delegation mode prevents inline full sync in Express
      (oracleSyncService as any).getStatus = () => ({ isSyncing: false, currentTask: null });
      process.env.SYNC_WORKER_EXTERNAL = 'true';
      let inlineSyncCalled = false;
      (ingestionPipeline as any).run = async () => {
        inlineSyncCalled = true;
        return { success: true } as any;
      };
      const delegateRes = await httpPost(`${baseUrl}/admin/sync/full`, 'tok_admin', {});
      assert.equal(delegateRes.status, 202);
      assert.equal(delegateRes.json.delegatedToWorker, true);
      assert.equal(delegateRes.json.started, false);
      assert.equal(inlineSyncCalled, false, 'Full sync MUST NOT execute inline when SYNC_WORKER_EXTERNAL=true');

      // 3c. Graceful SIGTERM during active run triggers lock release cleanly
      (ingestionPipeline as any).run = async () => {
        process.emit('SIGTERM');
        await new Promise((r) => setTimeout(r, 20));
        return {
          success: true,
          message: 'Interrupted cleanly',
          triggeredBy: 'TEST_WORKER',
          startedAt: new Date().toISOString(),
          completedAt: new Date().toISOString(),
          durationMs: 20,
          domains: []
        };
      };
      const sigOutcome = await runOracleSyncWorker({
        domains: ['controls'],
        triggeredBy: 'TEST_SIGTERM',
        validateDbConnection: false,
        skipPoolClose: true,
        exitOnSignal: false,
        oracleServiceOverride: { isConfigured: () => true, recreateClient: () => {} }
      });
      assert.equal(sigOutcome.abortedBySignal, 'SIGTERM');
      assert.ok(locksReleased >= 1, 'SIGTERM must release distributed locks');

      console.log('  [PASS] 3. Worker full sync, concurrent API reads, external delegation & SIGTERM verified');
    } finally {
      if (server) {
        await new Promise<void>((resolve) => server!.close(() => resolve()));
      }
      ingestionPipeline.run = saved.pipelineRun;
      distributedLockService.releaseAllHeldLocks = saved.releaseAll;
      oracleSyncService.getStatus = saved.syncStatus;
      ingestionPipeline.isRunning = saved.isRunning;
      authService.validateSession = saved.validateSession;
      piiPolicyService.isReady = saved.piiReady;
      config.oracle.baseUrl = saved.url;
      config.oracle.username = saved.user;
      config.oracle.password = saved.pass;
      if (saved.externalFlag === undefined) delete process.env.SYNC_WORKER_EXTERNAL;
      else process.env.SYNC_WORKER_EXTERNAL = saved.externalFlag;
    }
  }

  console.log('\nVEYRA-301 independent Oracle synchronization worker verification PASSED.\n');
}

runTests().catch((err) => {
  console.error('VEYRA-301 test suite failed:', err);
  process.exit(1);
});
