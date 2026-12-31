/**
 * Ask VEYRA answer voice: friendly, first-person analyst narrative.
 *
 * Every figure and name here is read from the tool result (ToolExecutionResult.data) that the
 * deterministic tools produced; nothing is estimated or invented. When a shape isn't recognised
 * the composer returns null and the caller keeps its existing deterministic text.
 *
 * Detail (full lists, rows) lives in the structured table under the answer, so the narrative
 * explains the result instead of repeating rows.
 */
import type { ToolExecutionResult } from '../tools/index.js';

const num = (v: unknown): number => {
  const n = typeof v === 'string' ? Number(v) : (v as number);
  return typeof n === 'number' && Number.isFinite(n) ? n : 0;
};
const fmt = (v: unknown): string => num(v).toLocaleString('en-US');
const pct = (part: number, total: number): string => (total > 0 ? `${((part / total) * 100).toFixed(1)}%` : '0%');
const plural = (n: number, one: string, many = `${one}s`): string => `${fmt(n)} ${n === 1 ? one : many}`;
const b = (s: unknown): string => `**${String(s)}**`;

/** "A", "A and B", "A, B and C" */
function joinNames(names: string[]): string {
  const list = names.filter(Boolean).map(b);
  if (list.length <= 1) return list.join('');
  return `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
}

function roleNameOf(r: any): string {
  if (!r) return '';
  if (typeof r === 'string') return r;
  return String(r.roleName || r.displayName || r.name || r.value || r.roleCode || '');
}

function activeSplit(users: any[], total: number): string {
  if (!Array.isArray(users) || users.length === 0 || users.length !== total) return '';
  const active = users.filter(u => u && u.active === true).length;
  const inactive = users.filter(u => u && u.active === false).length;
  if (active + inactive !== total) return '';
  if (inactive === 0) return total === 1 ? ' Their account is active.' : ' All of them are active.';
  if (active === 0) return total === 1 ? ' Their account is inactive, though.' : ' All of them are inactive, though, so nobody is actively using it right now.';
  return ` ${b(fmt(active))} of them ${active === 1 ? 'is' : 'are'} active and ${b(fmt(inactive))} ${inactive === 1 ? 'is' : 'are'} inactive.`;
}

function tableHint(shown: number, total: number, noun: string): string {
  if (total <= 0) return '';
  if (shown > 0 && shown < total) return ` The table below shows the first ${fmt(shown)} of the ${fmt(total)} ${noun}.`;
  return total === 1 ? ' You can see the details in the table below.' : ` I've listed them all in the table below.`;
}

// ---------------------------------------------------------------------------
// Targeted insights (SECURITY_INSIGHT)
// ---------------------------------------------------------------------------
/** " They work in the Finance department of US BU, as Accountant in London, reporting to Jane Doe." */
function profileSentence(u: any, skip?: string): string {
  const has = (f: string) => f !== skip && u?.[f];
  const parts: string[] = [];
  if (has('job')) parts.push(`as ${b(u.job)}`);
  if (has('department')) parts.push(`in the ${b(u.department)} department`);
  if (has('businessUnit')) parts.push(`in business unit ${b(u.businessUnit)}`);
  if (has('location')) parts.push(`based in ${b(u.location)}`);
  let t = parts.length ? ` They work ${parts.join(', ')}` : '';
  if (has('manager')) t += `${t ? ',' : ' They'} report${t ? 'ing' : ''} to ${b(u.manager)}`;
  return t ? `${t}.` : '';
}

function ambiguousRoles(data: any): string {
  const m: any[] = data.matches || [];
  return `More than one role matches ${b(data.query || data.roleName)}: ` +
    joinNames(m.slice(0, 6).map(x => `${x.roleName} (\`${x.roleCode}\`)`)) +
    `. Which one did you mean?` + (m.length >= 8 ? ' Add more of the role name to narrow it down.' : '');
}

function topCategories(byCategory: Record<string, number>): string {
  const parts = Object.entries(byCategory || {}).sort((a, b) => b[1] - a[1]).map(([c, n]) => `${fmt(n)} ${String(c).toLowerCase()}`);
  return parts.length ? ` (${parts.join(', ')})` : '';
}

function hierarchyNarrative(d: any): string {
  const role = `${b(d.roleName)} (\`${d.roleCode}\`)`;
  const total = num(d.totalRelated), direct = num(d.directCount), nested = num(d.nestedCount);
  const catLabel = d.filterCategory ? String(d.filterCategory).toLowerCase() : '';
  const roleNoun = catLabel ? `${catLabel} role` : 'role';
  if (d.direction === 'UP') {
    if (total === 0) return `No other ${roleNoun} inherits ${role}. Users get it only by being assigned it directly.`;
    return `${b(plural(total, roleNoun))} inherit ${role}${catLabel ? '' : topCategories(d.byCategory)}. ` +
      `${b(fmt(direct))} include it directly` + (nested ? ` and ${b(fmt(nested))} get it through another role` : '') +
      `, so anyone assigned one of these roles also receives everything ${d.roleName} grants. They're listed in the table below.`;
  }
  if (total === 0) return `${role} doesn't inherit any ${catLabel ? `${catLabel} ` : 'other '}roles. Everything it grants comes from its own privileges.`;
  // Examples: direct children, catalog roles (with a category) first, no repeated names.
  const directNames: string[] = [...new Set<string>((d.related || []).filter((r: any) => r.relationship === 'Direct')
    .sort((x: any, y: any) => Number(!x.category) - Number(!y.category))
    .map((r: any) => String(r.roleName)))].slice(0, 3);
  return `${role} inherits ${b(plural(total, roleNoun))}${catLabel ? '' : topCategories(d.byCategory)}. ` +
    `${b(fmt(direct))} ${direct === 1 ? 'is' : 'are'} inherited directly` + (directNames.length ? `, such as ${joinNames(directNames)}` : '') +
    (nested ? `, and the other ${b(fmt(nested))} come in through those roles` : '') +
    `. The full list is in the table below.`;
}

function rolePrivilegesNarrative(d: any): string {
  const s = d.summary || {};
  const total = num(s.totalPrivileges), direct = num(s.directPrivileges), inherited = num(s.inheritedPrivileges);
  const role = b(d.roleName);
  if (total === 0) return `The ${role} role doesn't grant any privileges in the synced data.`;
  const sources: any[] = Array.isArray(d.topSources) ? d.topSources : [];
  const srcText = sources.length
    ? ` Most of the inherited ones come from ${joinNames(sources.slice(0, 3).map(x => `${x.roleName} (${fmt(x.privileges)})`))}.`
    : '';
  const fromRoles = num(d.inheritedFromRoleCount);
  if (d.scope === 'INDIRECT') {
    if (inherited === 0) return `The ${role} role has no inherited privileges. All ${b(fmt(direct))} of its privileges are granted directly.`;
    return `The ${role} role inherits ${b(plural(inherited, 'privilege'))}` + (fromRoles ? ` through ${b(plural(fromRoles, 'role'))} in its hierarchy` : '') +
      `, on top of the ${b(fmt(direct))} it grants directly (${b(fmt(total))} in total).` + srcText + ' The inherited privileges are listed below.';
  }
  if (d.scope === 'DIRECT') {
    return `The ${role} role grants ${b(plural(direct, 'privilege'))} directly. It also inherits ${b(fmt(inherited))} more through its role hierarchy, ` +
      `so users with this role get ${b(fmt(total))} privileges in total. The direct ones are listed below.`;
  }
  return `The ${role} role gives its users ${b(plural(total, 'privilege'))}: ${b(fmt(direct))} granted directly and ${b(fmt(inherited))} inherited` +
    (fromRoles ? ` through ${b(plural(fromRoles, 'role'))} in its hierarchy` : '') + '.' + srcText +
    ' The table shows each privilege and, for inherited ones, the role it comes from.';
}

function userPrivilegesNarrative(d: any): string {
  const s = d.summary || {};
  const total = num(s.totalPrivileges), direct = num(s.directPrivileges), inherited = num(s.inheritedPrivileges);
  const who = d.displayName && d.displayName !== d.username ? `${b(d.displayName)} (\`${d.username}\`)` : b(d.username);
  const roles = num(d.roleCount);
  if (roles === 0) return `${who} has no roles assigned, so they don't have any privileges.`;
  if (total === 0) return `${who} has ${plural(roles, 'role')}, but none of them has synced privilege data yet.`;
  const missing: string[] = Array.isArray(d.rolesWithoutPrivilegeData) ? d.rolesWithoutPrivilegeData : [];
  const note = missing.length ? ` ${missing.length === 1 ? 'One role' : `${missing.length} roles`} (${joinNames(missing.slice(0, 3))}) ${missing.length === 1 ? 'has' : 'have'} no synced privilege data, so ${missing.length === 1 ? 'it isn\'t' : 'they aren\'t'} counted.` : '';
  if (d.scope === 'INDIRECT') {
    return `${who} gets ${b(plural(inherited, 'privilege'))} indirectly, through roles that their ${plural(roles, 'assigned role')} inherit. ` +
      `Another ${b(fmt(direct))} come directly from the assigned roles, for ${b(fmt(total))} in total.` + note + ' The inherited ones are listed below with the assigned role they arrive through.';
  }
  if (d.scope === 'DIRECT') {
    return `${who} gets ${b(plural(direct, 'privilege'))} directly from their ${plural(roles, 'assigned role')}, and ${b(fmt(inherited))} more through those roles' hierarchies (${b(fmt(total))} in total).` + note + ' The direct ones are listed below.';
  }
  return `${who} has ${b(plural(total, 'effective privilege'))} from ${b(plural(roles, 'assigned role'))}: ${b(fmt(direct))} granted directly by those roles and ${b(fmt(inherited))} inherited through the roles they include.` +
    note + ' The table shows each privilege and the assigned role it comes through.';
}

function insightNarrative(d: any, p: any = {}): string | null {
  const rows: any[] = Array.isArray(d?.table?.rows) ? d.table.rows : [];
  switch (d?.insight) {
    case 'PRIVILEGE_COUNT':
      if (d.scope === 'INDIRECT' || d.scope === 'INHERITED') {
        return `${b(plural(num(d.rolesInheriting), 'role'))} inherit privileges from other roles. Together they carry ${b(fmt(d.inheritedGrants))} inherited privilege grants, ` +
          `compared with ${b(fmt(d.directGrants))} granted directly (${fmt(d.grants)} grants in total across ${fmt(d.privileges)} distinct privileges). ` +
          `Ask about a specific role or user to see exactly which privileges they inherit and where they come from.`;
      }
      if (d.scope === 'DIRECT') {
        return `Roles grant ${b(fmt(d.directGrants))} privileges directly, and another ${b(fmt(d.inheritedGrants))} through inheritance (${fmt(d.grants)} grants in total across ${fmt(d.privileges)} distinct privileges).`;
      }
      return `Your role catalog grants ${b(plural(num(d.privileges), 'distinct privilege'))} across ${b(plural(num(d.rolesWithPrivileges), 'role'))}. ` +
        `Counting every role-to-privilege link there are ${fmt(d.grants)} grants: ${fmt(d.directGrants)} given directly and ${fmt(d.inheritedGrants)} inherited through child roles.`;

    case 'CUSTOM_ROLES': {
      const cats = Object.entries(d.byCategory || {}).sort((x: any, y: any) => y[1] - x[1])
        .map(([c, v]) => `${b(fmt(v))} ${String(c).toLowerCase()}`).join(', ');
      return `There are ${b(plural(num(d.total), 'custom role'))}, meaning roles created in your environment rather than delivered by Oracle (their codes don't start with ORA_). ` +
        `That's ${pct(num(d.total), num(d.catalogTotal))} of your ${fmt(d.catalogTotal)} roles.` + (cats ? ` By type: ${cats}.` : '') + tableHint(rows.length, num(d.total), 'custom roles');
    }

    case 'INCIDENT_STATUS': {
      const parts = (d.byStatus || []).map((s: any) => `${b(fmt(s.count))} ${String(s.status).toLowerCase()}`).join(', ');
      return d.focus === 'CLOSED'
        ? `${b(plural(num(d.closed), 'incident'))} ${num(d.closed) === 1 ? 'is' : 'are'} closed or approved, out of ${fmt(d.total)} in total. By status: ${parts}.`
        : `${b(plural(num(d.open), 'incident'))} ${num(d.open) === 1 ? 'is' : 'are'} still open (assigned or in remediation), out of ${fmt(d.total)} in total. ${b(fmt(d.closed))} are closed or approved. By status: ${parts}.`;
    }

    case 'INACTIVE_USERS_WITH_ROLES':
      return num(d.total) === 0
        ? 'Good news: no inactive user still has a role assigned.'
        : `${b(plural(num(d.total), 'inactive user'))} still ${num(d.total) === 1 ? 'has' : 'have'} roles assigned. Those accounts can't sign in, but the access is still there and is worth cleaning up.` + tableHint(rows.length, num(d.total), 'users');

    case 'ACTIVE_USERS_WITHOUT_ROLES':
      return num(d.total) === 0
        ? 'Every active user has at least one role.'
        : `${b(plural(num(d.total), 'active user'))} ${num(d.total) === 1 ? "doesn't" : "don't"} have any role. They can sign in but can't do much until a role is assigned.` + tableHint(rows.length, num(d.total), 'users');

    case 'TOP_USERS_BY_ROLES': {
      const top = rows[0];
      if (!top) return null;
      return `${b(top.displayName)} (\`${top.userName}\`) holds the most roles, with ${b(plural(num(top.roles), 'role'))}.` +
        (rows[1] ? ` Next are ${b(rows[1].displayName)} with ${fmt(rows[1].roles)}` + (rows[2] ? ` and ${b(rows[2].displayName)} with ${fmt(rows[2].roles)}.` : '.') : '') +
        ` The table ranks the top ${fmt(rows.length)} users.`;
    }

    case 'TOP_ROLES_BY_USERS': {
      const top = rows[0];
      if (!top) return null;
      return `${b(top.roleName)} has the most users, with ${b(plural(num(top.users), 'user'))}.` +
        (rows[1] ? ` Next are ${b(rows[1].roleName)} (${fmt(rows[1].users)})` + (rows[2] ? ` and ${b(rows[2].roleName)} (${fmt(rows[2].users)}).` : '.') : '') +
        ` The table ranks the top ${fmt(rows.length)} roles.`;
    }

    case 'BUSINESS_UNIT_USERS':
    case 'USERS_BY_ATTRIBUTE': {
      const label = String(d.label || 'Business Unit');
      const lower = label.toLowerCase();
      const plur = String(d.pluralLabel || `${lower}s`);
      const missing = num(d.totalUsers) - num(d.usersWithValue);
      if (d.mode === 'BREAKDOWN') {
        if (!num(d.groupCount)) return `None of your ${fmt(d.totalUsers)} users has a ${lower} recorded in Oracle.`;
        const top: any[] = Array.isArray(d.top) ? d.top : [];
        return `Your ${fmt(d.totalUsers)} users are spread across ${b(plural(num(d.groupCount), lower, plur))}. ` +
          (top.length ? `The largest ${top.length === 1 ? 'is' : 'are'} ${joinNames(top.slice(0, 3).map(t => `${t.value} (${fmt(t.users)})`))}. ` : '') +
          (missing > 0 ? `${b(fmt(missing))} users have no ${lower} recorded. ` : '') +
          `Every ${lower} is in the table below with its active and inactive counts.`;
      }
      const total = num(d.total);
      if (total === 0) return `I couldn't find any users with a ${lower} matching ${b(d.value)}. Ask for "users by ${lower}" to see every value Oracle has.`;
      const vals: string[] = Array.isArray(d.matchedValues) ? d.matchedValues : [];
      const active0 = num(d.active);
      const statusLine = active0 === total ? (total === 1 ? 'They are active.' : 'All of them are active.') : `${b(fmt(active0))} active and ${b(fmt(total - active0))} inactive.`;
      if (d.attribute === 'MANAGER') {
        const mgr = vals.length === 1 ? b(vals[0]) : `managers matching ${b(d.value)} (${joinNames(vals.slice(0, 5))})`;
        return `${b(plural(total, 'user'))} ${total === 1 ? 'reports' : 'report'} to ${mgr}. ${statusLine}` + (p.countOnly ? '' : ' The table shows each one with their business unit, department, job and location.');
      }
      const where = vals.length === 1 ? `${lower} ${b(vals[0])}` : `${plural(vals.length, lower, plur)} matching ${b(d.value)} (${joinNames(vals.slice(0, 5))}${vals.length > 5 ? ', and more' : ''})`;
      const active = num(d.active);
      return `${b(plural(total, 'user'))} ${total === 1 ? 'is' : 'are'} in ${where}. ` +
        (active === total ? (total === 1 ? 'They are active.' : 'All of them are active.') : `${b(fmt(active))} active and ${b(fmt(total - active))} inactive.`) +
        (p.countOnly ? '' : ' The table shows each one with their business unit, department, job, location, manager and role count.');
    }

    case 'PRIORITY_CONTROLS': {
      const pr = Object.entries(d.byPriority || {}).sort().map(([p, v]) => `priority ${p}: ${fmt(v)}`).join(', ');
      return `${b(plural(num(d.total), 'control'))} ${num(d.total) === 1 ? 'is' : 'are'} high priority (priority 1 or 2), out of ${fmt(d.totalControls)} controls. ` +
        (pr ? `Across all controls: ${pr}. ` : '') + 'The table lists them with the busiest first.';
    }

    case 'CERT_COMPLETION': {
      const l = d.leader;
      if (!l) return `None of your ${fmt(d.total)} certification campaigns has a completion percentage recorded yet.`;
      return `${b(l.name)} is the ${d.order === 'DESC' ? 'most' : 'least'} complete certification at ${b(`${Number(l.complete)}%`)}` +
        `${l.due ? `, due ${l.due}` : ''}. The table ranks all ${fmt(d.ranked)} campaigns by completion.`;
    }

    case 'USERS_BY_MODULE':
      return num(d.total) === 0
        ? `Nobody holds a ${d.module} role at the moment, based on the latest sync.`
        : `${b(plural(num(d.total), 'user'))} ${num(d.total) === 1 ? 'holds' : 'hold'} at least one ${b(d.module)} role.` +
          (num(d.inactive) === 0 ? (num(d.total) === 1 ? ' Their account is active.' : ' All of them are active.')
            : num(d.active) === 0 ? ' All of them are inactive.'
            : ` ${b(fmt(d.active))} of them ${num(d.active) === 1 ? 'is' : 'are'} active and ${b(fmt(d.inactive))} ${num(d.inactive) === 1 ? 'is' : 'are'} inactive.`) +
          tableHint(rows.length, num(d.total), 'users');

    case 'SECURITY_CHANGES': {
      if (d.unavailable) return `I couldn't reach Oracle's security audit log just now (${d.message}). Please try again in a moment.`;
      const window = d.explicitRange ? (d.fromDate === d.toDate ? `on ${d.fromDate}` : `between ${d.fromDate} and ${d.toDate}`) : num(d.days) === 1 ? 'today' : `in the last ${fmt(d.days)} days`;
      const roleTxt = d.roleName ? ` of ${b(d.roleName)}${d.roleCodes?.length === 1 && d.roleCodes[0] !== d.roleName ? ` (\`${d.roleCodes[0]}\`)` : ''}` : '';
      const byTxt = d.actor ? ` made by ${b(d.actor)}` : '';
      const pluralNoun = d.eventFilter === 'ROLE_ADD' ? 'role assignments' : d.eventFilter === 'ROLE_REMOVE' ? 'role removals' : d.roleName ? 'changes' : 'security changes';
      if (num(d.total) === 0) {
        return `I don't see any ${pluralNoun}${roleTxt}${byTxt} ${window} in Oracle's security audit log.` +
          (d.actor || d.roleName ? ' That log records who made each role or permission change and which role changed, but not the user who received the role.' : '') +
          (num(d.days) < 30 ? ' Ask about the last 30 days to look further back.' : '');
      }
      const types = (d.byType || []).slice(0, 4).map((t: any) => `${b(fmt(t.count))} ${String(t.type).toLowerCase()}`).join(', ');
      const actor = d.actor || d.roleName ? undefined : d.topActors?.[0];
      const role = d.roleName ? undefined : d.topRoles?.[0];
      const noun = d.eventFilter === 'ROLE_ADD' ? 'role assignment' : d.eventFilter === 'ROLE_REMOVE' ? 'role removal' : d.roleName ? 'change' : 'security change';
      const showTypes = d.eventFilter === 'ALL' || !d.eventFilter;
      const last = rows[0]?.when ? ` The most recent was on ${String(rows[0].when).slice(0, 16)}${d.actor ? '' : ` by ${b(rows[0].changedBy)}`}.` : '';
      return `I found ${b(plural(num(d.total), noun))}${roleTxt}${byTxt} ${window}` + (showTypes && types ? `: ${types}.` : '.') +
        (actor ? ` ${b(actor.user)} made the most changes (${fmt(actor.count)}).` : '') +
        (d.roleName && !d.actor && d.topActors?.length ? ` Made by: ${d.topActors.slice(0, 3).map((a: any) => `${b(a.user)} (${fmt(a.count)})`).join(', ')}.` : '') +
        (role ? ` The role changed most often was \`${role.role}\` (${fmt(role.count)} times).` : '') +
        (d.roleName || d.actor ? last : '') +
        tableHint(rows.length, num(d.total), 'changes');
    }

    case 'HIGH_RISK_ROLES': {
      if (!num(d.total)) return `I don't see any high-risk roles in the synced catalog.`;
      const list = (d.roles || []).map((r: any) => `${b(r.roleName)} (${r.riskLevel}, ${fmt(r.members)} active users)`).join(', ');
      const crit = num(d.criticalCount);
      const high = num(d.highCount);
      const refreshBit = d.dataRefreshDate ? ` Data refresh date: ${b(d.dataRefreshDate)}.` : '';
      return `There are ${b(plural(num(d.total), 'approved high-risk role'))} (${b(fmt(crit))} Critical, ${b(fmt(high))} High): ${list}. ` +
        `${b(fmt(d.usersHolding))} unique active users hold at least one of them (directly or through inheritance).${refreshBit}` +
        tableHint(rows.length, num(d.total), 'roles');
    }

    case 'SOD_CONFLICTS': {
      if (d.controlId !== undefined && d.conflictingRoles) {
        if (d.controlNotFound) {
          return `I couldn't find a control matching ${b(d.controlName || 'that name')} in your synced Advanced Controls catalog.`;
        }
        const roles: string[] = d.conflictingRoles;
        if (roles.length === 0) {
          const st = d.controlStatus ? ` (${String(d.controlStatus).toLowerCase()})` : '';
          return `Control ${b(d.controlName)} (\`${d.controlId}\`)${st} has no recorded conflicting role incidents in the synced incident data.`;
        }
        const pairs: string[] = Array.isArray(d.conflictingRolePairs) ? d.conflictingRolePairs : [];
        const pairBit = pairs.length > 0 ? ` Reported conflict pairs: ${pairs.slice(0, 3).map(p => b(p)).join(', ')}.` : '';
        return `Control ${b(d.controlName)} (\`${d.controlId}\`) has ${b(plural(roles.length, 'conflicting role'))} across ${b(plural(num(d.incidents), 'incident'))} (${fmt(d.openIncidents)} open) affecting ${b(plural(num(d.users), 'user'))}: ` +
          `${roles.slice(0, 6).map(r => b(r)).join(', ')}${roles.length > 6 ? ` and ${fmt(roles.length - 6)} more` : ''}.${pairBit} ` +
          `The table shows each conflicting role along with the access points and affected users.`;
      }
      if (d.username !== undefined && d.conflictingRoles) {
        if (!num(d.controls)) return `${b(d.username)} has no segregation-of-duties incidents in the latest sync.`;
        const roles: string[] = d.conflictingRoles;
        return `${b(d.username)} has ${b(plural(num(d.incidents), 'incident'))} (${fmt(d.openIncidents)} open) on ${b(plural(num(d.controls), 'control'))}. ` +
          `The roles involved are ${roles.slice(0, 6).map(r => b(r)).join(', ')}${roles.length > 6 ? ` and ${fmt(roles.length - 6)} more` : ''}. ` +
          `The table shows each control with the conflicting roles and the access points behind it.`;
      }
      const c = d.topControls?.[0];
      return `${b(plural(num(d.users), 'user'))} ${num(d.users) === 1 ? 'has' : 'have'} open segregation-of-duties conflicts, across ${b(plural(num(d.openIncidents), 'open incident'))} on ${fmt(d.controls)} controls.` +
        (rows[0] ? ` ${b(rows[0].user)} has the most, with ${fmt(rows[0].openIncidents)} open incidents on ${fmt(rows[0].controlsViolated)} controls.` : '') +
        (c ? ` The control raising the most is ${b(c.name || c.controlId)} (control ${c.controlId}, ${fmt(c.incidents)} open incidents).` : '') +
        ` The table ranks the top ${fmt(rows.length)} users.`;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Security statistics (counts)
// ---------------------------------------------------------------------------
function statisticsNarrative(s: any, targetMetric?: string, category?: string, lifecycleStatus?: string, controlStatus?: string): string | null {
  const totalUsers = num(s.totalUsers), active = num(s.activeUsers), inactive = num(s.inactiveUsers);
  const multi = num(s.multipleRoleUsersCount), single = num(s.singleRoleUsersCount), none = num(s.usersWithoutRolesCount);
  const admins = num(s.securityAdminsCount);
  const totalRoles = num(s.totalRoles), duty = num(s.dutyRolesCount), job = num(s.jobRolesCount);
  const abstract = num(s.abstractRolesCount), data = num(s.dataRolesCount), grc = num(s.grcRolesCount);
  const totalIncidents = num(s.totalIncidents), accessInc = num(s.accessIncidents), txInc = num(s.transactionIncidents);
  const totalControls = num(s.totalControls), accessCtl = num(s.accessControls), txCtl = num(s.transactionControls);
  const activeCtl = num(s.activeControls), inactiveCtl = num(s.inactiveControls);
  const tm = String(targetMetric || '').toUpperCase();
  const cat = String(category || '');

  if (tm === 'TOTAL_USERS' || tm === 'USERS') {
    if (totalUsers === 0) return "I don't see any users in the synced data yet. Once a sync completes, I'll be able to count them for you.";
    let t = `You have ${b(plural(totalUsers, 'user'))} in total. ${b(fmt(active))} are active (${pct(active, totalUsers)}) and ${b(fmt(inactive))} are inactive (${pct(inactive, totalUsers)}).`;
    if (multi || none) t += ` Worth knowing: ${b(fmt(multi))} users hold more than one role, and ${b(fmt(none))} don't have any role at all.`;
    return t;
  }
  if (tm === 'ACTIVE_USERS') return `There are ${b(plural(active, 'active user'))} right now, which is ${pct(active, totalUsers)} of your ${fmt(totalUsers)} users.`;
  if (tm === 'INACTIVE_USERS') return `There are ${b(plural(inactive, 'inactive user'))} right now, ${pct(inactive, totalUsers)} of your ${fmt(totalUsers)} users.`;
  if (tm === 'MULTIPLE_ROLE_USERS') {
    return `${b(plural(multi, 'user'))} ${multi === 1 ? 'holds' : 'hold'} more than one role, out of ${fmt(totalUsers)} users in total. ` +
      `That's usually a good place to start a review, since it's where privileges tend to pile up and duties can overlap.`;
  }
  if (tm === 'USERS_WITHOUT_ROLES') return `${b(plural(none, 'user'))} ${none === 1 ? "doesn't" : "don't"} have any role assigned at the moment, out of ${fmt(totalUsers)} users in total.`;
  if (tm === 'SINGLE_ROLE_USERS') return `${b(plural(single, 'user'))} ${single === 1 ? 'has' : 'have'} exactly one role, out of ${fmt(totalUsers)} users in total.`;
  if (tm === 'SECURITY_ADMINS') return `I count ${b(plural(admins, 'user'))} with a security administration role (Security Administrator or IT Security Manager).`;

  const roleCat: Array<[boolean, number, string]> = [
    [cat === 'Duty' || tm === 'DUTY_ROLES', duty, 'duty role'],
    [cat === 'Job' || tm === 'JOB_ROLES', job, 'job role'],
    [cat === 'Abstract' || tm === 'ABSTRACT_ROLES', abstract, 'abstract role'],
    [cat === 'Data' || tm === 'DATA_ROLES', data, 'data role'],
    [cat === 'GRC' || tm === 'GRC_ROLES', grc, 'GRC role']
  ];
  const catTotal = (duty + job + abstract + data + (grc > 0 ? grc : 0)) || totalRoles;
  for (const [hit, count, label] of roleCat) {
    if (hit) return `There are ${b(plural(count, label))} configured, which is ${pct(count, catTotal)} of all ${fmt(catTotal)} security roles.`;
  }
  if (tm === 'ROLE_CATEGORIES') {
    if (catTotal === 0) return "I don't see any roles in the synced data yet.";
    return `Your dashboard organizes ${b(plural(catTotal, 'security role'))} across ${grc > 0 ? '5' : '4'} categories: ` +
      `${b(fmt(duty))} Duty (${pct(duty, catTotal)}), ${b(fmt(job))} Job (${pct(job, catTotal)}), ${b(fmt(abstract))} Abstract (${pct(abstract, catTotal)}), and ${b(fmt(data))} Data (${pct(data, catTotal)})` +
      (grc > 0 ? `, plus ${b(fmt(grc))} GRC (${pct(grc, catTotal)})` : '') + '.\n\n' +
      `• **Job Roles (${fmt(job)})**: Assigned directly to users, defining primary business personae (e.g., Accounts Payable Manager, IT Security Manager).\n` +
      `• **Duty Roles (${fmt(duty)})**: Modular functional privilege bundles inherited by Job Roles to enforce Segregation of Duties (SoD).\n` +
      `• **Abstract Roles (${fmt(abstract)})**: Universal enterprise baseline personae (e.g., Employee, Contingent Worker, Line Manager).\n` +
      `• **Data Roles (${fmt(data)})**: Dimension-scoped roles binding job duties to Ledgers, Business Units, or Inventory Organizations.` +
      (grc > 0 ? `\n• **GRC Roles (${fmt(grc)})**: Specialized administrative and auditor access for risk and compliance teams.` : '') +
      '\n\nThe full category breakdown is in the table below.';
  }
  if (tm === 'TOTAL_ROLES' || tm === 'ROLES') {
    if (catTotal === 0) return "I don't see any roles in the synced data yet.";
    const parts: string[] = [];
    if (duty) parts.push(`${b(fmt(duty))} duty roles`);
    if (job) parts.push(`${b(fmt(job))} job roles`);
    if (abstract) parts.push(`${b(fmt(abstract))} abstract roles`);
    if (data) parts.push(`${b(fmt(data))} data roles`);
    if (grc) parts.push(`${b(fmt(grc))} GRC roles`);
    return `There are ${b(plural(catTotal, 'security role'))} configured.` +
      (parts.length ? ` They break down into ${parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0]}.` : '');
  }

  // A named lifecycle status ("resolved incidents") is answered by the lifecycle branch below.
  const hasLifecycle = ['ASSIGNED', 'ACCEPTED', 'REMEDIATE', 'RESOLVED'].includes(String(lifecycleStatus || '').toUpperCase());
  if ((tm === 'TOTAL_INCIDENTS' || tm === 'INCIDENTS') && !hasLifecycle) {
    if (totalIncidents === 0) return 'I don\'t see any control incidents in the synced data right now.';
    let t = `There are ${b(plural(totalIncidents, 'incident'))} across all your controls.`;
    if (accessInc || txInc) {
      t += ` Most of them come from access controls (${b(fmt(accessInc))}, ${pct(accessInc, totalIncidents)}), with ${b(fmt(txInc))} from transaction controls.`;
      if (accessInc < txInc) t = `There are ${b(plural(totalIncidents, 'incident'))} across all your controls: ${b(fmt(accessInc))} from access controls and ${b(fmt(txInc))} from transaction controls.`;
    }
    return t;
  }
  const lcStatus = String(lifecycleStatus || '').toUpperCase();
  const lcMeta: Record<string, { key: string; label: string; global: number }> = {
    ASSIGNED: { key: 'assigned', label: 'Assigned', global: num(s.assignedIncidents) },
    ACCEPTED: { key: 'accepted', label: 'Accepted', global: num(s.acceptedIncidents) },
    REMEDIATE: { key: 'remediate', label: 'Remediate', global: num(s.remediateIncidents) },
    RESOLVED: { key: 'resolved', label: 'Resolved', global: num(s.resolvedIncidents) },
  };
  const lcInfo = lcMeta[lcStatus];

  const formatDomainBreakdown = (bd: any): string => {
    if (!bd || typeof bd !== 'object') return '';
    const a = num(bd.assigned), acc = num(bd.accepted), rem = num(bd.remediate), res = num(bd.resolved);
    if (a + acc + rem + res === 0) return '';
    return ` Status breakdown: ${b(fmt(a))} Assigned, ${b(fmt(acc))} Accepted, ${b(fmt(rem))} Remediate, and ${b(fmt(res))} Resolved.`;
  };
  if (tm === 'ASSIGNED_INCIDENTS' || ((tm === 'TOTAL_INCIDENTS' || tm === 'INCIDENTS') && lcInfo)) {
    const info = tm === 'ASSIGNED_INCIDENTS' ? lcMeta.ASSIGNED : lcInfo!;
    return `There ${info.global === 1 ? 'is' : 'are'} ${b(`${fmt(info.global)} ${info.label}`)} ${info.global === 1 ? 'incident' : 'incidents'} across all controls (${pct(info.global, totalIncidents)} of ${fmt(totalIncidents)} total). ` +
      `Full breakdown: ${b(fmt(num(s.assignedIncidents)))} Assigned, ${b(fmt(num(s.acceptedIncidents)))} Accepted, ${b(fmt(num(s.remediateIncidents)))} Remediate, and ${b(fmt(num(s.resolvedIncidents)))} Resolved.`;
  }
  if (tm === 'ACCESS_INCIDENTS') {
    const bd = s.accessIncidentBreakdown;
    if (lcInfo && bd && typeof bd === 'object') {
      const cnt = num(bd[lcInfo.key]);
      return `There ${cnt === 1 ? 'is' : 'are'} ${b(`${fmt(cnt)} ${lcInfo.label}`)} ${cnt === 1 ? 'incident' : 'incidents'} in Access Controls (${pct(cnt, accessInc)} of ${fmt(accessInc)} total Access Control incidents).` +
        formatDomainBreakdown(bd);
    }
    return `Access controls account for ${b(plural(accessInc, 'incident'))}, which is ${pct(accessInc, totalIncidents)} of all ${fmt(totalIncidents)} incidents.` +
      formatDomainBreakdown(bd);
  }
  if (tm === 'TRANSACTION_INCIDENTS') {
    const bd = s.transactionIncidentBreakdown;
    if (lcInfo && bd && typeof bd === 'object') {
      const cnt = num(bd[lcInfo.key]);
      return `There ${cnt === 1 ? 'is' : 'are'} ${b(`${fmt(cnt)} ${lcInfo.label}`)} ${cnt === 1 ? 'incident' : 'incidents'} in Transaction Controls (${pct(cnt, txInc)} of ${fmt(txInc)} total Transaction Control incidents).` +
        formatDomainBreakdown(bd);
    }
    return `Transaction controls account for ${b(plural(txInc, 'incident'))}, which is ${pct(txInc, totalIncidents)} of all ${fmt(totalIncidents)} incidents.` +
      formatDomainBreakdown(bd);
  }

  const cs = String(controlStatus || '').toUpperCase();
  const accActive = num(s.accessActiveControls), accInactive = num(s.accessInactiveControls);
  const txActive = num(s.transactionActiveControls), txInactive = num(s.transactionInactiveControls);

  if (tm === 'TOTAL_CONTROLS' || tm === 'CONTROLS') {
    if (totalControls === 0) return "I don't see any Advanced Controls in the synced data yet.";
    if (cs === 'ACTIVE') {
      return `There ${activeCtl === 1 ? 'is' : 'are'} ${b(plural(activeCtl, 'active Advanced Control'))} (${pct(activeCtl, totalControls)}% of ${fmt(totalControls)} total; ${b(fmt(inactiveCtl))} inactive).`;
    }
    if (cs === 'INACTIVE') {
      return `There ${inactiveCtl === 1 ? 'is' : 'are'} ${b(plural(inactiveCtl, 'inactive Advanced Control'))} (${pct(inactiveCtl, totalControls)}% of ${fmt(totalControls)} total; ${b(fmt(activeCtl))} active).`;
    }
    let t = `You have ${b(plural(totalControls, 'Advanced Control'))} set up: ${b(fmt(accessCtl))} access controls and ${b(fmt(txCtl))} transaction controls.`;
    if (activeCtl || inactiveCtl) t += ` ${b(fmt(activeCtl))} of them ${activeCtl === 1 ? 'is' : 'are'} active and ${b(fmt(inactiveCtl))} ${inactiveCtl === 1 ? 'is' : 'are'} inactive.`;
    return t;
  }
  if (tm === 'ROLES_WITHOUT_USERS' || tm === 'ROLES_WITH_USERS') {
    const without = num(s.rolesWithoutUsersCount), withU = num(s.rolesWithUsersCount);
    if (totalRoles === 0) return null;
    return tm === 'ROLES_WITHOUT_USERS'
      ? `${b(plural(without, 'role'))} ${without === 1 ? "isn't" : "aren't"} assigned to anyone right now, which is ${pct(without, totalRoles)} of your ${fmt(totalRoles)} roles. Only ${b(fmt(withU))} roles have at least one user. In Oracle, duty roles normally reach users through job roles rather than direct assignment, so a high number here is expected.`
      : `${b(plural(withU, 'role'))} ${withU === 1 ? 'has' : 'have'} at least one user assigned, out of ${fmt(totalRoles)} roles. The other ${b(fmt(without))} aren't assigned to anyone directly.`;
  }
  if (tm === 'CONTROLS_WITHOUT_INCIDENTS' || tm === 'CONTROLS_WITH_INCIDENTS') {
    const tc = num(s.totalControls);
    if (tc === 0) return null;
    const without = num(s.controlsWithoutIncidents), withInc = num(s.controlsWithIncidents);
    const nameList = (list: any, withCounts: boolean): string => {
      if (!Array.isArray(list) || list.length === 0 || list.length > 60) return '';
      return '\n\n' + list.map((c: any, i: number) =>
        `${i + 1}. ${b(String(c.name))} (${c.control}, ${String(c.type).toLowerCase()}${withCounts ? `, ${fmt(num(c.incidents))} incidents` : ''})`
      ).join('\n');
    };
    if (tm === 'CONTROLS_WITHOUT_INCIDENTS') {
      return `${b(plural(without, 'control'))} ${without === 1 ? 'has' : 'have'} zero incidents, out of ${fmt(tc)} Advanced Controls (${pct(without, tc)}). That's ${b(plural(num(s.accessControlsWithoutIncidents), 'access control'))} and ${b(plural(num(s.transactionControlsWithoutIncidents), 'transaction control'))}. The other ${b(fmt(withInc))} controls have raised at least one incident.${nameList(s.controlsWithoutIncidentsList, false)}`;
    }
    return `${b(plural(withInc, 'control'))} ${withInc === 1 ? 'has' : 'have'} raised at least one incident, out of ${fmt(tc)} Advanced Controls (${pct(withInc, tc)}): ${b(fmt(num(s.accessControlsWithIncidents)))} access and ${b(fmt(num(s.transactionControlsWithIncidents)))} transaction controls. The other ${b(fmt(without))} have zero incidents.${nameList(s.controlsWithIncidentsList, true)}`;
  }
  if (tm === 'ROLES_WITHOUT_PRIVILEGES') {
    const noPrivs = num(s.rolesWithoutPrivilegesCount);
    if (totalRoles === 0) return null;
    const list: any[] = Array.isArray(s.rolesWithoutPrivilegesList) ? s.rolesWithoutPrivilegesList : [];
    let t = `${b(plural(noPrivs, 'role'))} ${noPrivs === 1 ? 'has' : 'have'} no privileges assigned, which is ${pct(noPrivs, totalRoles)} of your ${fmt(totalRoles)} roles. The other ${b(fmt(totalRoles - noPrivs))} roles grant at least one privilege.`;
    if (list.length > 0) {
      const byCat = new Map<string, number>();
      for (const r of list) byCat.set(r.category || 'Other', (byCat.get(r.category || 'Other') || 0) + 1);
      const cats = [...byCat.entries()].sort((a, c) => c[1] - a[1]).map(([c, n]) => `${b(fmt(n))} ${String(c).toLowerCase()}`).join(', ');
      const held = list.filter(r => num(r.users) > 0);
      t += ` By type: ${cats}.`;
      t += held.length > 0
        ? ` ${b(fmt(held.length))} of these roles ${held.length === 1 ? 'is' : 'are'} still assigned to users, so those users get nothing from them.`
        : ' None of them is assigned to any user.';
      const shown = list.slice(0, 25);
      t += '\n\n' + shown.map((r, i) => `${i + 1}. ${b(String(r.displayName))} (\`${r.roleCode}\`, ${String(r.category || 'other').toLowerCase()}${num(r.users) > 0 ? `, ${plural(num(r.users), 'user')}` : ''})`).join('\n');
      if (list.length > shown.length) t += `\n\nThe full list of all ${fmt(list.length)} roles is in the table below. You can search, page through and export it.`;
    } else {
      t += ' Empty roles give users no access, so they are usually candidates for cleanup.';
    }
    return t;
  }
  if (tm === 'OVERVIEW' || tm === '') {
    if (totalUsers === 0 && totalRoles === 0) return null;
    const openInc = num(s.assignedIncidents) + num(s.remediateIncidents);
    let t = `Here's where things stand. You have ${b(plural(totalUsers, 'user'))}: ${b(fmt(active))} active and ${b(fmt(inactive))} inactive.`;
    if (none) t += ` ${b(fmt(none))} users have no role at all and ${b(fmt(multi))} hold more than one.`;
    if (totalRoles) t += ` Your catalog has ${b(plural(totalRoles, 'role'))} (${fmt(duty)} duty, ${fmt(job)} job, ${fmt(abstract)} abstract, ${fmt(data)} data).`;
    if (totalControls) t += ` ${b(plural(totalControls, 'Advanced Control'))} ${totalControls === 1 ? 'is' : 'are'} monitoring access${totalIncidents ? `, and they have raised ${b(plural(totalIncidents, 'incident'))}` : ''}${openInc ? `, ${b(fmt(openInc))} of which ${openInc === 1 ? 'is' : 'are'} still open` : ''}.`;
    if (openInc > 0 && totalIncidents > 0 && openInc / totalIncidents > 0.5) t += ' The open incident backlog is the biggest thing to work on.';
    return t;
  }
  if (tm === 'ACCESS_CONTROLS') {
    if (cs === 'ACTIVE') {
      return `There ${accActive === 1 ? 'is' : 'are'} ${b(plural(accActive, 'active access control'))} (${pct(accActive, accessCtl)}% of ${fmt(accessCtl)} access controls; ${b(fmt(accInactive))} inactive).`;
    }
    if (cs === 'INACTIVE') {
      return `There ${accInactive === 1 ? 'is' : 'are'} ${b(plural(accInactive, 'inactive access control'))} (${pct(accInactive, accessCtl)}% of ${fmt(accessCtl)} access controls; ${b(fmt(accActive))} active).`;
    }
    return `You have ${b(plural(accessCtl, 'access control'))} (${b(fmt(accActive))} active and ${b(fmt(accInactive))} inactive), out of ${fmt(totalControls)} controls in total.`;
  }
  if (tm === 'TRANSACTION_CONTROLS') {
    if (cs === 'ACTIVE') {
      return `There ${txActive === 1 ? 'is' : 'are'} ${b(plural(txActive, 'active transaction control'))} (${pct(txActive, txCtl)}% of ${fmt(txCtl)} transaction controls; ${b(fmt(txInactive))} inactive).`;
    }
    if (cs === 'INACTIVE') {
      return `There ${txInactive === 1 ? 'is' : 'are'} ${b(plural(txInactive, 'inactive transaction control'))} (${pct(txInactive, txCtl)}% of ${fmt(txCtl)} transaction controls; ${b(fmt(txActive))} active).`;
    }
    return `You have ${b(plural(txCtl, 'transaction control'))} (${b(fmt(txActive))} active and ${b(fmt(txInactive))} inactive), out of ${fmt(totalControls)} controls in total.`;
  }

  return null;
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------
export function composeNarrative(intent: string, parameters: any, toolResult: ToolExecutionResult | null): string | null {
  if (!toolResult || !toolResult.success) return null;
  const data: any = toolResult.data;
  if (!data || typeof data !== 'object') return null;
  const p = parameters || {};

  switch (intent) {
    case 'USERS_BY_ROLE': {
      if (data.roleNotFound) {
        const sug: any[] = Array.isArray(data.suggestions) ? data.suggestions : [];
        if (sug.length) {
          return `There's no role called ${b(data.roleName || p.roleName || '')} in your Oracle catalog. The closest roles are ` +
            `${joinNames(sug.map(x => `${x.roleName} (${plural(num(x.memberCount), 'user')})`))}. Tell me which one you meant and I'll run it again.`;
        }
        return `I couldn't find a role called ${b(data.roleName || p.roleName || '')} in the synced role catalog. Could you check the spelling? ` +
          `You can also ask me to "find roles containing" part of the name.`;
      }
      const users = Array.isArray(data.users) ? data.users : [];
      const total = num(data.totalMatching ?? users.length);
      const roles: string[] = Array.isArray(data.roles) && data.roles.length > 1 ? data.roles : [];
      const subject = roles.length > 1 ? `both ${joinNames(roles)}` : `the ${b(data.roleName || p.roleName || 'requested')} role`;
      const priv = data.privilegeSummary;
      const privNote = priv
        ? ` In the Role Privilege Summary, it grants ${b(fmt(priv.totalPrivileges))} total privileges (${b(fmt(priv.directPrivileges))} Direct Privileges, ${b(fmt(priv.indirectPrivileges))} Indirect Privileges).`
        : '';
      if (total === 0) {
        return (roles.length > 1
          ? `Nobody holds ${subject} at the moment, based on the latest sync.`
          : `Nobody has ${subject} at the moment, based on the latest sync.`) + privNote;
      }
      const inhNote = Array.isArray(data.inheritedFromRoles) && data.inheritedFromRoles.length > 0
        ? ` (inherited via ${joinNames(data.inheritedFromRoles)})`
        : '';
      return `I found ${b(plural(total, 'user'))} with ${subject}${inhNote}.` + activeSplit(users, total) + privNote + tableHint(users.length, total, 'users');
    }

    case 'ROLES_BY_USER':
    case 'GET_USER': {
      // "What is X's business unit / department / job / location / manager?"
      const profileField = ({ businessunit: 'businessUnit', bu: 'businessUnit', department: 'department', job: 'job', jobtitle: 'job', location: 'location', manager: 'manager', linemanager: 'manager' } as Record<string, string>)[String(p.targetField || '').toLowerCase().replace(/[\s_-]+/g, '')];
      if (profileField && (data.displayName || data.userName)) {
        const who = `${b(data.displayName || data.userName)}${data.userName && data.userName !== data.displayName ? ` (\`${data.userName}\`)` : ''}`;
        const label = ({ businessUnit: 'business unit', department: 'department', job: 'job', location: 'location', manager: 'manager' } as Record<string, string>)[profileField];
        const val = data[profileField];
        return val ? `${who}'s ${label} is ${b(val)}.` + profileSentence(data, profileField)
          : `Oracle doesn't have a ${label} recorded for ${who}.` + profileSentence(data, profileField);
      }
      if (p.targetField) return null; // single-field lookups (e.g. person number) keep their exact wording
      if (data.message || !(data.displayName || data.userName)) {
        const asked = String(p.userId || p.username || '');
        return /^\d{5,}$/.test(asked.trim())
          ? `I couldn't find anyone with person number ${b(asked)} in the synced user data.`
          : `I couldn't find a user matching ${b(asked)}. Try their exact username, email address or person number.`;
      }
      const name = data.displayName || data.userName;
      const handle = data.userName && data.userName !== name ? ` (\`${data.userName}\`)` : '';
      const roles: any[] = Array.isArray(data.assignedRoles) ? data.assignedRoles : (Array.isArray(data.roles) ? data.roles : []);
      const names = roles.map(roleNameOf).filter(Boolean);
      const catLabel = p.roleCategory ? `${String(p.roleCategory).toLowerCase()} ` : '';
      const status = (data.active === false
        ? ' Their account is currently inactive, so none of this access is in active use.'
        : data.active === true ? ' Their account is active.' : '') + profileSentence(data);
      // When the user was looked up by person number, say which account that number belongs to.
      const askedId = String(p.userId || p.username || '').trim();
      const pn = data.personNumber ? String(data.personNumber) : '';
      const pnLead = pn && askedId === pn ? `Person number ${b(pn)} belongs to ` : '';
      if (pnLead) {
        const who = `${b(name)}${handle}`;
        if (names.length === 0) return `${pnLead}${who}, who doesn't have any ${catLabel}roles assigned right now.${status}`;
        const lead = names.length <= 3 ? `: ${joinNames(names)}` : `, including ${joinNames(names.slice(0, 3))}`;
        return `${pnLead}${who}, who has ${b(plural(names.length, `${catLabel}role`))} assigned${lead}.${status}` +
          (names.length > 3 ? ' The full list is below.' : '');
      }
      if (names.length === 0) {
        return `${b(name)}${handle} doesn't have any ${catLabel}roles assigned right now.${status}`;
      }
      const preview = names.length <= 3
        ? `: ${joinNames(names)}`
        : `, including ${joinNames(names.slice(0, 3))}`;
      return `${b(name)}${handle} has ${b(plural(names.length, `${catLabel}role`))} assigned${preview}.${status}` +
        (names.length > 3 ? ' The full list is below.' : '');
    }

    case 'LIST_USERS': {
      if (data.isDuplicateReport) {
        const groups: any[] = data.duplicateAccounts || data.duplicates || [];
        if (groups.length === 0) return 'Good news: I found no email address shared by more than one user account.';
        const accounts = groups.reduce((s, g) => s + num(g.userCount || g.count || (Array.isArray(g.usernames) ? g.usernames.length : 0)), 0);
        const biggest = [...groups].sort((x, y) => num(y.userCount || y.count || y.usernames?.length) - num(x.userCount || x.count || x.usernames?.length))[0];
        const bigN = num(biggest?.userCount || biggest?.count || biggest?.usernames?.length);
        return `I found ${b(plural(groups.length, 'email address', 'email addresses'))} shared by more than one account, covering ${b(plural(accounts, 'account'))} in total.` +
          (biggest ? ` The largest group is ${b(biggest.email)}, used by ${fmt(bigN)} accounts.` : '') +
          ' Shared emails usually mean test or service accounts, or duplicates worth merging.';
      }
      const ft = String(p.filterType || 'NONE').toUpperCase();
      const total = num(data.totalMatching ?? data.totalCount);
      const shown = Array.isArray(data.users) ? data.users.length : 0;
      const hint = total > 0 ? (shown < total ? ` The table below lets you page through all of them.` : ` They're all in the table below.`) : '';
      if (p.businessUnit) return `I found ${b(plural(total, 'user'))} in the ${b(p.businessUnit)} business unit.${hint}`;
      if (ft === 'INACTIVE') return `There are ${b(plural(total, 'inactive user account'))} right now.${hint}`;
      if (ft === 'ACTIVE') return `There are ${b(plural(total, 'active user'))} right now.${hint}`;
      if (ft === 'NO_ROLES') return `${b(plural(total, 'user'))} ${total === 1 ? "doesn't" : "don't"} have any role assigned at the moment.${hint}`;
      if (ft === 'SINGLE_ROLE') return `${b(plural(total, 'user'))} ${total === 1 ? 'has' : 'have'} exactly one role.${hint}`;
      if (ft === 'MULTIPLE_ROLES') {
        return `${b(plural(total, 'user'))} ${total === 1 ? 'holds' : 'hold'} more than one role. ` +
          `It's worth reviewing them, since that's where privileges tend to pile up and duties can overlap.${hint}`;
      }
      if (p.filter || p.keyword) {
        const fVal = String(p.filter || p.keyword);
        return `I found ${b(plural(total, 'user'))} matching ${b(fVal)}.${hint}`;
      }
      if (ft === 'NONE') return `There are ${b(plural(total, 'user'))} in the directory.${hint}`;
      if (ft === 'HIGH_RISK' || ft === 'HIGH_RISK_USERS' || ft === 'ADMIN_ROLES') {
        return `${b(plural(total, 'user'))} ${total === 1 ? 'holds' : 'hold'} a high-risk role: a security administration or IT security role such as ` +
          `${b('IT Security Manager')} or ${b('Access Request Security Administrator')} (the same rule the Users page uses).${hint}`;
      }
      return null;
    }

    case 'SECURITY_STATISTICS':
      return statisticsNarrative(data, p.targetMetric, p.category, p.lifecycleStatus, p.controlStatus);

    case 'CONTROLS_LIST': {
      if (data.creatorsOnly || data.statusTypesOnly) return null;
      const controls = Array.isArray(data.controls) ? data.controls : [];
      const matching = num(data.totalMatching ?? controls.length);
      const total = num(data.totalControls ?? matching);
      if (matching === 0) return `None of your ${fmt(total)} controls match that.`;
      const filterWords = [p.status, p.type].filter(Boolean).map((x: string) => String(x).toLowerCase()).join(' ');
      if (p.countOnly) {
        const label = filterWords ? `${filterWords} controls` : 'controls';
        return `You have ${b(fmt(matching))} ${label}, out of ${fmt(total)} controls in total.`;
      }
      const scope = matching === total
        ? `all ${b(plural(total, 'control'))}`
        : filterWords
          ? `the ${b(plural(matching, `${filterWords} control`))} (out of ${fmt(total)} in total)`
          : `${b(fmt(matching))} of your ${fmt(total)} controls`;
      let t = `Here ${matching === 1 ? 'is' : 'are'} ${scope}.`;
      if (p.top && controls[0]) {
        t = `Here are the controls with the most incidents. ${b(controls[0].name)} leads with ${b(plural(num(controls[0].incidents), 'incident'))}.`;
      }
      return t + tableHint(controls.length, matching, 'controls');
    }

    case 'CONTROL_DETAILS': {
      const c = data.control;
      if (!c || p.countOnly) return null;
      const bits: string[] = [];
      if (c.type) bits.push(`an ${String(c.type).toLowerCase()} control`);
      const st = [c.status, c.state].filter(Boolean).map((x: string) => String(x).toLowerCase()).join(' and ');
      return `${b(c.name)} (\`${c.control}\`) is ${bits.length ? bits[0] : 'a control'}${st ? ` that's currently ${st}` : ''}. ` +
        `It has raised ${b(plural(num(data.incidentCount), 'incident'))} so far. The full details are below.`;
    }

    case 'INCIDENTS_LIST': {
      if (data.message && !Array.isArray(data.incidents)) return null;
      const total = num(data.totalMatching);
      const scope = data.scopeLabel ? ` for ${b(data.scopeLabel)}` : '';
      const filters: string[] = [];
      if (p.status) filters.push(`status ${b(String(p.status).toUpperCase())}`);
      if (p.state) filters.push(`state ${b(String(p.state).toUpperCase())}`);
      if (p.role) filters.push(`role ${b(String(p.role))}`);
      if (p.accessPoint) filters.push(`access point ${b(String(p.accessPoint))}`);
      if (p.investigator) filters.push(`investigator ${b(String(p.investigator))}`);
      if (p.group) filters.push(`group ${b(String(p.group))}`);
      if (p.username) filters.push(`user ${b(String(p.username))}`);
      if (p.fromDate || p.toDate) {
        const df = p.dateField === 'LAST_UPDATED' ? 'last updated'
          : p.dateField === 'LAST_RUN' ? 'last run'
          : p.dateField === 'CLOSED' ? 'closed'
          : p.dateField === 'CREATION' ? 'created'
          : 'dated';
        if (p.fromDate && p.toDate && p.fromDate === p.toDate) {
          filters.push(`${df} on ${b(String(p.fromDate))}`);
        } else if (p.fromDate && p.toDate) {
          filters.push(`${df} between ${b(String(p.fromDate))} and ${b(String(p.toDate))}`);
        } else if (p.fromDate) {
          filters.push(`${df} from ${b(String(p.fromDate))}`);
        } else if (p.toDate) {
          filters.push(`${df} through ${b(String(p.toDate))}`);
        }
      }
      const filterBit = filters.length > 0 ? ` with ${filters.join(', ')}` : '';
      if (total === 0) return `I didn't find any incidents${scope}${filterBit}.`;
      const shown = num(data.returned ?? (Array.isArray(data.incidents) ? data.incidents.length : 0));
      return `I found ${b(plural(total, 'incident'))}${scope}${filterBit}.` +
        (shown > 0 && shown < total ? ` The table below shows them ${fmt(shown)} at a time, starting with page ${fmt(data.page || 1)}.` : ' They\'re all in the table below.');
    }

    case 'REPORTS_LIST': {
      const total = num(data.totalMatching);
      const scope = data.scopeLabel && data.scopeLabel !== 'all generated reports'
        ? ` for ${b(data.scopeLabel)}`
        : '';
      if (total === 0) return `I didn't find any generated reports${scope}.`;
      const shown = num(data.returned ?? (Array.isArray(data.reports) ? data.reports.length : 0));
      const statuses = Object.entries(data.byStatus || {});
      const statusBit = statuses.length > 1
        ? ` They break down as ${statuses.map(([st, n]) => `${fmt(Number(n))} ${String(st).toLowerCase()}`).join(', ')}.`
        : '';
      return `I found ${b(plural(total, 'generated report'))}${scope}.${statusBit}` +
        (shown > 0 && shown < total
          ? ` The table below shows them ${fmt(shown)} at a time, starting with page ${fmt(data.page || 1)}.`
          : ' They\u2019re all in the table below.');
    }

    case 'ROLE_PRIVILEGES': {
      if (data.ambiguous && Array.isArray(data.matches)) return ambiguousRoles(data);
      if (data.notFound) return `I couldn't find a role matching ${b(data.roleName)}. Try the full role name or its code.`;
      if (data.summary && Array.isArray(data.privileges) && data.scope) return rolePrivilegesNarrative(data);
      const privs = Array.isArray(data.privileges) ? data.privileges : null;
      if (!privs || !data.roleName) return null;
      const total = num(data.summary?.totalPrivileges ?? privs.length);
      const direct = num(data.summary?.directPrivileges ?? total);
      const indirect = num(data.summary?.indirectPrivileges ?? data.summary?.inheritedPrivileges ?? 0);
      if (total === 0) return `The ${b(data.roleName)} role doesn't grant any privileges in the synced data (0 Direct Privileges, 0 Indirect Privileges).`;
      const scope = String(p.privilegeScope || '').toUpperCase();
      if (scope === 'DIRECT') {
        return `The ${b(data.roleName)} role has ${b(plural(direct, 'Direct Privilege'))} (out of ${b(fmt(total))} total privileges; ${b(fmt(indirect))} Indirect Privileges inherited from duty roles).`;
      }
      if (scope === 'INDIRECT') {
        return `The ${b(data.roleName)} role has ${b(plural(indirect, 'Indirect Privilege'))} inherited from duty roles (out of ${b(fmt(total))} total privileges; ${b(fmt(direct))} Direct Privileges).`;
      }
      const examples = privs.slice(0, 3).map((x: any) => x?.name).filter(Boolean);
      return `The ${b(data.roleName)} role grants ${b(plural(total, 'total privilege'))}: ${b(fmt(direct))} Direct Privileges and ${b(fmt(indirect))} Indirect Privileges` +
        (examples.length ? `, including ${joinNames(examples)}` : '') + '.' +
        (privs.length > examples.length ? ' The full list is below.' : '');
    }

    case 'ROLES_BY_PRIVILEGE': {
      if (Array.isArray(data.possibleMatches) && data.possibleMatches.length && !num(data.count)) return null;
      const roles = Array.isArray(data.roles) ? data.roles : [];
      const count = num(data.count ?? roles.length);
      const priv = data.privilegeName || p.privilegeName || p.privilege || '';
      if (count === 0) return null; // keep the tool's own "not found" explanation
      const split = data.direct !== undefined ? ` ${b(fmt(data.direct))} grant it directly and ${b(fmt(data.inherited))} get it through a role they inherit.` : '';
      if (data.approximate && Array.isArray(data.privileges) && data.privileges.length > 1) {
        const names = data.privileges.slice(0, 4).map((x: any) => `${b(x.name)} (${fmt(x.roles)} roles)`).join(', ');
        return `There's no privilege named exactly "${priv}", so I matched the ${fmt(data.privileges.length)} privileges with those words in their name, such as ${names}. ` +
          `${b(plural(count, 'role'))} grant at least one of them.` + split + ' Ask about one privilege by its full name to narrow it down.' + tableHint(roles.length, count, 'roles');
      }
      const exactName = data.privileges?.length === 1 ? data.privileges[0].name : priv;
      return `${b(plural(count, 'role'))} ${count === 1 ? 'grants' : 'grant'} the ${b(exactName)} privilege.` + split + tableHint(roles.length, count, 'roles');
    }

    case 'USERS_BY_PRIVILEGE': {
      const users = Array.isArray(data.users) ? data.users : [];
      const count = num(data.total ?? users.length);
      const priv = data.privilege || p.privilege || p.privilegeName || '';
      if (count === 0) return `I didn't find any users who hold the ${b(priv)} privilege, based on the latest sync.`;
      return `${b(plural(count, 'user'))} ${count === 1 ? 'holds' : 'hold'} the ${b(priv)} privilege, through the roles assigned to them.` + tableHint(users.length, count, 'users');
    }

    case 'USER_ACCESS': {
      if (!Array.isArray(data.roles)) return null;
      const access = b(String(data.access || p.privilegeOrAccess || '').replace(/\s+access$/i, ''));
      const roles: any[] = data.roles;
      if (roles.length === 0) return `I couldn't find any role or privilege matching ${access} in your Oracle catalog. Try another word for it, such as the name of the task.`;
      const total = num(data.total), active = num(data.active);
      const top = roles.filter(r => num(r.users) > 0).slice(0, 3).map(r => `${r.roleName} (${fmt(r.users)})`);
      const privs: string[] = Array.isArray(data.privileges) ? data.privileges : [];
      const privText = num(data.privilegeCount)
        ? ` They match ${plural(num(data.privilegeCount), 'privilege')}` + (privs.length ? `, such as ${joinNames(privs.slice(0, 3))}` : '') + '.'
        : '';
      const approx = data.approximateMatch ? ` (nothing is named exactly that, so I matched similar wording)` : '';
      if (data.statusFilter) {
        const st = String(data.statusFilter).toLowerCase();
        return total === 0
          ? `No ${st} users have ${access} access${approx}. ${fmt(data.totalWithAccess)} users have it in total, all of them ${st === 'inactive' ? 'active' : 'inactive'}.`
          : `${b(plural(total, `${st} user`))} ${total === 1 ? 'has' : 'have'} ${access} access${approx}, out of ${fmt(data.totalWithAccess)} users with that access.` +
            ` They hold it through ${plural(roles.length, 'role')}.` + privText + ' The table lists them with the role that gives them this access.';
      }
      if (total === 0) {
        return `${plural(roles.length, 'role')} give ${access} access${approx}, but nobody holds any of them right now.` + privText;
      }
      return `${b(plural(total, 'user'))} ${total === 1 ? 'has' : 'have'} ${access} access${approx}` +
        (active === total ? '' : ` (${fmt(active)} active, ${fmt(total - active)} inactive)`) +
        `, through ${b(plural(roles.length, 'role'))}` + (top.length ? `. The most common are ${joinNames(top)}` : '') + '.' + privText +
        ' The table shows each user and the role that gives them this access.';
    }

    case 'PRIVILEGES_BY_USER': {
      if (data.summary && data.scope) return userPrivilegesNarrative(data);
      const privs = Array.isArray(data.privileges) ? data.privileges : [];
      const count = num(data.total ?? privs.length);
      const who = data.displayName ? `${b(data.displayName)} (\`${data.username}\`)` : b(data.username || p.username || '');
      if (count === 0) return `${who} doesn't have any privileges in the synced data. They may not have any roles assigned.`;
      return `${who} has ${b(plural(count, 'privilege'))}, all coming through their assigned roles.` + tableHint(privs.length, count, 'privileges');
    }

    case 'SECURITY_INSIGHT':
      return insightNarrative(data, p);

    case 'ROLE_HIERARCHY': {
      if (data.ambiguous && Array.isArray(data.matches)) return ambiguousRoles(data);
      if (data.notFound) return `I couldn't find a role matching ${b(data.roleName)}. Try the full role name or its code.`;
      if (!Array.isArray(data.related)) return null;
      return hierarchyNarrative(data);
    }

    case 'GET_ROLE':
    case 'ROLE_DETAILS': {
      const roles: any[] = Array.isArray(data.roles) ? data.roles : [];
      const ref = String(p.roleName || p.roleCode || p.role || p.keyword || p.filter || '').trim();
      if (roles.length === 0) return `I couldn't find a role matching ${b(ref)}. Try the full role name or its code.`;
      const q = ref.toLowerCase();
      const exact = roles.find(r => String(r.displayName || r.roleName || '').toLowerCase() === q || String(r.roleCode || r.id || '').toLowerCase() === q);
      // "AP Manager" -> Accounts Payable Manager plus custom copies of it: describe the single
      // Oracle-seeded role and name the copies, instead of asking the user to choose.
      const seeded = roles.filter(x => /^ORA_/i.test(String(x.roleCode || x.id || '')));
      const seededPick = !exact && roles.length > 1 && roles.length <= 5 && seeded.length === 1 ? seeded[0] : null;
      const r = exact || (roles.length === 1 ? roles[0] : seededPick);
      const others = seededPick ? roles.filter(x => x !== seededPick).map(x => x.displayName || x.roleName || x.roleCode) : [];
      if (!r) {
        const names = roles.slice(0, 5).map(x => x.displayName || x.roleName || x.roleCode);
        return `${b(plural(num(data.totalResults ?? roles.length), 'role'))} match ${b(ref)}, including ${joinNames(names)}. Tell me which one you mean and I'll explain what it does.` +
          tableHint(roles.length, num(data.totalResults ?? roles.length), 'roles');
      }
      const name = r.displayName || r.roleName || r.roleCode;
      const code = r.roleCode || r.id;
      const cat = r.category ? `${String(r.category).toLowerCase()} role` : 'role';
      const desc = String(r.description || '').trim();
      const privs = Array.isArray(r.privileges) ? r.privileges.length : num(r.privilegeCount);
      const members = num(r.memberCount ?? r.userCount ?? (Array.isArray(r.members) ? r.members.length : 0));
      return `${b(name)} (\`${code}\`) is a ${cat}${r.module ? ` in ${b(r.module)}` : ''}.` +
        (desc ? ` ${desc.replace(/\s+/g, ' ').replace(/([^.])$/, '$1.')}` : ' Oracle doesn\'t provide a description for it.') +
        ` It's assigned to ${b(plural(members, 'user'))}` + (privs ? ` and grants ${b(plural(privs, 'privilege'))}.` : '.') +
        ' Ask for its privileges to see exactly what it allows.' +
        (others.length ? ` Your environment also has ${others.length === 1 ? 'a custom copy' : `${others.length} custom copies`} of it: ${joinNames(others)}.` : '');
    }

    case 'LIST_ROLES':
    case 'ROLE_SEARCH': {
      if (p.countOnly) return null;
      const roles = Array.isArray(data.roles) ? data.roles : [];
      const total = num(data.totalResults ?? data.totalCount ?? roles.length);
      const catRaw = String(p.category || p.roleCategory || '').toLowerCase().replace(/[\s_-]*roles?$/, '');
      const catWord = ({ job: 'job', duty: 'duty', abstract: 'abstract', data: 'data', grc: 'GRC' } as Record<string, string>)[catRaw] || '';
      const kwRaw = String(p.keyword || p.filter || '').trim();
      const kw = kwRaw && kwRaw.toLowerCase().replace(/[\s_-]*roles?$/, '') !== catRaw ? kwRaw : '';
      const mod = String(p.module || '').trim();
      const noun = `${mod ? mod + ' ' : ''}${catWord ? catWord + ' ' : ''}role`;
      if (total === 0) {
        return kw ? `I couldn't find any ${noun}s with "${kw}" in the name.` : `There aren't any ${noun}s in the synced catalog.`;
      }
      if (mod && !kw) {
        const byCat: Record<string, number> = {};
        for (const r of roles) { const c = r.category || 'Other'; byCat[c] = (byCat[c] || 0) + 1; }
        const split = !catWord && roles.length === total && Object.keys(byCat).length > 1
          ? ` By type: ${Object.entries(byCat).sort((x, y) => y[1] - x[1]).map(([c, n]) => `${b(fmt(n))} ${c.toLowerCase()}`).join(', ')}.`
          : '';
        return `There are ${b(plural(total, noun))} in your catalog.${split}` + tableHint(roles.length, total, `${noun}s`);
      }
      return (kw
        ? `I found ${b(plural(total, noun))} with "${kw}" in the name.`
        : `There are ${b(plural(total, noun))} in your catalog.`) + tableHint(roles.length, total, `${noun}s`);
    }

    case 'CERTIFICATIONS_LIST': {
      const certs = Array.isArray(data.certifications) ? data.certifications : [];
      const matching = num(data.totalMatching ?? certs.length);
      const total = num(data.total ?? matching);
      const statusFilter: string | null = data.statusFilter || null;
      const counts: Record<string, number> = data.statusCounts && typeof data.statusCounts === 'object' ? data.statusCounts : {};
      const breakdown = Object.entries(counts)
        .sort((x, y) => Number(y[1]) - Number(x[1]))
        .map(([s, n]) => `${b(fmt(Number(n)))} ${s}`)
        .join(', ');
      if (statusFilter) {
        const label = statusFilter.toLowerCase();
        if (matching === 0) {
          return `None of your ${b(plural(total, 'access certification campaign'))} are ${label} right now.` + (breakdown ? ` By status: ${breakdown}.` : '');
        }
        return `${b(fmt(matching))} of your ${fmt(total)} access certification campaigns ${matching === 1 ? 'is' : 'are'} ${label}.` +
          (breakdown ? ` By status: ${breakdown}.` : '') + tableHint(certs.length, matching, 'campaigns');
      }
      if (p.dueMonth) {
        const [yy, mm] = String(p.dueMonth).split('-');
        const monthName = new Date(Number(yy), Number(mm) - 1, 1).toLocaleString('en-US', { month: 'long', year: 'numeric' });
        if (matching === 0) return `None of your ${fmt(total)} certification campaigns are due in ${monthName}.`;
        return (matching === total
          ? `All ${b(plural(total, 'campaign'))} are due in ${b(monthName)}.`
          : `${b(fmt(matching))} of your ${fmt(total)} campaigns ${matching === 1 ? 'is' : 'are'} due in ${b(monthName)}.`) + tableHint(certs.length, matching, 'campaigns');
      }
      const person = p.creator || p.owner;
      if (person) {
        if (matching === 0) return `I didn't find any access certification campaigns created by ${b(person)}.`;
        const names = certs.slice(0, 5).map((c: any) => b(c.name || c.certificationName || c.certificate)).join(', ');
        return `${b(person)} created ${b(plural(matching, 'access certification campaign'))}: ${names}.` + tableHint(certs.length, matching, 'campaigns');
      }
      if (matching === 0) return null;
      return (matching === total
        ? `You have ${b(plural(total, 'access certification campaign'))}.`
        : `${b(fmt(matching))} of your ${fmt(total)} access certification campaigns match.`) + tableHint(certs.length, matching, 'campaigns');
    }

    default:
      return null;
  }
}

/** Tone instruction shared with the LLM so its answers match the deterministic voice. */
export const ANSWER_VOICE_GUIDE = `Voice: friendly, conversational analyst speaking in the first person ("I found...", "Here's...").
Write 2-4 short plain sentences that answer the question directly, then add the single most useful observation.
Bold the key figures and names with **double asterisks**. No headings, no labels like "Executive Insight", no bullet lists of records.
Avoid jargon such as "authoritative repository" or "identity directory"; say "users", "roles", "controls".`;
