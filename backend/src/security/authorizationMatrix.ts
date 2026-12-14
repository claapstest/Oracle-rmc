/**
 * VEYRA-601: Canonical Route, Tool, Role, and Data-Scope Authorization Matrix
 *
 * Single machine-verifiable specification mapping:
 *   1. Built-in VEYRA roles & their canonical default privileges.
 *   2. Every backend API route in `backend/src/routes/api.ts` -> guard middleware,
 *      allowed/denied roles, data scope (`TENANT`, `OWNER_OR_ADMIN`, `GLOBAL_ADMIN`),
 *      401/403 error contract, and corresponding frontend page (`canAccessPage`).
 *   3. Every Ask VEYRA tool descriptor -> required permissions, denied roles, and
 *      tenant/object scope.
 *   4. Documented admin bypasses & intentional asymmetries.
 */

export type BuiltInRoleCode =
  | 'SITE_ADMIN'
  | 'AUDIT_MANAGER'
  | 'AUDIT_SUPERVISOR'
  | 'AUDIT_USER'
  | 'SECURITY_ANALYST'
  | 'COMPLIANCE_OFFICER'
  | 'VIEWER';

export type DataScopeType =
  | 'PUBLIC_AUTH'
  | 'SELF_SESSION'
  | 'TENANT_SCOPED'
  | 'OWNER_OR_ADMIN'
  | 'REPORT_SCOPE_AND_TENANT'
  | 'GLOBAL_ADMIN';

export interface RouteAuthPolicyEntry {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  guard: string;
  requiredPrivileges: string[];
  deniedRoles: BuiltInRoleCode[];
  adminBypass: boolean;
  dataScope: DataScopeType;
  frontendPages: string[];
  asymmetryNote?: string;
}

export const BUILT_IN_ROLE_CAPABILITIES: Record<
  BuiltInRoleCode,
  { privileges: string[]; deniedRoutesOrTools: string[]; scopeSummary: string }
> = {
  SITE_ADMIN: {
    privileges: [
      'ALL', 'USER_MANAGEMENT', 'USERS_LIST', 'ROLES_CATALOG', 'AUDIT_TRAIL',
      'RISK_MANAGEMENT', 'REPORTS', 'ORACLE_INTEGRATION', 'ORACLE_API_CONSOLE',
      'ASK_VEYRA', 'SECURITY_READ', 'SECURITY_WRITE', 'PII_ADMIN'
    ],
    deniedRoutesOrTools: [],
    scopeSummary: 'Full tenant + administrative system access; frontend UI intentionally scopes navigation to admin console tabs.'
  },
  AUDIT_MANAGER: {
    privileges: ['ASK_VEYRA', 'USERS_LIST', 'ROLES_CATALOG', 'AUDIT_TRAIL', 'RISK_MANAGEMENT', 'REPORTS', 'SECURITY_READ'],
    deniedRoutesOrTools: ['/admin/sync/full', '/admin/oracle/*', '/admin/pii/*', '/admin/users*', '/command-center/*', '/database/*', '/ai/universal-traces', '/security/*'],
    scopeSummary: 'Full tenant audit, risk, catalog, certification, reporting, and Ask VEYRA AI tools.'
  },
  AUDIT_SUPERVISOR: {
    privileges: ['USERS_LIST', 'ROLES_CATALOG', 'AUDIT_TRAIL', 'RISK_MANAGEMENT', 'REPORTS', 'SECURITY_READ'],
    deniedRoutesOrTools: ['/chat', '/ai/universal-query', 'ALL_ASK_VEYRA_TOOLS', '/admin/sync/full', '/admin/oracle/*', '/admin/pii/*', '/command-center/*'],
    scopeSummary: 'Oversight, audit trail, risk, catalog & reporting; explicitly blocked from Ask VEYRA AI assistant & all 31 dispatcher tools.'
  },
  AUDIT_USER: {
    privileges: ['REPORTS'],
    deniedRoutesOrTools: ['/chat', '/ai/universal-query', '/audit*', '/risk/controls*', '/risk/incidents*', '/risk/access-requests*', '/users*', '/roles*', '/catalog/*', '/dashboard/audit-manager*', '/dashboard/audit-supervisor*', '/admin/sync/full'],
    scopeSummary: 'Restricted strictly to Reports & Access Certification views scoped by authorized report ownership/visibility.'
  },
  SECURITY_ANALYST: {
    privileges: ['ASK_VEYRA', 'USERS_LIST', 'ROLES_CATALOG', 'AUDIT_TRAIL', 'RISK_MANAGEMENT', 'REPORTS', 'SECURITY_READ'],
    deniedRoutesOrTools: ['/admin/*', '/command-center/*', '/database/*', '/security/*'],
    scopeSummary: 'Ask VEYRA AI + risk, audit, user & role catalog reads.'
  },
  COMPLIANCE_OFFICER: {
    privileges: ['USERS_LIST', 'ROLES_CATALOG', 'AUDIT_TRAIL', 'RISK_MANAGEMENT', 'REPORTS', 'SECURITY_READ'],
    deniedRoutesOrTools: ['/chat', '/ai/universal-query', '/admin/*', '/command-center/*'],
    scopeSummary: 'Risk, audit, user & role oversight without Ask VEYRA privilege.'
  },
  VIEWER: {
    privileges: ['REPORTS', 'AUDIT_TRAIL', 'SECURITY_READ'],
    deniedRoutesOrTools: ['/chat', '/ai/universal-query', '/users*', '/risk/controls*', '/admin/*'],
    scopeSummary: 'Read-only reports and audit trail within tenant.'
  }
};

export const ROUTE_AUTHORIZATION_MATRIX: RouteAuthPolicyEntry[] = [
  // Public Authentication & Discovery
  { method: 'GET', path: '/auth/provider', guard: 'public', requiredPrivileges: [], deniedRoles: [], adminBypass: false, dataScope: 'PUBLIC_AUTH', frontendPages: ['login'] },
  { method: 'GET', path: '/auth/config', guard: 'public', requiredPrivileges: [], deniedRoles: [], adminBypass: false, dataScope: 'PUBLIC_AUTH', frontendPages: ['login'] },
  { method: 'GET', path: '/.well-known/jwks.json', guard: 'public', requiredPrivileges: [], deniedRoles: [], adminBypass: false, dataScope: 'PUBLIC_AUTH', frontendPages: [] },
  { method: 'GET', path: '/auth/entra/start', guard: 'public', requiredPrivileges: [], deniedRoles: [], adminBypass: false, dataScope: 'PUBLIC_AUTH', frontendPages: ['login'] },
  { method: 'POST', path: '/auth/entra/callback', guard: 'public+rateLimit+zod', requiredPrivileges: [], deniedRoles: [], adminBypass: false, dataScope: 'PUBLIC_AUTH', frontendPages: ['login'] },
  { method: 'POST', path: '/auth/login', guard: 'public+rateLimit+zod', requiredPrivileges: [], deniedRoles: [], adminBypass: false, dataScope: 'PUBLIC_AUTH', frontendPages: ['login'] },
  { method: 'POST', path: '/auth/logout', guard: 'public+zod', requiredPrivileges: [], deniedRoles: [], adminBypass: false, dataScope: 'SELF_SESSION', frontendPages: ['*'] },
  { method: 'POST', path: '/auth/reset-password', guard: 'public+rateLimit+zod', requiredPrivileges: [], deniedRoles: [], adminBypass: false, dataScope: 'SELF_SESSION', frontendPages: ['login'] },

  // Authenticated Session / Self
  { method: 'GET', path: '/auth/status', guard: 'requireAuth', requiredPrivileges: [], deniedRoles: [], adminBypass: true, dataScope: 'SELF_SESSION', frontendPages: ['*'] },
  { method: 'POST', path: '/auth/refresh', guard: 'requireAuth', requiredPrivileges: [], deniedRoles: [], adminBypass: true, dataScope: 'SELF_SESSION', frontendPages: ['*'] },
  { method: 'GET', path: '/capabilities', guard: 'requireAuth', requiredPrivileges: [], deniedRoles: [], adminBypass: true, dataScope: 'SELF_SESSION', frontendPages: ['*'] },
  { method: 'POST', path: '/investigations', guard: 'requireAuth', requiredPrivileges: [], deniedRoles: [], adminBypass: true, dataScope: 'OWNER_OR_ADMIN', frontendPages: ['assistant'] },
  {
    method: 'GET',
    path: '/investigations/:id',
    guard: 'requireAuth+ownerOrAdmin',
    requiredPrivileges: [],
    deniedRoles: [],
    adminBypass: true,
    dataScope: 'OWNER_OR_ADMIN',
    frontendPages: ['assistant'],
    asymmetryNote: 'VEYRA-601 hardened GET /investigations/:id with object-level snapshot.user === res.locals.email or SITE_ADMIN check (403 on cross-user access).'
  },

  // Ask VEYRA AI Assistant & Text-to-SQL
  {
    method: 'POST',
    path: '/chat',
    guard: 'requireAskVeyra',
    requiredPrivileges: ['ASK_VEYRA', 'ALL'],
    deniedRoles: ['AUDIT_SUPERVISOR', 'AUDIT_USER'],
    adminBypass: true,
    dataScope: 'TENANT_SCOPED',
    frontendPages: ['assistant']
  },
  {
    method: 'POST',
    path: '/ai/universal-query',
    guard: 'requireAuth+requireAskVeyra',
    requiredPrivileges: ['ASK_VEYRA', 'ALL'],
    deniedRoles: ['AUDIT_SUPERVISOR', 'AUDIT_USER'],
    adminBypass: true,
    dataScope: 'TENANT_SCOPED',
    frontendPages: ['assistant'],
    asymmetryNote: 'VEYRA-601 aligned with POST /chat by adding requireAskVeyra alongside requireAuth.'
  },
  { method: 'GET', path: '/ai/universal-traces', guard: 'requireAdmin', requiredPrivileges: ['ALL'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: [] },

  // Dashboards
  { method: 'GET', path: '/dashboard/audit-manager', guard: 'requireAuditManagerDashboard', requiredPrivileges: ['AUDIT_READ', 'AUDIT_TRAIL', 'SECURITY_READ', 'RISK_READ', 'RISK_MANAGEMENT', 'ROLES_CATALOG', 'USERS_LIST'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['dashboard'] },
  { method: 'GET', path: '/dashboard/metrics', guard: 'requireAuditManagerDashboard', requiredPrivileges: ['AUDIT_READ', 'AUDIT_TRAIL', 'SECURITY_READ', 'RISK_READ', 'RISK_MANAGEMENT', 'ROLES_CATALOG', 'USERS_LIST'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['dashboard'] },
  { method: 'GET', path: '/audit-manager/dashboard', guard: 'requireAuditManagerDashboard', requiredPrivileges: ['AUDIT_READ', 'AUDIT_TRAIL', 'SECURITY_READ', 'RISK_READ', 'RISK_MANAGEMENT', 'ROLES_CATALOG', 'USERS_LIST'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['dashboard'] },
  { method: 'GET', path: '/overview/stats', guard: 'requireAuditManagerDashboard', requiredPrivileges: ['AUDIT_READ', 'AUDIT_TRAIL', 'SECURITY_READ', 'RISK_READ', 'RISK_MANAGEMENT', 'ROLES_CATALOG', 'USERS_LIST'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['dashboard'] },
  { method: 'GET', path: '/dashboard/risk-trend', guard: 'requireAuditManagerDashboard', requiredPrivileges: ['AUDIT_READ', 'AUDIT_TRAIL', 'SECURITY_READ', 'RISK_READ', 'RISK_MANAGEMENT', 'ROLES_CATALOG', 'USERS_LIST'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['dashboard'] },
  { method: 'GET', path: '/dashboard/product-activity', guard: 'requireAuditManagerDashboard', requiredPrivileges: ['AUDIT_READ', 'AUDIT_TRAIL', 'SECURITY_READ', 'RISK_READ', 'RISK_MANAGEMENT', 'ROLES_CATALOG', 'USERS_LIST'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['dashboard'] },
  { method: 'GET', path: '/dashboard/history', guard: 'requireAuditSupervisorDashboard', requiredPrivileges: ['AUDIT_READ', 'AUDIT_TRAIL', 'SECURITY_READ', 'RISK_READ', 'RISK_MANAGEMENT', 'ROLES_CATALOG', 'USERS_LIST'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['dashboard'] },
  { method: 'GET', path: '/dashboard/audit-supervisor', guard: 'requireAuditSupervisorDashboard', requiredPrivileges: ['AUDIT_READ', 'AUDIT_TRAIL', 'SECURITY_READ', 'RISK_READ', 'RISK_MANAGEMENT', 'ROLES_CATALOG', 'USERS_LIST'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['dashboard'] },
  { method: 'GET', path: '/audit-supervisor/dashboard', guard: 'requireAuditSupervisorDashboard', requiredPrivileges: ['AUDIT_READ', 'AUDIT_TRAIL', 'SECURITY_READ', 'RISK_READ', 'RISK_MANAGEMENT', 'ROLES_CATALOG', 'USERS_LIST'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['dashboard'] },
  { method: 'GET', path: '/supervisor/dashboard', guard: 'requireAuditSupervisorDashboard', requiredPrivileges: ['AUDIT_READ', 'AUDIT_TRAIL', 'SECURITY_READ', 'RISK_READ', 'RISK_MANAGEMENT', 'ROLES_CATALOG', 'USERS_LIST'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['dashboard'] },
  { method: 'GET', path: '/supervisor/metrics', guard: 'requireAuditSupervisorDashboard', requiredPrivileges: ['AUDIT_READ', 'AUDIT_TRAIL', 'SECURITY_READ', 'RISK_READ', 'RISK_MANAGEMENT', 'ROLES_CATALOG', 'USERS_LIST'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['dashboard'] },
  { method: 'GET', path: '/dashboard/audit-supervisor/db/summary', guard: 'requireAuditSupervisorDashboard', requiredPrivileges: ['AUDIT_READ', 'AUDIT_TRAIL', 'SECURITY_READ', 'RISK_READ', 'RISK_MANAGEMENT', 'ROLES_CATALOG', 'USERS_LIST'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['dashboard'] },
  { method: 'GET', path: '/dashboard/audit-supervisor/db/risk', guard: 'requireAuditSupervisorDashboard', requiredPrivileges: ['AUDIT_READ', 'AUDIT_TRAIL', 'SECURITY_READ', 'RISK_READ', 'RISK_MANAGEMENT', 'ROLES_CATALOG', 'USERS_LIST'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['dashboard'] },
  { method: 'GET', path: '/dashboard/audit-supervisor/db/reports', guard: 'requireAuditSupervisorDashboard', requiredPrivileges: ['AUDIT_READ', 'AUDIT_TRAIL', 'SECURITY_READ', 'RISK_READ', 'RISK_MANAGEMENT', 'ROLES_CATALOG', 'USERS_LIST'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['dashboard'] },
  { method: 'GET', path: '/dashboard/audit-supervisor/db/audit', guard: 'requireAuditSupervisorDashboard', requiredPrivileges: ['AUDIT_READ', 'AUDIT_TRAIL', 'SECURITY_READ', 'RISK_READ', 'RISK_MANAGEMENT', 'ROLES_CATALOG', 'USERS_LIST'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['dashboard'] },
  { method: 'GET', path: '/dashboard/audit-supervisor/db/audit-events', guard: 'requireAuditSupervisorDashboard', requiredPrivileges: ['AUDIT_READ', 'AUDIT_TRAIL', 'SECURITY_READ', 'RISK_READ', 'RISK_MANAGEMENT', 'ROLES_CATALOG', 'USERS_LIST'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['dashboard'] },

  // Reports & Reports-Only Dashboard (Object-Level Report Scope Enforced via reportDbService)
  { method: 'GET', path: '/dashboard/reports-only', guard: 'requireReportsDashboard', requiredPrivileges: ['REPORTS', 'REPORTS_READ', 'REPORTS_MANAGE'], deniedRoles: [], adminBypass: true, dataScope: 'REPORT_SCOPE_AND_TENANT', frontendPages: ['dashboard', 'reports'] },
  { method: 'GET', path: '/dashboard/audit-user', guard: 'requireReportsDashboard', requiredPrivileges: ['REPORTS', 'REPORTS_READ', 'REPORTS_MANAGE'], deniedRoles: [], adminBypass: true, dataScope: 'REPORT_SCOPE_AND_TENANT', frontendPages: ['dashboard', 'reports'] },
  { method: 'GET', path: '/audit-user/dashboard', guard: 'requireReportsDashboard', requiredPrivileges: ['REPORTS', 'REPORTS_READ', 'REPORTS_MANAGE'], deniedRoles: [], adminBypass: true, dataScope: 'REPORT_SCOPE_AND_TENANT', frontendPages: ['dashboard', 'reports'] },
  { method: 'GET', path: '/reports/dashboard', guard: 'requireReportsDashboard', requiredPrivileges: ['REPORTS', 'REPORTS_READ', 'REPORTS_MANAGE'], deniedRoles: [], adminBypass: true, dataScope: 'REPORT_SCOPE_AND_TENANT', frontendPages: ['reports'] },
  { method: 'GET', path: '/reports/metrics', guard: 'requireReportsDashboard', requiredPrivileges: ['REPORTS', 'REPORTS_READ', 'REPORTS_MANAGE'], deniedRoles: [], adminBypass: true, dataScope: 'REPORT_SCOPE_AND_TENANT', frontendPages: ['reports'] },
  { method: 'GET', path: '/reports', guard: 'requireReportsDashboard', requiredPrivileges: ['REPORTS', 'REPORTS_READ', 'REPORTS_MANAGE'], deniedRoles: [], adminBypass: true, dataScope: 'REPORT_SCOPE_AND_TENANT', frontendPages: ['reports'] },
  { method: 'POST', path: '/reports', guard: 'requireReportsDashboard', requiredPrivileges: ['REPORTS', 'REPORTS_READ', 'REPORTS_MANAGE'], deniedRoles: [], adminBypass: true, dataScope: 'REPORT_SCOPE_AND_TENANT', frontendPages: ['reports'] },
  { method: 'GET', path: '/reports/db', guard: 'requireReportsDashboard', requiredPrivileges: ['REPORTS', 'REPORTS_READ', 'REPORTS_MANAGE'], deniedRoles: [], adminBypass: true, dataScope: 'REPORT_SCOPE_AND_TENANT', frontendPages: ['reports'] },
  { method: 'GET', path: '/reports/db/:reportId', guard: 'requireReportsDashboard+reportScope', requiredPrivileges: ['REPORTS', 'REPORTS_READ', 'REPORTS_MANAGE'], deniedRoles: [], adminBypass: true, dataScope: 'OWNER_OR_ADMIN', frontendPages: ['reports'] },
  { method: 'GET', path: '/dashboard/reports-only/db/reports', guard: 'requireReportsDashboard', requiredPrivileges: ['REPORTS', 'REPORTS_READ', 'REPORTS_MANAGE'], deniedRoles: [], adminBypass: true, dataScope: 'REPORT_SCOPE_AND_TENANT', frontendPages: ['reports'] },
  { method: 'GET', path: '/reports/:id/download', guard: 'requireReportsDashboard+reportScope', requiredPrivileges: ['REPORTS', 'REPORTS_READ', 'REPORTS_MANAGE'], deniedRoles: [], adminBypass: true, dataScope: 'OWNER_OR_ADMIN', frontendPages: ['reports'] },
  { method: 'GET', path: '/reports/:id', guard: 'requireReportsDashboard+reportScope', requiredPrivileges: ['REPORTS', 'REPORTS_READ', 'REPORTS_MANAGE'], deniedRoles: [], adminBypass: true, dataScope: 'OWNER_OR_ADMIN', frontendPages: ['reports'] },
  { method: 'GET', path: '/reports/role-hierarchy', guard: 'requirePrivilege', requiredPrivileges: ['REPORTS', 'REPORTS_READ'], deniedRoles: [], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['reports'] },
  { method: 'POST', path: '/reports/role-hierarchy/sync', guard: 'requirePrivilege', requiredPrivileges: ['REPORTS', 'REPORTS_READ'], deniedRoles: [], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['reports'] },
  { method: 'GET', path: '/reports/user-access', guard: 'requirePrivilege', requiredPrivileges: ['REPORTS', 'REPORTS_READ'], deniedRoles: [], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['reports'] },
  { method: 'GET', path: '/reports/role-privilege-summary', guard: 'requirePrivilege', requiredPrivileges: ['REPORTS', 'REPORTS_READ', 'ROLES_CATALOG', 'ROLE_READ'], deniedRoles: [], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['reports', 'roles'] },
  { method: 'POST', path: '/reports/role-hierarchy/export-csv', guard: 'requirePrivilege', requiredPrivileges: ['REPORTS', 'REPORTS_READ', 'ROLES_CATALOG', 'ROLE_READ'], deniedRoles: [], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['reports', 'roles'] },
  { method: 'POST', path: '/reports/role-hierarchy/export-xlsx-data', guard: 'requirePrivilege', requiredPrivileges: ['REPORTS', 'REPORTS_READ', 'ROLES_CATALOG', 'ROLE_READ'], deniedRoles: [], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['reports', 'roles'] },

  // Users Directory & User Management
  { method: 'GET', path: '/users', guard: 'requireUsersListAccess', requiredPrivileges: ['USERS_LIST', 'USER_READ', 'USER_MANAGEMENT'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['users'] },
  { method: 'GET', path: '/users/:id', guard: 'requireUsersListAccess', requiredPrivileges: ['USERS_LIST', 'USER_READ', 'USER_MANAGEMENT'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['users'] },
  { method: 'GET', path: '/users/:id/scopes', guard: 'requireUsersListAccess', requiredPrivileges: ['USERS_LIST', 'USER_READ', 'USER_MANAGEMENT'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['users'] },
  { method: 'POST', path: '/users', guard: 'requirePrivilege+preventPrivilegeEscalation', requiredPrivileges: ['USER_MANAGEMENT'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: ['user-management'] },
  { method: 'PUT', path: '/users/:id', guard: 'requirePrivilege+preventPrivilegeEscalation+preventSelfModification', requiredPrivileges: ['USER_MANAGEMENT'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: ['user-management'] },
  { method: 'DELETE', path: '/users/:id', guard: 'requirePrivilege+preventSelfModification', requiredPrivileges: ['USER_MANAGEMENT'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: ['user-management'] },
  { method: 'GET', path: '/admin/users', guard: 'requirePrivilege', requiredPrivileges: ['USER_MANAGEMENT'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: ['user-management'] },
  { method: 'GET', path: '/admin/users/summary', guard: 'requirePrivilege', requiredPrivileges: ['USER_MANAGEMENT'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: ['user-management'] },
  { method: 'POST', path: '/admin/users/toggle-status', guard: 'requirePrivilege', requiredPrivileges: ['USER_MANAGEMENT'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: ['user-management'] },
  { method: 'POST', path: '/admin/users/delete', guard: 'requirePrivilege', requiredPrivileges: ['USER_MANAGEMENT'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: ['user-management'] },
  { method: 'POST', path: '/admin/users/generate-reset-code', guard: 'requirePrivilege', requiredPrivileges: ['USER_MANAGEMENT'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: ['user-management'] },
  { method: 'POST', path: '/admin/users/revoke-reset-code', guard: 'requirePrivilege', requiredPrivileges: ['USER_MANAGEMENT'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: ['user-management'] },

  // Roles & Privilege Catalogs
  { method: 'GET', path: '/roles', guard: 'requirePrivilege', requiredPrivileges: ['ROLES_CATALOG', 'ROLE_READ', 'USER_MANAGEMENT', 'SECURITY_READ'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['roles'] },
  { method: 'GET', path: '/roles/single', guard: 'requirePrivilege', requiredPrivileges: ['ROLES_CATALOG', 'ROLE_READ', 'USER_MANAGEMENT', 'SECURITY_READ'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['roles'] },
  { method: 'GET', path: '/roles/validation', guard: 'requirePrivilege', requiredPrivileges: ['ROLES_CATALOG', 'ROLE_READ'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['roles'] },
  { method: 'GET', path: '/roles/:id', guard: 'requirePrivilege', requiredPrivileges: ['ROLES_CATALOG', 'ROLE_READ', 'USER_MANAGEMENT', 'SECURITY_READ'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['roles'] },
  { method: 'GET', path: '/roles/:name/members', guard: 'requirePrivilege', requiredPrivileges: ['ROLES_CATALOG', 'ROLE_READ', 'USER_MANAGEMENT'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['roles'] },
  { method: 'GET', path: '/roles/:name/hierarchy', guard: 'requirePrivilege', requiredPrivileges: ['ROLES_CATALOG', 'ROLE_READ'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['roles'] },
  { method: 'GET', path: '/roles/:name/privileges', guard: 'requirePrivilege', requiredPrivileges: ['ROLES_CATALOG', 'ROLE_READ'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['roles'] },
  { method: 'GET', path: '/roles/:name/privilege-count', guard: 'requirePrivilege', requiredPrivileges: ['ROLES_CATALOG', 'ROLE_READ', 'REPORTS', 'REPORTS_READ'], deniedRoles: [], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['roles', 'reports'] },
  { method: 'POST', path: '/roles/sync', guard: 'requireAdmin', requiredPrivileges: ['ALL'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: [] },
  { method: 'GET', path: '/privileges', guard: 'requirePrivilege', requiredPrivileges: ['ROLES_CATALOG', 'ROLE_READ', 'PRIVILEGE_READ', 'USER_MANAGEMENT', 'SECURITY_READ'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['roles'] },
  { method: 'GET', path: '/catalog/role-privileges', guard: 'requirePrivilege', requiredPrivileges: ['ORACLE_INTEGRATION', 'ROLES_CATALOG', 'ROLE_READ'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['roles', 'settings'] },
  { method: 'POST', path: '/catalog/role-privileges/sync', guard: 'requirePrivilege', requiredPrivileges: ['ORACLE_INTEGRATION', 'ROLES_CATALOG'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['roles', 'settings'] },
  { method: 'GET', path: '/catalog/role-privileges/roles-by-privilege', guard: 'requirePrivilege', requiredPrivileges: ['ROLES_CATALOG', 'ROLE_READ'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['roles'] },
  { method: 'GET', path: '/catalog/role-privileges/privileges-by-role', guard: 'requirePrivilege', requiredPrivileges: ['ROLES_CATALOG', 'ROLE_READ'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['roles'] },
  {
    method: 'GET',
    path: '/catalog/users-by-privilege',
    guard: 'requirePrivilege',
    requiredPrivileges: ['ROLES_CATALOG', 'ROLE_READ', 'PRIVILEGE_READ'],
    deniedRoles: ['AUDIT_USER'],
    adminBypass: true,
    dataScope: 'TENANT_SCOPED',
    frontendPages: ['roles'],
    asymmetryNote: 'VEYRA-601 tightened from bare requireAuth to requirePrivilege([ROLES_CATALOG, ROLE_READ, PRIVILEGE_READ]).'
  },
  {
    method: 'GET',
    path: '/catalog/privileges-by-user',
    guard: 'requirePrivilege',
    requiredPrivileges: ['ROLES_CATALOG', 'ROLE_READ', 'PRIVILEGE_READ'],
    deniedRoles: ['AUDIT_USER'],
    adminBypass: true,
    dataScope: 'TENANT_SCOPED',
    frontendPages: ['roles'],
    asymmetryNote: 'VEYRA-601 tightened from bare requireAuth to requirePrivilege([ROLES_CATALOG, ROLE_READ, PRIVILEGE_READ]).'
  },
  { method: 'GET', path: '/privilege-roles', guard: 'requirePrivilege', requiredPrivileges: ['ROLES_CATALOG', 'ROLE_READ'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['roles'] },
  { method: 'GET', path: '/privilege-roles/metadata', guard: 'requirePrivilege', requiredPrivileges: ['ROLES_CATALOG', 'ROLE_READ'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['roles'] },
  { method: 'POST', path: '/privilege-roles/sync', guard: 'requireAdmin', requiredPrivileges: ['ALL'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: [] },

  // Audit Trail (requires AUDIT_TRAIL or AUDIT_READ)
  { method: 'GET', path: '/audit/products', guard: 'requirePrivilege', requiredPrivileges: ['AUDIT_TRAIL', 'AUDIT_READ'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['audit'] },
  { method: 'GET', path: '/audit', guard: 'requirePrivilege', requiredPrivileges: ['AUDIT_TRAIL', 'AUDIT_READ'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['audit'] },
  { method: 'POST', path: '/audit/query', guard: 'requirePrivilege', requiredPrivileges: ['AUDIT_TRAIL', 'AUDIT_READ'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['audit'] },
  { method: 'POST', path: '/audit/sync', guard: 'requirePrivilege', requiredPrivileges: ['AUDIT_TRAIL', 'AUDIT_READ'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['audit'] },
  { method: 'POST', path: '/audit/sync/product', guard: 'requirePrivilege', requiredPrivileges: ['AUDIT_TRAIL', 'AUDIT_READ'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['audit'] },

  // Risk Management, Controls, Incidents, Sync Policies & Certifications
  { method: 'GET', path: '/risk/access-requests', guard: 'requirePrivilege', requiredPrivileges: ['RISK_MANAGEMENT', 'RISK_READ'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['risk'] },
  { method: 'GET', path: '/risk/access-requests/:id', guard: 'requirePrivilege', requiredPrivileges: ['RISK_MANAGEMENT', 'RISK_READ'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['risk'] },
  { method: 'GET', path: '/risk/controls', guard: 'requirePrivilege', requiredPrivileges: ['RISK_MANAGEMENT', 'RISK_READ'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['risk-controls'] },
  { method: 'POST', path: '/risk/controls/refresh', guard: 'requirePrivilege', requiredPrivileges: ['RISK_MANAGEMENT', 'RISK_READ'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['risk-controls'] },
  { method: 'GET', path: '/risk/controls/counts', guard: 'requirePrivilege', requiredPrivileges: ['RISK_MANAGEMENT', 'RISK_READ'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['risk-controls'] },
  { method: 'GET', path: '/risk/controls/:id', guard: 'requirePrivilege', requiredPrivileges: ['RISK_MANAGEMENT', 'RISK_READ'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['risk-controls'] },
  { method: 'GET', path: '/risk/controls/:id/incidents', guard: 'requirePrivilege', requiredPrivileges: ['RISK_MANAGEMENT', 'RISK_READ'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['risk-controls'] },
  { method: 'GET', path: '/risk/controls/:id/incidents/facets', guard: 'requirePrivilege', requiredPrivileges: ['RISK_MANAGEMENT', 'RISK_READ'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['risk-controls'] },
  { method: 'GET', path: '/risk/controls/:id/count', guard: 'requirePrivilege', requiredPrivileges: ['RISK_MANAGEMENT', 'RISK_READ'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['risk-controls'] },
  { method: 'GET', path: '/risk/controls/:id/sync-status', guard: 'requirePrivilege', requiredPrivileges: ['RISK_MANAGEMENT', 'RISK_READ'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['risk-controls'] },
  { method: 'POST', path: '/risk/controls/:id/sync', guard: 'requirePrivilege', requiredPrivileges: ['RISK_MANAGEMENT', 'SITE_ADMIN'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['risk-controls'] },
  { method: 'GET', path: '/risk/reports/control-summary', guard: 'requirePrivilege', requiredPrivileges: ['RISK_MANAGEMENT', 'RISK_READ'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['risk-controls'] },
  { method: 'GET', path: '/risk/reports/control-summary/:id', guard: 'requirePrivilege', requiredPrivileges: ['RISK_MANAGEMENT', 'RISK_READ'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['risk-controls'] },
  { method: 'POST', path: '/risk/reports/control-summary/scan', guard: 'requirePrivilege', requiredPrivileges: ['RISK_MANAGEMENT', 'RISK_READ'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['risk-controls'] },
  { method: 'GET', path: '/risk/capabilities', guard: 'requirePrivilege', requiredPrivileges: ['RISK_MANAGEMENT', 'RISK_READ'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['risk-controls'] },
  { method: 'GET', path: '/risk/incidents', guard: 'requirePrivilege', requiredPrivileges: ['RISK_MANAGEMENT', 'RISK_READ'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['risk-controls'] },
  { method: 'GET', path: '/risk/sod', guard: 'requirePrivilege', requiredPrivileges: ['RISK_MANAGEMENT', 'RISK_READ'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['risk-controls'] },
  { method: 'GET', path: '/risk/incidents/top-users', guard: 'requirePrivilege', requiredPrivileges: ['RISK_MANAGEMENT', 'RISK_READ'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['risk-controls'] },
  { method: 'GET', path: '/risk/incidents/top-roles', guard: 'requirePrivilege', requiredPrivileges: ['RISK_MANAGEMENT', 'RISK_READ'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['risk-controls'] },
  { method: 'GET', path: '/sync/policies', guard: 'requirePrivilege', requiredPrivileges: ['SITE_ADMIN', 'SECURITY_ADMIN', 'RISK_MANAGEMENT', 'RISK_READ'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['risk-controls', 'settings'] },
  { method: 'PUT', path: '/sync/policies/:productCode', guard: 'requirePrivilege', requiredPrivileges: ['SITE_ADMIN', 'SECURITY_ADMIN'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: ['settings'] },
  { method: 'POST', path: '/sync/policies/:productCode/run', guard: 'requirePrivilege', requiredPrivileges: ['SITE_ADMIN', 'SECURITY_ADMIN', 'RISK_MANAGEMENT'], deniedRoles: ['AUDIT_USER'], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['risk-controls'] },
  { method: 'GET', path: '/access-certifications', guard: 'requirePrivilege', requiredPrivileges: ['REPORTS', 'REPORTS_READ', 'AUDIT_TRAIL'], deniedRoles: [], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['risk-certificates'] },
  { method: 'GET', path: '/access-certifications/:certificationId/details', guard: 'requirePrivilege', requiredPrivileges: ['REPORTS', 'REPORTS_READ', 'AUDIT_TRAIL'], deniedRoles: [], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['risk-certificates'] },
  { method: 'GET', path: '/risk/certifications', guard: 'requirePrivilege', requiredPrivileges: ['REPORTS', 'REPORTS_READ', 'AUDIT_TRAIL'], deniedRoles: [], adminBypass: true, dataScope: 'TENANT_SCOPED', frontendPages: ['risk-certificates'] },

  // Settings, Command Center & Admin Operational Control Plane
  { method: 'GET', path: '/settings', guard: 'requirePrivilege', requiredPrivileges: ['ORACLE_INTEGRATION'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: ['settings'] },
  { method: 'POST', path: '/settings/test-connection', guard: 'requirePrivilege', requiredPrivileges: ['ORACLE_INTEGRATION'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: ['settings'] },
  { method: 'POST', path: '/settings/toggle-mode', guard: 'requirePrivilege', requiredPrivileges: ['ORACLE_INTEGRATION'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: ['settings'] },
  { method: 'POST', path: '/oracle/refresh-live-data', guard: 'requireAdmin', requiredPrivileges: ['ALL'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: ['settings'] },
  { method: 'GET', path: '/command-center/catalog', guard: 'requirePrivilege', requiredPrivileges: ['ORACLE_API_CONSOLE'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: ['command-center'] },
  { method: 'POST', path: '/command-center/request', guard: 'requirePrivilege', requiredPrivileges: ['ORACLE_API_CONSOLE'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: ['command-center'] },
  { method: 'POST', path: '/command-center/test-connection', guard: 'requirePrivilege', requiredPrivileges: ['ORACLE_API_CONSOLE'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: ['command-center'] },
  { method: 'GET', path: '/command-center/history', guard: 'requirePrivilege', requiredPrivileges: ['ORACLE_API_CONSOLE'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: ['command-center'] },
  { method: 'DELETE', path: '/command-center/history', guard: 'requirePrivilege', requiredPrivileges: ['ORACLE_API_CONSOLE'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: ['command-center'] },
  { method: 'GET', path: '/command-center/saved-requests', guard: 'requirePrivilege', requiredPrivileges: ['ORACLE_API_CONSOLE'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: ['command-center'] },
  { method: 'POST', path: '/command-center/saved-requests', guard: 'requirePrivilege', requiredPrivileges: ['ORACLE_API_CONSOLE'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: ['command-center'] },
  { method: 'DELETE', path: '/command-center/saved-requests/:id', guard: 'requirePrivilege', requiredPrivileges: ['ORACLE_API_CONSOLE'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: ['command-center'] },

  // Sync Status vs Sync Execution (Approved Read/Write Asymmetry)
  {
    method: 'GET',
    path: '/admin/sync/status',
    guard: 'requireAuth',
    requiredPrivileges: [],
    deniedRoles: [],
    adminBypass: true,
    dataScope: 'TENANT_SCOPED',
    frontendPages: ['dashboard', 'settings'],
    asymmetryNote: 'Approved asymmetry: any authenticated user may poll read-only sync status banner; sync mutations require SITE_ADMIN.'
  },
  { method: 'POST', path: '/admin/sync/full', guard: 'requireAdmin', requiredPrivileges: ['ALL'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: ['settings'] },
  { method: 'POST', path: '/admin/sync/roles', guard: 'requireAdmin', requiredPrivileges: ['ALL'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: ['settings'] },
  { method: 'POST', path: '/admin/sync/domain/:domain', guard: 'requireAdmin', requiredPrivileges: ['ALL'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: ['settings'] },

  // Strict Admin-Only Endpoints (`/admin/*`, `/database/*`, `/security/*`)
  { method: 'GET', path: '/dashboard/admin', guard: 'requireAdmin', requiredPrivileges: ['ALL'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: ['dashboard'] },
  { method: 'GET', path: '/dashboard/site-admin', guard: 'requireAdmin', requiredPrivileges: ['ALL'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: ['dashboard'] },
  { method: 'GET', path: '/admin/dashboard', guard: 'requireAdmin', requiredPrivileges: ['ALL'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: ['dashboard'] },
  { method: 'GET', path: '/admin/summary', guard: 'requireAdmin', requiredPrivileges: ['ALL'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: ['dashboard'] },
  { method: 'GET', path: '/admin/oracle/integration', guard: 'requireAdmin', requiredPrivileges: ['ALL'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: ['settings'] },
  { method: 'POST', path: '/admin/oracle/integration', guard: 'requireAdmin', requiredPrivileges: ['ALL'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: ['settings'] },
  { method: 'POST', path: '/admin/oracle/test-connection', guard: 'requireAdmin', requiredPrivileges: ['ALL'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: ['settings'] },
  { method: 'POST', path: '/admin/oracle/sync', guard: 'requireAdmin', requiredPrivileges: ['ALL'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: ['settings'] },
  { method: 'POST', path: '/admin/sessions/cleanup', guard: 'requireAdmin', requiredPrivileges: ['ALL'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: [] },
  { method: 'GET', path: '/admin/pii/policy', guard: 'requireAdmin', requiredPrivileges: ['ALL'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: ['pii-protection'] },
  { method: 'GET', path: '/admin/pii/fields', guard: 'requireAdmin', requiredPrivileges: ['ALL'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: ['pii-protection'] },
  { method: 'POST', path: '/admin/pii/fields', guard: 'requireAdmin', requiredPrivileges: ['ALL'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: ['pii-protection'] },
  { method: 'PUT', path: '/admin/pii/fields/:fieldKey/rule', guard: 'requireAdmin', requiredPrivileges: ['ALL'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: ['pii-protection'] },
  { method: 'DELETE', path: '/admin/pii/fields/:fieldKey', guard: 'requireAdmin', requiredPrivileges: ['ALL'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: ['pii-protection'] },
  { method: 'POST', path: '/admin/pii/preview', guard: 'requireAdmin', requiredPrivileges: ['ALL'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: ['pii-protection'] },
  { method: 'GET', path: '/admin/pii/audit', guard: 'requireAdmin', requiredPrivileges: ['ALL'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: ['pii-protection'] },
  { method: 'GET', path: '/admin/pii/health', guard: 'requireAdmin', requiredPrivileges: ['ALL'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: ['pii-protection'] },
  { method: 'GET', path: '/admin/credentials/health', guard: 'requireAdmin', requiredPrivileges: ['ALL'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: [] },
  { method: 'POST', path: '/admin/credentials/rotate', guard: 'requireAdmin', requiredPrivileges: ['ALL'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: [] },
  { method: 'GET', path: '/admin/locks', guard: 'requireAdmin', requiredPrivileges: ['ALL'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: [] },
  { method: 'POST', path: '/admin/locks/recover-stale', guard: 'requireAdmin', requiredPrivileges: ['ALL'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: [] },
  { method: 'POST', path: '/admin/locks/force-release', guard: 'requireAdmin', requiredPrivileges: ['ALL'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: [] },
  { method: 'GET', path: '/admin/sync/checkpoints', guard: 'requireAdmin', requiredPrivileges: ['ALL'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: [] },
  { method: 'GET', path: '/admin/sync/quarantine', guard: 'requireAdmin', requiredPrivileges: ['ALL'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: [] },
  { method: 'POST', path: '/admin/sync/quarantine/:id/resolve', guard: 'requireAdmin', requiredPrivileges: ['ALL'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: [] },
  { method: 'GET', path: '/admin/sync/snapshots', guard: 'requireAdmin', requiredPrivileges: ['ALL'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: ['settings'] },
  { method: 'POST', path: '/admin/sync/snapshots/rollback', guard: 'requireAdmin', requiredPrivileges: ['ALL'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: ['settings'] },
  { method: 'GET', path: '/admin/security/rate-limits', guard: 'requireAdmin', requiredPrivileges: ['ALL'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: [] },
  { method: 'POST', path: '/admin/users/:email/unlock', guard: 'requireAdmin', requiredPrivileges: ['ALL'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: [] },
  { method: 'POST', path: '/admin/security/rate-limits/reset', guard: 'requireAdmin', requiredPrivileges: ['ALL'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: [] },
  { method: 'GET', path: '/admin/security/secrets-status', guard: 'requireAdmin', requiredPrivileges: ['ALL'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: [] },
  { method: 'POST', path: '/admin/security/rotate-secret', guard: 'requireAdmin', requiredPrivileges: ['ALL'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: [] },
  { method: 'GET', path: '/database/schema', guard: 'requireAdmin', requiredPrivileges: ['ALL'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: [] },
  { method: 'POST', path: '/database/schema/refresh', guard: 'requireAdmin', requiredPrivileges: ['ALL'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: [] },
  { method: 'GET', path: '/database/relationships', guard: 'requireAdmin', requiredPrivileges: ['ALL'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: [] },
  { method: 'GET', path: '/security/crypto-health', guard: 'requireAdmin', requiredPrivileges: ['ALL'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: [] },
  { method: 'GET', path: '/security/ingestion-status', guard: 'requireAdmin', requiredPrivileges: ['ALL'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: [] },
  { method: 'GET', path: '/security/sync-monitor', guard: 'requireAdmin', requiredPrivileges: ['ALL'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: [] },
  { method: 'GET', path: '/security/sync-history', guard: 'requireAdmin', requiredPrivileges: ['ALL'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: [] },
  { method: 'GET', path: '/security/sync-alerts', guard: 'requireAdmin', requiredPrivileges: ['ALL'], deniedRoles: ['AUDIT_MANAGER', 'AUDIT_SUPERVISOR', 'AUDIT_USER'], adminBypass: true, dataScope: 'GLOBAL_ADMIN', frontendPages: [] }
];
