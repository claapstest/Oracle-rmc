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
// Security statistics (counts)
// ---------------------------------------------------------------------------
function statisticsNarrative(s: any, targetMetric?: string, category?: string, lifecycleStatus?: string): string | null {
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
  for (const [hit, count, label] of roleCat) {
    if (hit) return `There are ${b(plural(count, label))} configured, which is ${pct(count, totalRoles)} of all ${fmt(totalRoles)} security roles.`;
  }
  if (tm === 'TOTAL_ROLES' || tm === 'ROLES' || tm === 'ROLE_CATEGORIES') {
    if (totalRoles === 0) return "I don't see any roles in the synced data yet.";
    const parts: string[] = [];
    if (duty) parts.push(`${b(fmt(duty))} duty roles`);
    if (job) parts.push(`${b(fmt(job))} job roles`);
    if (abstract) parts.push(`${b(fmt(abstract))} abstract roles`);
    if (data) parts.push(`${b(fmt(data))} data roles`);
    if (grc) parts.push(`${b(fmt(grc))} GRC roles`);
    return `There are ${b(plural(totalRoles, 'security role'))} configured.` +
      (parts.length ? ` They break down into ${parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0]}.` : '');
  }

  if (tm === 'TOTAL_INCIDENTS' || tm === 'INCIDENTS') {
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

  if (tm === 'TOTAL_CONTROLS' || tm === 'CONTROLS') {
    if (totalControls === 0) return "I don't see any Advanced Controls in the synced data yet.";
    let t = `You have ${b(plural(totalControls, 'Advanced Control'))} set up: ${b(fmt(accessCtl))} access controls and ${b(fmt(txCtl))} transaction controls.`;
    if (activeCtl || inactiveCtl) t += ` ${b(fmt(activeCtl))} of them ${activeCtl === 1 ? 'is' : 'are'} active and ${b(fmt(inactiveCtl))} ${inactiveCtl === 1 ? 'is' : 'are'} inactive.`;
    return t;
  }
  if (tm === 'ACCESS_CONTROLS') return `You have ${b(plural(accessCtl, 'access control'))}, out of ${fmt(totalControls)} controls in total.`;
  if (tm === 'TRANSACTION_CONTROLS') return `You have ${b(plural(txCtl, 'transaction control'))}, out of ${fmt(totalControls)} controls in total.`;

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
        return `I couldn't find a role called ${b(data.roleName || p.roleName || '')} in the synced role catalog. Could you check the spelling? ` +
          `You can also ask me to "find roles containing" part of the name.`;
      }
      const users = Array.isArray(data.users) ? data.users : [];
      const total = num(data.totalMatching ?? users.length);
      const roles: string[] = Array.isArray(data.roles) && data.roles.length > 1 ? data.roles : [];
      const subject = roles.length > 1 ? `both ${joinNames(roles)}` : `the ${b(data.roleName || p.roleName || 'requested')} role`;
      if (total === 0) {
        return roles.length > 1
          ? `Nobody holds ${subject} at the moment, based on the latest sync.`
          : `Nobody has ${subject} at the moment, based on the latest sync.`;
      }
      return `I found ${b(plural(total, 'user'))} with ${subject}.` + activeSplit(users, total) + tableHint(users.length, total, 'users');
    }

    case 'ROLES_BY_USER':
    case 'GET_USER': {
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
      const status = data.active === false
        ? ' Their account is currently inactive, so none of this access is in active use.'
        : data.active === true ? ' Their account is active.' : '';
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
      if (data.isDuplicateReport) return null;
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
      if (ft === 'NONE') return `There are ${b(plural(total, 'user'))} in the directory.${hint}`;
      return null;
    }

    case 'SECURITY_STATISTICS':
      return statisticsNarrative(data, p.targetMetric, p.category, p.lifecycleStatus);

    case 'CONTROLS_LIST': {
      if (data.creatorsOnly || data.statusTypesOnly) return null;
      const controls = Array.isArray(data.controls) ? data.controls : [];
      const matching = num(data.totalMatching ?? controls.length);
      const total = num(data.totalControls ?? matching);
      if (matching === 0) return `None of your ${fmt(total)} controls match that.`;
      const filterWords = [p.status, p.type].filter(Boolean).map((x: string) => String(x).toLowerCase()).join(' ');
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
      if (total === 0) return `I didn't find any incidents${scope} with those filters.`;
      const shown = num(data.returned ?? (Array.isArray(data.incidents) ? data.incidents.length : 0));
      return `I found ${b(plural(total, 'incident'))}${scope}.` +
        (shown > 0 && shown < total ? ` The table below shows them ${fmt(shown)} at a time, starting with page ${fmt(data.page || 1)}.` : ' They\'re all in the table below.');
    }

    case 'ROLE_PRIVILEGES': {
      const privs = Array.isArray(data.privileges) ? data.privileges : null;
      if (!privs || !data.roleName) return null;
      if (privs.length === 0) return `The ${b(data.roleName)} role doesn't grant any privileges in the synced data.`;
      const examples = privs.slice(0, 3).map((x: any) => x?.name).filter(Boolean);
      return `The ${b(data.roleName)} role grants ${b(plural(privs.length, 'privilege'))}` +
        (examples.length ? `, such as ${joinNames(examples)}` : '') + '.' +
        (privs.length > examples.length ? ' The full list is below.' : '');
    }

    case 'ROLES_BY_PRIVILEGE': {
      if (Array.isArray(data.possibleMatches) && data.possibleMatches.length && !num(data.count)) return null;
      const roles = Array.isArray(data.roles) ? data.roles : [];
      const count = num(data.count ?? roles.length);
      const priv = data.privilegeName || p.privilegeName || p.privilege || '';
      if (count === 0) return null; // keep the tool's own "not found" explanation
      return `${b(plural(count, 'role'))} ${count === 1 ? 'grants' : 'grant'} the ${b(priv)} privilege.` + tableHint(roles.length, count, 'roles');
    }

    case 'USERS_BY_PRIVILEGE': {
      const users = Array.isArray(data.users) ? data.users : [];
      const count = num(data.total ?? users.length);
      const priv = data.privilege || p.privilege || p.privilegeName || '';
      if (count === 0) return `I didn't find any users who hold the ${b(priv)} privilege, based on the latest sync.`;
      return `${b(plural(count, 'user'))} ${count === 1 ? 'holds' : 'hold'} the ${b(priv)} privilege, through the roles assigned to them.` + tableHint(users.length, count, 'users');
    }

    case 'PRIVILEGES_BY_USER': {
      const privs = Array.isArray(data.privileges) ? data.privileges : [];
      const count = num(data.total ?? privs.length);
      const who = data.displayName ? `${b(data.displayName)} (\`${data.username}\`)` : b(data.username || p.username || '');
      if (count === 0) return `${who} doesn't have any privileges in the synced data. They may not have any roles assigned.`;
      return `${who} has ${b(plural(count, 'privilege'))}, all coming through their assigned roles.` + tableHint(privs.length, count, 'privileges');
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
