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
export async function roleHierarchyTool(params: { roleName?: string; roleCode?: string; direction?: string }): Promise<ToolExecutionResult> {
  const ref = String(params?.roleName || params?.roleCode || '').trim();
  const direction: HierarchyDirection = String(params?.direction || '').toUpperCase() === 'UP' ? 'UP' : 'DOWN';
  if (!ref) return result('getRoleHierarchy', params, false, null, 'Parameter "roleName" is required.');
  try {
    const { role, matches } = await resolveRole(ref);
    if (!role) {
      if (matches.length) return ambiguousResult('getRoleHierarchy', params, ref, matches);
      return result('getRoleHierarchy', params, true, { notFound: true, roleName: ref, related: [] });
    }
    const rels = await userRoleRawDbService.getInheritedRoleRelations(role.roleCode, direction);
    const names = await roleNames(rels.map(r => r.roleCode));
    const related = rels.map(r => {
      const n = names.get(r.roleCode);
      return {
        roleCode: r.roleCode,
        roleName: n?.name || r.roleCode,
        category: n?.category || null,
        module: n?.module || null,
        relationship: r.isDirect ? 'Direct' : 'Nested',
      };
    }).sort((a, b) => (a.relationship === b.relationship ? a.roleName.localeCompare(b.roleName) : a.relationship === 'Direct' ? -1 : 1));

    const byCategory: Record<string, number> = {};
    for (const r of related) byCategory[r.category || 'Uncategorised'] = (byCategory[r.category || 'Uncategorised'] || 0) + 1;

    return result('getRoleHierarchy', params, true, {
      roleName: role.roleName,
      roleCode: role.roleCode,
      category: role.category,
      direction,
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
