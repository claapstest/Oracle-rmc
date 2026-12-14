# Ask VEYRA Route, Tool, and Data-Scope Authorization Matrix (`VEYRA-601`)

> **Status:** Approved Baseline & Hardened Policy (`veyra-application-dev`)  
> **Machine-Readable Policy:** `backend/src/security/authorizationMatrix.ts`  
> **UI Parity Mirror:** `frontend/src/utils/authorization.ts` (`canAccessPage`, `canManageUsers`)  
> **Fail-Closed Principle:** Frontend UI visibility is presentation only. Backend routes and the typed tool dispatcher enforce authentication (`401`), RBAC (`403`), tenant isolation (`environment_host`), and object-level scope independently of client headers, UI state, or model-extracted parameters.

---

## 1. Built-In Roles & Default Scope

| Role | Default Privileges | Explicit Denials | Data Scope |
|---|---|---|---|
| `SITE_ADMIN` | `ALL`, `USER_MANAGEMENT`, `ORACLE_INTEGRATION`, `ORACLE_API_CONSOLE`, `ASK_VEYRA`, `PII_ADMIN`, `REPORTS`, `AUDIT_TRAIL`, `RISK_MANAGEMENT`, `ROLES_CATALOG`, `USERS_LIST` | UI sidebar scopes down to `dashboard`, `user-management`, `settings`, `command-center`, `pii-protection` (approved UX simplification) | Global Admin + Tenant-Scoped |
| `AUDIT_MANAGER` | `ASK_VEYRA`, `USERS_LIST`, `ROLES_CATALOG`, `AUDIT_TRAIL`, `RISK_MANAGEMENT`, `REPORTS`, `SECURITY_READ` | All `/admin/*`, `/security/*`, `/database/*`, `/command-center/*`, `/users` mutations | Tenant-Scoped (`environment_host`) |
| `AUDIT_SUPERVISOR` | `USERS_LIST`, `ROLES_CATALOG`, `AUDIT_TRAIL`, `RISK_MANAGEMENT`, `REPORTS`, `SECURITY_READ` | **Explicitly denied** from `/api/chat`, `/api/ai/universal-query`, and **all 31** `TOOL_DESCRIPTORS`, plus admin routes | Tenant-Scoped (`environment_host`) |
| `AUDIT_USER` | `REPORTS` | Restricted strictly to Reports & Access Certification endpoints/views; denied from AI, Dashboards (Manager/Supervisor), Users, Roles, Catalogs, Audit, Controls | Report-Scoped (`reportDbService`) + Tenant-Scoped |
| `SECURITY_ANALYST` | `ASK_VEYRA`, `USERS_LIST`, `ROLES_CATALOG`, `AUDIT_TRAIL`, `RISK_MANAGEMENT`, `REPORTS`, `SECURITY_READ` | Admin, Command Center, PII Admin, Schema APIs | Tenant-Scoped |
| `COMPLIANCE_OFFICER` | `USERS_LIST`, `ROLES_CATALOG`, `AUDIT_TRAIL`, `RISK_MANAGEMENT`, `REPORTS`, `SECURITY_READ` | Ask VEYRA (`/api/chat`, `/api/ai/universal-query`), Admin routes | Tenant-Scoped |
| `VIEWER` | `REPORTS`, `AUDIT_TRAIL`, `SECURITY_READ` | Ask VEYRA, Users Directory, Controls/Incidents write/read, Admin routes | Read-Only Reports & Audit |

---

## 2. Core Route Guard & Data Scope Contracts

| Functional Area | Endpoints | Middleware Guard | Data Scope & Object Controls |
|---|---|---|---|
| **Ask VEYRA Chat** | `POST /api/chat` | `requireAskVeyra` | Denies `AUDIT_SUPERVISOR` even with `ALL`/`ASK_VEYRA`; allows `SITE_ADMIN`, `ALL`, `ASK_VEYRA`. Injects server `ToolCallerContext` from `res.locals`. |
| **Universal Text-to-SQL** | `POST /api/ai/universal-query` | `requireAuth`, `requireAskVeyra` *(hardened in VEYRA-601)* | Same Ask VEYRA guard + AST SQL read-only/table/column/function allowlists. |
| **Investigation Snapshots** | `POST /api/investigations`, `GET /api/investigations/:id` | `requireAuth` + object owner/admin check *(hardened in VEYRA-601)* | Object-level ownership: only `snapshot.user === res.locals.email` or `SITE_ADMIN` may read `GET /api/investigations/:id` (`403 FORBIDDEN` otherwise). |
| **Audit Trail** | `GET /api/audit/products`, `GET /api/audit`, `POST /api/audit/query`, `POST /api/audit/sync*` | `requirePrivilege(['AUDIT_TRAIL', 'AUDIT_READ'])` | Denies callers without audit privileges (e.g. `AUDIT_USER`). |
| **Sync Status vs. Full Sync** | `GET /api/admin/sync/status` vs. `POST /api/admin/sync/full`, `/roles`, `/domain/:domain` | Status: `requireAuth` (approved read-only); Sync mutations: `requireAdmin` + rate limiter | **Approved asymmetry:** read-only status indicator accessible to any signed-in user; sync triggers restricted to `SITE_ADMIN`. |
| **Privilege Catalogs** | `GET /api/catalog/users-by-privilege`, `GET /api/catalog/privileges-by-user`, `/privilege-roles`, `/roles/*` | `requirePrivilege(['ROLES_CATALOG', 'ROLE_READ', 'PRIVILEGE_READ'])` *(hardened in VEYRA-601)* | Prevents unprivileged roles (e.g., `AUDIT_USER`) from enumerating user/role privilege mappings directly. |
| **Reports** | `GET/POST /api/reports*`, `GET /api/reports/:id`, `/reports/:id/download` | `requireReportsDashboard` + `reportDbService` scope | Object-level visibility filtering by `userId` / `email` / role inside `reportDbService`. |
| **Users Management** | `POST/PUT/DELETE /api/users*`, `/api/admin/users*` | `requirePrivilege('USER_MANAGEMENT')` + `preventPrivilegeEscalation` + `preventSelfModification` | Prevents self-deletion/demotion and non-`SITE_ADMIN` elevation to `SITE_ADMIN`. |

---

## 3. Ask VEYRA Tool Dispatcher Policy (All 31 Tools)

All 31 allowlisted tools registered in `backend/src/tools/index.ts` and `TOOL_DESCRIPTORS` (`backend/src/tools/dispatcher.ts`) share:
- **`requiredPermissions`:** `['ASK_VEYRA', 'ALL']`
- **`deniedRoles`:** `['AUDIT_SUPERVISOR']`
- **Caller Trust Source:** Strictly authenticated server `res.locals` (`ToolCallerContext`) — client body overrides and model-extracted parameters (`role`, `isAdmin`, `permissions`) cannot elevate privilege or bypass authorization.

---

## 4. Documented & Approved Asymmetries

1. **`GET /api/admin/sync/status` (`requireAuth`) vs `POST /api/admin/sync/full` (`requireAdmin`)**: Approved so UI banners can display sync freshness to all authenticated users while preventing non-admins from triggering background syncs.
2. **`SITE_ADMIN` UI Navigation Scope (`frontend/src/utils/authorization.ts`)**: `SITE_ADMIN` intentionally sees only administrative pages (`dashboard`, `user-management`, `settings`, `command-center`, `pii-protection`) in the UI navigation while remaining authorized across backend APIs via `isAdmin` / `ALL`.
3. **`AUDIT_SUPERVISOR` Exclusion (`requireAskVeyra` + `TOOL_DESCRIPTORS` + `canAccessPage`)**: Explicitly denied across `/api/chat`, `/api/ai/universal-query`, all 31 dispatcher tools, and the frontend `assistant` page even if `ASK_VEYRA` were misassigned.
4. **Hardened in VEYRA-601**:
   - Added `requireAskVeyra` to `POST /api/ai/universal-query`.
   - Added `requirePrivilege(['ROLES_CATALOG', 'ROLE_READ', 'PRIVILEGE_READ'])` to `GET /api/catalog/users-by-privilege` and `GET /api/catalog/privileges-by-user`.
   - Added owner-or-admin object-level authorization (`403 FORBIDDEN`) to `GET /api/investigations/:id`.
   - Mirrored explicit `AUDIT_SUPERVISOR` exclusion on `assistant` inside `frontend/src/utils/authorization.ts`.
