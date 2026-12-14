# ADR-001 (VEYRA-401): Snapshot Staging, Atomic Publication & Rollback Strategy

**Story:** VEYRA-401 · **Epic:** VEYRA-EPIC-04 (Snapshot Staging & Publication)  
**Status:** Proposed for Architect & DBA Sign-Off (Implementation Spec for `VEYRA-402`–`VEYRA-405`)  
**Branch:** `veyra-application-dev`  
**Inputs:**
- [VEYRA-104 — PostgreSQL Schema, Oracle Entities & Query Dependency Map](file:///c:/Users/SrikarBalemarthy/.gemini/antigravity-ide/scratch/Oracle-rmc/docs/VEYRA-104_schema_entity_dependency_map.md)
- [VEYRA-105 — Oracle API Completeness, Pagination & Deletion Semantics](file:///c:/Users/SrikarBalemarthy/.gemini/antigravity-ide/scratch/Oracle-rmc/docs/VEYRA-105_oracle_api_completeness.md)
- [VEYRA-103 — Sync & Read Contention Baseline](file:///c:/Users/SrikarBalemarthy/.gemini/antigravity-ide/scratch/Oracle-rmc/docs/VEYRA-103_sync_read_baseline.md)

---

## 1. Context & Problem Statement

Per `VEYRA-104`, the PostgreSQL schema contains **48 base tables** partitioned into:
- **24 VEYRA-Owned Platform Tables** + **4 PII Governance Tables** (containing all **15** declared PostgreSQL foreign keys). These must **never** be truncated, swapped, or rolled back by Oracle ingestion.
- **14 Oracle-Ingested Tables** (`oracle_raw_*`, `oracle_control_incidents`, `oracle_incident_rows`, `oracle_incident_rows_sync`, `oracle_audit_sync_state`) with **0** declared database foreign keys (all parent-child links use logical natural keys + `environment_host`).
- **6 Hybrid / Derived / Staging / Vector Tables** (`oracle_role_privilege_summary`, `oracle_role_privilege_summary_staging`, `oracle_user_access_summary`, `certificate_knowledge_vector`, `oracle_encryption_migration_ledger`, `veyra_dashboard_metric`).

Currently, Oracle syncs write directly to live tables:
- `oracle_incident_rows` and `oracle_raw_certifier_worksheets` perform in-place `DELETE` + `INSERT`, creating mid-refresh empty-read windows (`VEYRA-103`).
- `oracle_raw_user_access` + `oracle_user_access_summary` execute in-place `DELETE` + re-insert inside a transaction, contending with concurrent readers.
- Cross-entity reads (e.g., `oracle_raw_roles` + `oracle_role_privilege_summary` + `oracle_raw_controls` + `oracle_incident_rows`) have no single version boundary, allowing a single dashboard, report, or Ask VEYRA query to observe mixed entity versions while a full sync is running.
- Partial or failed syncs leave partial data live with no atomic rollback path.

---

## 2. Decision Drivers

1. **Zero live-read blocking**: Concurrent `GET /api/overview/stats`, `GET /api/dashboard/*`, reports, and `POST /api/chat` reads must never block on `ACCESS EXCLUSIVE` table locks or see empty-read windows during sync (`VEYRA-702`).
2. **Cross-entity consistency**: Every user request resolves one consistent active snapshot version across all Oracle-ingested and derived entities.
3. **Platform table isolation**: `veyra_*` (auth, RBAC, sessions, audit logs, signing keys, reports) and `pii_*` tables remain untouched by snapshot staging, publication, or rollback.
4. **Atomic publish & instant rollback**: Only a `VALIDATED` candidate snapshot (`VEYRA-403`) can become active (`VEYRA-404`), and rollback to the previous active snapshot (`VEYRA-405`) must be an atomic, audited operation.
5. **PgBouncer / connection-pool compatibility & `DEMO` vs `ORACLE_FUSION` isolation**: Must work cleanly across pooled PostgreSQL connections and keep `DEMO` mode isolated from live `ORACLE_FUSION` environments.

---

## 3. Alternatives Evaluated

| Option | Mechanism | Pros | Cons / Risks | Verdict |
|---|---|---|---|---|
| **A. Shadow Tables + Atomic `ALTER TABLE RENAME` Swap** | Stage into `*_staging` tables, then rename 14+ tables in one DDL transaction | Minimal `SELECT` query changes | Requires `ACCESS EXCLUSIVE` locks on 14+ tables simultaneously (blocks/deadlocks concurrent readers); multi-version retention & instant rollback require duplicate `_prev` tables and another DDL lock; awkward with `certificate_knowledge_vector` (`pgvector`) | **Rejected** |
| **B. Per-Snapshot PostgreSQL Schemas (`oracle_snap_<id>`)** | Create a schema per run and switch `search_path` or views | Strong physical isolation | Unsafe with pooled connections (PgBouncer/Neon `search_path` leakage); view replacement still acquires locks; high migration & index duplication overhead across 14+ tables | **Rejected** |
| **C. Versioned `snapshot_id` Rows + Active Pointer Table** | Tag Oracle-ingested & derived tables with `snapshot_id` and maintain `veyra_active_snapshot` pointer per `environment_host` | **Zero DDL locks** on publish/rollback; single-row atomic pointer switch; natural multi-snapshot retention; per-request snapshot pinning guarantees cross-entity consistency; clean `DEMO` vs `ORACLE_FUSION` isolation via `environment_host` | Requires adding `snapshot_id` column + composite indexes and updating read queries (`VEYRA-404`) + async retention cleanup (`VEYRA-405`) | **RECOMMENDED** |

---

## 4. Approved Architecture (Option C: Versioned `snapshot_id` + Active Pointer)

### 4.1 Snapshot Metadata & Active Pointer Tables (Platform-Owned)
1. **`veyra_sync_snapshots`**:
   - `snapshot_id` (`VARCHAR(64) PRIMARY KEY`, e.g., `snap_<timestamp>_<rand>`)
   - `environment_host` (`VARCHAR(255) NOT NULL`)
   - `mode` (`VARCHAR(32) NOT NULL`: `'ORACLE_FUSION'` | `'DEMO'`)
   - `status` (`VARCHAR(24) NOT NULL`: `'STAGING'` | `'VALIDATING'` | `'VALIDATED'` | `'ACTIVE'` | `'RETAINED'` | `'ROLLED_BACK'` | `'FAILED'`)
   - `triggered_by`, `worker_holder_id`, `created_at`, `validated_at`, `published_at`, `rolled_back_at`
   - `entity_status` (`JSONB`: per-domain status, record counts, checkpoint cursor, sanitized errors)
   - `validation_report` (`JSONB`: `VEYRA-403` completeness & referential checks)
2. **`veyra_active_snapshot`**:
   - `environment_host` (`VARCHAR(255) PRIMARY KEY`)
   - `active_snapshot_id` (`VARCHAR(64) REFERENCES veyra_sync_snapshots(snapshot_id)`)
   - `previous_snapshot_id` (`VARCHAR(64) NULL REFERENCES veyra_sync_snapshots(snapshot_id)`)
   - `updated_at`, `updated_by`

### 4.2 Table Scope Partition
- **Versioned by `snapshot_id` (Oracle-Ingested & Derived — 15 active tables)**:
  - `oracle_raw_users`, `oracle_raw_roles`, `oracle_raw_role_hierarchy`, `oracle_raw_user_access`, `oracle_user_access_summary`, `oracle_role_privilege_summary` (replaces `_staging` rename pattern), `oracle_raw_controls`, `oracle_control_incidents`, `oracle_incident_rows`, `oracle_incident_rows_sync`, `oracle_raw_access_certifications`, `oracle_raw_certifier_worksheets`, `certificate_knowledge_vector` (RAG rebuild scoped to `snapshot_id`).
  - **Append-Only Audit Exception (`oracle_raw_audit_records`, `oracle_audit_sync_state`)**: `oracle_raw_audit_records` is an immutable, hash-deduplicated incremental log (`ON CONFLICT DO NOTHING`); it carries optional `sync_snapshot_id` provenance metadata rather than being truncated/rolled back on snapshot switch.
- **Unchanged Platform & PII Tables (28 tables)**:
  - All `veyra_*` RBAC, session, audit, signing key, report definition, and `pii_*` governance tables remain outside snapshot versioning.
  - `veyra_dashboard_metric` records `snapshot_id` as provenance metadata so KPI history remains auditable.

### 4.3 Lifecycle Flow (`VEYRA-402` → `VEYRA-405`)
1. **Stage (`VEYRA-402`)**: Worker creates a `STAGING` row in `veyra_sync_snapshots` and writes all domain records idempotently using verified natural keys + `snapshot_id` (e.g., `(environment_host, snapshot_id, control_id)`). Normal readers query only `active_snapshot_id` and never see `STAGING` rows.
2. **Validate (`VEYRA-403`)**: Pipeline runs completeness & logical integrity checks (no incomplete pagination/child errors, unique keys, parent-child consistency) and persists `validation_report`. Only `VALIDATED` snapshots are eligible for publication.
3. **Atomic Publish (`VEYRA-404`)**:
   - Single short transaction updates `veyra_active_snapshot`: `previous_snapshot_id = active_snapshot_id`, `active_snapshot_id = $candidate`, marks prior snapshot `RETAINED` and candidate `ACTIVE`, and writes a `veyra_audit_event`.
   - Every API/dashboard/report/Ask VEYRA request resolves `active_snapshot_id` **once** at request entry so a single request never mixes versions across entities.
   - Invalidates backend `oracleService.queryCache` and surfaces `activeSnapshotId` / `publishedAt` in `/api/admin/sync/status` so frontend caches (`120s` GET cache / `3s` Settings polling) refresh cleanly.
4. **Rollback & Retention (`VEYRA-405`)**:
   - Permission-protected rollback (`SITE_ADMIN`) atomically swaps `active_snapshot_id` back to `previous_snapshot_id` and records actor, reason, source/target snapshot IDs, and timestamp in `veyra_audit_event`.
   - Any failure during staging, validation, or publication leaves `veyra_active_snapshot` untouched.
   - Background retention keeps the active snapshot + last `N = 2` validated snapshots (`RETAINED`) and purges older snapshots in bounded batches outside active read paths.

### 4.4 `DEMO` vs `ORACLE_FUSION` Mode
- `environment_host = 'DEMO'` maintains its own independent `veyra_active_snapshot` row and never collides with live `ORACLE_FUSION` hosts.
- When `DEMO` mode is active, read paths resolve `environment_host = 'DEMO'` (or in-memory mock datasets if DB is offline) without touching live `ORACLE_FUSION` snapshots.

---

## 5. Migration & Implementation Sequence
1. **`VEYRA-402`**: Add migration creating `veyra_sync_snapshots`, `veyra_active_snapshot`, and nullable-backfilled `snapshot_id` columns + composite indexes on Oracle-ingested/derived tables; route worker/pipeline writes to candidate `snapshot_id`.
2. **`VEYRA-403`**: Implement pre-publish completeness & relationship validator gating transition from `STAGING` -> `VALIDATED`.
3. **`VEYRA-404`**: Implement atomic `publishSnapshot()` + single-version-per-request resolver across dashboard, report, and Ask VEYRA read services + frontend cache busting.
4. **`VEYRA-405`**: Implement audited `rollbackSnapshot()`, crash/corrupt-candidate recovery, and bounded retention cleanup.
