# Independent Oracle Synchronization Worker (`VEYRA-301`)

> **Worker Entrypoint:** `backend/src/worker/oracleSyncWorker.ts`  
> **CLI Scripts:** `npm --prefix backend run worker:sync` (dev/tsx) / `npm --prefix backend run worker:sync:prod` (compiled `dist/worker/oracleSyncWorker.js`)  
> **Rollout Flag:** `SYNC_WORKER_EXTERNAL=true` (or `DISABLE_INLINE_SYNC=true`)

---

## 1. Traced Existing Sync Entry Points

| Entry Point | Current Behavior | Notes |
|---|---|---|
| `POST /api/audit/sync` | Fetches live audit records from Oracle REST API (`savedCount: 0`, no bulk DB ingestion) | Remains compatible as an on-demand live REST fetch |
| `POST /api/audit/sync/product` | Fetches live product audit records from Oracle REST API (`savedCount: 0`) | Remains compatible as an on-demand live REST fetch |
| `POST /api/admin/sync/full`, `/roles`, `/domain/:domain` | Previously invoked `ingestionPipeline.run(...)` inline inside Express | When `SYNC_WORKER_EXTERNAL=true`, returns `202 Accepted` (`delegatedToWorker: true`) without executing sync inside the web process |
| `scheduledSyncService` (`backend/src/index.ts`) | Nightly `23:00` timer inside web server | Disabled inside Express when `SYNC_WORKER_EXTERNAL=true` so scheduled runs execute solely in the worker |

---

## 2. Global Sync Scope

- **Controls & Incidents** (`controls`)
- **User Access Report & Users** (`userAccess`)
- **Role Hierarchy & Functional Privileges** (`roleHierarchy`)
- **Users & Roles Directory** (`usersRoles`)
- **Audit Trail** (`audit`, supported when explicitly requested via `--domains=...`)

---

## 3. Startup, Signals & Resource Cleanup

1. **Startup Validation**: Validates PostgreSQL configuration, Oracle Fusion base URL, and Oracle credentials (`ORACLE_FUSION` mode) before starting. Fails safely with exit code `1` and sanitized diagnostics (no passwords, tokens, or DB URIs logged).
2. **Graceful Shutdown (`SIGTERM` / `SIGINT`)**: Releases held distributed locks (`distributedLockService.releaseAllHeldLocks()`), preserves checkpoint state in PostgreSQL, and closes `readOnlyPool` and `pool` cleanly.
