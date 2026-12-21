/**
 * SECURITY_INSIGHT: targeted, read-only answers for Ask VEYRA questions that the general list/statistics
 * tools answered with the wrong population (e.g. "inactive users who still have roles" returned every user).
 * Every figure comes straight from the synced PostgreSQL tables or the live Oracle audit API.
 */
import { query } from '../db.js';
import { oracleService } from '../services/oracleService.js';
import { userRoleRawDbService } from '../services/userRoleRawDbService.js';
import { auditRawDbService } from '../services/auditRawDbService.js';
import { userAccessReportService } from '../services/userAccessReportService.js';
import {
  APPROVED_HIGH_RISK_ROLES,
  APPROVED_HIGH_RISK_NAMES_LOWER,
  APPROVED_HIGH_RISK_CODES_UPPER,
  matchApprovedHighRiskRole,
} from '../services/highRiskRolesConfig.js';
import type { ToolExecutionResult } from './index.js';

export type InsightKind =
  | 'HIGH_RISK_ROLES'
  | 'DUTY_ROLES_BY_MODULE'
  | 'ROLE_ORIGIN_SEARCH'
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
  modules?: string[];
  listRoles?: boolean;
  roleSearch?: string;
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
  fromDate?: string;
  toDate?: string;
  /** SOD_CONFLICTS: one user's or one control's conflicts. */
  username?: string;
  controlId?: string;
  controlName?: string;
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

async function dutyRolesByModule(p: InsightParams) {
  const requested = Array.isArray(p.modules) ? p.modules.map(x => String(x).trim().toUpperCase()).filter(Boolean) : [];
  const res = await query(
    `SELECT role_code, role_name, module FROM oracle_raw_roles
      WHERE environment_host = $1 AND UPPER(TRIM(category)) = 'DUTY'
      ORDER BY module, role_name, role_code`, [host()]);
  const all = res.rows.map((r: any) => ({ roleCode: String(r.role_code || ''), roleName: String(r.role_name || ''), module: String(r.module || '').trim() || '(Unassigned)' }));
  if (!all.length) throw new Error('The synced duty-role catalog is empty or unavailable; module counts cannot be verified.');
  const selected = requested.length ? all.filter((r: any) => requested.includes(r.module.toUpperCase())) : all;
  const counts = new Map<string, number>();
  for (const r of selected) counts.set(r.module, (counts.get(r.module) || 0) + 1);
  const groups = [...counts].map(([module, count]) => ({ module, count })).sort((a, b) => b.count - a.count || a.module.localeCompare(b.module));
  return { groups, roles: p.listRoles ? selected : [], requestedModules: requested, total: selected.length };
}

async function roleOriginSearch(p: InsightParams) {
  const terms = String(p.roleSearch || '').trim().split(/\s+/).filter(Boolean);
  if (!terms.length) throw new Error('A role name is required.');
  const params: string[] = [host(), ...terms.map(term => `%${term.replace(/[\\%_]/g, '\\$&')}%`)];
  const conditions = terms.map((_, i) => `(role_name ILIKE $${i + 2} OR role_code ILIKE $${i + 2})`).join(' AND ');
  const res = await query(`SELECT role_code, role_name FROM oracle_raw_roles WHERE environment_host = $1 AND ${conditions} ORDER BY role_name, role_code`, params);
  return { roles: res.rows.map((r: any) => ({ roleName: r.role_name, roleCode: r.role_code, origin: !r.role_code ? 'Unknown' : /^ORA_/i.test(r.role_code) ? 'Oracle-delivered' : 'Custom' })) };
}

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

  const v = value.toLowerCase().replace(/\s+/g, ' ').trim();
  const asked = String((p as any).valueAsked || '').toLowerCase().replace(/\s+/g, ' ').trim();
  const hasExplicitBuSuffix = /\s+(?:bu|business[\s-]*unit|department)$/.test(asked || v);
  // 1. Exact match on the asked name / requested value first (keeps "US1 BU" and "US1 Business Unit" strictly separate).
  let exact: any[] = asked
    ? withValue.filter((u: any) => String(u[attr.field]).toLowerCase().replace(/\s+/g, ' ').trim() === asked)
    : [];
  if (!exact.length) {
    exact = withValue.filter((u: any) => String(u[attr.field]).toLowerCase().replace(/\s+/g, ' ').trim() === v);
  }
  if (!exact.length && !hasExplicitBuSuffix) {
    // Only expand suffix-less queries ("US1") to matching suffixed values, collecting all exact suffix hits.
    const suffixCandidates = [`${v} bu`, `${v} business unit`, `${v} department`];
    exact = withValue.filter((u: any) => suffixCandidates.includes(String(u[attr.field]).toLowerCase().replace(/\s+/g, ' ').trim()));
  } else if (!exact.length && hasExplicitBuSuffix) {
    // If user wrote "the X business unit" where Oracle literally stores "X" (without suffix), match exact "X" only.
    const bare = (asked || v).replace(/\s+(?:bu|business[\s-]*unit|department)$/, '').trim();
    if (bare) {
      exact = withValue.filter((u: any) => String(u[attr.field]).toLowerCase().replace(/\s+/g, ' ').trim() === bare);
    }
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
  const titleTarget = matchedValues.length === 1 ? matchedValues[0] : value;
  return {
    ...base, mode: 'LIST', title: `Users with ${attr.label} "${titleTarget}": ${rows.length.toLocaleString()}`, value, matchedValues,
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
  let days = Math.min(Math.max(p.days || 7, 1), 30);
  let to = new Date();
  let from = new Date(Date.now() - (days - 1) * 86400000);
  // An explicit range ("01-09-26 to 30-09-26"); Oracle allows at most 30 days per query.
  const isIso = (x?: string) => !!x && /^\d{4}-\d{2}-\d{2}$/.test(x);
  if (isIso(p.fromDate) && isIso(p.toDate) && p.fromDate! <= p.toDate!) {
    // Noon local time, so converting to a UTC day never moves the date.
    from = new Date(`${p.fromDate}T12:00:00`);
    to = new Date(`${p.toDate}T12:00:00`);
    const span = Math.round((to.getTime() - from.getTime()) / 86400000) + 1;
    if (span > 30) from = new Date(to.getTime() - 29 * 86400000);
    days = Math.min(span, 30);
  }
  const live: any = await fetchSecurityAudit(isoDay(from), isoDay(to));
  if (!live?.success) {
    return { title: 'Recent Security Changes', unavailable: true, message: live?.message || 'The Oracle audit service did not respond.', days, total: 0 };
  }
  let logs: any[] = Array.isArray(live.logs) ? live.logs : [];
  // Oracle's event dates can run past the requested window; keep only the asked-for days.
  const fromKey = isoDay(from);
  const toKey = isoDay(to);
  logs = logs.filter(l => !l.timestamp || (String(l.timestamp).slice(0, 10) >= fromKey && String(l.timestamp).slice(0, 10) <= toKey));
  const f = p.eventFilter || 'ALL';
  if (f === 'ROLE_ADD') logs = logs.filter(l => l.eventType === 'RoleMembershipAdd');
  else if (f === 'ROLE_REMOVE') logs = logs.filter(l => l.eventType === 'RoleMembershipRemove');
  else if (f === 'ROLE_ANY') logs = logs.filter(l => /^RoleMembership/.test(String(l.eventType)));

  // Who made the change (the security log records the actor, not the person who received the role).
  const actor = String(p.actor || '').trim();
  const resolvedNeedles = new Set<string>();
  const needle = actor.toLowerCase();
  const local = needle.split('@')[0];
  // "hub integration user" matches Hub_OracleIntegrationUser: every word appears in the name.
  const parts = needle.split(/[^a-z0-9@.]+/).filter(w => w.length > 1);
  if (actor) {
    try {
      const cands = await userRoleRawDbService.findUserCandidates(actor, 20);
      for (const c of cands) {
        if (c.username) resolvedNeedles.add(c.username.toLowerCase());
        if (c.email) resolvedNeedles.add(c.email.toLowerCase());
        if (c.displayName) resolvedNeedles.add(c.displayName.toLowerCase());
      }
    } catch (_) {}
  }

  const matchesActor = (l: any): boolean => {
    if (!actor) return true;
    const ids = [l.userInternalName, l.userId, l.user, l.username, l.userName, l.displayName, l.impersonator]
      .map(x => String(x || '').toLowerCase());
    return ids.some(x => x && (
      x.includes(needle) ||
      (local.length > 2 && x.split('@')[0] === local) ||
      (parts.length > 1 && parts.every(w => x.includes(w))) ||
      Array.from(resolvedNeedles).some(rn => x === rn || x.includes(rn) || (rn.includes('@') && x.split('@')[0] === rn.split('@')[0]))
    ));
  };

  // When querying general audit changes for a specific user (not role-only), also include
  // all synced audit records across all Oracle products in oracle_raw_audit_records, deduplicated.
  if (actor && f === 'ALL' && !p.roleName) {
    try {
      const dbAudit = await auditRawDbService.getRawAuditRecords({
        fromDate: fromKey,
        toDate: toKey,
        pageNumber: 1,
        pageSize: 10000,
      });
      if (Array.isArray(dbAudit?.rawItems) && dbAudit.rawItems.length > 0) {
        const seen = new Set<string>(
          logs.map(l => `${String(l.timestamp || l.date || '').slice(0, 19)}|${String(l.userInternalName || l.userId || l.username || l.userName || '').toLowerCase()}|${String(l.eventType || '').toLowerCase()}|${String(l.description || '').toLowerCase()}`)
        );
        for (const item of dbAudit.rawItems) {
          const ts = String(item.timestamp || item.eventDate || item.date || '');
          if (ts && (ts.slice(0, 10) < fromKey || ts.slice(0, 10) > toKey)) continue;
          if (!matchesActor(item)) continue;
          const actorVal = item.userInternalName || item.userId || item.username || item.userName || '';
          const evtVal = item.eventType || item.action || 'AuditEvent';
          const descVal = item.description || [item.product, item.businessObjectType || item.objectType, item.objectName || item.contextValue].filter(Boolean).join(' · ') || '';
          const dedupKey = `${ts.slice(0, 19)}|${String(actorVal).toLowerCase()}|${String(evtVal).toLowerCase()}|${String(descVal).toLowerCase()}`;
          if (seen.has(dedupKey)) continue;
          seen.add(dedupKey);
          logs.push({
            ...item,
            timestamp: ts || item.timestamp,
            userInternalName: actorVal,
            eventType: evtVal,
            description: descVal,
          });
        }
      }
    } catch (_) {}
  }

  if (actor) {
    logs = logs.filter(matchesActor);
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
    explicitRange: !!(p.fromDate && p.toDate),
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
      rows: logs.slice(0, 5000).map((l: any, i: number) => ({
        id: l.id || `e${i}`,
        when: l.timestamp || l.date,
        changedBy: l.userInternalName || l.userId || l.username,
        change: EVENT_LABEL[l.eventType] || l.eventType,
        details: String(l.description || '').replace(/\s+successful in APPLICATION scope$/i, ''),
      })),
    },
  };
}

/**
 * High-risk roles from the single approved list (8 roles across Critical and High risk levels),
 * counting unique active users holding each role directly or via role inheritance.
 */
async function highRiskRoles() {
  const r = await query(
    `SELECT role_code, role_name, category, module, COALESCE(member_count,0)::int AS members, last_synced_at
       FROM oracle_raw_roles
      WHERE ${HOST_CLAUSE}
        AND (LOWER(TRIM(role_name)) = ANY($2) OR UPPER(TRIM(role_code)) = ANY($3))`,
    [host(), APPROVED_HIGH_RISK_NAMES_LOWER, APPROVED_HIGH_RISK_CODES_UPPER]
  );

  // Build inheritance map: for each approved role name, find all ancestor role names that inherit it
  const ancestorsByApprovedLower = new Map<string, Set<string>>();
  for (const spec of APPROVED_HIGH_RISK_ROLES) {
    ancestorsByApprovedLower.set(spec.roleName.toLowerCase(), new Set([spec.roleName.toLowerCase()]));
  }
  try {
    const hier = await query(
      `WITH RECURSIVE anc AS (
         SELECT child_role_name AS target_child, parent_role_name, child_role_name, 0 AS depth
           FROM oracle_raw_role_hierarchy
          WHERE ${HOST_CLAUSE}
            AND (LOWER(TRIM(child_role_name)) = ANY($2) OR UPPER(TRIM(role_code)) = ANY($3))
         UNION ALL
         SELECT a.target_child, h.parent_role_name, h.child_role_name, a.depth + 1
           FROM oracle_raw_role_hierarchy h
           JOIN anc a ON LOWER(TRIM(h.child_role_name)) = LOWER(TRIM(a.parent_role_name))
          WHERE ${HOST_CLAUSE} AND a.depth < 6
       )
       SELECT DISTINCT target_child, parent_role_name FROM anc`,
      [host(), APPROVED_HIGH_RISK_NAMES_LOWER, APPROVED_HIGH_RISK_CODES_UPPER]
    );
    for (const row of hier.rows) {
      const target = String(row.target_child || '').trim().toLowerCase();
      const parent = String(row.parent_role_name || '').trim().toLowerCase();
      if (!target || !parent) continue;
      if (!ancestorsByApprovedLower.has(target)) ancestorsByApprovedLower.set(target, new Set([target]));
      ancestorsByApprovedLower.get(target)!.add(parent);
    }
  } catch (_) {
    // Gracefully fall back to direct role assignments if hierarchy table is unavailable.
  }

  // Count active users (direct or inherited) per approved role, and deduplicated total usersHolding
  const dir = await userAccessReportService.getAllDirectoryUsers().catch(() => [] as any[]);
  const activeUsers = (dir as any[]).filter((u: any) => u && u.active !== false);
  const perRoleUsers = new Map<string, Set<string>>();
  for (const spec of APPROVED_HIGH_RISK_ROLES) {
    perRoleUsers.set(spec.roleName.toLowerCase(), new Set());
  }
  const allHoldingUsers = new Set<string>();

  for (const u of activeUsers) {
    const uid = String(u.userName || u.id || u.displayName || '').trim().toLowerCase();
    if (!uid) continue;
    const assigned = Array.isArray(u.assignedRoles) ? u.assignedRoles : [];
    for (const ar of assigned) {
      const rName = (typeof ar === 'string' ? ar : (ar?.roleName || ar?.displayName || '')).trim();
      const rCode = (typeof ar === 'string' ? ar : (ar?.roleCode || '')).trim();
      const rNameLow = rName.toLowerCase();
      const directMatch = matchApprovedHighRiskRole(rName, rCode);
      if (directMatch) {
        const key = directMatch.roleName.toLowerCase();
        perRoleUsers.get(key)?.add(uid);
        allHoldingUsers.add(uid);
      }
      for (const [approvedKey, ancestorNames] of ancestorsByApprovedLower.entries()) {
        if (rNameLow && ancestorNames.has(rNameLow)) {
          perRoleUsers.get(approvedKey)?.add(uid);
          allHoldingUsers.add(uid);
        }
      }
    }
  }

  // Match DB catalog rows to the 8 approved roles (preserving exact risk level & order/live counts)
  const dbBySpec = new Map<string, any>();
  let latestSync: Date | null = null;
  for (const row of r.rows) {
    if (row.last_synced_at) {
      const d = new Date(row.last_synced_at);
      if (!isNaN(d.getTime()) && (!latestSync || d > latestSync)) latestSync = d;
    }
    const spec = matchApprovedHighRiskRole(row.role_name, row.role_code);
    if (!spec) continue;
    const key = spec.roleName.toLowerCase();
    if (!dbBySpec.has(key)) dbBySpec.set(key, row);
  }

  const combinedRows = APPROVED_HIGH_RISK_ROLES.map((spec) => {
    const dbRow = dbBySpec.get(spec.roleName.toLowerCase());
    const activeCount = perRoleUsers.get(spec.roleName.toLowerCase())?.size ?? 0;
    const members = activeCount > 0 ? activeCount : (dbRow ? n(dbRow.members) : 0);
    return {
      spec,
      roleCode: dbRow?.role_code || spec.roleCode || '—',
      roleName: dbRow?.role_name || spec.roleName,
      category: dbRow?.category || (spec.roleCode?.endsWith('_ABSTRACT') ? 'Abstract' : 'Job'),
      module: dbRow?.module || '—',
      riskLevel: spec.riskLevel,
      reason: spec.reason,
      members,
      inCatalog: Boolean(dbRow),
    };
  }).sort((a, b) => {
    if (a.spec.riskLevel !== b.spec.riskLevel) return a.spec.riskLevel === 'Critical' ? -1 : 1;
    return b.members - a.members || a.roleName.localeCompare(b.roleName);
  });

  const criticalCount = combinedRows.filter((x) => x.riskLevel === 'Critical').length;
  const highCount = combinedRows.filter((x) => x.riskLevel === 'High').length;
  const dataRefreshDate = latestSync ? latestSync.toISOString().slice(0, 10) : null;

  return {
    title: 'High-Risk Roles',
    definition: 'Approved High-Risk Roles (Critical and High risk levels), counting active users holding each role directly or through inheritance.',
    total: combinedRows.length,
    criticalCount,
    highCount,
    usersHolding: allHoldingUsers.size,
    dataRefreshDate,
    roles: combinedRows.map((x) => ({
      roleCode: x.roleCode,
      roleName: x.roleName,
      riskLevel: x.riskLevel,
      members: x.members,
      inCatalog: x.inCatalog,
    })),
    table: {
      type: 'roles',
      columns: ['Role Name', 'Role Code', 'Module', 'Category', 'Risk Level', 'Users'],
      rows: combinedRows.map((x) => ({
        id: x.roleCode !== '—' ? x.roleCode : x.roleName,
        displayName: x.roleName,
        roleName: x.roleName,
        roleCode: x.roleCode,
        module: x.module,
        category: x.category,
        riskLevel: x.riskLevel,
        users: x.members,
      })),
    },
  };
}

/** One control's conflicting roles: every role raising incidents for that control, plus access points & counts. */
async function controlConflicts(p: InsightParams) {
  const rawRef = String(p.controlId || p.controlName || '').trim().replace(/\s+controls?$/i, '').trim();
  const leadCodeM = rawRef.match(/^(\d{3,6})\s*:\s*(.+)$/);
  const leadCode = leadCodeM?.[1] || (/^\d{3,6}$/.test(rawRef) ? rawRef : '');
  const searchName = (leadCodeM?.[2] || rawRef).trim();

  let ctrlRes = await query(
    `SELECT control_id, name, status
       FROM oracle_raw_controls
      WHERE ${HOST_CLAUSE}
        AND (
          ($2 <> '' AND control_id = $2)
          OR LOWER(name) = LOWER($3)
          OR ($4 <> '' AND name ILIKE $4 || ':%')
          OR name ILIKE '%' || $3 || '%'
        )
      ORDER BY
        CASE
          WHEN $2 <> '' AND control_id = $2 THEN 0
          WHEN LOWER(name) = LOWER($3) THEN 1
          WHEN $4 <> '' AND name ILIKE $4 || ':%' THEN 2
          ELSE 3
        END,
        LENGTH(name) ASC
      LIMIT 1`,
    [host(), /^\d{3,6}$/.test(rawRef) ? rawRef : '', searchName, leadCode]
  );

  let controlId = ctrlRes.rows[0]?.control_id ? String(ctrlRes.rows[0].control_id) : '';
  let controlName = ctrlRes.rows[0]?.name ? String(ctrlRes.rows[0].name) : '';
  const controlStatus = ctrlRes.rows[0]?.status ? String(ctrlRes.rows[0].status) : undefined;

  if (!controlId) {
    const incCtrlRes = await query(
      `SELECT DISTINCT control_id, control_name
         FROM oracle_incident_rows
        WHERE ${HOST_CLAUSE}
          AND (($2 <> '' AND control_id = $2) OR control_name ILIKE '%' || $3 || '%')
        LIMIT 1`,
      [host(), /^\d{3,6}$/.test(rawRef) ? rawRef : '', searchName]
    );
    if (incCtrlRes.rows[0]) {
      controlId = String(incCtrlRes.rows[0].control_id);
      controlName = String(incCtrlRes.rows[0].control_name || rawRef);
    }
  }

  if (!controlId) {
    return {
      title: `Conflicting Roles: ${rawRef || 'Control'}`,
      controlNotFound: true,
      controlId: '',
      controlName: rawRef,
      total: 0,
      conflictingRoles: [],
      incidents: 0,
      openIncidents: 0,
      users: 0,
    };
  }

  const [sumRes, roleRes] = await Promise.all([
    query(
      `SELECT COUNT(*)::int AS incidents,
              COUNT(*) FILTER (WHERE UPPER(status) IN ('ASSIGNED','REMEDIATION'))::int AS open_incidents,
              COUNT(DISTINCT NULLIF(TRIM(global_user),''))::int AS users
         FROM oracle_incident_rows
        WHERE ${HOST_CLAUSE} AND control_id = $2`,
      [host(), controlId]
    ),
    query(
      `SELECT NULLIF(TRIM(role_name),'') AS role_name,
              COUNT(*)::int AS incidents,
              COUNT(*) FILTER (WHERE UPPER(status) IN ('ASSIGNED','REMEDIATION'))::int AS open_incidents,
              COUNT(DISTINCT NULLIF(TRIM(global_user),''))::int AS users,
              array_agg(DISTINCT NULLIF(TRIM(access_point_name),'')) FILTER (WHERE NULLIF(TRIM(access_point_name),'') IS NOT NULL) AS access_points,
              array_agg(DISTINCT NULLIF(TRIM(raw->>'ConflictingRoles'),'')) FILTER (WHERE NULLIF(TRIM(raw->>'ConflictingRoles'),'') IS NOT NULL) AS conflicting_role_pairs
         FROM oracle_incident_rows
        WHERE ${HOST_CLAUSE} AND control_id = $2 AND NULLIF(TRIM(role_name),'') IS NOT NULL
        GROUP BY 1
        ORDER BY 2 DESC, 1 ASC`,
      [host(), controlId]
    ),
  ]);

  const s = sumRes.rows[0] || {};
  const roleRows = roleRes.rows || [];
  const roles = roleRows.map((x: any) => String(x.role_name));
  const conflictingRolePairs = [...new Set(roleRows.flatMap((x: any) => x.conflicting_role_pairs || []))];

  return {
    title: `Conflicting Roles: ${controlName} (${controlId})`,
    controlId,
    controlName,
    controlStatus,
    total: roles.length,
    conflictingRoles: roles,
    conflictingRolePairs,
    incidents: n(s.incidents),
    openIncidents: n(s.open_incidents),
    users: n(s.users),
    table: roleRows.length > 0 ? {
      type: 'conflicting_roles',
      columns: ['Role Name', 'Access Points', 'Conflicting Role Pairs', 'Affected Users', 'Open Incidents', 'Total Incidents'],
      rows: roleRows.map((x: any) => ({
        id: x.role_name,
        roleName: x.role_name,
        accessPoints: (x.access_points || []).slice(0, 6).join(', ') + ((x.access_points || []).length > 6 ? ` +${(x.access_points || []).length - 6} more` : ''),
        conflictingRolePairs: (x.conflicting_role_pairs || []).join(', ') || '—',
        affectedUsers: n(x.users),
        openIncidents: n(x.open_incidents),
        totalIncidents: n(x.incidents),
      })),
    } : undefined,
  };
}

/** One user's segregation-of-duties conflicts: each control they violate, and the roles involved. */
async function userConflicts(p: InsightParams) {
  const u = String(p.username || '').trim();
  const r = await query(
    `SELECT control_id, MAX(control_name) AS control_name, COUNT(*)::int AS incidents,
            COUNT(*) FILTER (WHERE UPPER(status) IN ('ASSIGNED','REMEDIATION'))::int AS open_incidents,
            array_agg(DISTINCT NULLIF(TRIM(role_name),'')) FILTER (WHERE NULLIF(TRIM(role_name),'') IS NOT NULL) AS roles,
            array_agg(DISTINCT NULLIF(TRIM(access_point_name),'')) FILTER (WHERE NULLIF(TRIM(access_point_name),'') IS NOT NULL) AS access_points,
            MAX(TRIM(global_user)) AS user_name
       FROM oracle_incident_rows
      WHERE ${HOST_CLAUSE} AND LOWER(TRIM(global_user)) = LOWER($2)
      GROUP BY control_id ORDER BY 4 DESC, 3 DESC`,
    [host(), u]
  );
  const roles = [...new Set(r.rows.flatMap((x: any) => x.roles || []))].sort();
  return {
    title: `Conflicts for ${u}`,
    username: r.rows[0]?.user_name || u,
    controls: r.rows.length,
    incidents: r.rows.reduce((a: number, x: any) => a + n(x.incidents), 0),
    openIncidents: r.rows.reduce((a: number, x: any) => a + n(x.open_incidents), 0),
    conflictingRoles: roles,
    table: {
      type: 'insight_user_conflicts',
      columns: ['Control', 'Conflicting Roles', 'Access Points', 'Open Incidents', 'All Incidents'],
      rows: r.rows.map((x: any) => ({
        id: String(x.control_id),
        control: `${x.control_name} (${x.control_id})`,
        conflictingRoles: (x.roles || []).join(', ') || '—',
        accessPoints: (x.access_points || []).slice(0, 6).join(', ') + ((x.access_points || []).length > 6 ? ` +${(x.access_points || []).length - 6} more` : ''),
        openIncidents: n(x.open_incidents),
        allIncidents: n(x.incidents),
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
      case 'DUTY_ROLES_BY_MODULE': data = await dutyRolesByModule(p); break;
      case 'ROLE_ORIGIN_SEARCH': data = await roleOriginSearch(p); break;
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
      case 'SOD_CONFLICTS':
        data = (p.controlId || p.controlName)
          ? await controlConflicts(p)
          : p.username
            ? await userConflicts(p)
            : await sodConflicts(p);
        break;
      case 'HIGH_RISK_ROLES': data = await highRiskRoles(); break;
      default: return result(p, false, null, `Unsupported insight "${(p as any).insight}".`);
    }
    return result(p, true, { insight: p.insight, ...data });
  } catch (err) {
    return result(params, false, null, (err as Error).message);
  }
}
