/**
 * Role inheritance and effective privileges, answered from the synced tables:
 *   - oracle_role_privilege_summary: every privilege a role grants, typed DIRECT (granted by the
 *     role itself) or INDIRECT (inherited through a child role, with the child role codes).
 *   - oracle_inherited_role_edges: the flattened inheritance closure (parent role -> every role it
 *     inherits, at any depth). A role is a *direct* child when no other inherited role also
 *     inherits it.
 *   - oracle_raw_users.raw_user->roles[].value: the exact role codes assigned to a user (role
 *     names are not unique, so names are never used to join).
 */
import { query } from '../db.js';
import { userRoleRawDbService } from '../services/userRoleRawDbService.js';
import { oracleService } from '../services/oracleService.js';
import type { ToolExecutionResult } from './index.js';

export type PrivilegeScope = 'ALL' | 'DIRECT' | 'INDIRECT';
export type HierarchyDirection = 'DOWN' | 'UP';

function result(tool: string, params: any, success: boolean, data: any, error?: string): ToolExecutionResult {
  return {
    tool,
    parameters: params,
    dataSource: oracleService.getModeInfo().dataSource,
    timestamp: new Date().toISOString(),
    success,
    status: success ? 'success' : 'failed',
    data: data ?? undefined,
    error: success ? undefined : error,
    integrationRequired: false,
    ambiguous: Boolean(data?.ambiguous),
  };
}

export function normalizeScope(v: any): PrivilegeScope {
  const s = String(v || '').toUpperCase();
  if (s === 'DIRECT') return 'DIRECT';
  if (s === 'INDIRECT' || s === 'INHERITED') return 'INDIRECT';
  return 'ALL';
}

interface RoleRef { roleName: string; roleCode: string; category: string | null }

/** Exact name/code, else word match; several matches resolve to the single Oracle-seeded one. */
async function resolveRole(ref: string): Promise<{ role: RoleRef | null; matches: RoleRef[] }> {
  const r = await userRoleRawDbService.resolveRoleReference(ref);
  if (r.exact) return { role: r.exact, matches: [] };
  const seeded = r.candidates.filter(c => /^ORA_/i.test(c.roleCode));
  if (r.candidates.length > 1 && r.candidates.length <= 5 && seeded.length === 1) return { role: seeded[0], matches: [] };
  return { role: null, matches: r.candidates };
}

async function roleNames(codes: string[]): Promise<Map<string, { name: string; category: string | null; module: string | null }>> {
  const map = new Map<string, { name: string; category: string | null; module: string | null }>();
  for (const r of await userRoleRawDbService.getRoleInfoByCodes(codes)) {
    map.set(r.roleCode, { name: r.roleName, category: r.category, module: r.module });
  }
  return map;
}

const splitCodes = (s: any) => String(s || '').split(',').map(x => x.trim()).filter(Boolean);

function ambiguousResult(tool: string, params: any, ref: string, matches: RoleRef[]): ToolExecutionResult {
  return result(tool, params, true, {
    ambiguous: true,
    query: ref,
    matches,
    roleName: ref,
    privileges: [],
    message: `More than one role matches "${ref}". Which one did you mean?`,
  });
}

/** Privileges of a role, split into direct and inherited (with the child roles they come from). */
export async function rolePrivilegesTool(params: { roleName?: string; roleCode?: string; scope?: string }): Promise<ToolExecutionResult> {
  const ref = String(params?.roleName || params?.roleCode || '').trim();
  const scope = normalizeScope(params?.scope);
  if (!ref) return result('getPrivilegesForRole', params, false, null, 'Parameter "roleName" is required.');
  try {
    const { role, matches } = await resolveRole(ref);
    if (!role) {
      if (matches.length) return ambiguousResult('getPrivilegesForRole', params, ref, matches);
      return result('getPrivilegesForRole', params, true, { notFound: true, roleName: ref, privileges: [] });
    }
    const row = (await userRoleRawDbService.getRolePrivilegeDetails([role.roleCode]))[0];
    if (!row) return result('getPrivilegesForRole', params, false, null, `No privilege data has been synced for ${role.roleName} yet.`);

    const details: any[] = row.details;
    const sourceCodes = [...new Set(details.flatMap(d => splitCodes(d.sourceRoles)))];
    const names = await roleNames(sourceCodes);
    const all = details.map(d => {
      const direct = String(d.type).toUpperCase() === 'DIRECT';
      const via = direct ? [] : splitCodes(d.sourceRoles).map(c => names.get(c)?.name || c);
      return {
        name: d.privilegeName || d.privilegeCode,
        code: d.privilegeCode,
        type: direct ? 'Direct' : 'Inherited',
        inheritedFrom: direct ? '' : via.join(', '),
        inheritedFromCodes: direct ? [] : splitCodes(d.sourceRoles),
      };
    }).sort((a, b) => (a.type === b.type ? String(a.name).localeCompare(String(b.name)) : a.type === 'Direct' ? -1 : 1));

    const directCount = all.filter(p => p.type === 'Direct').length;
    const inheritedCount = all.length - directCount;
    const privileges = scope === 'DIRECT' ? all.filter(p => p.type === 'Direct')
      : scope === 'INDIRECT' ? all.filter(p => p.type === 'Inherited') : all;

    // Which child roles contribute the most inherited privileges.
    const bySource = new Map<string, number>();
    for (const p of all) for (const c of p.inheritedFromCodes) bySource.set(c, (bySource.get(c) || 0) + 1);
    const topSources = [...bySource.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5)
      .map(([code, count]) => ({ roleCode: code, roleName: names.get(code)?.name || code, privileges: count }));

    return result('getPrivilegesForRole', params, true, {
      roleName: role.roleName,
      roleCode: role.roleCode,
      category: role.category,
      scope,
      privileges,
      summary: { totalPrivileges: all.length, directPrivileges: directCount, inheritedPrivileges: inheritedCount },
      inheritedFromRoleCount: bySource.size,
      topSources,
    });
  } catch (err) {
    return result('getPrivilegesForRole', params, false, null, (err as Error).message);
  }
}

/**
 * Inheritance for a role. DOWN: the roles it inherits (what it is made of). UP: the roles that
 * inherit it. Each related role is flagged direct (one level) or nested (through another role).
 */
export async function roleHierarchyTool(params: { roleName?: string; roleCode?: string; direction?: string; roleCategory?: string; category?: string; includePrivileges?: boolean }): Promise<ToolExecutionResult> {
  const ref = String(params?.roleName || params?.roleCode || '').trim();
  const direction: HierarchyDirection = String(params?.direction || '').toUpperCase() === 'UP' ? 'UP' : 'DOWN';
  const rawCat = String(params?.roleCategory || params?.category || '').trim();
  const filterCategory = rawCat ? rawCat.charAt(0).toUpperCase() + rawCat.slice(1).toLowerCase() : null;
  const includePrivileges = params?.includePrivileges === true;
  if (!ref) return result('getRoleHierarchy', params, false, null, 'Parameter "roleName" is required.');
  try {
    const { role, matches } = await resolveRole(ref);
    if (!role) {
      if (matches.length) return ambiguousResult('getRoleHierarchy', params, ref, matches);
      return result('getRoleHierarchy', params, true, { notFound: true, roleName: ref, related: [] });
    }
    const rels = await userRoleRawDbService.getInheritedRoleRelations(role.roleCode, direction);
    const names = await roleNames(rels.map(r => r.roleCode));

    // Fetch privilege counts for root + related roles from oracle_role_privilege_summary
    const allCodes = [role.roleCode, ...rels.map(r => r.roleCode)].filter(Boolean);
    const privCountMap = new Map<string, { direct: number; indirect: number; total: number }>();
    if (allCodes.length > 0) {
      try {
        const cntRes = await query<{ role_code: string; direct_count: number; indirect_count: number; total_count: number }>(
          `SELECT role_code, direct_count, indirect_count, total_count
             FROM oracle_role_privilege_summary
            WHERE (environment_host = $1 OR environment_host = 'eiiv-dev14.fa.us6.oraclecloud.com')
              AND role_code = ANY($2::text[])`,
          [userRoleRawDbService.getHost(), allCodes]
        );
        for (const r of cntRes.rows) {
          privCountMap.set(r.role_code, {
            direct: Number(r.direct_count ?? 0),
            indirect: Number(r.indirect_count ?? 0),
            total: Number(r.total_count ?? 0),
          });
        }
      } catch (_) { }
    }

    let related = rels.map(r => {
      const n = names.get(r.roleCode);
      const cnt = privCountMap.get(r.roleCode);
      return {
        roleCode: r.roleCode,
        roleName: n?.name || r.roleCode,
        category: n?.category || null,
        module: n?.module || null,
        relationship: r.isDirect ? 'Direct' : 'Nested',
        privilegeCount: cnt ? cnt.total : 0,
        directPrivilegeCount: cnt ? cnt.direct : 0,
      };
    }).sort((a, b) => (a.relationship === b.relationship ? a.roleName.localeCompare(b.roleName) : a.relationship === 'Direct' ? -1 : 1));

    if (filterCategory) {
      related = related.filter(r => String(r.category || '').trim().toLowerCase() === filterCategory.toLowerCase());
    }

    const byCategory: Record<string, number> = {};
    for (const r of related) byCategory[r.category || 'Uncategorised'] = (byCategory[r.category || 'Uncategorised'] || 0) + 1;

    const rootCounts = privCountMap.get(role.roleCode);
    let privileges: any[] | undefined;
    let privilegeSummary = rootCounts
      ? { directPrivileges: rootCounts.direct, indirectPrivileges: rootCounts.indirect, totalPrivileges: rootCounts.total }
      : undefined;

    if (includePrivileges) {
      try {
        const privRow = (await userRoleRawDbService.getRolePrivilegeDetails([role.roleCode]))[0];
        if (privRow) {
          const details: any[] = privRow.details || [];
          const sourceCodes = [...new Set(details.flatMap(d => splitCodes(d.sourceRoles)))];
          const srcNames = await roleNames(sourceCodes);
          privileges = details.map(d => {
            const direct = String(d.type).toUpperCase() === 'DIRECT';
            const via = direct ? [] : splitCodes(d.sourceRoles).map(c => srcNames.get(c)?.name || c);
            return {
              name: d.privilegeName || d.privilegeCode,
              code: d.privilegeCode,
              type: direct ? 'Direct' : 'Inherited',
              inheritedFrom: direct ? '' : via.join(', '),
              inheritedFromCodes: direct ? [] : splitCodes(d.sourceRoles),
            };
          }).sort((a, b) => (a.type === b.type ? String(a.name).localeCompare(String(b.name)) : a.type === 'Direct' ? -1 : 1));
          const directCount = privileges.filter(p => p.type === 'Direct').length;
          privilegeSummary = {
            directPrivileges: directCount,
            indirectPrivileges: privileges.length - directCount,
            totalPrivileges: privileges.length,
          };
        }
      } catch (_) { }
    }

    return result('getRoleHierarchy', params, true, {
      roleName: role.roleName,
      roleCode: role.roleCode,
      category: role.category,
      direction,
      ...(filterCategory ? { filterCategory } : {}),
      ...(privilegeSummary ? { privilegeSummary } : {}),
      ...(privileges ? { privileges } : {}),
      related,
      directCount: related.filter(r => r.relationship === 'Direct').length,
      nestedCount: related.filter(r => r.relationship === 'Nested').length,
      totalRelated: related.length,
      byCategory,
      // Shape the older hierarchy consumers read: the roles one level away.
      hierarchy: { children: direction === 'DOWN' ? related.filter(r => r.relationship === 'Direct').map(r => ({ name: r.roleName, roleName: r.roleName, code: r.roleCode, roleCode: r.roleCode, category: r.category })) : [] },
    });
  } catch (err) {
    return result('getRoleHierarchy', params, false, null, (err as Error).message);
  }
}

/**
 * Effective privileges of a user: the union over their assigned roles. A privilege is "direct"
 * when an assigned role grants it itself, "inherited" when it only arrives through a role that
 * an assigned role inherits.
 */
export async function userPrivilegesTool(params: { username?: string; userId?: string; scope?: string }): Promise<ToolExecutionResult> {
  const ref = String(params?.username || params?.userId || '').trim();
  const scope = normalizeScope(params?.scope);
  if (!ref) return result('getPrivilegesByUser', params, false, null, 'Username or email is required.');
  try {
    let user = await userRoleRawDbService.getRawUser(ref);
    if (!user) {
      const cands = await userRoleRawDbService.findUserCandidates(ref);
      if (cands.length === 1) user = await userRoleRawDbService.getRawUser(cands[0].username);
      else if (cands.length > 1) {
        return result('getPrivilegesByUser', params, false, { ambiguous: true, matches: cands },
          `More than one user matches "${ref}": ${cands.map(c => c.username).join(', ')}. Which one did you mean?`);
      }
    }
    if (!user) return result('getPrivilegesByUser', params, true, { notFound: true, username: ref, privileges: [], total: 0 });

    const username = user.userName || user.username || ref;
    const displayName = user.displayName || user.name?.formatted || username;
    // SCIM roles[] (value = role code); records shaped by the app's own sync use assignedRoles[].
    const rawRoles: any[] = Array.isArray(user.roles) && user.roles.length ? user.roles : (Array.isArray(user.assignedRoles) ? user.assignedRoles : []);
    const assigned: Array<{ code: string; name: string }> = rawRoles
      .map((r: any) => ({ code: String(r.value || r.roleCode || r.code || '').trim(), name: String(r.displayName || r.roleName || r.display || r.value || '') }))
      .filter((r: any) => r.code);
    const codes = [...new Set(assigned.map(r => r.code))];
    const nameOf = new Map(assigned.map(r => [r.code, r.name] as [string, string]));

    const rows = (await userRoleRawDbService.getRolePrivilegeDetails(codes)).map(r => ({ role_code: r.roleCode, details: r.details }));

    // privilegeCode -> aggregated grant info
    const agg = new Map<string, { name: string; code: string; directVia: Set<string>; inheritedVia: Set<string> }>();
    for (const r of rows) {
      for (const d of (Array.isArray(r.details) ? r.details : [])) {
        const code = String(d.privilegeCode || '');
        if (!code) continue;
        let e = agg.get(code);
        if (!e) { e = { name: d.privilegeName || code, code, directVia: new Set(), inheritedVia: new Set() }; agg.set(code, e); }
        const roleLabel = nameOf.get(r.role_code) || r.role_code;
        if (String(d.type).toUpperCase() === 'DIRECT') e.directVia.add(roleLabel); else e.inheritedVia.add(roleLabel);
      }
    }
    const all = [...agg.values()].map(e => {
      const direct = e.directVia.size > 0;
      const via = [...(direct ? e.directVia : e.inheritedVia)];
      return {
        privilegeName: e.name,
        privilegeCode: e.code,
        type: direct ? 'Direct' : 'Inherited',
        grantedViaRoleName: via.slice(0, 3).join(', ') + (via.length > 3 ? ` +${via.length - 3} more` : ''),
        description: direct ? 'Granted directly by an assigned role' : 'Inherited through the role hierarchy',
      };
    }).sort((a, b) => (a.type === b.type ? a.privilegeName.localeCompare(b.privilegeName) : a.type === 'Direct' ? -1 : 1));

    const directCount = all.filter(p => p.type === 'Direct').length;
    const privileges = scope === 'DIRECT' ? all.filter(p => p.type === 'Direct')
      : scope === 'INDIRECT' ? all.filter(p => p.type === 'Inherited') : all;
    const missing = codes.filter(c => !rows.some(r => r.role_code === c));

    return result('getPrivilegesByUser', params, true, {
      username,
      displayName,
      scope,
      roleCount: codes.length,
      rolesWithoutPrivilegeData: missing.map(c => nameOf.get(c) || c),
      privileges,
      total: privileges.length,
      summary: { totalPrivileges: all.length, directPrivileges: directCount, inheritedPrivileges: all.length - directCount },
    });
  } catch (err) {
    return result('getPrivilegesByUser', params, false, null, (err as Error).message);
  }
}

const ACCESS_STOP_WORDS = new Set([
  'access', 'who', 'whom', 'has', 'have', 'had', 'can', 'could', 'to', 'the', 'a', 'an', 'of', 'for', 'in', 'on',
  'users', 'user', 'people', 'person', 'with', 'rights', 'right', 'permission', 'permissions', 'privilege',
  'privileges', 'do', 'does', 'is', 'are', 'able', 'allowed', 'any', 'all', 'which', 'what', 'and', 'or', 'role', 'roles',
]);

/**
 * "Who has payroll access", "who can create invoices": the roles whose name, or one of whose
 * privileges (direct or inherited), contains every keyword, and the users holding those roles.
 */
export async function accessSearchTool(params: { privilegeOrAccess?: string; privilege?: string; keyword?: string }): Promise<ToolExecutionResult> {
  const phrase = String(params?.privilegeOrAccess || params?.privilege || params?.keyword || '').trim();
  const words = phrase.toLowerCase().split(/[^a-z0-9]+/)
    .filter(w => w.length > 1 && !ACCESS_STOP_WORDS.has(w))
    .map(w => (w.length > 4 && w.endsWith('ies') ? w.slice(0, -3) + 'y' : w.length > 4 && w.endsWith('s') ? w.slice(0, -1) : w));
  if (words.length === 0) {
    return result('userAccess', params, false, null, 'Tell me which access you mean, for example "payroll" or "create invoices".');
  }
  try {
    const host = userRoleRawDbService.getHost();
    const hostCond = (c: string) => `(${c} = $1 OR ${c} = 'eiiv-dev14.fa.us6.oraclecloud.com')`;

    // Abbreviations ("GL", "AP", "HR") match whole words or code segments, so "GL" does not
    // match "Global"; longer words match anywhere in the name.
    const search = async (terms: string[], containsOnly = false) => {
      const args: any[] = [host];
      const nameConds: string[] = [];
      const privConds: string[] = [];
      for (const w of terms) {
        if (w.length <= 3 && !containsOnly) {
          args.push(`\\m${w}\\M`); const word = args.length;
          args.push(`(^|_)${w}(_|$)`); const seg = args.length;
          nameConds.push(`(r.role_name ~* $${word} OR r.role_code ~* $${seg})`);
          privConds.push(`((e->>'privilegeName') ~* $${word} OR (e->>'privilegeCode') ~* $${seg})`);
        } else {
          args.push(`%${w}%`);
          nameConds.push(`r.role_name ILIKE $${args.length}`);
          privConds.push(`(e->>'privilegeName') ILIKE $${args.length}`);
        }
      }
      return Promise.all([
        query<any>(`SELECT r.role_code, r.role_name FROM oracle_raw_roles r WHERE ${hostCond('r.environment_host')} AND ${nameConds.join(' AND ')}`, args),
        query<any>(
          `SELECT s.role_code, array_agg(DISTINCT e->>'privilegeName') AS privs
             FROM oracle_role_privilege_summary s, jsonb_array_elements(s.details) e
            WHERE ${hostCond('s.environment_host')} AND ${privConds.join(' AND ')}
            GROUP BY s.role_code`,
          args
        ),
      ]);
    };
    let [byName, byPriv] = await search(words);
    // Nothing for the exact words: retry with word stems ("approve payments" -> approv + pay).
    let stemmed = false;
    if (byName.rows.length === 0 && byPriv.rows.length === 0) {
      const stems = words.map(w => (w.length > 5 ? w.replace(/(?:ments?|ings?|ed|es|e|s)$/, '') : w));
      if (stems.some((s, i) => s !== words[i])) {
        [byName, byPriv] = await search(stems, true);
        stemmed = byName.rows.length > 0 || byPriv.rows.length > 0;
      }
    }

    const roles = new Map<string, { roleCode: string; roleName: string; via: string; privileges: string[] }>();
    for (const r of byName.rows) roles.set(r.role_code, { roleCode: r.role_code, roleName: r.role_name, via: 'Role name', privileges: [] });
    const privNames = new Set<string>();
    const info = new Map((await userRoleRawDbService.getRoleInfoByCodes(byPriv.rows.map(r => r.role_code))).map(x => [x.roleCode, x] as [string, any]));
    for (const r of byPriv.rows) {
      (r.privs || []).forEach((p: string) => privNames.add(p));
      const existing = roles.get(r.role_code);
      if (existing) { existing.privileges = r.privs || []; continue; }
      const name = info.get(r.role_code)?.roleName;
      if (name) roles.set(r.role_code, { roleCode: r.role_code, roleName: name, via: 'Grants a matching privilege', privileges: r.privs || [] });
    }
    const roleList = [...roles.values()];
    if (roleList.length === 0) {
      return result('userAccess', params, true, { access: phrase, keywords: words, roles: [], privileges: [], users: [], total: 0 });
    }

    // Users holding any of those roles (role_names_text is the pipe-separated role names).
    const names = [...new Set(roleList.map(r => r.roleName.toLowerCase()))];
    const users = await query<any>(
      `SELECT u.username, u.display_name, u.email, u.is_active, u.assigned_roles_count,
              ARRAY(SELECT n FROM unnest($2::text[]) n
                     WHERE position('|' || n || '|' in '|' || lower(COALESCE(u.role_names_text,'')) || '|') > 0) AS held
         FROM oracle_raw_users u
        WHERE ${hostCond('u.environment_host')}
          AND string_to_array(lower(COALESCE(u.role_names_text,'')), '|') && $2::text[]
        ORDER BY u.username`,
      [host, names]
    );
    const nameCase = new Map(roleList.map(r => [r.roleName.toLowerCase(), r.roleName] as [string, string]));
    const status = String((params as any)?.status || (params as any)?.filterType || '').toUpperCase();
    const allUsers = users.rows;
    users.rows = status === 'INACTIVE' ? allUsers.filter(u => u.is_active !== true)
      : status === 'ACTIVE' ? allUsers.filter(u => u.is_active === true) : allUsers;
    const rows = users.rows.map(u => {
      const held: string[] = (u.held || []).map((n: string) => nameCase.get(n) || n);
      return {
        userName: u.username,
        displayName: u.display_name || u.username,
        email: u.email || '',
        active: u.is_active === true,
        roleCount: u.assigned_roles_count ?? 0,
        grantedViaRoleName: held.slice(0, 3).join(', ') + (held.length > 3 ? ` +${held.length - 3} more` : ''),
      };
    });
    const heldCount = new Map<string, number>();
    for (const u of users.rows) for (const n of (u.held || [])) heldCount.set(n, (heldCount.get(n) || 0) + 1);
    const rolesOut = roleList.map(r => ({ ...r, privileges: r.privileges.slice(0, 5), users: heldCount.get(r.roleName.toLowerCase()) || 0 }))
      .sort((a, b) => b.users - a.users || a.roleName.localeCompare(b.roleName));

    return result('userAccess', params, true, {
      access: phrase,
      keywords: words,
      roles: rolesOut,
      privileges: [...privNames].sort().slice(0, 50),
      privilegeCount: privNames.size,
      users: rows,
      total: rows.length,
      active: rows.filter(r => r.active).length,
      statusFilter: status === 'ACTIVE' || status === 'INACTIVE' ? status : undefined,
      totalWithAccess: allUsers.length,
      approximateMatch: stemmed,
    });
  } catch (err) {
    return result('userAccess', params, false, null, (err as Error).message);
  }
}

/**
 * "Which roles have the Manage Invoice privilege": every role that grants a privilege, directly or
 * through an inherited role. An exact privilege name or code wins; otherwise every privilege whose
 * name contains all the words ("manage invoice" -> Manage Payables Invoices, Manage Receivables Invoice...).
 */
export async function rolesByPrivilegeTool(params: { privilegeName?: string; privilege?: string }): Promise<ToolExecutionResult> {
  const phrase = String(params?.privilegeName || params?.privilege || '').trim().replace(/\s+privileges?$/i, '').replace(/^(?:the|a)\s+/i, '');
  if (!phrase) return result('getRolesByPrivilege', params, false, null, 'Tell me which privilege, for example "Manage Payables Invoices".');
  try {
    const found = await userRoleRawDbService.findPrivilegeRoles(phrase);
    if (!found || found.privileges.length === 0) {
      return result('getRolesByPrivilege', params, true, { privilegeName: phrase, count: 0, roles: [], privileges: [], notFound: true });
    }
    const privs = { rows: found.privileges as any[] };
    const approximate = found.approximate;
    const rr = { rows: found.roles as any[] };
    const info = new Map((await userRoleRawDbService.getRoleInfoByCodes(rr.rows.flatMap((r: any) => [r.role_code, ...(r.sources || [])]))).map(x => [x.roleCode, x] as [string, any]));
    const roles = rr.rows.map((r: any) => {
      const i = info.get(r.role_code) || {};
      return {
        roleCode: r.role_code,
        roleName: i.roleName || r.role_code,
        category: i.category || null,
        granted: r.direct ? 'Direct' : 'Inherited',
        privileges: (r.privs || []).slice(0, 5).join(', '),
        inheritedFrom: r.direct ? '' : (r.sources || []).slice(0, 3).map((c: string) => info.get(c)?.roleName || c).join(', '),
      };
    }).sort((a: any, b: any) => (a.granted === b.granted ? a.roleName.localeCompare(b.roleName) : a.granted === 'Direct' ? -1 : 1));
    const direct = roles.filter((r: any) => r.granted === 'Direct').length;
    return result('getRolesByPrivilege', params, true, {
      privilegeName: privs.rows.length === 1 ? privs.rows[0].name : phrase,
      privilegeCode: privs.rows.length === 1 ? privs.rows[0].code : '',
      approximate,
      privileges: privs.rows.map((r: any) => ({ name: r.name, code: r.code, roles: r.roles })),
      count: roles.length,
      direct,
      inherited: roles.length - direct,
      roles,
      matchType: approximate ? 'AGGREGATED' : 'EXACT',
    });
  } catch (err) {
    return result('getRolesByPrivilege', params, false, null, (err as Error).message);
  }
}
