# VEYRA-104 — PostgreSQL Schema, Oracle Entities & Query Dependency Map

**Story:** VEYRA-104 · **Epic:** VEYRA-EPIC-01 (Stabilisation & Baseline)  
**Branch:** `veyra-application-dev` (AI-Enabled Ask VEYRA)  
**Verified Base Commit:** `7a35fe2` (plus `VEYRA-104` cross-check suite)  
**Repeatable Verification Command:** `npm --prefix backend run test:schema-map` ([schema_dependency_map.test.ts](file:///c:/Users/SrikarBalemarthy/.gemini/antigravity-ide/scratch/Oracle-rmc/backend/test/schema_dependency_map.test.ts))  
**Live PostgreSQL Mode:** **OFFLINE** during verification (`127.0.0.1:5433` `ECONNREFUSED`). Row counts marked `Pending Live Staging DB` can be captured via `LIVE_DB_SCHEMA_CHECK=true npm --prefix backend run test:schema-map`.

---

## 1. Executive Summary & Ownership Partition

Replaying all **33 migrations** (`database/migrations/1711000000000`–`032`) alongside runtime DDL initializers in `backend/src/` yields:
- **48 PostgreSQL base tables**: **41** created in `database/migrations/*.cjs` and **7** created only at runtime via `CREATE TABLE IF NOT EXISTS` in backend services.
- **9 non-table DB objects**: **1** extension (`vector`), **5** PL/pgSQL functions, **3** triggers, and **0** SQL views.
- **15 declared PostgreSQL Foreign Keys**, ALL inside VEYRA-owned & PII tables (`veyra_*` and `pii_*`). **0** Foreign Key constraints exist on any `oracle_*` table (parent-child links use logical natural keys + `environment_host`).
- Strict snapshot-design separation (`VEYRA-401`):
  - **VEYRA-Owned Platform Tables (`24`)** & **PII Governance Tables (`4`)**: Must **NEVER** be swapped, truncated, or rolled back by Oracle Fusion ingestion snapshots.
  - **Oracle-Ingested Tables (`14`)**: Destination tables for Oracle SCIM / FSCM REST / BIP SOAP syncs (`2` legacy unused).
  - **Hybrid / Derived / Staging / Vector Tables (`6`)**: Computed summaries (`oracle_role_privilege_summary`, `oracle_user_access_summary`), staging swap (`oracle_role_privilege_summary_staging`), RAG embeddings (`certificate_knowledge_vector`), encryption tracking (`oracle_encryption_migration_ledger`), and persisted KPI snapshots (`veyra_dashboard_metric`).

---

## 2. Evidence-Based ERD (`veyra_*`, `pii_*`, and `oracle_*` Relationships)

```mermaid
erDiagram
  %% === VEYRA-OWNED RBAC, AUTH & PLATFORM ===
  veyra_user ||--o{ veyra_user_role : has
  veyra_role ||--o{ veyra_user_role : assigned_to
  veyra_role ||--o{ veyra_role_privilege : grants
  veyra_privilege ||--o{ veyra_role_privilege : granted_by
  veyra_user ||--o{ veyra_session : owns
  veyra_user ||--o{ veyra_user_identity_mapping : maps_to
  veyra_user ||--o{ veyra_user_application_scope : scoped_by
  veyra_application ||--o{ veyra_user_application_scope : scopes
  veyra_user |o--o{ veyra_audit_event : triggers
  veyra_user |o--o{ veyra_dashboard_metric : owns_metric
  veyra_user |o--o{ veyra_report : generates
  veyra_report ||--o{ veyra_report_execution : executes
  veyra_user |o--o{ veyra_report_execution : requests
  veyra_oracle_environment |o--o{ veyra_oracle_environment_audit : logs_changes

  %% === PII GOVERNANCE ===
  pii_field_registry ||--|| pii_field_rules : enforced_by

  %% === ORACLE-INGESTED & DERIVED (LOGICAL JOINS ONLY, NO DB FKs) ===
  oracle_raw_controls ||--o| oracle_control_incidents : "logical (environment_host, control_id)"
  oracle_raw_controls ||--o{ oracle_incident_rows : "logical (environment_host, control_id)"
  oracle_raw_controls ||--o| oracle_incident_rows_sync : "logical (environment_host, control_id)"
  oracle_raw_access_certifications ||--o{ oracle_raw_certifier_worksheets : "logical (environment_host, certification_id)"
  oracle_raw_access_certifications ||--o{ certificate_knowledge_vector : "derived RAG (certification_id)"
  oracle_raw_roles ||--o{ oracle_raw_role_hierarchy : "logical (environment_host, role_name)"
  oracle_raw_roles ||--o| oracle_role_privilege_summary : "logical (environment_host, role_code)"
  oracle_raw_users ||--o{ oracle_raw_user_access : "logical (environment_host, username)"
  oracle_raw_user_access }o--|| oracle_user_access_summary : "aggregates (environment_host)"
```

---

## 3. Oracle Entity -> Endpoint -> Destination Table & Refresh Mechanism Matrix

| Oracle Entity | Oracle Endpoint / BIP Path | Service Writer | Destination Table(s) | Refresh Mechanism | Snapshot / Contention Notes |
|---|---|---|---|---|---|
| **Controls (AAC/TC)** | `GET /fscmRestApi/resources/11.13.18.05/advancedControls` + `/{controlId}` | `controlRawDbService.syncControls()` | `oracle_raw_controls` | `INSERT ... ON CONFLICT (environment_host, control_id) DO UPDATE` | Encrypted `raw_payload`; indexed on `(environment_host)` & GIN `(raw_payload)` |
| **Control Incident Summary** | `GET /fscmRestApi/resources/11.13.18.05/advancedControls/{controlId}/child/incidents` | `controlRawDbService.syncControlIncidents()` | `oracle_control_incidents` | Upsert single aggregate cell + breakdown counts (`assigned`, `accepted`, `remediate`, `resolved`) + `raw_incidents` JSONB | Multi-row payload per control |
| **Incident Rows (Flattened)** | Same child endpoint (`child/incidents`) | `controlRawDbService.syncControlIncidents()` | `oracle_incident_rows`, `oracle_incident_rows_sync` | **In-place `DELETE WHERE environment_host=$1 AND control_id=$2`** then chunked `INSERT` | **Mid-refresh empty read anomaly (`VEYRA-103`)**; also runtime DDL duplicated in `controlRawDbService.ts:501` |
| **Users (SCIM)** | `GET /hcmRestApi/scim/Users` (pages of 500) + `publicWorkers` / `userAccounts` | `userRoleRawDbService.syncRawUsers()` | `oracle_raw_users` | Chunked `ON CONFLICT (environment_host, username) DO UPDATE` | Runtime `ALTER TABLE` adds `assigned_roles_count`, `role_names_text`, `business_unit` (`VYR-036`) |
| **Roles (SCIM)** | `GET /hcmRestApi/scim/Roles` | `userRoleRawDbService.syncRawRoles()` | `oracle_raw_roles` | Chunked `ON CONFLICT (environment_host, role_code) DO UPDATE` + `deleteHierarchyDutyRoles()` | Runtime `ALTER TABLE` adds `module`, `description` + encryption cols |
| **Role Hierarchy (BIP)** | SOAP `ExternalReportWSSService`: `/Custom/Claaps_All_Module_Roles.xdo` | `roleHierarchyService` | `oracle_raw_role_hierarchy`, enriches `oracle_raw_roles.module` | Upsert `(environment_host, parent_role_name, child_role_name)` | Also updates in-memory/disk `roleHierarchyCache` |
| **Role Privilege Summary (BIP)** | SOAP `ExternalReportWSSService`: `/Custom/privilege Count check Report.xdo` | `rolePrivilegeSummaryService.syncFromBip()` | `oracle_role_privilege_summary_staging` -> `oracle_role_privilege_summary` | **Atomic Staging Swap** inside DB transaction | Only table currently using staging-swap pattern |
| **User Access & Role Assignments (BIP)** | `/shared/Custom/User Status Report.xdo` + `/Custom/CLAAPS_User_Role_AutoProvisioning_Report.xdo` | `userAccessReportService` | `oracle_raw_user_access`, `oracle_user_access_summary` | **Single-Tx in-place `DELETE` + re-insert** by `environment_host`, then summary recompute | Authoritative source for `AuditDashboardService` User Account Health |
| **Access Certifications (BIP)** | `/shared/Custom/Access certification summary report.xdo` (fallback variants) | `accessCertRawDbService` | `oracle_raw_access_certifications`, `certificate_knowledge_vector` | Upsert by `(environment_host, certification_id)` + RAG vector rebuild | Used by Certifications UI & Ask VEYRA Hybrid RAG |
| **Certifier Worksheets (BIP)** | `/shared/Custom/Access certification worksheet.xdo` (fallback variants) | `accessCertRawDbService` | `oracle_raw_certifier_worksheets`, `certificate_knowledge_vector` | **In-place `DELETE WHERE environment_host=$1 AND certification_id=$2`** + `INSERT` | Partial/empty read window per certification during refresh |
| **Audit Trail (FSCM REST)** | `POST /fscmRestApi/fndAuditRESTService/audittrail/getaudithistory` | `auditRawDbService.runDailyIncrementalSync()` | `oracle_raw_audit_records`, `oracle_audit_sync_state` | Append `ON CONFLICT (environment_host, product, business_object, record_unique_hash) DO NOTHING` | **Not in `ALL_SYNC_DOMAINS`**; `POST /api/audit/sync` & `/sync/product` are live-only (`savedCount: 0`) |

---

## 4. Complete 48-Table Schema Inventory

> Note: Column lists & constraints below are extracted from `database/migrations/1711000000000`–`032` and `backend/src/` runtime initializers. Live row counts are `Pending Live Staging DB` (local PG `127.0.0.1:5433` offline during this discovery run).

### A. Oracle-Ingested Tables (14 Tables — Subject to `VEYRA-401` Snapshot Design)

| Table | Source / DDL Origin | Primary Key / Unique Key | Declared FKs | Key Indexes | Refresh Mechanism |
|---|---|---|---|---|---|
| `oracle_raw_users` | Mig `013`, `021`; Runtime `ALTER` (`userRoleRawDbService.ts:40,51`) | PK `(environment_host, username)` | None | `ix_oracle_raw_users_host`, `_username`, `_enc_status` | SCIM Upsert (`ON CONFLICT DO UPDATE`) |
| `oracle_raw_roles` | Mig `013`, `021`; Runtime `ALTER` (`userRoleRawDbService.ts:42-48`) | PK `(environment_host, role_code)` | None | `ix_oracle_raw_roles_host`, `_category`, `_module`, `_enc_status` | SCIM Upsert + BIP module enrichment |
| `oracle_raw_role_hierarchy` | Mig `014`, `021`; Runtime `roleHierarchyService.ts:1372` | PK `id`; UQ `(environment_host, parent_role_name, child_role_name)` | None | `uq_oracle_raw_role_hierarchy`, `_parent`, `_child`, `_category`, `_enc_status` | BIP Upsert / Sync |
| `oracle_raw_user_access` | Mig `019`, `021` | PK `id` (`BIGSERIAL`) | None | `_host`, `(_host, username)`, `(_host, role_code)`, `_enc_status` | **In-place `DELETE` + re-insert in Tx** |
| `oracle_raw_controls` | Mig `011`, `021` | PK `(environment_host, control_id)` | None | `_host`, `GIN(raw_payload)`, `_enc_status` | FSCM REST Upsert |
| `oracle_control_incidents` | Mig `012`, `015`, `021` | PK `(environment_host, control_id)` | None | `_host`, `_enc_status` | Single-cell JSONB + count upsert |
| `oracle_incident_rows` | Mig `020`, `021`; Runtime `controlRawDbService.ts:501` | PK `(environment_host, control_id, ord)` | None | `(_host, control_id, lifecycle, ord)`, `(_host, lifecycle, control_id, ord)`, `(_host, control_id, result_id)`, `_enc_status` | **In-place `DELETE` by control + chunked `INSERT`** |
| `oracle_incident_rows_sync` | Mig `020`; Runtime `controlRawDbService.ts:532` | PK `(environment_host, control_id)` | None | PK index only | Upsert row count/timestamp per control |
| `oracle_raw_access_certifications` | Mig `016`, `021` | PK `(environment_host, certification_id)` | None | `_host`, `_status`, `_name`, `_enc_status` | BIP Report Upsert |
| `oracle_raw_certifier_worksheets` | Mig `016`, `021` | PK `id` (`BIGSERIAL`) | None | `(_host, certification_id)`, `_user`, `_role`, `_mgr`, `_enc_status` | **In-place `DELETE` by `(host, cert_id)` + `INSERT`** |
| `oracle_raw_audit_records` | **Runtime Only** `auditRawDbService.ts:47`; **Altered by Mig `021`** | PK `id` (`BIGSERIAL`); UQ `(environment_host, product, business_object, record_unique_hash)` | None | `idx_raw_audit_lookup`, `idx_raw_audit_user`, `_enc_status` | Incremental append (`ON CONFLICT DO NOTHING`) |
| `oracle_audit_sync_state` | **Runtime Only** `auditRawDbService.ts:67` | UQ `(environment_host, product)` | None | `idx_audit_sync_state_host` | Upsert last sync watermark per product |
| `oracle_control_raw_incidents` | Mig `010` **(Legacy / Unused in `backend/src/`)** | PK `id`; UQ `(environment_host, control_id, incident_id)` | None | `5` indexes incl. `GIN(raw_payload)` | Unused (superseded by `012` / `020`) |
| `oracle_control_sync_watermark` | Mig `010` **(Legacy / Zero SQL Queries in `backend/src/`)** | PK `(environment_host, control_id)` | None | PK index only | Listed in `dataClassification.ts` only |

### B. Hybrid, Derived Summary, Staging & Vector Tables (6 Tables)

| Table | Source / DDL Origin | Primary Key / Unique Key | Logical Parent / Source | Refresh Mechanism & Snapshot Sensitivity |
|---|---|---|---|---|
| `oracle_role_privilege_summary` | Mig `032`; Runtime `rolePrivilegeSummaryService.ts:323` | PK `id`; UQ `(environment_host, role_code)` | `oracle_raw_roles` (`role_code`) | Populated via atomic rename/swap from `_staging` |
| `oracle_role_privilege_summary_staging` | **Runtime Only** `rolePrivilegeSummaryService.ts:337` | PK `id`; UQ `(environment_host, role_code)` | Staging buffer | Truncated/written during BIP CSV batch ingestion |
| `oracle_user_access_summary` | Mig `019` | PK `environment_host` | Aggregated from `oracle_raw_user_access` | Recomputed in Tx after `oracle_raw_user_access` refresh |
| `certificate_knowledge_vector` | Mig `017` (`vector` ext) | PK `id` (`BIGSERIAL`) | `oracle_raw_access_certifications`, `_worksheets` | Rebuilt by `certificateHybridRagService` (`certification_id`); **must invalidate/rebuild on snapshot publish** |
| `oracle_encryption_migration_ledger` | Mig `021` | PK `id`; UQ `(table_name, environment_host)` | Tracks 10 raw `oracle_*` tables | Updated by `encryptionMigrationService` / `plaintextMigrationService` |
| `veyra_dashboard_metric` | Mig `003`, `004` | PK `metric_id`; FK `user_id -> veyra_user(id)` | Platform + Oracle KPI snapshots | Written by `auditDashboardService.persistDashboardSnapshots()`, read by `supervisorDashboardDbService` |

### C. VEYRA-Owned Platform, Auth, RBAC, Config & Operational Telemetry Tables (24 Tables)

| Domain Group | Tables (`backend/src/` Status) | PK / Declared FKs & Triggers | Purpose |
|---|---|---|---|
| **RBAC & Auth** | `veyra_user` (Mig `000`,`007`), `veyra_role` (Mig `000`), `veyra_privilege` (Mig `000`), `veyra_user_role` (Mig `000`), `veyra_role_privilege` (Mig `000`), `veyra_session` (Mig `001`), `veyra_user_identity_mapping` (Mig `018`), `veyra_application` (Mig `008`), `veyra_user_application_scope` (Mig `008`) | `9` FKs referencing `veyra_user(id)`, `veyra_role(id)`, `veyra_privilege(id)`, `veyra_application(id)`; partial unique index `uq_veyra_session_user_active`; `updated_at` triggers on `veyra_user` & `veyra_user_application_scope` | Authentication (Local + Entra OIDC), RBAC, single-active-session enforcement, app scoping |
| **Security & Keys** | `veyra_signing_keys` (**Runtime Only**, `keyManager.ts:174`), `veyra_rate_limit_events` (Mig `024`), `veyra_account_lockouts` (Mig `024`, **unused in runtime**; `rateLimitService.ts` uses in-memory `Map`) | PK `kid` (`veyra_signing_keys`), PK `id` (`rate_limit_events`), PK `email` (`account_lockouts`) | RS256 JWKS key persistence, rate-limit audit events |
| **Audit & Crypto Audit** | `veyra_audit_event` (Mig `002`,`025`; Runtime `ALTER` `auditService.ts:195`), `veyra_crypto_audit_event` (**Runtime Only**, `cryptoAuditService.ts:85`) | FK `veyra_audit_event.user_id -> veyra_user(id)` `ON DELETE SET NULL`; CHECK constraints on allowed event types & correlation IDs | Security audit log (`VYR-053`) & AEAD crypto access logging (`VYR-038`) |
| **Reports & Executions** | `veyra_report` (Mig `005`,`009`), `veyra_report_execution` (Mig `009`) | FKs `veyra_report.user_id -> veyra_user(id)`, `veyra_report_execution.report_id -> veyra_report(id) CASCADE`, `.user_id -> veyra_user(id)` | Compliance report catalog & asynchronous execution history |
| **Sync Orchestration & Locking** | `veyra_distributed_locks` (Mig `022`, also runtime), `veyra_sync_checkpoints` (Mig `023`), `veyra_sync_quarantine` (Mig `023`), `veyra_sync_audit_event` (**Runtime Only**, `syncMonitorService.ts:117`), `veyra_sync_alerts` (**Runtime Only**, `syncMonitorService.ts:150`), `product_sync_policy` (Mig `010`) | PKs `lock_key`, `checkpoint_key`, `id`, `product_code`; unique `alert_id`; zero external FKs | Cross-worker sync mutual exclusion, checkpoints, quarantine, SLA monitoring, per-product cadence |
| **Environment Config (Unused)** | `veyra_oracle_environment` (Mig `006`), `veyra_oracle_environment_audit` (Mig `006`) **(Zero SQL queries in `backend/src/`)** | FK `environment_id -> veyra_oracle_environment(id)`; trigger `trg_audit_veyra_oracle_environment`; CHECKs banning plaintext secrets | Active Oracle connection settings currently read/written from `oracle_config.json` on disk |

### D. PII Governance Tables (4 Tables — VEYRA-Owned)

| Table | Source | Constraints / Functions | Purpose |
|---|---|---|---|
| `pii_global_policy` | Mig `027` | `ck_pii_enforcement_always_true CHECK (enforcement_enabled = TRUE)`, `uq_pii_global_policy_name` | Fail-closed global PII policy (`policy_version`) |
| `pii_field_registry` | Mig `028` | `uq_pii_field_registry_key`, `ck_pii_field_category`, `ck_pii_field_data_type` | Registered PII fields & aliases |
| `pii_field_rules` | Mig `029` | FK `registry_id -> pii_field_registry(id) ON DELETE CASCADE`, `ck_pii_masking_type` | Masking rules (`FULL`, `PARTIAL`, `EMAIL`) |
| `pii_configuration_audit` | Mig `030` | `ck_pii_audit_action`; updated atomically by PL/pgSQL `pii_update_rule_with_version(...)` (Mig `031`) | Immutable versioned audit trail of PII rule changes |

---

## 5. Views, Triggers, Functions & Extension Inventory

| Object Type | Name | Target Table / Scope | Origin | Snapshot (`VEYRA-401`) Impact |
|---|---|---|---|---|
| `EXTENSION` | `vector` | `certificate_knowledge_vector` | Mig `017` | None directly; RAG vector table must stay consistent with published certification snapshots |
| `FUNCTION` + `TRIGGER` | `trg_veyra_oracle_env_audit()` / `trg_audit_veyra_oracle_environment` | `veyra_oracle_environment` -> `_audit` | Mig `006` | None (VEYRA-owned config table, currently unused in app) |
| `FUNCTION` + `TRIGGER` | `trg_veyra_user_set_updated_at()` / `trg_set_updated_at_veyra_user` | `veyra_user` | Mig `007` | None (VEYRA-owned RBAC table) |
| `FUNCTION` + `TRIGGER` | `trg_veyra_user_app_scope_set_updated_at()` / `trg_set_updated_at_veyra_user_app_scope` | `veyra_user_application_scope` | Mig `008` | None (VEYRA-owned scope table) |
| `FUNCTION` | `cosine_similarity_float8(FLOAT8[], FLOAT8[])` | `certificate_knowledge_vector` fallback | Mig `017` | Used by `certificateHybridRagService` queries |
| `FUNCTION` | `pii_update_rule_with_version(...)` | `pii_global_policy`, `pii_field_rules`, `pii_configuration_audit` | Mig `031` | None (VEYRA-owned PII admin updates) |
| `VIEW` / `MATERIALIZED VIEW` | *(None)* | N/A | Verified across 33 migrations & `backend/src/` | **0 SQL views exist**, reducing view-rebinding complexity for shadow/versioned snapshots (`VEYRA-401`), **except** direct SQL table references in Text-to-SQL / services must see consistent active snapshot data |

---

## 6. Query Consumer Traceability (Dashboard, REST API & Ask VEYRA)

### A. Dashboard & Core REST Read Paths (`backend/src/routes/api.ts`)
- **Audit Manager / Overview Dashboard** (`/api/overview/stats`, `/dashboard/audit-manager`, `/dashboard/metrics` -> `auditDashboardService.getRawMetrics()`):
  - Queries `oracle_control_incidents` (total controls, controls with incidents, sum of `total_incidents` / `assigned_incidents`), `userAccessReportService.getAccountHealthCounts()` (`oracle_raw_user_access`), `auditRawDbService.getRiskTrend()` (`oracle_raw_audit_records`), `rolePrivilegeSummaryService.getSummaryFromDb()` (`oracle_role_privilege_summary`), `oracleService.getCachedCounts()` (`oracle_roles_cache.json` / `oracle_raw_*`), and persists snapshots into `veyra_dashboard_metric`.
- **Supervisor Dashboard & History** (`/dashboard/audit-supervisor/db/*`, `/dashboard/history`):
  - `supervisorDashboardDbService` queries `veyra_dashboard_metric` and `veyra_audit_event`.
- **Controls & Incident Drilldowns** (`/risk/controls*`, `controlRawDbService`, `incidentAnalyticsService`):
  - Queries `oracle_raw_controls`, `oracle_control_incidents` (summary & JSONB), `oracle_incident_rows` (top incident users/roles & paginated incident tables), `oracle_incident_rows_sync`, and `product_sync_policy`.
- **Users, Roles, Entitlements & Reports** (`/users`, `/roles`, `/reports/user-access`, `/reports/role-hierarchy`, `/reports/role-privilege-summary`, `/reports/db`):
  - Queries `oracle_raw_users`, `oracle_raw_user_access`, `oracle_user_access_summary`, `oracle_raw_roles`, `oracle_raw_role_hierarchy`, `oracle_role_privilege_summary`, `veyra_report`, `veyra_report_execution`.
- **Certifications** (`/access-certifications*` -> `accessCertRawDbService`, `certificateHybridRagService`):
  - Queries `oracle_raw_access_certifications`, `oracle_raw_certifier_worksheets`, and `certificate_knowledge_vector`.
- **Admin Schema & PII Governance** (`/database/schema`, `/database/relationships`, `/pii/*`):
  - `schemaDiscoveryService` inspects `information_schema` & `pg_stat_user_tables`; `piiRepository` / `piiAdminController` query `pii_global_policy`, `pii_field_registry`, `pii_field_rules`, `pii_configuration_audit`.

### B. Ask VEYRA Tools & Text-to-SQL (`backend/src/tools/index.ts`, `orchestrator.ts`, `universalDatabaseChatbotService.ts`)
- **Direct SQL / Raw DB Tools (`TOOLS_REGISTRY`)**:
  - `LIST_USERS`, `GET_USER`, `ROLES_BY_USER`, `USERS_BY_ROLE`, `LIST_ROLES`, `ROLE_SEARCH`, `GET_ROLE`, `ROLE_DETAILS` -> `userRoleRawDbService` (`oracle_raw_users`, `oracle_raw_roles`) + `oracleService` fallbacks.
  - `USERS_BY_PRIVILEGE`, `PRIVILEGES_BY_USER`, `ROLE_HIERARCHY`, `ROLE_PRIVILEGES` -> `entitlementService` (`oracle_raw_users`, `oracle_raw_user_access`, `oracle_raw_role_hierarchy`) + in-memory catalogs (`rolePrivilegeCatalogService` / `privilegeRoleCatalogService`).
  - `AUDIT_HISTORY` + audit queries -> `auditRawDbService` (`oracle_raw_audit_records`) + live `oracleService.getAuditHistory()`.
  - `CONTROLS_OVERVIEW`, `CONTROLS_LIST`, `CONTROL_DETAILS`, `INCIDENTS_LIST`, `INCIDENT_DETAILS`, `RISK_INFORMATION`, `SECURITY_STATISTICS` -> `controlRawDbService` (`oracle_raw_controls`, `oracle_control_incidents`, `oracle_incident_rows` via `incidentAnalyticsService`) + `userRoleRawDbService` + fallback constants (tracked in `VEYRA-501`).
  - `CERTIFICATIONS_OVERVIEW`, `CERTIFICATIONS_LIST`, `CERTIFICATION_DETAILS`, `CERTIFIER_WORKSHEET`, `ACCESS_CERTIFICATIONS` -> `accessCertRawDbService` & `certificateHybridRagService` (`oracle_raw_access_certifications`, `oracle_raw_certifier_worksheets`, `certificate_knowledge_vector`).
- **Universal Schema-Aware Chatbot (`UNIVERSAL_DATABASE_QUERY` / `/api/ai/universal-query`)**:
  - `schemaDiscoveryService` -> `metadataCatalogService` -> `schemaLinkingService` -> `textToSqlService` -> `sqlValidatorService` (`node-sql-parser` AST + `information_schema` table allowlist). Queries `oracle_raw_access_certifications`, `oracle_raw_roles`, `oracle_raw_users`, `oracle_raw_controls`, `oracle_control_incidents` (and denies `password_hash`, `password`, `token`, `secret`, `session_secret`, `encryption_key`).

---

## 7. Verified Schema Gaps & Snapshot-Design Blockers (`VEYRA-401` / `VEYRA-503`)

Running [schema_dependency_map.test.ts](file:///c:/Users/SrikarBalemarthy/.gemini/antigravity-ide/scratch/Oracle-rmc/backend/test/schema_dependency_map.test.ts) exposes **5 concrete, source-verified blockers/gaps** that must be resolved alongside `VEYRA-401` and `VEYRA-503`:

1. **Fresh-DB Migration Blocker (`1711000000021`)**: Migration `021` executes `ALTER TABLE oracle_raw_audit_records ...` ([021:36](file:///c:/Users/SrikarBalemarthy/.gemini/antigravity-ide/scratch/Oracle-rmc/database/migrations/1711000000021_create_oracle_raw_encrypted_payloads_and_columns.cjs#L14-L45)), yet **no migration `000`–`020` runs `CREATE TABLE oracle_raw_audit_records`** (`auditRawDbService.initTable()` creates it only at runtime). On an empty database, `node-pg-migrate up` fails at `021`.
2. **7 Runtime-Only Tables Absent from `database/migrations/`**: `oracle_raw_audit_records`, `oracle_audit_sync_state`, `oracle_role_privilege_summary_staging`, `veyra_crypto_audit_event`, `veyra_signing_keys`, `veyra_sync_audit_event`, and `veyra_sync_alerts` are created solely inside `backend/src/` runtime initializers. Additionally, `userRoleRawDbService.ts:40-51` performs runtime `ALTER TABLE` on `oracle_raw_users` (`business_unit`, `assigned_roles_count`, `role_names_text`) and `oracle_raw_roles` (`module`, `description`).
3. **Zero DB Foreign Keys on Oracle Tables + `oracle_raw_roles <-> oracle_raw_role_hierarchy` Join Key Mismatch**: `oracle_*` tables rely solely on `(environment_host, natural_key)` joins. `metadataCatalogService.ts:49-53` documents `oracle_raw_roles.role_code -> oracle_raw_role_hierarchy.role_code`, whereas `oracle_raw_role_hierarchy` enforces uniqueness on `(environment_host, parent_role_name, child_role_name)` and `role_code` is nullable.
4. **`metadataCatalogService.ts` Column Drift (`VEYRA-503` Risk)**: Three entity definitions in `metadataCatalogService.ts` specify `defaultColumns` absent from the actual schema:
   - `platform_users` (`veyra_user`): references `username`, `first_name`, `last_name`, `is_active` (actual: `display_name`, `status`).
   - `audits` (`oracle_raw_audit_records`): references `audit_timestamp`, `user_name`, `product_name`, `business_object_type`, `operation_type`, `attribute_name`, `old_value`, `new_value` (actual: `event_timestamp`, `username`, `product`, `business_object`, `event_type`).
   - `incidents` (`oracle_control_incidents`): references `incident_id`, `status`, `assigned_to` (single-cell aggregate table `oracle_control_incidents` lacks row columns; row-level columns live in `oracle_incident_rows` using `result_id`, `status`, `investigator`, `global_user`).
5. **Migration-Only / Unused Tables (`4`) & Log Display Reference**: `oracle_control_raw_incidents`, `veyra_account_lockouts`, `veyra_oracle_environment`, and `veyra_oracle_environment_audit` exist in migrations with zero active SQL queries in `backend/src/`. Also `api.ts:2192` prints a console display string `SELECT * FROM oracle_control_incidents_summary;` (no such table/view exists).
6. **Direct Table Coupling for `VEYRA-401` Snapshot Strategy**: Because services and `sqlValidatorService` query base `oracle_raw_*`, `oracle_control_incidents`, `oracle_incident_rows`, `oracle_role_privilege_summary`, `oracle_user_access_summary`, and `certificate_knowledge_vector` directly without versioned views or `snapshot_id` scoping yet, `VEYRA-401` must choose and approve an atomic publication strategy (`snapshot_id`/active pointer vs. shadow table/view swap) that covers **both** raw tables and derived summaries/vectors together while excluding all 28 `veyra_*` / `pii_*` tables.

| Review Role | Scope Reviewed | Status | Reviewer / Date |
|---|---|---|---|
| Backend / Architecture | 33 migrations, 7 runtime DDL tables, 48-table ownership & query map (`test:schema-map`) | Verified | Srikar / Dec 2026 |
| DBA Reviewer | Live staging `information_schema` + `pg_stat_user_tables` row-count capture (`LIVE_DB_SCHEMA_CHECK=true`) | Pending Live Staging Run | TBD |
