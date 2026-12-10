/**
 * SECURITY_INSIGHT: targeted, read-only answers for Ask VEYRA questions that the general list/statistics
 * tools answered with the wrong population (e.g. "inactive users who still have roles" returned every user).
 * Every figure comes straight from the synced PostgreSQL tables or the live Oracle audit API.
 */
import { query } from '../db.js';
import { oracleService } from '../services/oracleService.js';
import { userRoleRawDbService } from '../services/userRoleRawDbService.js';
import { userAccessReportService } from '../services/userAccessReportService.js';
import type { ToolExecutionResult } from './index.js';

export type InsightKind =
  | 'PRIVILEGE_COUNT'
  | 'CUSTOM_ROLES'
  | 'INCIDENT_STATUS'
  | 'INACTIVE_USERS_WITH_ROLES'
  | 'ACTIVE_USERS_WITHOUT_ROLES'
  | 'TOP_USERS_BY_ROLES'
  | 'TOP_ROLES_BY_USERS'
  | 'BUSINESS_UNIT_USERS'
  | 'USERS_BY_ATTRIBUTE'
  | 'PRIORITY_CONTROLS'
  | 'CERT_COMPLETION'
  | 'USERS_BY_MODULE'
  | 'SECURITY_CHANGES'
  | 'SOD_CONFLICTS';

export interface InsightParams {
  insight: InsightKind;
  module?: string;
  businessUnit?: string;
  days?: number;
  eventFilter?: 'ROLE_ADD' | 'ROLE_REMOVE' | 'ROLE_ANY' | 'ALL';
  order?: 'ASC' | 'DESC';
  limit?: number;
  status?: 'OPEN' | 'CLOSED' | 'ALL';
  scope?: string;
  /** USERS_BY_ATTRIBUTE: which HR field, and the value to match (omit for a breakdown). */
  attribute?: string;
  value?: string;
  department?: string;
  job?: string;
  location?: string;
  manager?: string;
  /** SECURITY_CHANGES: who made the change, and which role changed. */
  actor?: string;
  roleName?: string;
  roleCode?: string;
}

const FALLBACK_HOST = 'eiiv-dev14.fa.us6.oraclecloud.com';
const host = () => userRoleRawDbService.getHost();
const HOST_CLAUSE = `(environment_host = $1 OR environment_host = '${FALLBACK_HOST}')`;

function result(params: any, success: boolean, data: any, error?: string): ToolExecutionResult {
  return {
    tool: 'securityInsight',
    parameters: params,
    dataSource: oracleService.getModeInfo().dataSource,
    timestamp: new Date().toISOString(),
    success,
    status: success ? 'success' : 'failed',
    data: success ? data : undefined,
    error: success ? undefined : error,
    integrationRequired: false,
    ambiguous: false,
  };
}

const n = (v: any) => Number(v || 0);
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

// ---------------------------------------------------------------------------------------------------------
let privilegeCountCache: { at: number; value: any } | null = null;
async function privilegeCount() {
  if (privilegeCountCache && Date.now() - privilegeCountCache.at < 10 * 60 * 1000) return privilegeCountCache.value;
  const [distinct, sums] = await Promise.all([
    query(
      `SELECT COUNT(DISTINCT e #>> '{}')::int AS privileges
         FROM oracle_role_privilege_summary s, jsonb_path_query(s.details, '$[*].privilegeCode') e
        WHERE ${HOST_CLAUSE}`,
      [host()]
    ),
    query(
      `SELECT COALESCE(SUM(direct_count),0)::int AS direct, COALESCE(SUM(indirect_count),0)::int AS indirect,
              COUNT(*) FILTER (WHERE total_count > 0)::int AS roles,
              COUNT(*) FILTER (WHERE indirect_count > 0)::int AS roles_inheriting
         FROM oracle_role_privilege_summary WHERE ${HOST_CLAUSE}`,
      [host()]
    ),
  ]);
  const s = sums.rows[0] || {};
  const value = {
    title: 'Privileges in the Catalog',
    privileges: n(distinct.rows[0]?.privileges),
    rolesWithPrivileges: n(s.roles),
    grants: n(s.direct) + n(s.indirect),
    directGrants: n(s.direct),
    inheritedGrants: n(s.indirect),
    rolesInheriting: n(s.roles_inheriting),
  };
  privilegeCountCache = { at: Date.now(), value };
  return value;
}

async function customRoles() {
  // Oracle-delivered roles use the ORA_ prefix; anything else was created in this environment.
  const r = await query(
    `SELECT role_code, role_name, category, module, member_count
       FROM oracle_raw_roles
      WHERE ${HOST_CLAUSE} AND role_code NOT LIKE 'ORA\\_%'
      ORDER BY role_name`,
    [host()]
  );
  const byCategory: Record<string, number> = {};
  for (const x of r.rows) byCategory[x.category || 'Other'] = (byCategory[x.category || 'Other'] || 0) + 1;
  const total = await query(`SELECT COUNT(*)::int c FROM oracle_raw_roles WHERE ${HOST_CLAUSE}`, [host()]);
  return {
    title: 'Custom Roles',
    total: r.rows.length,
    catalogTotal: n(total.rows[0]?.c),
    byCategory,
    table: {
      type: 'roles',
      columns: ['Role Name', 'Role Code', 'Category', 'Module', 'Actions'],
      rows: r.rows.map((x: any) => ({ id: x.role_code, displayName: x.role_name, roleCode: x.role_code, category: x.category, module: x.module })),
    },
  };
}

async function incidentStatus(p: InsightParams) {
  const r = await query(
    `SELECT status, COUNT(*)::int c FROM oracle_incident_rows WHERE ${HOST_CLAUSE} GROUP BY status ORDER BY c DESC`,
    [host()]
  );
  const OPEN = new Set(['ASSIGNED', 'REMEDIATION', 'OPEN', 'NEW', 'IN_PROGRESS']);
  let open = 0, closed = 0;
  const byStatus = r.rows.map((x: any) => {
    const s = String(x.status || 'UNKNOWN').toUpperCase();
    if (OPEN.has(s)) open += n(x.c); else closed += n(x.c);
    return { status: s, count: n(x.c), state: OPEN.has(s) ? 'Open' : 'Closed' };
  });
  return {
    title: p.status === 'CLOSED' ? 'Closed Incidents' : 'Open Incidents',
    focus: p.status || 'OPEN',
    total: open + closed,
    open,
    closed,
    byStatus,
    table: { type: 'incident_status', columns: ['Status', 'State', 'Count'], rows: byStatus.map((x, i) => ({ id: `s${i}`, ...x })) },
  };
}

function userRows(rows: any[]) {
  return rows.map((x: any) => ({
    id: x.username,
    displayName: x.display_name || x.username,
    userName: x.username,
    active: x.is_active === true,
    roles: n(x.assigned_roles_count),
  }));
}
const USER_COLUMNS = ['Display Name', 'User Name', 'Active', 'Roles'];

async function inactiveUsersWithRoles() {
  const r = await query(
    `SELECT username, display_name, is_active, assigned_roles_count FROM oracle_raw_users
      WHERE ${HOST_CLAUSE} AND is_active = false AND COALESCE(assigned_roles_count,0) > 0
      ORDER BY assigned_roles_count DESC, username`,
    [host()]
  );
  return { title: 'Inactive Users Who Still Have Roles', total: r.rows.length, table: { type: 'insight_users', columns: USER_COLUMNS, rows: userRows(r.rows) } };
}

async function activeUsersWithoutRoles() {
  const r = await query(
    `SELECT username, display_name, is_active, assigned_roles_count FROM oracle_raw_users
      WHERE ${HOST_CLAUSE} AND is_active = true AND COALESCE(assigned_roles_count,0) = 0
      ORDER BY username`,
    [host()]
  );
  return { title: 'Active Users Without Roles', total: r.rows.length, table: { type: 'insight_users', columns: USER_COLUMNS, rows: userRows(r.rows) } };
}

async function topUsersByRoles(p: InsightParams) {
  const limit = Math.min(Math.max(p.limit || 25, 1), 200);
  const r = await query(
    `SELECT username, display_name, is_active, assigned_roles_count FROM oracle_raw_users
      WHERE ${HOST_CLAUSE} ORDER BY COALESCE(assigned_roles_count,0) DESC, username LIMIT $2`,
    [host(), limit]
  );
  return { title: `Top ${limit} Users by Number of Roles`, limit, total: r.rows.length, table: { type: 'insight_users', columns: USER_COLUMNS, rows: userRows(r.rows) } };
}

async function topRolesByUsers(p: InsightParams) {
  const limit = Math.min(Math.max(p.limit || 25, 1), 200);
  const r = await query(
    `SELECT role_code, role_name, category, module, COALESCE(member_count,0)::int AS members FROM oracle_raw_roles
      WHERE ${HOST_CLAUSE} ORDER BY COALESCE(member_count,0) DESC, role_name LIMIT $2`,
    [host(), limit]
  );
  return {
    title: `Top ${limit} Roles by Number of Users`,
    limit,
    total: r.rows.length,
    table: {
      type: 'insight_roles',
      columns: ['Role Name', 'Role Code', 'Category', 'Module', 'Users'],
      rows: r.rows.map((x: any) => ({ id: x.role_code, roleName: x.role_name, roleCode: x.role_code, category: x.category, module: x.module, users: n(x.members) })),
    },
  };
}

const PROFILE_ATTRS: Record<string, { field: string; label: string; plural: string }> = {
  BUSINESS_UNIT: { field: 'businessUnit', label: 'Business Unit', plural: 'business units' },
  DEPARTMENT: { field: 'department', label: 'Department', plural: 'departments' },
  JOB: { field: 'job', label: 'Job', plural: 'jobs' },
  LOCATION: { field: 'location', label: 'Location', plural: 'locations' },
  MANAGER: { field: 'manager', label: 'Manager', plural: 'managers' },
};
const PROFILE_COLUMNS = ['Display Name', 'User Name', 'Active', 'Business Unit', 'Department', 'Job', 'Location', 'Manager', 'Roles'];

/**
 * Users by an HR profile field (business unit, department, job, location, manager), from the
 * Oracle User Access report. With a value: the matching users (exact value first, otherwise
 * "contains"). Without one: how users break down across that field.
 */
async function usersByAttribute(p: InsightParams) {
  const attrKey = String(p.attribute || (p.department ? 'DEPARTMENT' : p.job ? 'JOB' : p.location ? 'LOCATION' : p.manager ? 'MANAGER' : 'BUSINESS_UNIT'))
    .toUpperCase().replace(/[\s-]+/g, '_');
  const attr = PROFILE_ATTRS[attrKey] || PROFILE_ATTRS.BUSINESS_UNIT;
  const value = String(p.value ?? p.businessUnit ?? p.department ?? p.job ?? p.location ?? p.manager ?? '').trim();
  const all = await userAccessReportService.getAllDirectoryUsers();
  const withValue = all.filter((u: any) => u[attr.field]);
  const base = { attribute: attrKey, label: attr.label, pluralLabel: attr.plural, totalUsers: all.length, usersWithValue: withValue.length };

  if (!value) {
    const groups = new Map<string, { users: number; active: number }>();
    for (const u of withValue) {
      const g = groups.get(u[attr.field]) || { users: 0, active: 0 };
      g.users++; if (u.active) g.active++;
      groups.set(u[attr.field], g);
    }
    const rows = [...groups.entries()].sort((a, b) => b[1].users - a[1].users)
      .map(([v, g]) => ({ id: v, [attr.field]: v, users: g.users, active: g.active, inactive: g.users - g.active }));
    return {
      ...base, mode: 'BREAKDOWN', title: `Users by ${attr.label}`, groupCount: rows.length,
      top: rows.slice(0, 5).map(r => ({ value: r[attr.field], users: r.users })),
      table: { type: 'insight_breakdown', columns: [attr.label, 'Users', 'Active', 'Inactive'], rows },
    };
  }

  const v = value.toLowerCase();
  // Exact name first, also with the suffix the question may have dropped ("US" -> "US BU").
  const exactNames = [v, `${v} bu`, `${v} business unit`, `${v} department`].filter((x, i, a) => a.indexOf(x) === i);
  let exact: any[] = [];
  for (const name of exactNames) {
    exact = withValue.filter((u: any) => String(u[attr.field]).toLowerCase() === name);
    if (exact.length) break;
  }
  const matched = exact.length ? exact : withValue.filter((u: any) => String(u[attr.field]).toLowerCase().includes(v));
  const matchedValues = [...new Set(matched.map((u: any) => u[attr.field]))];
  const rows = matched.sort((a: any, b: any) => String(a.displayName).localeCompare(String(b.displayName))).map((u: any) => ({
    id: u.userName,
    displayName: u.displayName || u.userName,
    userName: u.userName,
    active: u.active === true,
    businessUnit: u.businessUnit || '—',
    department: u.department || '—',
    job: u.job || '—',
    location: u.location || '—',
    manager: u.manager || '—',
    roles: Array.isArray(u.assignedRoles) ? u.assignedRoles.length : 0,
  }));
  return {
    ...base, mode: 'LIST', title: `Users with ${attr.label} "${value}"`, value, matchedValues,
    total: rows.length, active: rows.filter(r => r.active).length,
    table: { type: 'insight_users', columns: PROFILE_COLUMNS, rows },
  };
}


async function priorityControls() {
  const r = await query(
    `SELECT c.control_id, COALESCE(c.raw_payload->>'Name', c.name) AS name, c.raw_payload->>'Type' AS type,
            COALESCE(NULLIF(c.raw_payload->>'Status',''), c.status) AS status, (c.raw_payload->>'Priority')::int AS priority,
            COALESCE(i.total_incidents,0)::int AS incidents
       FROM oracle_raw_controls c
       LEFT JOIN oracle_control_incidents i ON i.control_id = c.control_id AND i.environment_host = c.environment_host
      WHERE ${HOST_CLAUSE.replace(/environment_host/g, 'c.environment_host')}
      ORDER BY (c.raw_payload->>'Priority')::int NULLS LAST, COALESCE(i.total_incidents,0) DESC`,
    [host()]
  );
  const byPriority: Record<string, number> = {};
  for (const x of r.rows) byPriority[String(x.priority ?? 'Unset')] = (byPriority[String(x.priority ?? 'Unset')] || 0) + 1;
  const top = r.rows.filter((x: any) => x.priority !== null && x.priority <= 2);
  const typeLabel = (t: any) => (String(t) === '173' ? 'Access' : String(t) === '174' ? 'Transaction' : t ? 'Other' : '—');
  return {
    title: 'High Priority Controls',
    total: top.length,
    totalControls: r.rows.length,
    byPriority,
    table: {
      type: 'insight_controls',
      columns: ['Control ID', 'Name', 'Type', 'Status', 'Priority', 'Incidents'],
      rows: top.map((x: any) => ({ id: String(x.control_id), controlId: String(x.control_id), name: x.name, type: typeLabel(x.type), status: x.status || '—', priority: x.priority, incidents: n(x.incidents) })),
    },
  };
}

async function certCompletion(p: InsightParams) {
  const res: any = await oracleService.getAccessCertifications();
  const list = (Array.isArray(res?.data) ? res.data : []).map((c: any) => ({
    id: String(c.certificationId ?? c.id ?? ''),
    name: c.certificationName || c.name || '',
    status: c.status || '',
    complete: c.certificationPercentComplete ?? c.percentComplete ?? null,
    due: c.dueDate || '',
    owner: c.ownerName || '',
  }));
  const withPct = list.filter((c: any) => c.complete !== null && c.complete !== undefined && !Number.isNaN(Number(c.complete)));
  const order = p.order === 'DESC' ? -1 : 1;
  withPct.sort((a: any, b: any) => (Number(a.complete) - Number(b.complete)) * order);
  return {
    title: p.order === 'DESC' ? 'Most Complete Certifications' : 'Least Complete Certifications',
    order: p.order || 'ASC',
    total: list.length,
    ranked: withPct.length,
    table: {
      type: 'insight_certs',
      columns: ['ID', 'Name', 'Status', '% Complete', 'Due Date', 'Owner'],
      rows: withPct.map((c: any) => ({ id: c.id, iD: c.id, name: c.name, status: c.status, complete: `${Number(c.complete)}%`, dueDate: c.due, owner: c.owner })),
    },
    leader: withPct[0] || null,
  };
}

async function usersByModule(p: InsightParams) {
  const mod = String(p.module || '').trim();
  const r = await query(
    `SELECT u.username, u.display_name, u.is_active,
            COUNT(DISTINCT r.role_code)::int AS module_roles,
            string_agg(DISTINCT r.role_name, ', ' ORDER BY r.role_name) AS role_names
       FROM oracle_raw_users u
       JOIN oracle_raw_roles r
         ON LOWER(r.module) = LOWER($2)
        AND (r.environment_host = $1 OR r.environment_host = '${FALLBACK_HOST}')
        AND position('|' || LOWER(r.role_name) || '|' in '|' || LOWER(COALESCE(u.role_names_text,'')) || '|') > 0
      WHERE (u.environment_host = $1 OR u.environment_host = '${FALLBACK_HOST}')
      GROUP BY u.username, u.display_name, u.is_active
      ORDER BY module_roles DESC, u.username`,
    [host(), mod]
  );
  const active = r.rows.filter((x: any) => x.is_active === true).length;
  return {
    title: `Users with ${mod} Roles`,
    module: mod,
    total: r.rows.length,
    active,
    inactive: r.rows.length - active,
    table: {
      type: 'insight_users_module',
      columns: ['Display Name', 'User Name', 'Active', `${mod} Roles`, 'Role Names'],
      rows: r.rows.map((x: any) => ({
        id: x.username,
        displayName: x.display_name || x.username,
        userName: x.username,
        active: x.is_active === true,
        [`${mod} Roles`]: n(x.module_roles),
        roleNames: String(x.role_names || '').slice(0, 240),
      })),
    },
  };
}

const EVENT_LABEL: Record<string, string> = {
  RoleMembershipAdd: 'Role assigned',
  RoleMembershipRemove: 'Role removed',
  PermissionSetGrant: 'Permission granted',
  PermissionSetRevoke: 'Permission revoked',
  PolicyGrant: 'Policy granted',
  PolicyRevoke: 'Policy revoked',
  RoleCreation: 'Role created',
  RoleDeletion: 'Role deleted',
  CreateCredential: 'Credential created',
  DeleteCredential: 'Credential deleted',
};

// Live Oracle security audit pulls, kept in memory for a few minutes so follow-up questions
// ("only removals", "just by X") don't call Oracle again. Nothing is written to the database.
const AUDIT_TTL_MS = 5 * 60 * 1000;
const auditCache = new Map<string, { at: number; value: Promise<any> }>();
function fetchSecurityAudit(fromDate: string, toDate: string): Promise<any> {
  const key = `${fromDate}|${toDate}`;
  const hit = auditCache.get(key);
  if (hit && Date.now() - hit.at < AUDIT_TTL_MS) return hit.value;
  const value = (oracleService.getAuditHistory({
    product: 'Oracle Platform Security Services',
    fromDate,
    toDate,
    pageSize: 500,
    source: 'live',
  } as any) as Promise<any>).then(r => {
    if (!r?.success) auditCache.delete(key);
    return r;
  }, e => {
    auditCache.delete(key);
    throw e;
  });
  auditCache.set(key, { at: Date.now(), value });
  for (const [k, v] of auditCache) if (Date.now() - v.at >= AUDIT_TTL_MS) auditCache.delete(k);
  return value;
}

async function securityChanges(p: InsightParams) {
  // Oracle limits audit queries to 30 days.
  const days = Math.min(Math.max(p.days || 7, 1), 30);
  const to = new Date();
  const from = new Date(Date.now() - (days - 1) * 86400000);
  const live: any = await fetchSecurityAudit(isoDay(from), isoDay(to));
  if (!live?.success) {
    return { title: 'Recent Security Changes', unavailable: true, message: live?.message || 'The Oracle audit service did not respond.', days, total: 0 };
  }
  let logs: any[] = Array.isArray(live.logs) ? live.logs : [];
  // Oracle's event dates can run past the requested window; keep only the asked-for days.
  const fromKey = isoDay(from);
  logs = logs.filter(l => !l.timestamp || String(l.timestamp).slice(0, 10) >= fromKey);
  const f = p.eventFilter || 'ALL';
  if (f === 'ROLE_ADD') logs = logs.filter(l => l.eventType === 'RoleMembershipAdd');
  else if (f === 'ROLE_REMOVE') logs = logs.filter(l => l.eventType === 'RoleMembershipRemove');
  else if (f === 'ROLE_ANY') logs = logs.filter(l => /^RoleMembership/.test(String(l.eventType)));

  // Who made the change (the security log records the actor, not the person who received the role).
  const actor = String(p.actor || '').trim();
  if (actor) {
    const needle = actor.toLowerCase();
    const local = needle.split('@')[0];
    logs = logs.filter(l => {
      const ids = [l.userInternalName, l.userId, l.user, l.username].map(x => String(x || '').toLowerCase());
      return ids.some(x => x && (x.includes(needle) || (local.length > 2 && x.split('@')[0] === local)));
    });
  }

  // Which role changed: resolve a role name to its codes (names repeat across roles).
  let roleCodes: string[] = [];
  let roleLabel: string | undefined;
  const roleRef = String(p.roleName || p.roleCode || '').trim();
  if (roleRef) {
    if (/^[A-Z0-9_]+$/.test(roleRef) && roleRef.includes('_')) {
      roleCodes = [roleRef];
      roleLabel = roleRef;
    } else {
      const res = await userRoleRawDbService.resolveRoleReference(roleRef, 8).catch(() => null);
      const lower = roleRef.toLowerCase();
      const same = (res?.candidates || []).filter(c => String(c.roleName).toLowerCase() === lower);
      const picks = res?.exact ? [res.exact, ...same] : same.length ? same : (res?.candidates || []).slice(0, 5);
      roleCodes = [...new Set(picks.map(c => String(c.roleCode).toUpperCase()))];
      roleLabel = res?.exact?.roleName || picks[0]?.roleName || roleRef;
    }
    const codeSet = new Set(roleCodes);
    logs = logs.filter(l => {
      const m = String(l.description || '').match(/app role\s+([A-Z0-9_]+)/i);
      return !!m && codeSet.has(m[1].toUpperCase());
    });
  }

  logs = [...logs].sort((a, b) => String(b.timestamp || '').localeCompare(String(a.timestamp || '')));

  const byType: Record<string, number> = {};
  const byActor: Record<string, number> = {};
  const byRole: Record<string, number> = {};
  for (const l of logs) {
    const t = EVENT_LABEL[l.eventType] || l.eventType || 'Other';
    byType[t] = (byType[t] || 0) + 1;
    const actor = l.userInternalName || l.userId || l.username || 'Unknown';
    byActor[actor] = (byActor[actor] || 0) + 1;
    const m = String(l.description || '').match(/app role\s+([A-Z0-9_]+)/i);
    if (m) byRole[m[1]] = (byRole[m[1]] || 0) + 1;
  }
  const sortDesc = (o: Record<string, number>) => Object.entries(o).sort((a, b) => b[1] - a[1]);
  return {
    title: f === 'ROLE_ADD' ? 'Recent Role Assignments' : f === 'ROLE_REMOVE' ? 'Recent Role Removals' : 'Recent Security Changes',
    days,
    fromDate: isoDay(from),
    toDate: isoDay(to),
    eventFilter: f,
    actor: actor || undefined,
    roleName: roleLabel,
    roleCodes: roleCodes.length ? roleCodes : undefined,
    total: logs.length,
    oracleTotal: n(live.totalRecords),
    byType: sortDesc(byType).map(([type, count]) => ({ type, count })),
    topActors: sortDesc(byActor).slice(0, 5).map(([user, count]) => ({ user, count })),
    topRoles: sortDesc(byRole).slice(0, 5).map(([role, count]) => ({ role, count })),
    table: {
      type: 'insight_audit',
      columns: ['When', 'Changed By', 'Change', 'Details'],
      rows: logs.slice(0, 500).map((l: any, i: number) => ({
        id: l.id || `e${i}`,
        when: l.timestamp || l.date,
        changedBy: l.userInternalName || l.userId || l.username,
        change: EVENT_LABEL[l.eventType] || l.eventType,
        details: String(l.description || '').replace(/\s+successful in APPLICATION scope$/i, ''),
      })),
    },
  };
}

async function sodConflicts(p: InsightParams) {
  const limit = Math.min(Math.max(p.limit || 50, 1), 500);
  const totals = await query(
    `SELECT COUNT(*)::int incidents,
            COUNT(*) FILTER (WHERE UPPER(status) IN ('ASSIGNED','REMEDIATION'))::int open_incidents,
            COUNT(DISTINCT NULLIF(TRIM(global_user),'')) FILTER (WHERE UPPER(status) IN ('ASSIGNED','REMEDIATION'))::int users,
            COUNT(DISTINCT control_id) FILTER (WHERE UPPER(status) IN ('ASSIGNED','REMEDIATION'))::int controls
       FROM oracle_incident_rows WHERE ${HOST_CLAUSE}`,
    [host()]
  );
  const r = await query(
    `SELECT NULLIF(TRIM(global_user),'') AS user_name, COUNT(*)::int AS incidents, COUNT(DISTINCT control_id)::int AS controls,
            (array_agg(control_name ORDER BY control_name))[1] AS sample_control
       FROM oracle_incident_rows
      WHERE ${HOST_CLAUSE} AND UPPER(status) IN ('ASSIGNED','REMEDIATION') AND NULLIF(TRIM(global_user),'') IS NOT NULL
      GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT $2`,
    [host(), limit]
  );
  const ctl = await query(
    `SELECT control_id, MAX(control_name) AS control_name, COUNT(*)::int AS incidents, COUNT(DISTINCT global_user)::int AS users
       FROM oracle_incident_rows
      WHERE ${HOST_CLAUSE} AND UPPER(status) IN ('ASSIGNED','REMEDIATION')
      GROUP BY control_id ORDER BY 3 DESC LIMIT 5`,
    [host()]
  );
  const t = totals.rows[0] || {};
  return {
    title: 'Users with Open SoD Conflicts',
    openIncidents: n(t.open_incidents),
    totalIncidents: n(t.incidents),
    users: n(t.users),
    controls: n(t.controls),
    topControls: ctl.rows.map((x: any) => ({ controlId: String(x.control_id), name: x.control_name, incidents: n(x.incidents), users: n(x.users) })),
    table: {
      type: 'insight_sod',
      columns: ['User', 'Open Incidents', 'Controls Violated'],
      rows: r.rows.map((x: any) => ({ id: x.user_name, user: x.user_name, openIncidents: n(x.incidents), controlsViolated: n(x.controls) })),
    },
  };
}

// ---------------------------------------------------------------------------------------------------------
export async function securityInsightTool(params: InsightParams): Promise<ToolExecutionResult> {
  try {
    const p = params || ({} as InsightParams);
    let data: any;
    switch (p.insight) {
      case 'PRIVILEGE_COUNT': data = { ...(await privilegeCount()), scope: p.scope ? String(p.scope).toUpperCase() : undefined }; break;
      case 'CUSTOM_ROLES': data = await customRoles(); break;
      case 'INCIDENT_STATUS': data = await incidentStatus(p); break;
      case 'INACTIVE_USERS_WITH_ROLES': data = await inactiveUsersWithRoles(); break;
      case 'ACTIVE_USERS_WITHOUT_ROLES': data = await activeUsersWithoutRoles(); break;
      case 'TOP_USERS_BY_ROLES': data = await topUsersByRoles(p); break;
      case 'TOP_ROLES_BY_USERS': data = await topRolesByUsers(p); break;
      case 'BUSINESS_UNIT_USERS': data = await usersByAttribute({ ...p, attribute: p.attribute || 'BUSINESS_UNIT' }); break;
      case 'USERS_BY_ATTRIBUTE': data = await usersByAttribute(p); break;
      case 'PRIORITY_CONTROLS': data = await priorityControls(); break;
      case 'CERT_COMPLETION': data = await certCompletion(p); break;
      case 'USERS_BY_MODULE': data = await usersByModule(p); break;
      case 'SECURITY_CHANGES': data = await securityChanges(p); break;
      case 'SOD_CONFLICTS': data = await sodConflicts(p); break;
      default: return result(p, false, null, `Unsupported insight "${(p as any).insight}".`);
    }
    return result(p, true, { insight: p.insight, ...data });
  } catch (err) {
    return result(params, false, null, (err as Error).message);
  }
}
