# Scheduled Oracle Sync: Current Design and Gaps (VYR-039)

Epic 5: Scheduled Oracle Fusion synchronization and secure ingestion. Applies to both branches.

This is an inspection of what exists today, made before any Epic 5 change. Every statement below is checked against the code by `backend/scripts/test_story_039_scheduler_inventory.cjs` (`npm run test:vyr39`). If you change scheduler behaviour, update this document and that test together.

**Conclusion:** scheduled sync already exists. One in-process timer runs a full Oracle sync once a day. No new cron service is required to *trigger* work. The gaps are around it: there is no distributed lock, no durable run history, no retries, the audit sync has no paging, the audit watermark can skip data, and product cadence settings are never read. Those map to VYR-040 to VYR-046.

## Entry points and deployment

| Item | Finding |
|---|---|
| Scheduler / queue libraries | None. No `node-cron`, `cron`, Bull/BullMQ, Agenda, pg-boss or `pm2` in any `package.json`. |
| Worker process | None. There is no separate worker entry point; scheduling runs inside the web server process. |
| Process start | Dockerfile `CMD npm run start:migrate` → DB setup → `node index.js` → `backend/dist/index.js`. Railpack starts `node index.js`, and `railway.json` starts `npm start`. |
| Where the scheduler starts | `backend/src/index.ts`, inside the `app.listen` callback: `scheduledSyncService.initialize(oracleService, 23)`. |
| Process manager | Railway only (`restartPolicyType: ON_FAILURE`, max 10 retries). No in-container supervisor. |
| Replicas | `railway.json` sets no `numReplicas`, so the default is one instance. Nothing in the code assumes more than one. |
| Time zone | No `TZ` is set in the Dockerfile or config. The off-peak hour uses the container clock, normally **UTC**, so the default "11 PM" is 23:00 UTC. |

## Schedules and timers

| Timer | Where | Cadence | Active? | What it runs |
|---|---|---|---|---|
| Off-peak full sync | `scheduledSyncService.ts` | Daily at `SYNC_OFFPEAK_HOUR` (default 23). Self-rescheduling `setTimeout`, `unref()`d. | **Yes** | `oracleSyncService.runFullSync(oracleService, 'SCHEDULED_OFFPEAK_CRON')` |
| Audit daily scheduler | `auditRawDbService.startDailyScheduler` | `setInterval` every 24 h | **No.** Defined but never called. | `runDailyIncrementalSync` |
| Controls auto-sync scheduler | `controlRawDbService.startAutoSyncScheduler` | First run 5 min after start, then `setInterval` every 6 h | **No.** Defined but never called. | `runAutoSyncCycle` |
| Session cleanup | `authService.ts` constructor | `setInterval` 60 s | Yes | `cleanupExpiredSessions` (auth, not Oracle) |
| Product sync policies | `product_sync_policy` table (`sync_cadence` HOURLY/DAILY/WEEKLY/MANUAL_ONLY, `sync_interval_hours`, `auto_sync_enabled`) | n/a | **Stored only.** Editable via `PUT /sync/policies/:productCode`, but no scheduler reads it. | — |

Behaviour of the off-peak timer:
- The next run is scheduled in `finally`, after the current run ends.
- If the process is down or restarting at the scheduled hour, that day's run is skipped. There is no catch-up.
- Every deploy or restart resets the timer.
- The `runFullSync` result is only logged and is not persisted.

## Service mapping (scheduled full sync)

`oracleSyncService.runFullSync` runs these steps **sequentially**. Each step's error is caught and recorded in `details`, and the next step still runs.

| # | Domain | Method | Tables written |
|---|---|---|---|
| 1 | Controls and incidents | `controlRawDbService.runAutoSyncCycle` (→ `saveRawControl`, `syncControlIncidents`, `checkMicroProbe`) | `oracle_raw_controls`, `oracle_control_incidents`, `oracle_control_sync_watermark`, `product_sync_policy` (run record) |
| 2 | Role hierarchy and privileges | `roleHierarchyService.syncFromBip` | `oracle_raw_role_hierarchy` |
| 3 | Audit trail | `auditRawDbService.runDailyIncrementalSync` (→ `saveRawAuditRecords`, `updateSyncState`) | `oracle_raw_audit_records`, `oracle_audit_sync_state` |
| 4 | Users and roles | SCIM `client.getRoles` / `client.getUsers` → `userRoleRawDbService.saveRawRolesBatch` / `userRoleRawDbService.saveRawUsersBatch` | `oracle_raw_roles`, `oracle_raw_users` |
| 5 | User access report | `userAccessReportService.getUserAccessReport({ syncFromOracle: true })` | `oracle_raw_user_access`, `oracle_user_access_summary` |

`runFullSync` returns `success: true` whenever the outer `try` completes, even if individual steps failed.

## Pagination

| Domain | Paging |
|---|---|
| Controls / incidents | Full Oracle catalog walk. Incidents are paged per control (offset, `hasMore`). The page size drops 500 → 100 → 25 on a batch error. 1.5 s pause between controls. |
| Role hierarchy | One BIP `runReport` call, 300 s timeout. No paging. |
| Audit trail (daily) | **Only page 1, 500 records per product/business-object target** (`getAuditHistory(payload, { pageNumber: 1, pageSize: 500 })`). Anything beyond 500 in the window is not fetched. |
| Users and roles | SCIM `startIndex` / `count: 500` until `totalResults`. |
| User access | SCIM paging plus HCM workers (`offset`) paging. |

## Watermarks (incremental sync)

| Domain | Watermark | Notes |
|---|---|---|
| Audit | `oracle_audit_sync_state.last_synced_at` per tenant, per product and `__GLOBAL__` (`getLastSyncTime`). With no row, the window defaults to the last 24 h. | The window is date-granular (`YYYY-MM-DD`), so overlap is deduplicated by the `record_unique_hash` unique key. **`__GLOBAL__` is always advanced as `SUCCESS`, even when targets failed.** |
| Controls | `oracle_control_sync_watermark` plus `oracle_control_incidents.last_oracle_update_date`. `checkMicroProbe` compares Oracle against the stored count and date. | A new control is synced in full; an existing one only when the probe sees changes. |
| Users / roles / role hierarchy / user access | None | Full reload each run (upsert). |

## Retries and failure handling

- There is no retry or backoff in the scheduler or any sync service. A failed step waits for the next day's run.
- The only retry-like behaviour is the incident page-size downshift in controls.
- The Oracle REST client uses a 30 s timeout (BIP 300 s). A timeout fails that call; per-target and per-control errors are logged and skipped.
- Failures are visible only in logs and the in-memory status. Product run status is recorded for `RISK_CONTROLS` only.

## Concurrency and locking

- **`oracleSyncService.acquireLock`** is an in-memory boolean (`isSyncing`). It protects `runFullSync` within one process only, and is lost on restart. There is no PostgreSQL advisory lock or lock table.
- **`controlRawDbService.isSchedulerRunning`** is a second in-memory flag that prevents re-entry of `runAutoSyncCycle`.
- **`GET /admin/sync/status`** returns the in-memory status, which is empty after a restart.

## Single-instance vs horizontally scaled

The design is **single-instance**. With more than one replica:
- every replica would run the nightly full sync at the same time;
- the in-memory mutex would not stop them;
- a manual sync on one replica would not be visible to the others' 409 checks.

## Manual triggers

| Route | Guard | Calls | Checks full-sync mutex (409)? |
|---|---|---|---|
| `POST /admin/sync/full` | `requireAdmin` | `oracleSyncService.runFullSync` | Yes |
| `POST /reports/role-hierarchy/sync` | `REPORTS` | `roleHierarchyService.syncFromBip` | Yes |
| `POST /audit/sync` | `AUDIT_TRAIL` | `auditRawDbService.runDailyIncrementalSync` / `syncProduct` | Yes |
| `POST /audit/sync/product` | `AUDIT_TRAIL` | `auditRawDbService.syncProduct` | **No** |
| `POST /sync/policies/:productCode/run` | `SITE_ADMIN` / `SECURITY_ADMIN` / `RISK_MANAGEMENT` | `controlRawDbService.syncControlIncidents` | **No** |
| `POST /risk/controls/:id/sync` | `RISK_MANAGEMENT` | single-control incident sync | **No** |
| `POST /roles/sync` | `requireAdmin` | `oracleService.syncAuthoritativeRoles` | **No** |
| `POST /catalog/role-privileges/sync` | `ORACLE_INTEGRATION` | `rolePrivilegeCatalogService.syncCatalogInBackground` | **No** |
| `POST /privilege-roles/sync` | `requireAdmin` | `privilegeRoleCatalogService.syncFromOtbi` | **No** |

The scheduled job uses the Oracle client built from the deployment's configured integration credentials: `ORACLE_USERNAME` / `ORACLE_PASSWORD`, or site-admin persisted config with the password encrypted at rest. It does not use a logged-in user's token.

## Gaps and follow-up stories

| # | Gap | Follow-up |
|---|---|---|
| G1 | Sync logic is spread across `runFullSync`, two dormant schedulers and nine manual routes that call services directly | VYR-040 shared ingestion pipeline |
| G2 | Scheduled runs inherit encryption only through the shared writers. The scheduled path has no explicit encryption guard or test. | VYR-041 |
| G3 | Scheduled work runs under the general integration credentials, and credentials can come from a config file | VYR-042 service identity and secret retrieval |
| G4 | The mutex is in-memory and per process. Six manual routes bypass it. Multiple replicas would double-run. | VYR-043 distributed locking |
| G5 | No retries or backoff. Audit fetches only the first 500 records per target. The audit `__GLOBAL__` watermark advances on failure, which can skip data. | VYR-044 retries, idempotency, pagination, partial failure |
| G6 | Run status is in memory only. No run history, alerts or audit events for scheduled runs. Missed runs are silent. | VYR-045 status, monitoring and audit events |
| G7 | `product_sync_policy` cadence and `auto_sync_enabled` are stored but never drive scheduling | VYR-040 / VYR-045 |
| G8 | The off-peak hour is in container time (UTC) and nothing catches up after a missed window | VYR-045 |
| G9 | No automated test of scheduled vs manual sync across domains | VYR-046 |
