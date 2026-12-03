# VEYRA-103 — Baseline Oracle Sync & PostgreSQL Read Contention Report

**Story:** VEYRA-103 · **Epic:** VEYRA-EPIC-01 (Stabilisation & Baseline)  
**Branch:** `veyra-application-dev` (AI-Enabled Ask VEYRA)  
**Inspected Commit:** `4d08575` (rebased cleanly onto `27409cb`)  
**Repeatable Benchmark Harness:** `npm --prefix backend run test:sync-baseline` (`backend/test/sync_read_baseline.test.ts`)

---

## 1. Environment, Configuration Mode & Dataset Volume Inventory

| Item | Verified State / Value | Source Reference |
|---|---|---|
| Branch / Base Commit | `veyra-application-dev` / `4d08575` (runtime base `27409cb`) | `git rev-parse` |
| PostgreSQL Pool Config (`db.ts:39-45`) | `max: 4` (remote DB) / `max: 10` (localhost), `idleTimeoutMillis: 30000`, `connectionTimeoutMillis: 10000`, `retries = 2` (1s/2s backoff) | `backend/src/db.ts:39-71` |
| Local PostgreSQL (`127.0.0.1:5433`) | **OFFLINE** (`ECONNREFUSED`) during baseline harness run; measured harness uses `InstrumentedDbPool(max=4)` reflecting remote pool sizing; live PG collector supported via `LIVE_DB_BENCHMARK=true` | `test/sync_read_baseline.test.ts` |
| On-Disk Role/Privilege Catalog | `2,703` roles, `4,140` privileges, `6,208` mappings | Runtime boot output |
| On-Disk Authoritative Role Cache | `3,793` roles (`Duty: 3100, Job: 571, Abstract: 88, Data: 34`), `oracle_roles_cache.json` | Runtime boot output |
| On-Disk User Metrics Cache | `3,335` total users (`967` multi-role, `2,238` unassigned) | Runtime boot output |
| Express Rate Limits (`VYR-048`) | `apiRateLimiter`: `100 req/min` per IP; `sensitiveAdminRateLimiter`: `20 req/min` on `/admin/sync/full`, `/roles`, `/domain/:domain` | `backend/src/security/rateLimitService.ts` |
| PII Middleware (`ac921d7`) | Fail-closed `piiEnforcementMiddleware` returns HTTP `503 PII_POLICY_UNAVAILABLE` on `/api/*` if `piiPolicyService.isReady()` is false | `backend/src/pii/piiEnforcementMiddleware.ts:39-43` |

---

## 2. Actual Sync Call Graph (Source-Verified on Current `veyra-application-dev`)

Inspection of `backend/src/routes/api.ts` and `backend/src/services/ingestionPipelineService.ts` reveals two **important divergences** from older planning documentation:

### A. Full & Per-Domain DB Synchronization (`ingestionPipelineService.ts`)
- **HTTP Entry Points** (`backend/src/routes/api.ts:3640-3726`):
  - `POST /api/admin/sync/full` (`requireAdmin`, `sensitiveAdminRateLimiter`) → calls `startBackgroundOracleSync()`, returning **`HTTP 202 Accepted` immediately** while executing asynchronously in-process. Concurrent triggers return **`HTTP 409 SYNC_IN_PROGRESS`**.
  - `POST /api/admin/sync/roles` → runs `domains: ['roles']`.
  - `POST /api/admin/sync/domain/:domain` → runs single domain (`roles`, `users`, `roleHierarchy`, `controls`, `userAccess`, `audit`, `usersRoles`).
  - `scheduledSyncService.ts` → runs full pipeline at configured off-peak hour (default `23`).
- **Actual Full-Sync Domain Order (`ALL_SYNC_DOMAINS`, `ingestionPipelineService.ts:55-60`)**:
  1. `userAccess`: `userAccessReportService.getUserAccessReport({ syncFromOracle: true })`
  2. `controls`: `controlRawDbService.runAutoSyncCycle(oracleService)`
  3. `roleHierarchy`: `rolePrivilegeSummaryService.syncFromBip()` (paginated CSV staging swap; note `roleHierarchyService` detail reads)
  4. `usersRoles`: `syncRolesOnly` (`oracleService.syncAuthoritativeRoles()` or SCIM `client.getRoles` pages of 500) → `syncUsersOnly` (`client.getUsers` pages of 500)
  - *Note*: **`audit` is no longer part of `ALL_SYNC_DOMAINS`**; it runs only when triggered individually via `POST /api/admin/sync/domain/audit`.
- **Concurrency Guards**:
  - Process-local mutex (`oracleSyncService.acquireLock`) + PostgreSQL atomic lock (`distributedLockService.acquireLock`, `veyra_distributed_locks`).

### B. Audit Trail Endpoints (`POST /api/audit/sync` & `POST /api/audit/sync/product`)
- Contrary to older docs, **neither endpoint writes to PostgreSQL today** (`api.ts:2838-2916`, comments explicitly note *"Live REST API query (no bulk database sync)"*, returning `savedCount: 0` with `pageNumber: 1, pageSize: 500`).
- Only `POST /api/admin/sync/domain/audit` (via `auditRawDbService.runDailyIncrementalSync`) persists records into `oracle_raw_audit_records`.

---

## 3. In-Place Live Table Mutation vs Staging Swap Audit

| Table / Entity | Refresh Mechanism on `veyra-application-dev` | Atomic? | Concurrent Reader Impact Hypothesis |
|---|---|---:|---|
| `oracle_role_privilege_summary` (`rolePrivilegeSummaryService.ts:337-441`) | Writes paged CSV batches to `oracle_role_privilege_summary_staging`, then swaps | **Yes (Staging)** | Readers read previous active summary undisturbed until swap |
| `oracle_raw_user_access` (`userAccessReportService.ts:156`) | `DELETE FROM oracle_raw_user_access WHERE environment_host = $1` inside transaction before insert | Single-Tx in-place | Holds transaction lock; table rows replaced in-place |
| `oracle_incident_rows` (`controlRawDbService.ts:581,641`) | `DELETE FROM oracle_incident_rows WHERE environment_host = $1 AND control_id = $2`, then chunked `INSERT ... ON CONFLICT DO NOTHING` | **No (In-Place Split)** | **Measured in harness**: concurrent readers executing between `DELETE` and `INSERT` observe `0` incident rows (`emptyReadAnomaliesDuringDelete`) |
| `oracle_raw_certifier_worksheets` (`accessCertRawDbService.ts:234`) | `DELETE FROM oracle_raw_certifier_worksheets WHERE environment_host = $1 AND certification_id = $2` in place | In-place per cert | Mid-refresh readers can observe partial/empty worksheet state |
| `oracle_raw_users` / `oracle_raw_roles` (`userRoleRawDbService.ts:108,293,376`) | Chunked `ON CONFLICT DO UPDATE` in place + `deleteHierarchyDutyRoles()` | In-place | Reads and batch writes contend for `pool` connections (`max=4` remote) |
| `oracle_raw_audit_records` (`auditRawDbService.ts:233`) | `INSERT ... ON CONFLICT DO NOTHING` append | Append in-place | Pool contention only; no destructive delete |

---

## 4. Measured Contention & Latency Benchmark (`npm --prefix backend run test:sync-baseline`)

Measured using `InstrumentedDbPool(max = 4)` matching production remote pool limit in `backend/src/db.ts:41` across Express endpoints `GET /api/overview/stats`, `GET /api/dashboard/risk-trend`, and `POST /api/chat` (`LIST_USERS` / `MULTIPLE_ROLES`):

| Scenario | Dash (`GET /api/overview/stats`) p50 / p95 | Chat (`POST /api/chat`) p50 / p95 | Pool Waits / Peak Queue | Notes / Sync Telemetry |
|---|---:|---:|---:|---|
| **No-Sync Baseline (Run 1)** | `20.95 ms` / `59.23 ms` | `20.58 ms` / `49.64 ms` | `34` waits | `24` rounds @ concurrency `6`; `0` errors |
| **No-Sync Baseline (Run 2 — Repeat)** | `19.80 ms` / `32.70 ms` | `18.81 ms` / `46.53 ms` | `32` waits | Confirms repeatability; `0` errors |
| **During Full Sync (`POST /admin/sync/full`)** | `33.26 ms` / `36.29 ms` | `22.47 ms` / `37.50 ms` | `48` waits (`peakWait=3`, `totalWait=573.99ms`) | Full sync `355.06 ms` (`8` Oracle reqs/pages, `4` DB write ops); **3 concurrent reads hit mid-DELETE empty-read window**; concurrent duplicate sync rejected with **HTTP `409`** |
| **During Live Product Sync (`POST /audit/sync/product`)** | `17.48 ms` / `37.71 ms` | — | Low | Live REST sync duration `263.41 ms`, `savedCount: 0` (no DB write contention) |

> **Additional Rate-Limit Observation:** With default `apiRateLimiter` (`100 req/min/IP`), sustained concurrency bursts from a single client IP hit `HTTP 429` after 100 requests unless `API_RATE_LIMIT_MAX` is tuned or distributed clients are used in `VEYRA-702`.

---

## 5. Reproduced Finding: Frontend GET Cache (`120s`) vs Settings Polling (`3s`)

Reproduced directly from `frontend/src/services/api.ts:138-145, 246-251` and `frontend/src/pages/Settings.tsx:101-165`:

1. **`GET /admin/sync/status` (Polled every `3000ms` by `Settings.tsx:145-160`)**:
   - **Status**: **Already mitigated** by `!endpoint.startsWith('/admin/sync/')` at `api.ts:139`.
   - **Measured**: `0` stale polls across sync lifecycle.
2. **`GET /catalog/role-privileges` (Polled every `3000ms` by `Settings.tsx:104-117`)**:
   - **Status**: **REPRODUCED STALE POLLING**. `/catalog/role-privileges` is **NOT** exempted at `api.ts:139`. Calling `fetchCatalogStatus()` immediately after `POST /catalog/role-privileges/sync` caches `status: 'SYNCING'` with a **120,000 ms (120s) TTL**.
   - **Measured**: **`37 / 39` subsequent 3s polls** served the stale cached `'SYNCING'` payload even after backend completion at `t = 9s`.
3. **Post-`202` Dashboard / Report Cache Window**:
   - Because `POST /api/admin/sync/full` returns `HTTP 202` immediately (`t = 0s`), `clientCache.clear()` executes when sync *starts*, not when background sync finishes. Any `GET /overview/stats` fetched while sync runs stays cached in `clientCache` for **120 seconds** (`postCompletionDashboardStaleWindowSec = 120s`).

---

## 6. Measured Facts vs Hypotheses & Next Phase Readiness

- **Measured Facts (Observed in Code & Benchmark):**
  - `POST /api/audit/sync` and `/audit/sync/product` are live Oracle REST queries (`savedCount: 0`); DB ingestion runs via `ingestionPipeline.run()` (`ALL_SYNC_DOMAINS`: `userAccess`, `controls`, `roleHierarchy`, `usersRoles`).
  - `oracle_incident_rows`, `oracle_raw_user_access`, and `oracle_raw_certifier_worksheets` perform in-place `DELETE` + re-insert; `oracle_incident_rows` can expose empty-read windows when reads interleave between delete and insert.
  - `GET /catalog/role-privileges` hits the 120s GET cache during 3s polling (`37/39` stale polls), and dashboard GETs cached during `202` async sync stay stale up to 120s after completion.
- **Unverified Live Non-Prod Items Requiring DBA / Staging PG Run:**
  - Actual production-scale Oracle Fusion payload wall-clock times, network pagination counts, PostgreSQL CPU/I/O, and real `pg_locks` / `pg_stat_activity` waits under non-production staging load (run `LIVE_DB_BENCHMARK=true npm --prefix backend run test:sync-baseline` against a live PostgreSQL instance).
- **Feeds Directly Into:** `VEYRA-301`/`302` (bounded worker concurrency vs `db.ts max=4/10` pool), `VEYRA-401`–`404` (snapshot publication eliminating in-place `DELETE` anomalies + clearing/versioning post-sync cache), and `VEYRA-702` (concurrent read load test).

| Review Role | Scope Reviewed | Status | Reviewer / Date |
|---|---|---|---|
| Backend Engineering | Call graph trace, cache reproduction, harness run (`4d08575`) | Verified | Srikar / Dec 2026 |
| DBA Reviewer | Live non-prod `pg_stat_activity` / `pg_locks` capture (`LIVE_DB_BENCHMARK=true`) | Pending Live Staging Run | TBD |
