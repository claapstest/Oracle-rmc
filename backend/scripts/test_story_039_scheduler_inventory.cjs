/**
 * Test Suite: Story VYR-039
 * "Inspect current scheduler/cron implementation and synchronization lifecycle"
 * Epic: EPIC 5 — Scheduled Oracle Fusion synchronization and secure ingestion
 * Branch Applicability: Both
 *
 * VYR-039 is an inspection story. This suite keeps the inventory honest: every
 * finding in docs/architecture/scheduled_sync_inventory.md is asserted against the
 * code, so a later story (VYR-040..046) that changes scheduler behaviour must
 * update the document and this test together.
 *
 * Static source checks only: no database, network or Oracle access needed.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const exists = rel => fs.existsSync(path.join(ROOT, rel));

let passed = 0;
let failed = 0;
function assert(cond, name) {
  if (cond) { console.log(`  PASS: ${name}`); passed++; }
  else { console.error(`  FAIL: ${name}`); failed++; }
}

const DOC = 'docs/architecture/scheduled_sync_inventory.md';

function routeBlock(api, routePath) {
  const start = api.indexOf(`'${routePath}'`);
  if (start < 0) return '';
  const next = api.indexOf('\napiRouter.', start + 1);
  return api.slice(start, next < 0 ? undefined : next);
}

function run() {
  console.log('\n=== VYR-039: Scheduler / sync lifecycle inventory ===\n');

  const index = read('backend/src/index.ts');
  const scheduled = read('backend/src/services/scheduledSyncService.ts');
  const sync = read('backend/src/services/oracleSyncService.ts');
  const audit = read('backend/src/services/auditRawDbService.ts');
  const control = read('backend/src/services/controlRawDbService.ts');
  const roleHier = read('backend/src/services/roleHierarchyService.ts');
  const userAccess = read('backend/src/services/userAccessReportService.ts');
  const api = read('backend/src/routes/api.ts');
  const auth = read('backend/src/services/authService.ts');
  const pkgs = ['package.json', 'backend/package.json', 'database/package.json'].map(read).join('\n');
  const railway = JSON.parse(read('railway.json'));
  const dockerfile = read('Dockerfile');

  console.log('--- 1. Worker entry points, libraries and deployment ---');
  assert(exists(DOC), `${DOC} exists`);
  const doc = exists(DOC) ? read(DOC) : '';
  assert(!/"(node-cron|cron|bull|bullmq|agenda|node-schedule|pg-boss|bee-queue|toad-scheduler|pm2)"/.test(pkgs),
    'No cron / queue / process-manager library in any package.json');
  assert(!exists('backend/src/worker.ts') && !exists('backend/src/workers'), 'No separate worker entry point');
  assert(/scheduledSyncService\.initialize\(oracleService,\s*23\)/.test(index) && index.indexOf('scheduledSyncService.initialize') > index.indexOf('app.listen('),
    'Scheduler is started inside the web process, in the app.listen callback');
  assert(read('index.js').includes("import './backend/dist/index.js'"), 'Root index.js just boots the backend (one process)');
  assert(railway.deploy && railway.deploy.numReplicas === undefined, 'railway.json sets no replica count (single instance by default)');
  assert(railway.deploy && railway.deploy.restartPolicyType === 'ON_FAILURE', 'railway.json restart policy ON_FAILURE');
  assert(/CMD \["npm", "run", "start:migrate"\]/.test(dockerfile) && !/ENV TZ/.test(dockerfile), 'Dockerfile runs start:migrate and sets no TZ (container clock is UTC)');

  console.log('\n--- 2. Schedules, cadence and timers ---');
  assert(/setTimeout\(/.test(scheduled) && !/setInterval\(/.test(scheduled), 'Off-peak scheduler is a self-rescheduling setTimeout');
  assert(scheduled.includes('SYNC_OFFPEAK_HOUR') && /setHours\(targetHour, 0, 0, 0\)/.test(scheduled), 'Hour comes from SYNC_OFFPEAK_HOUR (default 23), in server local time');
  assert(/runFullSync\(oracleService, 'SCHEDULED_OFFPEAK_CRON'\)/.test(scheduled), "Scheduler calls oracleSyncService.runFullSync(..., 'SCHEDULED_OFFPEAK_CRON')");
  assert(/finally\s*{[\s\S]*scheduleNextRun/.test(scheduled), 'Next run is scheduled after each run (no catch-up for missed runs)');
  assert(/\.unref\(\)/.test(scheduled), 'Timer is unref()d');

  const allSrc = [index, sync, api, scheduled].join('\n');
  assert(audit.includes('startDailyScheduler(') && !/\.startDailyScheduler\(/.test(allSrc), 'auditRawDbService.startDailyScheduler exists but is never started (dormant)');
  assert(control.includes('startAutoSyncScheduler(') && !/\.startAutoSyncScheduler\(/.test(allSrc), 'controlRawDbService.startAutoSyncScheduler exists but is never started (dormant)');
  assert(/setInterval\(\(\) => {\s*this\.cleanupExpiredSessions/.test(auth), 'authService runs a 60s session-cleanup interval (not an Oracle sync)');
  assert(!/sync_cadence|syncCadence|auto_sync_enabled/.test(scheduled + sync), 'product_sync_policy cadence is stored but not read by any scheduler');

  console.log('\n--- 3. Scheduled task -> service method mapping ---');
  const steps = [
    'controlRawDbService.runAutoSyncCycle(',
    'roleHierarchyService.syncFromBip(',
    'auditRawDbService.runDailyIncrementalSync(',
    'userRoleRawDbService.saveRawRolesBatch(',
    'userRoleRawDbService.saveRawUsersBatch(',
    'userAccessReportService.getUserAccessReport({ syncFromOracle: true })',
  ];
  const positions = steps.map(s => sync.indexOf(s));
  assert(positions.every(p => p > 0), 'runFullSync calls all domain methods');
  assert(positions.every((p, i) => i === 0 || p > positions[i - 1]), 'runFullSync runs domains sequentially in documented order');
  for (const s of steps) assert(doc.includes(s.replace(/\(.*$/, '')), `Doc maps ${s.replace(/\(.*$/, '')}`);

  console.log('\n--- 4. Pagination, watermarks and retries ---');
  assert(/getAuditHistory\(payload, \{ pageNumber: 1, pageSize: 500 \}\)/.test(audit), 'Audit daily sync fetches only page 1 (500 rows) per target');
  assert(/getLastSyncTime\('__GLOBAL__'\)/.test(audit) && /24 \* 60 \* 60 \* 1000/.test(audit), 'Audit watermark from oracle_audit_sync_state, defaulting to 24h ago');
  assert(/await this\.updateSyncState\('__GLOBAL__', totalNew, 'SUCCESS'\)/.test(audit), 'Audit __GLOBAL__ watermark always advanced as SUCCESS, even if targets failed');
  assert(/checkMicroProbe\(ctrl\.id, client\)/.test(control) && /setTimeout\(r, 1500\)/.test(control), 'Controls: full catalog walk, micro-probe watermark per control, 1.5s pacing');
  assert(/pageSize > 100[\s\S]{0,80}pageSize = 100[\s\S]{0,120}pageSize = 25/.test(control), 'Controls: incident paging downshifts 500 -> 100 -> 25 on error (only retry-like behaviour)');
  assert(/count: 500, startIndex: roleStart/.test(sync) && /count: 500, startIndex: userStart/.test(sync), 'Users/roles: SCIM pagination at 500');
  assert(/'runReport'/.test(roleHier) && /timeout: 300000/.test(roleHier), 'Role hierarchy: single BIP runReport, 300s timeout, no pagination');
  assert(/startIndex \+= resources\.length/.test(userAccess) && /offset \+= items\.length/.test(userAccess), 'User access: SCIM + HCM worker pagination');
  const serviceSrc = [sync, audit, control, scheduled].join('\n');
  assert(!/\bbackoff\b|maxRetries|retryCount/i.test(serviceSrc), 'No retry/backoff in scheduler or sync services');

  console.log('\n--- 5. Concurrency and scaling ---');
  assert(/private isSyncing = false/.test(sync) && !/pg_advisory|pg_try_advisory|FOR UPDATE SKIP LOCKED/.test(sync + scheduled),
    'Full-sync mutex is an in-memory flag (per process, no distributed lock)');
  assert(/private isSchedulerRunning = false/.test(control), 'Control cycle has its own in-memory re-entrancy flag');
  assert(/res\.status\(409\)\.json\(result\)/.test(routeBlock(api, '/admin/sync/full')), 'POST /admin/sync/full returns 409 when a sync is running');
  for (const p of ['/reports/role-hierarchy/sync', '/audit/sync']) {
    assert(routeBlock(api, p).includes('isCurrentlySyncing()'), `${p} checks the full-sync mutex (409)`);
  }
  for (const p of ['/audit/sync/product', '/sync/policies/:productCode/run', '/risk/controls/:id/sync', '/roles/sync', '/catalog/role-privileges/sync', '/privilege-roles/sync']) {
    assert(routeBlock(api, p) && !routeBlock(api, p).includes('isCurrentlySyncing()'), `${p} does NOT check the full-sync mutex`);
  }
  assert(/public getStatus\(\): SyncStatus/.test(sync) && !/INSERT INTO[^`]*sync_run/i.test(sync), 'Full-sync status lives only in memory (lost on restart)');

  console.log('\n--- 6. Documentation covers every required topic ---');
  for (const heading of ['Entry points', 'Schedules', 'Service mapping', 'Pagination', 'Watermarks', 'Retries', 'Concurrency', 'Single-instance', 'Manual triggers', 'Gaps']) {
    assert(new RegExp(`#+ .*${heading}`, 'i').test(doc), `Doc has a "${heading}" section`);
  }
  for (const p of ['/admin/sync/full', '/audit/sync/product', '/sync/policies/:productCode/run', '/risk/controls/:id/sync']) {
    assert(doc.includes(p), `Doc lists manual trigger ${p}`);
  }
  assert(/VYR-04[0-6]/.test(doc), 'Gaps are mapped to follow-up stories');
  assert(/no new cron service is required|not need a new cron/i.test(doc), 'Doc states the conclusion on whether a new cron service is required');

  console.log(`\n=== Results: ${passed} passed, ${failed} failed ===\n`);
  process.exit(failed > 0 ? 1 : 0);
}

run();
