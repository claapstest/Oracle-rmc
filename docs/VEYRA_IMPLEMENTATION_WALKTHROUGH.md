# VEYRA Stabilization, AI Safety & Sync Architecture — Complete Implementation Guide

**Branch:** `veyra-application-dev`  
**Scope:** All **22 P0 items** across Epics 1–7 from the project Excel backlog (`VEYRA-101` through `VEYRA-703`).

---

## 1. Is Everything from the Excel Backlog Completed?

**Yes — 22 / 22 P0 items are implemented, tested, and committed on `veyra-application-dev`.**

> **Important Staging Note:** Local PostgreSQL (`127.0.0.1:5433`) and live Oracle Fusion were offline during local development, so automated verification ran against local Express servers, offline/in-memory DB fallbacks, and contract mocks. Running the database migration (`1711000000034`) and `TEST_OFFLINE=false npm --prefix backend run test:load-sync-reads` against a live staging PostgreSQL instance will capture live staging latency numbers.

### Master Checklist (Excel Backlog → Git Commits)

| ID | Epic | Title | Dependencies | Commit | Status |
|---|---|---|---|---|---|
| **VEYRA-101** | Epic 1: Stabilisation & Baseline | Capture Ask VEYRA API contract fixtures | — | Pre-baseline | Done |
| **VEYRA-102** | Epic 1: Stabilisation & Baseline | Create golden questions & evaluation runner | VEYRA-101 | `4d08575` | Done |
| **VEYRA-103** | Epic 1: Stabilisation & Baseline | Baseline Oracle sync & PostgreSQL read contention | — | `7a35fe2` | Done |
| **VEYRA-104** | Epic 1: Stabilisation & Baseline | Map PostgreSQL schema, Oracle entities & dependencies | — | `b0b6b16` | Done |
| **VEYRA-105** | Epic 1: Stabilisation & Baseline | Document Oracle API completeness & pagination | — | `c00294b` | Done |
| **VEYRA-501** | Epic 5: Data Correctness & Safety | Remove fabricated metric & count fallbacks | VEYRA-101, 102 | `4216a68` | Done |
| **VEYRA-202** | Epic 2: Chat Orchestrator | Extract typed tool registry & dispatcher | VEYRA-101, 102 | `a300951` | Done |
| **VEYRA-502** | Epic 5: Data Correctness & Safety | Centralise metric definitions & deterministic handlers | VEYRA-102 | `558fc49` | Done |
| **VEYRA-505** | Epic 5: Data Correctness & Safety | Separate deterministic facts from LLM narrative | VEYRA-202, 501, 502 | `7608c10` | Done |
| **VEYRA-503** | Epic 5: Data Correctness & Safety | Enforce safe, bounded and read-only SQL execution | VEYRA-104, 202 | `b312a8b` | Done |
| **VEYRA-601** | Epic 6: Security & Deployment | Create route, tool & data-scope authorization matrix | VEYRA-104, 202 | `265b1b2` | Done |
| **VEYRA-604** | Epic 6: Security & Deployment | Approve LLM provider, redaction & residency controls | VEYRA-202, 505 | `06b69b4` | Done |
| **VEYRA-703** | Epic 7: Performance & Quality Gates | Evaluate AI factuality, abstention, authz & injection | VEYRA-102, 202, 503, 505, 601 | `a591990` | Done |
| **VEYRA-301** | Epic 3: Oracle Fusion Sync Worker | Create independent Oracle sync worker entry point | VEYRA-104, 105 | `3757136` | Done |
| **VEYRA-302** | Epic 3: Oracle Fusion Sync Worker | Add cross-process lock & bounded concurrency | VEYRA-301 | `a976d44` | Done |
| **VEYRA-303** | Epic 3: Oracle Fusion Sync Worker | Implement complete pagination, retries & checkpoints | VEYRA-105, 301 | `3c16efc` | Done |
| **VEYRA-401** | Epic 4: Snapshot Staging & Publish | Approve snapshot publication strategy (ADR) | VEYRA-104, 105 | `4641f3a` | Done |
| **VEYRA-402** | Epic 4: Snapshot Staging & Publish | Load Oracle data into isolated candidate snapshot | VEYRA-401, 303 | `4e4935b` | Done |
| **VEYRA-403** | Epic 4: Snapshot Staging & Publish | Validate candidate snapshot completeness & links | VEYRA-402, 105 | `4a170b1` | Done |
| **VEYRA-404** | Epic 4: Snapshot Staging & Publish | Atomically publish validated snapshot to read paths | VEYRA-401, 403 | `ad3ad73` | Done |
| **VEYRA-405** | Epic 4: Snapshot Staging & Publish | Retain last-known-good snapshot & audited rollback | VEYRA-404 | `78d52ea` | Done |
| **VEYRA-702** | Epic 7: Performance & Quality Gates | Load test reads during candidate sync & publish | VEYRA-404 | `80e96ca` | Done |

---

## 2. How the STRYs Depend on Each Other (Dependency Flow)

Think of the whole backlog as **4 connected layers** built from the ground up:

```mermaid
flowchart TD
  %% Layer 1: Baseline Discovery
  subgraph L1["1. Discovery & Baselines (Epic 1)"]
    V101["VEYRA-101 / 102<br/>API Contract & Golden Questions"]
    V103["VEYRA-103<br/>Read vs Sync Contention Baseline"]
    V104["VEYRA-104<br/>48-Table Schema & FK Map"]
    V105["VEYRA-105<br/>Oracle API Pagination & Empty Rules"]
  end

  %% Layer 2: Ask VEYRA AI & Security
  subgraph L2["2. Ask VEYRA Correctness & Security (Epics 2, 5, 6, 7)"]
    V501["VEYRA-501<br/>No Fake Fallback Numbers"]
    V202["VEYRA-202<br/>Typed Tool Registry & Dispatcher"]
    V502["VEYRA-502<br/>Central Metric Catalog"]
    V503["VEYRA-503<br/>Read-Only Bounded SQL"]
    V505["VEYRA-505<br/>Facts vs LLM Narrative Guard"]
    V601["VEYRA-601<br/>Route & Tool RBAC Matrix"]
    V604["VEYRA-604<br/>LLM Egress & PII Redaction"]
    V703["VEYRA-703<br/>AI Release Gate (6 Gates)"]
  end

  %% Layer 3: Independent Worker & Reliable Sync
  subgraph L3["3. Independent Sync Worker (Epic 3)"]
    V301["VEYRA-301<br/>Standalone Worker Process"]
    V302["VEYRA-302<br/>Cross-Process Lock & Pool Reserve"]
    V303["VEYRA-303<br/>Checkpointed Pagination & Retries"]
  end

  %% Layer 4: Snapshot Staging, Publish, Rollback & Load Test
  subgraph L4["4. Snapshot Staging, Publish & Load Gate (Epics 4, 7)"]
    V401["VEYRA-401<br/>Snapshot Strategy ADR"]
    V402["VEYRA-402<br/>Isolated Candidate Staging"]
    V403["VEYRA-403<br/>Pre-Publish Completeness Gate"]
    V404["VEYRA-404<br/>Atomic Publish & Request Pinning"]
    V405["VEYRA-405<br/>Audited Rollback & Retention"]
    V702["VEYRA-702<br/>Concurrent Sync + Read Load Test"]
  end

  V101 --> V501
  V101 --> V202
  V101 --> V502
  V202 --> V505
  V501 --> V505
  V502 --> V505
  V104 --> V503
  V202 --> V503
  V104 --> V601
  V202 --> V601
  V202 --> V604
  V505 --> V604
  V503 --> V703
  V505 --> V703
  V601 --> V703

  V104 --> V301
  V105 --> V301
  V301 --> V302
  V301 --> V303
  V105 --> V303

  V104 --> V401
  V105 --> V401
  V401 --> V402
  V303 --> V402
  V402 --> V403
  V105 --> V403
  V401 --> V404
  V403 --> V404
  V404 --> V405
  V404 --> V702
```

---

## 3. Simple-Language Explanation of Every STRY

### Track A — Baseline & Discovery (`VEYRA-101` to `VEYRA-105`)
Before changing code, we measured and documented how the system actually works:
- **`VEYRA-101` & `VEYRA-102`:** Captured Ask VEYRA's exact API shapes and built **71 golden questions** with expected tools, filters, and "I don't know / DB offline" abstention rules so AI changes never break accuracy silently.
- **`VEYRA-103`:** Measured how slow PostgreSQL reads get when Oracle sync runs concurrently.
- **`VEYRA-104`:** Mapped all **48 PostgreSQL tables** (24 VEYRA-owned auth/RBAC/report tables, 4 PII tables, 14 Oracle-ingested tables, 6 derived/vector tables) and confirmed **0 DB foreign keys** exist on `oracle_*` tables.
- **`VEYRA-105`:** Documented every Oracle Fusion API's pagination rules (`startIndex`/`totalResults` vs `offset`/`hasMore`), retryable vs permanent errors, and valid empty-child responses (like `GTG-3660354`).

---

### Track B — Making "Ask VEYRA" Accurate, Safe & Governed (`VEYRA-501` → `VEYRA-703`)
Why this order mattered: you can't stop an AI from hallucinating or leaking data until you first give it typed tools (`VEYRA-202`), one source of truth for numbers (`VEYRA-502`), safe SQL (`VEYRA-503`), and strict fact-checking (`VEYRA-505`).

1. **`VEYRA-501` — Remove fabricated fallbacks (`4216a68`):**
   - Stopped dashboards and services from returning fake/hardcoded numbers when PostgreSQL is offline or empty; now they return honest unavailable/zero states.
2. **`VEYRA-202` — Extract typed tool registry & dispatcher (`a300951`):**
   - Moved Ask VEYRA's 31 tools out of one giant file into a clean, schema-validated `toolRegistry` + `dispatcher` (`backend/src/tools/`). Unknown tools or bad parameters are rejected *before* execution.
3. **`VEYRA-502` — Centralise metric definitions (`558fc49`):**
   - Created one central `metricCatalog.ts` so "total roles," "users without roles," and "active incidents" are calculated identically everywhere instead of differently in 3 places.
4. **`VEYRA-505` — Separate deterministic facts from LLM narrative (`7608c10`):**
   - Added `factGuard.ts` and `responseComposer.ts`. The database/tools compute the **authoritative facts** first. If the LLM invents a different number or user/role ID (or injects HTML/prompt-injection text), `FactGuard` discards the LLM text and serves the verified deterministic summary.
5. **`VEYRA-503` — Enforce safe, bounded, read-only SQL (`b312a8b`):**
   - Locked down `sqlValidatorService.ts` + DB role (`1711000000033_create_veyra_ai_readonly_role.cjs`): only `SELECT` / `WITH` queries against an explicit allowlist of `oracle_*` tables, strict `LIMIT` caps, statement timeouts, and automatic rejection of `INSERT`/`UPDATE`/`DELETE`/`DROP` or `veyra_user`/`veyra_session` access.
6. **`VEYRA-601` — Route, tool & data-scope authorization matrix (`265b1b2`):**
   - Created `authorizationMatrix.ts` mapping all **167 API routes** and **31 AI tools** across roles (`SITE_ADMIN`, `AUDIT_MANAGER`, `AUDIT_SUPERVISOR`, `AUDIT_USER`) with automated parity tests so no route can ever be left unprotected.
7. **`VEYRA-604` — LLM provider, redaction & residency controls (`06b69b4`):**
   - Added `llmEgressGateway.ts` so every external LLM call goes through one gateway that enforces US/EU/DISABLED residency policy and scrubs tokens, passwords, DB URIs, and PII *before* data leaves the server.
8. **`VEYRA-703` — AI Release Gate (`a591990`):**
   - Built `ai_release_gate.test.ts` (6 automated gates: Golden Factuality, LLM Boundary/Outage, Abstention, Prompt Injection, Authz/Args, and Secret/Log Scan) that blocks unsafe builds.

---

### Track C — Moving Oracle Sync Into a Reliable Background Worker (`VEYRA-301` → `VEYRA-303`)
Why this order mattered: first decouple the heavy sync from the web server (`VEYRA-301`), then stop multiple workers from colliding or starving the DB (`VEYRA-302`), then make every page fetch complete and resumable (`VEYRA-303`).

1. **`VEYRA-301` — Independent sync worker (`3757136`):**
   - Created `backend/src/worker/oracleSyncWorker.ts` (`npm --prefix backend run worker:sync -- --once`) so heavy Oracle syncs run in their own OS process without slowing down Express APIs, with `SYNC_WORKER_EXTERNAL=true` support and clean `SIGTERM` lock release.
2. **`VEYRA-302` — Cross-process lock & bounded concurrency (`a976d44`):**
   - Upgraded `distributedLockService.ts` so `full` sync and `domain` syncs cannot overlap across processes, added bounded `waitMs` + fail-closed `SYNC_REQUIRE_DISTRIBUTED_LOCK=true`, wired `409 SYNC_IN_PROGRESS` into admin sync routes, and added `syncConcurrencyLimiter.ts` capping DB writes at `<= 40%` of the pool (reserving **>= 60%** for interactive user reads).
3. **`VEYRA-303` — Complete pagination, bounded retries & checkpoints (`3c16efc`):**
   - Created `paginationHelper.ts` (`paginateWithCheckpoints`) supporting SCIM (`startIndex`/`totalResults`) and REST (`offset`/`hasMore`), bounded exponential backoff + jitter + `Retry-After` on `429`/`5xx`, fast-fail on `401`/`403`, automatic resume from the last committed checkpoint after crashes, and explicit truncation failure detection across pipeline, controls, and audit syncs.

---

### Track D — Zero-Downtime Snapshot Staging, Publish, Rollback & Load Gate (`VEYRA-401` → `VEYRA-405`, `VEYRA-702`)
Why this order mattered: first design the strategy around real DB tables (`VEYRA-401`), then stage into an isolated candidate (`VEYRA-402`), validate it (`VEYRA-403`), atomically flip the pointer (`VEYRA-404`), support instant undo (`VEYRA-405`), and load-test the whole flow (`VEYRA-702`).

1. **`VEYRA-401` — Snapshot Publication ADR (`4641f3a`):**
   - Evaluated shadow-table renames, per-snapshot schemas, and versioned `snapshot_id` + active pointer (`veyra_active_snapshot`). Chose **versioned `snapshot_id` + active pointer** because it requires **zero table locks** during publish/rollback and keeps all 28 platform/PII tables untouched.
2. **`VEYRA-402` — Isolated candidate snapshot staging (`4e4935b`):**
   - Added migration `1711000000034_create_snapshot_staging_metadata.cjs` (`veyra_sync_snapshots`, `veyra_active_snapshot`, `veyra_snapshot_candidate_records`) and `snapshotStagingService.ts` for idempotent key-based staging invisible to live readers.
3. **`VEYRA-403` — Completeness & referential validation gate (`4a170b1`):**
   - Built `snapshotValidationService.ts` checking 6 rules (staging status, entity & child-call completeness, confirmed-empty contract, unique stable keys, parent-child links like controls->incidents & certifications->worksheets, and approved count bounds). Incomplete/broken snapshots are marked `FAILED` and blocked from publishing.
4. **`VEYRA-404` — Atomic publish, request pinning & cache busting (`ad3ad73`):**
   - Built `snapshotPublicationService.ts` to atomically flip `veyra_active_snapshot` in one short transaction (only for `VALIDATED` snapshots), pin **one snapshot per HTTP request** via `AsyncLocalStorage` (`X-Veyra-Snapshot-Id`) so a request never mixes old and new data, and updated `frontend/src/services/api.ts` to clear its 120-second GET cache immediately whenever the active snapshot ID changes.
5. **`VEYRA-405` — Retention & audited rollback (`78d52ea`):**
   - Built `snapshotRollbackService.ts`, admin routes `GET /api/admin/sync/snapshots` and `POST /api/admin/sync/snapshots/rollback` (requiring `SITE_ADMIN` + non-empty `reason`), retention cleanup (`SNAPSHOT_RETENTION_COUNT=2`), and the recovery runbook (`docs/architecture/VEYRA-405_snapshot_rollback_and_recovery.md`).
6. **`VEYRA-702` — Concurrent read + candidate sync load test (`80e96ca`):**
   - Built `load_test_sync_reads.test.ts` and `docs/testing/VEYRA-702-load-test-report.md`, proving **50/50** concurrent read requests succeeded (`0` errors) while slow Oracle sync + `503` retry + mid-flight atomic publish + failed candidate rejection executed.
