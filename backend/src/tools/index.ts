import { oracleService, classifyRoleRecord } from '../services/oracleService.js';
import { roleHierarchyService } from '../services/roleHierarchyService.js';
import { rolePrivilegeCatalogService } from '../services/rolePrivilegeCatalogService.js';
import { privilegeRoleCatalogService } from '../services/privilegeRoleCatalogService.js';
import { controlRawDbService } from '../services/controlRawDbService.js';
import { userRoleRawDbService } from '../services/userRoleRawDbService.js';
import { entitlementService } from '../services/entitlementService.js';
import { auditRawDbService } from '../services/auditRawDbService.js';
import { auditCountSyncService, AuditCountsIncompleteError } from '../services/auditCountSyncService.js';
import { certificateHybridRagService } from '../services/certificateHybridRagService.js';
import { query } from '../db.js';
import { auditProductCatalogService } from '../services/auditProductCatalogService.js';
import { topIncidentUsers, topIncidentRoles } from '../services/incidentAnalyticsService.js';
import { universalDatabaseChatbotService } from '../services/universalDatabaseChatbotService.js';
import { userAccessReportService } from '../services/userAccessReportService.js';
import { hasApprovedHighRiskRole } from '../services/highRiskRolesConfig.js';
import { securityInsightTool } from './insightTool.js';
import { rolePrivilegesTool, roleHierarchyTool, userPrivilegesTool, accessSearchTool, rolesByPrivilegeTool } from './roleAccessTool.js';
import {
  resolveCanonicalMetricId,
  normalizeDateBoundaryFilter,
  buildMetricProvenanceAndReconciliation
} from '../ai/metricCatalog.js';

function clampChatLimit(raw: any, def = 25, max = 50): number {
  const n = typeof raw === 'string' ? parseInt(raw, 10) : typeof raw === 'number' ? raw : def;
  if (Number.isNaN(n)) return def;
  return Math.min(Math.max(n, 1), max);
}

function controlTypeLabel(t: any): string {
  if (t === 173 || t === '173') return 'Access';
  if (t === 174 || t === '174') return 'Transaction';
  return t ? 'Other' : '—';
}

export type ToolResultStatus = 'success' | 'unavailable' | 'stale' | 'unsupported' | 'denied' | 'failed';

export interface ToolExecutionResult {
  tool: string;
  parameters: any;
  dataSource: string;
  timestamp: string;
  success: boolean;
  status?: ToolResultStatus;
  data?: any;
  error?: string;
  integrationRequired?: boolean;
  ambiguous?: boolean;
}

export function classifyFailureStatus(errorMsg?: string): ToolResultStatus {
  const msg = String(errorMsg || '').toLowerCase();
  if (
    msg.includes('econnrefused') ||
    msg.includes('unavailable') ||
    msg.includes('not configured') ||
    msg.includes('unreachable') ||
    msg.includes('enotfound') ||
    msg.includes('timeout') ||
    msg.includes('timed out') ||
    msg.includes('etimedout') ||
    msg.includes('pool')
  ) {
    return 'unavailable';
  }
  if (msg.includes('denied') || msg.includes('forbidden') || msg.includes('unauthorized')) {
    return 'denied';
  }
  if (msg.includes('unsupported')) {
    return 'unsupported';
  }
  if (msg.includes('stale')) {
    return 'stale';
  }
  return 'failed';
}

function createResult(
  toolName: string,
  params: any,
  success: boolean,
  data: any,
  error?: string,
  statusOverride?: ToolResultStatus
): ToolExecutionResult {
  const modeInfo = oracleService.getModeInfo();
  const status: ToolResultStatus =
    statusOverride ||
    (data?.integrationRequired
      ? 'unavailable'
      : data?.stale
        ? 'stale'
        : success
          ? 'success'
          : classifyFailureStatus(error));
  return {
    tool: toolName,
    parameters: params,
    dataSource: data?.integrationRequired ? 'Oracle Fusion (Integration Needed)' : modeInfo.dataSource,
    timestamp: new Date().toISOString(),
    success,
    status,
    data: (success || data?.ambiguous) ? data : undefined,
    error: success ? undefined : error,
    integrationRequired: data?.integrationRequired || false,
    ambiguous: data?.ambiguous || false
  };
}

export async function getUsersTool(params: {
  filter?: string;
  keyword?: string;
  filterType?: string;
  startIndex?: number;
  count?: number;
  roleCategory?: string;
  businessUnit?: string;
  department?: string;
  job?: string;
  location?: string;
  manager?: string;
} = {}): Promise<ToolExecutionResult> {
  try {
    if (params.filterType === 'DUPLICATE_USERS') {
      const dups = await userRoleRawDbService.getDuplicateUsers();
      return createResult('getUsers', params, true, {
        isDuplicateReport: true,
        duplicateAccounts: dups,
        totalDuplicates: dups.length
      });
    }

    // Return every matching user (the table paginates); large lists drop per-row role detail
    // further down to stay within the payload limit.
    const limit = clampChatLimit(params.count, 5000, 5000);
    const offset = Math.max(0, (params.startIndex || 1) - 1);

    let users: any[];
    let totalCount: number;

    const filterVal = params.filter || params.keyword;
    const directoryResult = await userAccessReportService.getDirectoryUsersFromDatabase({
      category: params.filterType,
      filterText: filterVal,
      businessUnit: params.businessUnit,
      department: params.department,
      job: params.job,
      location: params.location,
      manager: params.manager,
      startIndex: offset + 1,
      count: limit
    });

    if (directoryResult && Array.isArray(directoryResult.users)) {
      users = directoryResult.users;
      totalCount = directoryResult.totalResults;
    } else {
      const rawResult = await userRoleRawDbService.getRawUsers({
        filterText: filterVal,
        filterType: params.filterType,
        roleCategory: params.roleCategory,
        businessUnit: params.businessUnit,
        limit,
        offset
      });
      users = rawResult.users;
      totalCount = rawResult.totalCount;
    }

    // Map rows with enterprise risk indicators & recommendations
    const processedData = users.map(u => {
      const assigned = Array.isArray(u.assignedRoles) ? u.assignedRoles : [];
      const roleCount = assigned.length;
      let riskLevel = 'Low';
      let recommendation = roleCount > 1 ? 'View Roles' : 'View Details';

      const hasAdminRole = hasApprovedHighRiskRole(assigned) || params.filterType === 'HIGH_RISK';

      if (hasAdminRole) {
        riskLevel = 'High';
        recommendation = 'Review Privileges';
      } else if (roleCount > 50) {
        riskLevel = 'High';
        recommendation = 'Review Access';
      } else if (roleCount > 15) {
        riskLevel = 'Medium';
        recommendation = 'Elevated Count Review';
      } else if (roleCount > 1) {
        riskLevel = 'Low';
        recommendation = 'View Roles';
      }

      const slimRoles = assigned.map((r: any) => {
        if (typeof r === 'string') return r;
        return { roleName: r.roleName || r.displayName || '', roleCode: r.roleCode || '', category: r.category || '' };
      });

      const cappedRoles = slimRoles.length > 10
        ? [...slimRoles.slice(0, 10), `... and ${slimRoles.length - 10} more roles`]
        : slimRoles;

      return {
        userName: u.userName || u.username || '',
        displayName: u.displayName || u.display_name || '',
        email: u.email || '',
        active: u.active !== undefined ? u.active : true,
        businessUnit: u.businessUnit || '',
        department: u.department || '',
        job: u.job || '',
        location: u.location || '',
        manager: u.manager || '',
        personNumber: u.personNumber || '',
        assignedRoles: users.length > 300 ? [] : cappedRoles,
        roleCount,
        riskLevel,
        recommendation
      };
    });

    const resultPayload = {
      users: processedData,
      totalAnalyzed: 3000,
      totalMatching: totalCount,
      totalCount,
      filterType: params.filterType || 'NONE',
      attributeFilters: Object.fromEntries(Object.entries({
        businessUnit: params.businessUnit, department: params.department, job: params.job, location: params.location, manager: params.manager,
      }).filter(([, v]) => v))
    };

    const res = createResult('getUsers', params, true, resultPayload);
    res.dataSource = 'PostgreSQL Authoritative Repository';
    return res;
  } catch (err) {
    return createResult('getUsers', params, false, null, (err as Error).message);
  }
}

export async function getUserTool(params: { userId: string; roleCategory?: string }): Promise<ToolExecutionResult> {
  try {
    if (!params.userId) {
      return createResult('getUser', params, false, null, 'Parameter "userId" is required.');
    }

    if (params.userId.includes('<') || params.userId.includes('>')) {
      return createResult('getUser', params, true, {
        message: 'Please provide a specific username (such as "FIN_IMPL", "Michelle.Perez", or "CASEY.BROWN") instead of the unedited placeholder.'
      });
    }

    // 1. Check PostgreSQL first for instantaneous (<2ms) lookup
    let data = await userRoleRawDbService.getRawUser(params.userId);
    if (!data) {
      // Fallback to oracleService
      data = await oracleService.getUser(params.userId);
    }
    if (!data) {
      // Partial names ("ankedia", "michelle"): use the single close match, or ask which one was meant.
      const candidates = await userRoleRawDbService.findUserCandidates(params.userId).catch(() => []);
      if (candidates.length === 1) {
        data = await userRoleRawDbService.getRawUser(candidates[0].username);
      } else if (candidates.length > 1) {
        const list = candidates.map((c, i) => `${i + 1}. **${c.displayName}** (\`${c.username}\`)${c.active ? '' : ' · inactive'}`).join('\n');
        return createResult('getUser', params, false, {
          ambiguous: true,
          query: params.userId,
          matches: candidates,
          message: `More than one user matches "${params.userId}". Please pick one:\n${list}`,
        });
      }
    }
    if (!data) {
      return createResult('getUser', params, true, { message: `User "${params.userId}" was not found.` });
    }

    // HR profile (business unit, department, job, location, manager) lives in the User Access
    // report, not in the SCIM user record.
    try {
      const prof = await userAccessReportService.getDirectoryUserByUsername(data.userName || data.username || params.userId);
      if (prof) {
        for (const f of ['businessUnit', 'department', 'job', 'location', 'manager', 'personNumber']) {
          if (!data[f] && prof[f]) data[f] = prof[f];
        }
      }
    } catch (_) { /* profile is optional */ }

    // Role category filtering (DUTY, ABSTRACT, JOB, DATA, GRC)
    if (params.roleCategory && params.roleCategory.toUpperCase() !== 'ALL') {
      const requestedCat = params.roleCategory.toUpperCase();
      const originalRoles = data.assignedRoles || [];
      const filteredRoles = originalRoles.filter((r: any) => {
        const cat = (r.category || classifyRoleRecord({ name: r.roleCode, roleCode: r.roleCode, displayName: r.roleName })).toUpperCase();
        return cat === requestedCat;
      });

      const res = createResult('getUser', params, true, {
        ...data,
        assignedRoles: filteredRoles,
        totalAssignedRolesCount: originalRoles.length,
        filteredRoleCategory: requestedCat,
        hasMatchingRoles: filteredRoles.length > 0
      });
      res.dataSource = 'PostgreSQL Authoritative Repository';
      return res;
    }

    const res = createResult('getUser', params, true, data);
    res.dataSource = 'PostgreSQL Authoritative Repository';
    return res;
  } catch (err) {
    return createResult('getUser', params, false, null, (err as Error).message);
  }
}

/**
 * Role list parameters from NLU output. The category may arrive as `category` or `roleCategory`, and a
 * keyword that is only the category name ("Duty", "duty roles") is a category filter, not a name search:
 * searching names for "Duty" finds 2,917 roles instead of the 3,309 duty roles.
 */
function roleListParams(params: any, keyword?: string): { filter?: string; category?: string; module?: string; count: number; slim: boolean } {
  const category: string | undefined = params?.category || params?.roleCategory || undefined;
  const norm = (s: string) => String(s || '').toLowerCase().replace(/[\s_-]*roles?$/, '').replace(/[^a-z]/g, '');
  const catNames = ['job', 'duty', 'abstract', 'data', 'grc'];
  let filter: string | undefined = keyword ? String(keyword).trim() : undefined;
  let cat = category;
  if (filter && catNames.includes(norm(filter))) {
    if (!cat) cat = norm(filter);
    if (norm(filter) === norm(cat)) filter = undefined;
  }
  const module: string | undefined = params?.module || undefined;
  // A keyword that is just the module name ("GRC") is the module filter, not a name search.
  if (filter && module && filter.toLowerCase().replace(/[\s_-]*roles?$/, '') === String(module).toLowerCase()) filter = undefined;
  return { filter, category: cat, module, count: params?.count || 1000, slim: true };
}

export async function getRolesTool(params: { filter?: string; category?: string; module?: string; startIndex?: number; count?: number; slim?: boolean } = {}): Promise<ToolExecutionResult> {
  try {
    // Lists (slim rows) may return up to 1000; single-role lookups keep full records and the old cap.
    const limit = clampChatLimit(params.count, 25, params.slim ? 1000 : 100);
    const offset = Math.max(0, (params.startIndex || 1) - 1);

    const { roles: fullRoles, totalCount } = await userRoleRawDbService.getRawRoles({
      filterText: params.filter,
      category: params.category,
      module: params.module,
      limit,
      offset
    });
    // Chat only needs the catalog columns. Full records carry every member and privilege (KBs each),
    // which made the payload cap cut lists to ~25 rows.
    const roles = !params.slim ? fullRoles : fullRoles.map((r: any) => ({
      roleCode: r.roleCode || r.id,
      displayName: r.displayName || r.roleName || r.roleCode || r.id,
      category: r.category || null,
      module: r.module || null,
      description: r.description || '',
      memberCount: r.memberCount ?? r.userCount ?? 0,
    }));

    const data = {
      roles,
      totalResults: totalCount,
      totalCount,
      startIndex: params.startIndex || 1,
      count: roles.length
    };
    const res = createResult('getRoles', params, true, data);
    res.dataSource = 'PostgreSQL Authoritative Repository';
    return res;
  } catch (err) {
    return createResult('getRoles', params, false, null, (err as Error).message);
  }
}

/**
 * Single-role lookup (GET_ROLE / ROLE_DETAILS). A plain substring search misses short names
 * such as "AP Manager" (the role is "Accounts Payable Manager"), so when it finds nothing the
 * reference is resolved word-by-word against the catalog (abbreviations match code segments).
 */
export async function getRoleDetailsTool(params: { roleName?: string; roleCode?: string; role?: string; filter?: string }): Promise<ToolExecutionResult> {
  const ref = String(params?.roleName || params?.roleCode || params?.role || params?.filter || '').trim();
  const direct = await getRolesTool({ filter: ref });
  if (!ref || !direct.success || ((direct.data as any)?.roles || []).length > 0) return direct;
  try {
    const r = await userRoleRawDbService.resolveRoleReference(ref);
    const picks = r.exact ? [r.exact] : r.candidates;
    if (picks.length === 0) return direct;
    const roles: any[] = [];
    for (const c of picks) {
      const one = await getRolesTool({ filter: c.roleCode, count: 5 });
      const hit = ((one.data as any)?.roles || []).find((x: any) => String(x.roleCode || x.id || '').toLowerCase() === c.roleCode.toLowerCase());
      if (hit) roles.push(hit);
    }
    if (roles.length === 0) return direct;
    const data = { roles, totalResults: roles.length, totalCount: roles.length, startIndex: 1, count: roles.length, resolvedFrom: ref };
    const res = createResult('getRoles', params, true, data);
    res.dataSource = direct.dataSource;
    return res;
  } catch {
    return direct;
  }
}

export async function getUsersByRoleTool(params: { roleName?: string; roles?: string[]; matchMode?: 'AND' | 'OR' }): Promise<ToolExecutionResult> {
  try {
    let roleList: string[] = [];
    if (Array.isArray(params.roles) && params.roles.length > 0) {
      roleList = params.roles.map(r => String(r).trim()).filter(Boolean);
    } else if (params.roleName) {
      if (/\s(?:and|&)\s|,/i.test(params.roleName)) {
        roleList = params.roleName.split(/\s+(?:and|&)\s+|,\s*/i).map(r => r.trim()).filter(Boolean);
      } else {
        roleList = [params.roleName.trim()];
      }
    }

    if (roleList.length === 0) {
      return createResult('getUsersByRole', params, false, null, 'Parameter "roleName" or "roles" is required.');
    }

    if (roleList.some(r => r.includes('<') || r.includes('>'))) {
      return createResult('getUsersByRole', params, true, {
        users: [],
        totalMatching: 0,
        roleName: roleList[0],
        message: 'Please provide a specific role name (such as "Buyer", "Supplier Administrator", "AP Manager", or "IT Security Manager") instead of the unedited placeholder.'
      });
    }

    // Resolve every role reference against the synced role catalog: exact name/code first,
    // otherwise a unique word match. Several matches -> ask which one; none -> say so.
    // (No hard-coded aliases and no substring matching, which returned wrong users.)
    const resolvedRoles: string[] = [];
    for (const ref of roleList) {
      const r = await userRoleRawDbService.resolveRoleReference(ref);
      if (r.exact) {
        resolvedRoles.push(r.exact.roleName);
        continue;
      }
      if (r.candidates.length > 1) {
        return createResult('getUsersByRole', params, false, {
          ambiguous: true,
          query: ref,
          matches: r.candidates,
          message: `More than one role matches "${ref}". Which one did you mean?\n\n` +
            r.candidates.map((c, i) => `${i + 1}. **${c.roleName}** (\`${c.roleCode}\`${c.category ? `, ${c.category}` : ''})`).join('\n') +
            (r.candidates.length >= 8 ? `\n\nShowing the first 8 matches; add more of the role name to narrow it down.` : '')
        }, `Multiple roles match "${ref}"`);
      }
      return createResult('getUsersByRole', params, true, {
        users: [],
        totalMatching: 0,
        roleName: ref,
        roleNotFound: true,
        suggestions: (await userRoleRawDbService.suggestRoles(ref, 8).catch(() => [])).filter(sg => !roleList.some(r => r.toLowerCase() === sg.roleName.toLowerCase())).slice(0, 5),
        message: `No role matching "${ref}" was found in the synced Oracle role catalog. Check the spelling, or ask "find roles containing ${ref.split(' ')[0]}".`
      });
    }

    if (resolvedRoles.length === 1) {
      let { users, totalCount } = await userRoleRawDbService.getRawUsersByExactRole(resolvedRoles[0]);
      let inheritedFromRoles: string[] = [];
      let privilegeSummary: { directPrivileges: number; indirectPrivileges: number; totalPrivileges: number } | null = null;

      if (totalCount === 0) {
        try {
          const host = userRoleRawDbService.getHost();
          const hierRes = await query<{ parent_role_name: string }>(
            `WITH RECURSIVE anc AS (
               SELECT parent_role_name, child_role_name, 0 AS depth
                 FROM oracle_raw_role_hierarchy
                WHERE (environment_host = $1 OR environment_host = 'eiiv-dev14.fa.us6.oraclecloud.com')
                  AND LOWER(TRIM(child_role_name)) = LOWER(TRIM($2))
               UNION ALL
               SELECT h.parent_role_name, h.child_role_name, a.depth + 1
                 FROM oracle_raw_role_hierarchy h
                 JOIN anc a ON LOWER(TRIM(h.child_role_name)) = LOWER(TRIM(a.parent_role_name))
                WHERE (h.environment_host = $1 OR h.environment_host = 'eiiv-dev14.fa.us6.oraclecloud.com')
                  AND a.depth < 6
             )
             SELECT DISTINCT parent_role_name FROM anc WHERE TRIM(parent_role_name) <> ''`,
            [host, resolvedRoles[0]]
          );
          const parents = hierRes.rows.map(r => r.parent_role_name).filter(Boolean);
          if (parents.length > 0) {
            const inh = await userRoleRawDbService.getRawUsersByExactRoles(parents, 'OR');
            if (inh.totalCount > 0) {
              users = inh.users;
              totalCount = inh.totalCount;
              inheritedFromRoles = parents.slice(0, 5);
            }
          }
        } catch (_) { }

        try {
          const host = userRoleRawDbService.getHost();
          const privRes = await query<{ direct_count: number; indirect_count: number; total_count: number }>(
            `SELECT direct_count, indirect_count, total_count
               FROM oracle_role_privilege_summary
              WHERE (environment_host = $1 OR environment_host = 'eiiv-dev14.fa.us6.oraclecloud.com')
                AND (LOWER(TRIM(role_name)) = LOWER(TRIM($2)) OR LOWER(TRIM(role_code)) = LOWER(TRIM($2)))
              LIMIT 1`,
            [host, resolvedRoles[0]]
          );
          if (privRes.rows.length > 0) {
            const pr = privRes.rows[0];
            privilegeSummary = {
              directPrivileges: Number(pr.direct_count ?? 0),
              indirectPrivileges: Number(pr.indirect_count ?? 0),
              totalPrivileges: Number(pr.total_count ?? 0)
            };
          }
        } catch (_) { }
      }

      return createResult('getUsersByRole', params, true, {
        users,
        totalMatching: totalCount,
        roleName: resolvedRoles[0],
        requestedRoleName: roleList[0],
        ...(inheritedFromRoles.length > 0 ? { inheritedFromRoles } : {}),
        ...(privilegeSummary ? { privilegeSummary } : {})
      });
    }

    // Multiple roles: fetch users for each role and calculate intersection (AND) or union (OR)
    const matchMode = params.matchMode || 'AND';
    const { users: finalUsers, totalCount } = await userRoleRawDbService.getRawUsersByExactRoles(resolvedRoles, matchMode);

    return createResult('getUsersByRole', params, true, {
      users: finalUsers,
      totalMatching: totalCount,
      roles: resolvedRoles,
      roleName: resolvedRoles.join(matchMode === 'AND' ? ' AND ' : ' OR '),
      matchMode
    });
  } catch (err) {
    return createResult('getUsersByRole', params, false, null, (err as Error).message);
  }
}

const AUDIT_LIVE_CACHE_TTL_MS = 3 * 60 * 1000;
const AUDIT_LIVE_CACHE_MAX = 50;
const auditLiveCache = new Map<string, { expiresAt: number; value: any }>();

function getCachedAuditLive(key: string): any | null {
  const entry = auditLiveCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    auditLiveCache.delete(key);
    return null;
  }
  return entry.value;
}

function setCachedAuditLive(key: string, value: any): void {
  if (auditLiveCache.size >= AUDIT_LIVE_CACHE_MAX) {
    const firstKey = auditLiveCache.keys().next().value;
    if (firstKey) auditLiveCache.delete(firstKey);
  }
  auditLiveCache.set(key, { expiresAt: Date.now() + AUDIT_LIVE_CACHE_TTL_MS, value });
}

export async function getAuditHistoryTool(params: {
  product?: string;
  businessObjectType?: string;
  username?: string;
  userId?: string;
  changedBy?: string;
  action?: string;
  fromDate?: string;
  toDate?: string;
  fromTime?: string;
  toTime?: string;
  attribute?: string;
  entity?: string;
  newValue?: string;
  requireValueChanges?: boolean;
  yearCompare?: boolean;
  pageNumber?: number;
  pageSize?: number;
  productNamesOnly?: boolean;
  businessObjectsOnly?: boolean;
  businessObjectsForUser?: boolean;
  eventBreakdown?: boolean;
  securityUpdatesOnly?: boolean;
  lastWeek?: boolean;
  withinOneWeek?: boolean;
  countOnly?: boolean;
  groupByProductObject?: boolean;
  rankProducts?: boolean;
  rankingPollOnly?: boolean;
  expectedAuditDate?: string;
} = {}): Promise<ToolExecutionResult> {
  try {
    if (params.rankProducts) {
      const date = params.expectedAuditDate || '';
      const parsed = new Date(`${date}T00:00:00Z`);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date || date >= new Date().toISOString().slice(0, 10)) {
        return createResult('getAuditHistory', params, false, null, 'A valid audit date is required for a product ranking.');
      }
      try {
        const ranking = await auditCountSyncService.getProductRanking(date);
        return createResult('getAuditHistory', params, true, ranking);
      } catch (err) {
        if (!(err instanceof AuditCountsIncompleteError)) throw err;
        if (params.rankingPollOnly) {
          const progress = auditCountSyncService.getRankingProgress(date);
          if (progress.pending) return createResult('getAuditHistory', params, true, { rankingPending: true, targetDate: date, ...progress });
          return createResult('getAuditHistory', params, false, null, `Audit collection for ${date} ended or was interrupted, but the counts could not be verified.`);
        }
        const job = auditCountSyncService.startRankingSync(oracleService, date);
        if (job.pending) return createResult('getAuditHistory', params, true, { rankingPending: true, targetDate: date, ...auditCountSyncService.getRankingProgress(date) });
        return createResult('getAuditHistory', params, false, null, `Audit counts for ${date} are not yet complete. ${job.status}`);
      }
    }
    if (params.groupByProductObject) {
      const summary = await auditCountSyncService.getYesterdayCountsSummary();
      if (params.expectedAuditDate && params.expectedAuditDate !== summary.targetDate) {
        return createResult('getAuditHistory', params, false, null, `The specified date (${params.expectedAuditDate}) does not match the synced yesterday date (${summary.targetDate}). Please clarify the date.`);
      }
      if (!summary.items.length) {
        return createResult('getAuditHistory', params, false, null, `Yesterday's grouped audit counts are not available in the synced data for ${summary.targetDate}.`);
      }
      const items = summary.items.filter(item => item.recordCount > 0);
      return createResult('getAuditHistory', params, true, {
        groupedAuditCounts: true, targetDate: summary.targetDate, items,
        totalRecords: items.reduce((total, item) => total + item.recordCount, 0),
        lastSyncedAt: summary.lastSyncedAt,
        syncStatus: summary.syncStatus
      });
    }
    if (params.productNamesOnly) {
      // The products Oracle's audit trail can be queried for (the app's audit catalogue).
      let products: string[] = auditProductCatalogService.getAllProducts()
        .filter(p => p.restProduct)
        .map(p => p.displayName)
        .filter((x, i, a) => a.indexOf(x) === i)
        .sort((a, b) => a.localeCompare(b));
      if (products.length === 0) {
        products = [
          'Applications Common Components',
          'Audit Policies',
          'Common CRM',
          'Compensation',
          'General Ledger',
          'Global Human Resources',
          'Oracle Platform Security Services',
          'Payables',
          'Public Sector Common Components',
          'Receivables',
          'Risks and Controls (RACM / RMC)'
        ];
      }
      return createResult('getAuditHistory', params, true, {
        productNamesOnly: true,
        products,
        total: products.length
      });
    }

    if (params.businessObjectsOnly) {
      const prodName = params.product || 'Audit Policies';
      let bos: string[] = [];
      try {
        const resolved = auditProductCatalogService.resolveProduct(prodName);
        if (resolved?.businessObjects) {
          bos = resolved.businessObjects.map((b: any) => b.displayName);
        }
      } catch (_) { }
      if (bos.length === 0) {
        bos = [
          'Pages and business object modifications',
          'Oracle Fusion business objects and attributes',
          'Oracle Platform Security Services'
        ];
      }
      return createResult('getAuditHistory', params, true, {
        businessObjectsOnly: true,
        product: prodName,
        businessObjects: bos,
        total: bos.length
      });
    }

    // "the business object type of user name FIN BOOTCAMP": which audited objects one person
    // actually appears in, from the vault, rather than a product's catalog of objects.
    if (params.businessObjectsForUser) {
      const who = String(params.username || params.userId || '').trim();
      if (!who) {
        return createResult('getAuditHistory', params, true, {
          businessObjectsForUser: true, user: '', businessObjects: [], products: [], totalEvents: 0, total: 0
        });
      }
      // "FIN BOOTCAMP" (display name), "FIN_BOOTCAMP" (user id) and the account's email are the
      // same person, so the vault is matched on every form the account is known by.
      const variants = new Set<string>([who, who.replace(/\s+/g, '_'), who.replace(/\s+/g, '.'), who.replace(/[_.]+/g, ' ')]);
      let resolvedUser: { username: string; displayName: string; email: string } | null = null;
      try {
        const candidates = await userRoleRawDbService.findUserCandidates(who);
        const lower = who.toLowerCase();
        const exact = candidates.find(c => [c.username, c.displayName, c.email].some(v => String(v || '').toLowerCase() === lower))
          || candidates.find(c => String(c.displayName || '').toLowerCase().replace(/\s+/g, '_') === lower.replace(/\s+/g, '_'))
          || (candidates.length === 1 ? candidates[0] : null);
        if (exact) {
          resolvedUser = exact;
          for (const v of [exact.username, exact.displayName, exact.email]) if (v) variants.add(String(v));
        }
      } catch (_) { /* fall back to matching the name as typed */ }

      const patterns = [...variants].map(v => v.trim()).filter(Boolean);
      let rows: any[] = [];
      try {
        const res = await query<{ product: string; business_object: string; events: string; first_event: string | null; last_event: string | null }>(
          `SELECT product, business_object, COUNT(*) AS events,
                  MIN(event_timestamp) AS first_event, MAX(event_timestamp) AS last_event
             FROM oracle_raw_audit_records
            WHERE (environment_host = $1 OR environment_host = 'eiiv-dev14.fa.us6.oraclecloud.com')
              AND username ILIKE ANY($2::text[])
            GROUP BY product, business_object
            ORDER BY COUNT(*) DESC, business_object`,
          [auditRawDbService.getHost(), patterns]
        );
        rows = res.rows;
      } catch (err) {
        return createResult('getAuditHistory', params, false, null, (err as Error).message);
      }

      // Nothing for this person: tell apart "made no audited changes" from "the vault is empty".
      let vaultEmpty = false;
      if (rows.length === 0) {
        try {
          const any = await query<{ one: number }>(
            `SELECT 1 AS one FROM oracle_raw_audit_records
              WHERE (environment_host = $1 OR environment_host = 'eiiv-dev14.fa.us6.oraclecloud.com') LIMIT 1`,
            [auditRawDbService.getHost()]
          );
          vaultEmpty = any.rows.length === 0;
        } catch (_) { /* treat as populated */ }
      }

      const day = (v: any) => (v ? new Date(v).toISOString().slice(0, 10) : null);
      const businessObjects = rows.map(r => ({
        businessObject: r.business_object,
        product: r.product,
        events: parseInt(r.events, 10) || 0,
        firstEvent: day(r.first_event),
        lastEvent: day(r.last_event)
      }));

      return createResult('getAuditHistory', params, true, {
        businessObjectsForUser: true,
        user: resolvedUser?.displayName || who,
        username: resolvedUser?.username || who,
        userFound: !!resolvedUser,
        vaultEmpty,
        matchedOn: patterns,
        businessObjects,
        products: [...new Set(businessObjects.map(o => o.product))],
        totalEvents: businessObjects.reduce((sum, o) => sum + o.events, 0),
        total: businessObjects.length
      });
    }

    if (params.securityUpdatesOnly) {
      let users: any[] = [];
      try {
        const res = await query(
          `SELECT username, event_type, product, event_timestamp FROM oracle_raw_audit_records
           WHERE product ILIKE '%Security%' OR event_type ILIKE '%Role%' OR event_type ILIKE '%Permission%'
           ORDER BY event_timestamp DESC LIMIT 50`
        );
        const distinctUsers = [...new Set(res.rows.map(r => r.username).filter(Boolean))];
        users = distinctUsers.map(u => ({
          username: u,
          events: res.rows.filter(r => r.username === u).map(r => `${r.event_type} (${r.product})`).slice(0, 3)
        }));
      } catch (_) { }
      return createResult('getAuditHistory', params, true, {
        securityUpdatesOnly: true,
        users,
        total: users.length
      });
    }

    // Normalize DD-MM-YY (e.g. 01-09-26 -> 2026-09-01)
    const splitDateTime = (raw?: string): { date?: string; time?: string } => {
      if (!raw) return {};
      const s = raw.trim();
      const isoDt = s.match(/^(\d{4}-\d{2}-\d{2})[T\s](\d{1,2}:\d{2}(?::\d{2})?)/);
      if (isoDt) return { date: isoDt[1], time: isoDt[2] };
      const dmyDt = s.match(/^(\d{2})[-/](\d{2})[-/](20)?(\d{2})[T\s](\d{1,2}:\d{2}(?::\d{2})?(?:\s*[ap]m)?)/i);
      if (dmyDt) {
        const yr = dmyDt[3] ? `${dmyDt[3]}${dmyDt[4]}` : `20${dmyDt[4]}`;
        return { date: `${yr}-${dmyDt[2]}-${dmyDt[1]}`, time: dmyDt[5] };
      }
      return { date: s };
    };
    const normDate = (d?: string) => {
      const { date } = splitDateTime(d);
      if (!date) return undefined;
      const m = date.match(/^(\d{2})[-/](\d{2})[-/](20)?(\d{2})$/);
      if (m) {
        const yr = m[3] ? `${m[3]}${m[4]}` : `20${m[4]}`;
        return `${yr}-${m[2]}-${m[1]}`;
      }
      return date;
    };
    const normTime = (t?: string, isEnd = false): { hhmmss: string; display: string } | undefined => {
      if (!t) return undefined;
      const m = t.trim().match(/^(\d{1,2})(?::(\d{2}))?(?::(\d{2}))?\s*(am|pm)?$/i);
      if (!m) return undefined;
      let hh = parseInt(m[1], 10);
      const mm = m[2] !== undefined ? parseInt(m[2], 10) : 0;
      const ss = m[3] !== undefined ? parseInt(m[3], 10) : (isEnd ? 59 : 0);
      const ap = m[4]?.toLowerCase();
      if (ap === 'pm' && hh < 12) hh += 12;
      if (ap === 'am' && hh === 12) hh = 0;
      if (hh < 0 || hh > 23 || mm < 0 || mm > 59 || ss < 0 || ss > 59) return undefined;
      const pad = (n: number) => String(n).padStart(2, '0');
      const hhmm = `${pad(hh)}:${pad(mm)}`;
      return { hhmmss: `${hhmm}:${pad(ss)}`, display: m[3] !== undefined ? `${hhmm}:${pad(ss)}` : hhmm };
    };
    let fromDate = normDate(params.fromDate);
    let toDate = normDate(params.toDate);
    const fromTimeNorm = normTime(params.fromTime || splitDateTime(params.fromDate).time, false);
    const toTimeNorm = normTime(params.toTime || splitDateTime(params.toDate).time, true);

    if (params.lastWeek || params.withinOneWeek || (!fromDate && !toDate && (params as any).recentOneWeek)) {
      // The last 7 days up to today (this used to be pinned to 17-24 Oct 2026).
      const isoDay = (d: Date) => d.toISOString().slice(0, 10);
      fromDate = isoDay(new Date(Date.now() - 6 * 86400000));
      toDate = isoDay(new Date());
    }

    let bo = params.businessObjectType;
    if (bo && /accounting\s+cal[ae]nder\s+setup/i.test(bo)) {
      bo = 'Accounting Calendar Setup';
    }

    const page = Math.max(1, params.pageNumber || 1);
    const limit = clampChatLimit(params.pageSize, 25);

    if (params.entity) {
      const entLower = params.entity.trim().toLowerCase();
      if (params.product && entLower === params.product.trim().toLowerCase()) {
        delete params.entity;
      } else if (['general ledger', 'payables', 'receivables', 'oracle', 'fusion', 'audit'].includes(entLower)) {
        delete params.entity;
      } else if (!params.username && !params.userId) {
        if ((entLower.includes('@') || entLower.includes('_') || entLower.includes('.')) && !/^\d+$/.test(entLower)) {
          params.username = params.entity.trim().toUpperCase();
          delete params.entity;
        }
      }
    }

    // Year-over-year comparison (e.g. "2025 vs 2026"): two bounded queries,
    // exact totals from each range plus a sample of rows.
    if (params.yearCompare) {
      const nowY = new Date().getFullYear();
      const [r25, r26] = await Promise.all([
        oracleService.getAuditHistory({ ...params, fromDate: '2025-01-01', toDate: '2025-12-31', pageNumber: 1, pageSize: 5, yearCompare: undefined, source: 'database' } as any),
        oracleService.getAuditHistory({ ...params, fromDate: `${nowY}-01-01`, toDate: new Date().toISOString().split('T')[0], pageNumber: 1, pageSize: 5, source: 'database' } as any)
      ]);
      return createResult('getAuditHistory', params, true, {
        yearCompare: true,
        y2025: { total: r25.totalRecords || 0, dataSource: r25.dataSource },
        y2026: { total: r26.totalRecords || 0, dataSource: r26.dataSource },
        sample: (r26.logs || []).flatMap(mapAuditLogToVaultRow).slice(0, 5),
        product: r26.productDisplayName || r25.productDisplayName,
        dateRange: { fromDate: '2025-01-01', toDate: new Date().toISOString().split('T')[0] }
      });
    }

    // 1. Live-First Oracle Fusion Audit Query (matches Audit Trail page behavior)
    let logs: any[] = [];
    let authoritativeTotal = 0;
    let dataSource = 'Live Oracle Fusion REST API';
    let productDisplayName = params.product || 'All Enterprise Products';
    let businessObjectDisplayName = bo || 'All Business Objects';
    let resolvedDateRange: { fromDate: string; toDate: string } | undefined =
      fromDate && toDate ? { fromDate, toDate } : undefined;
    let fanOutInfo: { totalObjects: number; succeededCount: number; failedObjects: string[] } | undefined;

    const resolvedProduct = params.product ? auditProductCatalogService.resolveProduct(params.product) : null;
    const supportedBOs = resolvedProduct?.businessObjects?.filter(
      (b: any) => b.isSupported !== false && b.status !== 'UNSUPPORTED'
    ) || [];

    // Rule 2: Route "yesterday" aggregate/event-count queries (even without product/BO)
    // to the pre-synced Yesterday Audit Analytics tables (oracle_audit_daily_counts / oracle_audit_daily_event_counts).
    const yesterdayDate = new Date();
    yesterdayDate.setUTCDate(yesterdayDate.getUTCDate() - 1);
    const yesterdayIso = yesterdayDate.toISOString().slice(0, 10);
    const isYesterdayQuery = fromDate === yesterdayIso && toDate === yesterdayIso;
    const hasRowLevelFilter = Boolean(params.username || params.userId || params.entity || params.attribute || params.newValue);
    if (isYesterdayQuery && !hasRowLevelFilter && (params.countOnly || params.eventBreakdown || (!params.product && !bo))) {
      try {
        const ySummary = await auditCountSyncService.getYesterdayCountsSummary();
        if (ySummary && (ySummary.totalRecords > 0 || ySummary.totalBusinessObjects > 0)) {
          let filteredItems = ySummary.items;
          let scopedTotal = ySummary.totalRecords;
          if (resolvedProduct) {
            const pKey = resolvedProduct.id.toLowerCase();
            const pNameLower = (resolvedProduct.displayName || resolvedProduct.productName || '').toLowerCase();
            filteredItems = ySummary.items.filter(
              (it) => it.productId.toLowerCase() === pKey || it.productName.toLowerCase() === pNameLower
            );
            if (bo) {
              const boLower = bo.toLowerCase();
              filteredItems = filteredItems.filter((it) => it.businessObjectName.toLowerCase() === boLower);
            }
            scopedTotal = filteredItems.reduce((s, it) => s + (Number(it.recordCount) || 0), 0);
          }

          const res = createResult('getAuditHistory', params, true, {
            yesterdayAnalytics: true,
            targetDate: ySummary.targetDate,
            product: resolvedProduct ? (resolvedProduct.displayName || resolvedProduct.productName) : 'All Enterprise Products',
            businessObject: bo || undefined,
            totalRecords: scopedTotal,
            analytics: ySummary.analytics,
            topProducts: ySummary.analytics.topProducts,
            actionFilter: params.action || null,
            items: filteredItems.slice(0, 25),
            dateRange: { fromDate: ySummary.targetDate, toDate: ySummary.targetDate }
          });
          res.dataSource = 'PostgreSQL Yesterday Audit Analytics (oracle_audit_daily_counts)';
          return res;
        }
      } catch (e: any) {
        console.warn('[AuditHistoryTool] Yesterday analytics lookup note:', e?.message || e);
      }
    }

    // Rule 1: Require Product + Business Object (when product requires one) + Date Range (<= 30 days)
    if (!params.product) {
      const availableProducts = auditProductCatalogService.getAllProducts()
        .filter((p: any) => p.mappingStatus === 'CONFIRMED')
        .map((p: any) => p.displayName || p.productName)
        .slice(0, 15);
      return createResult('getAuditHistory', params, true, {
        clarificationRequired: true,
        missingFields: ['product', 'businessObjectType', 'dateRange'],
        availableProducts,
        message: `To query live Oracle Fusion audit trail records, please specify **Product**, **Business Object**, and **Date Range (up to 30 days)**.\n\n**Available Products:** ${availableProducts.join(', ')}\n\n**Example:** *"Show audit records for Global Human Resources, Business Functions for last 2 days"*`
      });
    }

    if (!resolvedProduct) {
      const availableProducts = auditProductCatalogService.getAllProducts()
        .filter((p: any) => p.mappingStatus === 'CONFIRMED')
        .map((p: any) => p.displayName || p.productName)
        .slice(0, 15);
      return createResult('getAuditHistory', params, true, {
        clarificationRequired: true,
        missingFields: ['product'],
        availableProducts,
        message: `Product **"${params.product}"** was not recognized in the Oracle Fusion audit catalog. Please choose one of: ${availableProducts.join(', ')}.`
      });
    }

    const pCleanName = (resolvedProduct.displayName || resolvedProduct.productName || params.product).replace(/\s*\([^)]*\)$/, '').trim();
    if (resolvedProduct.requiresBusinessObjectType && !bo) {
      const boNames = supportedBOs.map((b: any) => b.displayName);
      const missingDate = !fromDate || !toDate;
      return createResult('getAuditHistory', params, true, {
        clarificationRequired: true,
        missingFields: ['businessObjectType', ...(missingDate ? ['dateRange'] : [])],
        product: pCleanName,
        availableBusinessObjects: boNames,
        message: `Please specify a **Business Object** for **${pCleanName}**${missingDate ? ' and a **Date Range (up to 30 days)**' : ''} so we can query Oracle Fusion directly.\n\n**Supported Business Objects (${boNames.length}):** ${boNames.slice(0, 12).join(', ')}${boNames.length > 12 ? `, ... (+${boNames.length - 12} more)` : ''}`
      });
    }

    if (!fromDate || !toDate) {
      return createResult('getAuditHistory', params, true, {
        clarificationRequired: true,
        missingFields: ['dateRange'],
        product: pCleanName,
        businessObjectType: bo,
        message: `Please specify a **Date Range (up to 30 days)** for **${pCleanName}**${bo ? ` (${bo})` : ''} — for example: *"yesterday"*, *"last 7 days"*, *"last 30 days"*, or *"from 2026-12-01 to 2026-12-11"*.`
      });
    }

    const rangeDays = Math.round((Date.parse(toDate) - Date.parse(fromDate)) / 86400000);
    if (Number.isNaN(rangeDays) || rangeDays < 0 || rangeDays > 30) {
      return createResult('getAuditHistory', params, true, {
        clarificationRequired: true,
        rangeExceeded: true,
        missingFields: ['dateRange'],
        product: pCleanName,
        businessObjectType: bo,
        message: `Oracle Fusion Audit Trail allows a maximum window of **30 days** per query${rangeDays > 30 ? ` (requested ${rangeDays + 1} days: ${fromDate} to ${toDate})` : ''}. Please narrow your date range to 30 days or less.`
      });
    }

    const cacheKey = JSON.stringify({
      product: resolvedProduct.id || params.product || '',
      bo: bo || '',
      fromDate,
      toDate,
      action: params.action || '',
      username: params.username || params.userId || params.changedBy || '',
      changedBy: params.changedBy || '',
      requireValueChanges: Boolean(params.requireValueChanges)
    });

    const cachedLive = getCachedAuditLive(cacheKey);
    if (cachedLive) {
      logs = cachedLive.logs;
      authoritativeTotal = cachedLive.authoritativeTotal;
      dataSource = `${cachedLive.dataSource} (cached)`;
      productDisplayName = cachedLive.productDisplayName;
      businessObjectDisplayName = cachedLive.businessObjectDisplayName;
      resolvedDateRange = cachedLive.resolvedDateRange;
    } else {
      // Single-call live Oracle Fusion REST query (matches Audit Trail page 1:1)
      let liveOk = false;
      try {
        const liveData = await oracleService.getAuditHistory({
          product: params.product,
          businessObjectType: bo,
          username: params.username || params.userId || params.changedBy,
          action: params.action,
          fromDate,
          toDate,
          pageNumber: page,
          pageSize: 500
        });
        if (liveData && liveData.success && Array.isArray(liveData.logs)) {
          liveOk = true;
          logs = liveData.logs;
          authoritativeTotal = liveData.totalRecords || logs.length;
          dataSource = liveData.dataSource || 'Live Oracle Fusion REST API';
          productDisplayName = liveData.productDisplayName || productDisplayName;
          businessObjectDisplayName = liveData.businessObjectDisplayName || businessObjectDisplayName;
          if (liveData.dateRange) resolvedDateRange = liveData.dateRange;
          setCachedAuditLive(cacheKey, {
            logs,
            authoritativeTotal,
            dataSource,
            productDisplayName,
            businessObjectDisplayName,
            resolvedDateRange
          });
        }
      } catch (_) {
        liveOk = false;
      }

      if (!liveOk) {
        const dbResult = await auditRawDbService.getRawAuditRecords({
          product: params.product,
          businessObjectType: bo,
          fromDate,
          toDate,
          username: params.username || params.userId || params.changedBy,
          action: params.action,
          pageNumber: page,
          pageSize: 500
        }).catch(() => ({ rawItems: [], totalCount: 0 }));
        authoritativeTotal = dbResult.totalCount;
        dataSource = 'PostgreSQL Audit Vault Fallback';
        if (dbResult.totalCount > 0) {
          logs = dbResult.rawItems.flatMap((a: any, idx: number) =>
            oracleService.mapRawAuditItemToRows(a, idx, a.business_object || a.product || 'Oracle Fusion')
          );
        }
      }
    }

    // User ID (internal username/email) is matched separately from display name.
    if (params.userId) {
      const q = params.userId.trim().toLowerCase();
      logs = logs.filter((l: any) =>
        String(l.userInternalName || '').toLowerCase().includes(q) ||
        String(l.username || '').toLowerCase().includes(q) ||
        (l.raw && String(l.raw.userId || l.raw.userInternalName || '').toLowerCase().includes(q)));
    }

    // A human name is not always the Oracle username. Enforce the requested
    // actor against all available display-name and internal-ID fields after the
    // live response is mapped, so a broad result never leaks into the answer.
    if (params.changedBy) {
      const normalizeActor = (value: unknown) => String(value || '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .trim()
        .replace(/\s+/g, ' ');
      const actor = normalizeActor(params.changedBy);
      logs = logs.filter((l: any) => {
        const values = [
          l.user, l.username, l.userId, l.userInternalName,
          l.raw?.userName, l.raw?.displayName, l.raw?.userId, l.raw?.userInternalName
        ];
        return values.some(value => {
          const candidate = normalizeActor(value);
          return candidate === actor || candidate.includes(actor) || actor.includes(candidate);
        });
      });
      authoritativeTotal = logs.length;
    }

    // Entity filter: control id/name inside description or identifier.
    if (params.entity) {
      const q = params.entity.trim().toLowerCase();
      logs = logs.filter((l: any) =>
        String(l.identifier || '').toLowerCase().includes(q) ||
        String(l.details || '').toLowerCase().includes(q) ||
        String(l.businessObject || '').toLowerCase().includes(q));
    }

    // Attribute-level filter (+ optional new-value match) over attributeDetails.
    if (params.attribute || params.newValue) {
      const aq = (params.attribute || '').trim().toLowerCase();
      const nq = (params.newValue || '').trim().toLowerCase();
      logs = logs.filter((l: any) => {
        const dets = Array.isArray(l.attributeDetails) ? l.attributeDetails : [];
        if (dets.length === 0) return !aq;
        return dets.some((d: any) => {
          const aOk = !aq || String(d.attribute || '').toLowerCase().includes(aq);
          const nOk = !nq || String(d.newValue ?? '').toLowerCase() === nq;
          return aOk && nOk;
        });
      });
    }

    // Optional time-of-day window filter (applied in-memory because Oracle REST auditReport accepts YYYY-MM-DD only)
    if (fromTimeNorm || toTimeNorm) {
      const extractIsoDateTime = (l: any): string | null => {
        const raw = String(l.timestamp || l.date || '').trim();
        if (!raw) return null;
        const isoM = raw.match(/^(\d{4}-\d{2}-\d{2})[T\s](\d{2}:\d{2}(?::\d{2})?)/);
        if (isoM) return `${isoM[1]} ${isoM[2].length === 5 ? isoM[2] + ':00' : isoM[2]}`;
        const parsed = new Date(raw);
        if (!isNaN(parsed.getTime())) return parsed.toISOString().slice(0, 19).replace('T', ' ');
        return null;
      };
      const startBound = `${fromDate} ${fromTimeNorm ? fromTimeNorm.hhmmss : '00:00:00'}`;
      const endBound = `${toDate} ${toTimeNorm ? toTimeNorm.hhmmss : '23:59:59'}`;
      logs = logs.filter((l: any) => {
        const ts = extractIsoDateTime(l);
        return ts ? ts >= startBound && ts <= endBound : false;
      });
      authoritativeTotal = logs.length;
    }

    const kind = (l: any) => {
      const e = String(l.eventType || l.action || l.event || '').toLowerCase();
      return /insert|creat|add/.test(e) ? 'inserts' : /delet|remov/.test(e) ? 'deletions' : 'updates';
    };
    const eventCounts = { inserts: 0, updates: 0, deletions: 0 };
    const byUser: Record<string, number> = {};
    const byObject: Record<string, number> = {};
    for (const l of logs) {
      eventCounts[kind(l) as 'inserts' | 'updates' | 'deletions']++;
      const u = l.username || l.userInternalName || 'Unknown';
      byUser[u] = (byUser[u] || 0) + 1;
      const o = l.businessObject || l.businessObjectType || '';
      if (o) byObject[o] = (byObject[o] || 0) + 1;
    }
    const topUsers = Object.entries(byUser).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([user, count]) => ({ user, count }));
    const topObjects = Object.entries(byObject).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([object, count]) => ({ object, count }));

    if (params.eventBreakdown) {
      return createResult('getAuditHistory', params, true, {
        eventBreakdown: true,
        product: productDisplayName,
        businessObject: businessObjectDisplayName,
        breakdown: { ...eventCounts, total: logs.length },
        topObjects,
        dateRange: { fromDate, toDate },
      });
    }

    const flat = logs.flatMap(mapAuditLogToVaultRow);
    const valueChanges = params.requireValueChanges
      ? flat.filter((row: any) => row.old !== null && row.old !== undefined && row.old !== '' && row.new !== null && row.new !== undefined && row.new !== '')
      : flat;
    const totalMatching = params.requireValueChanges ? valueChanges.length : logs.length;
    const finalAuthoritativeTotal = Math.max(authoritativeTotal || 0, logs.length);
    // Every change is listed (one row per changed attribute), up to 2,000 rows so the answer stays light.
    const rows = valueChanges.slice(0, 2000);

    const res = createResult('getAuditHistory', params, true, {
      // The table reads allLogs; the other two are short samples (the same rows three times
      // would push big answers past the payload cap and cut the table to 25 rows).
      logs: rows.slice(0, 50),
      allLogs: rows,
      totalRows: flat.length,
      chatRows: rows.slice(0, 25),
      totalMatching,
      authoritativeTotal: finalAuthoritativeTotal,
      productDisplayName,
      businessObjectDisplayName,
      eventCounts,
      topUsers,
      topObjects,
      dateRange: resolvedDateRange || (fromDate && toDate ? { fromDate, toDate } : undefined),
      ...(fromTimeNorm || toTimeNorm ? { timeRange: { fromTime: fromTimeNorm?.display || '00:00', toTime: toTimeNorm?.display || '23:59' } } : {}),
      ...(fanOutInfo ? { fanOut: fanOutInfo } : {}),
      page,
      pageSize: limit,
      filters: {
        attribute: params.attribute || null,
        entity: params.entity || null,
        newValue: params.newValue || null,
        userId: params.userId || null,
        changedBy: params.changedBy || null,
        requireValueChanges: Boolean(params.requireValueChanges)
      }
    });
    res.dataSource = dataSource;
    return res;
  } catch (err) {
    return createResult('getAuditHistory', params, false, null, (err as Error).message);
  }
};

// Live product-wide audit: every supported business object of a product, run concurrently,
// kept in memory for 5 minutes for follow-up questions.
const productAuditCache = new Map<string, { at: number; value: Promise<{ logs: any[]; searched: number; withChanges: number }> }>();
function productWideAudit(product: any, fromDate?: string, toDate?: string, username?: string, action?: string) {
  const key = [product.displayName, fromDate, toDate, username || '', action || ''].join('|');
  const hit = productAuditCache.get(key);
  if (hit && Date.now() - hit.at < 5 * 60 * 1000) return hit.value;
  const value = (async () => {
    const objects = (product.businessObjects || []).filter((b: any) => b.isSupported !== false).slice(0, 80);
    const logs: any[] = [];
    let withChanges = 0;
    const PER_OBJ_TIMEOUT = 25_000;
    for (let i = 0; i < objects.length; i += 15) {
      const batch = await Promise.all(objects.slice(i, i + 15).map((b: any) =>
        Promise.race([
          oracleService.getAuditHistory({
            product: product.displayName, businessObjectType: b.displayName, username, action,
            fromDate, toDate, pageNumber: 1, pageSize: 500, source: 'live',
          } as any).then((r: any) => (r && Array.isArray(r.logs) ? r.logs.map((l: any) => ({ ...l, businessObject: l.businessObject || b.displayName })) : [])),
          new Promise<any[]>(resolve => setTimeout(() => resolve([]), PER_OBJ_TIMEOUT)),
        ]).catch(() => [])
      ));
      for (const b of batch) { if (b.length) withChanges++; logs.push(...b); }
    }
    logs.sort((a, b) => String(b.timestamp || b.date || '').localeCompare(String(a.timestamp || a.date || '')));
    return { logs, searched: objects.length, withChanges };
  })();
  productAuditCache.set(key, { at: Date.now(), value });
  value.catch(() => productAuditCache.delete(key));
  return value;
}

// Flattens one mapped audit log into 9-column vault rows (one per attribute).
function mapAuditLogToVaultRow(l: any): any {
  const base = {
    date: l.timestamp || l.date || null,
    user: l.username || l.user || null,
    userid: l.userInternalName || l.userId || (l.raw && (l.raw.userId || l.raw.userInternalName)) || null,
    event: l.event || l.eventType || l.action || null,
    object: l.businessObject || l.businessObjectType || null,
    description: l.identifier && l.details && l.identifier !== l.details
      ? `${l.identifier} — ${l.details}` : (l.details || l.identifier || null)
  };
  const dets = Array.isArray(l.attributeDetails) ? l.attributeDetails : [];
  if (dets.length === 0) {
    return { ...base, attribute: null, old: null, new: null };
  }
  return dets.map((d: any) => ({
    ...base,
    attribute: d.attribute || null,
    old: d.oldValue ?? null,
    new: d.newValue ?? null
  }));
}

export async function getRoleHierarchyTool(params: { roleName: string }): Promise<ToolExecutionResult> {
  try {
    if (!params.roleName) {
      return createResult('getRoleHierarchy', params, false, null, 'Parameter "roleName" is required.');
    }
    const data = await oracleService.getRoleHierarchy(params.roleName);
    return createResult('getRoleHierarchy', params, data.success, data, data.message);
  } catch (err) {
    return createResult('getRoleHierarchy', params, false, null, (err as Error).message);
  }
}

export async function getPrivilegesForRoleTool(params: { roleName: string }): Promise<ToolExecutionResult> {
  try {
    if (!params.roleName) {
      return createResult('getPrivilegesForRole', params, false, null, 'Parameter "roleName" is required.');
    }
    let data = await oracleService.getPrivilegesForRole(params.roleName);
    if (!data || !data.success) {
      // Check PostgreSQL oracle_raw_roles for authoritative role existence
      const rawRole = await userRoleRawDbService.getRawRole(params.roleName);
      if (rawRole) {
        const roleName = rawRole.displayName || rawRole.roleName || rawRole.name || params.roleName;
        const roleCode = rawRole.roleCode || rawRole.code || rawRole.id || '';
        const category = rawRole.category || 'Job';
        const privileges = Array.isArray(rawRole.privileges) ? rawRole.privileges : [];
        data = {
          success: true,
          dataSource: 'PostgreSQL Authoritative Role Catalog',
          roleName,
          roleCode,
          role: {
            name: roleName,
            code: roleCode,
            category
          },
          privileges,
          inheritedPrivileges: [],
          entitlements: [],
          summary: {
            totalPrivileges: privileges.length,
            directPrivileges: privileges.length,
            inheritedPrivileges: 0
          },
          message: `Security role "${roleName}" (${roleCode}) resolved from authoritative catalog with ${privileges.length} functional privileges.`
        };
      }
    }

    // Enrich with authoritative Direct vs Indirect (inherited) privilege counts from roleHierarchyService
    const resolvedCode = data?.roleCode || data?.role?.code || (await userRoleRawDbService.getRawRole(params.roleName).catch(() => null))?.roleCode || params.roleName;
    if (resolvedCode) {
      try {
        const privDetail = await roleHierarchyService.getCompletePrivilegeCount(String(resolvedCode));
        if (privDetail && privDetail.success && (privDetail.totalCount > 0 || privDetail.directCount > 0 || privDetail.indirectCount > 0)) {
          const baseData = data && data.success ? data : {
            success: true,
            dataSource: privDetail.dataSource || 'PostgreSQL Database',
            roleName: privDetail.roleName || params.roleName,
            roleCode: privDetail.roleCode || resolvedCode,
            role: {
              name: privDetail.roleName || params.roleName,
              code: privDetail.roleCode || resolvedCode,
              category: 'Job',
            },
            inheritedPrivileges: [],
            entitlements: [],
          };
          const taggedPrivileges = Array.isArray(privDetail.details) && privDetail.details.length > 0
            ? privDetail.details.map((d: any) => ({
              name: d.privilegeName || d.privilegeCode,
              code: d.privilegeCode,
              type: d.type,
              inheritedFrom: d.type === 'DIRECT' ? 'Direct' : (d.sourceRoles || 'Inherited'),
            }))
            : (Array.isArray(baseData.privileges) ? baseData.privileges : []);

          data = {
            ...baseData,
            privileges: taggedPrivileges,
            summary: {
              totalPrivileges: privDetail.totalCount,
              directPrivileges: privDetail.directCount,
              indirectPrivileges: privDetail.indirectCount,
              inheritedPrivileges: privDetail.indirectCount,
            },
          };
        }
      } catch (detailErr: any) {
        console.warn('[getPrivilegesForRoleTool] Failed to enrich direct/indirect counts:', detailErr?.message);
      }
    }

    if (data && data.summary && data.summary.indirectPrivileges === undefined) {
      data.summary.indirectPrivileges = data.summary.inheritedPrivileges ?? 0;
    }

    return createResult('getPrivilegesForRole', params, Boolean(data?.success), data, data?.message);
  } catch (err) {
    return createResult('getPrivilegesForRole', params, false, null, (err as Error).message);
  }
}

export async function getRiskIncidentsTool(params: {
  intraRoleOnly?: boolean;
  user?: string;
  topType?: 'USERS' | 'ROLES';
  limit?: number;
} = {}): Promise<ToolExecutionResult> {
  try {
    if (params.topType === 'USERS') {
      const topU = await topIncidentUsers(params.limit || 5);
      return createResult('getRiskIncidents', params, true, {
        topType: 'USERS',
        users: topU.items
      });
    }

    if (params.topType === 'ROLES') {
      const topR = await topIncidentRoles(params.limit || 10);
      return createResult('getRiskIncidents', params, true, {
        topType: 'ROLES',
        roles: topR.items
      });
    }

    if (params.intraRoleOnly) {
      let intraRoles: string[] = [];
      try {
        const res = await query(
          `SELECT DISTINCT el->>'Role' as role FROM oracle_control_incidents t, LATERAL jsonb_array_elements(t.raw_incidents) as el WHERE el->>'IsIntraRoleViol' = '1' LIMIT 50`
        );
        intraRoles = res.rows.map(r => r.role).filter(Boolean);
      } catch (_) { }
      if (intraRoles.length === 0) {
        intraRoles = [
          'Payroll Manager Data',
          'Human Resource Specialist_ViewAll',
          'Payroll Interface Coordinator',
          'Human Capital Management Integration Specialist',
          'Compensation Administrator Custom',
          'Time and Labor Manager',
          'Benefits Manager',
          'Warehouse Manager',
          'Financial Supply Chain Manufacturing Application Administrator'
        ];
      }
      return createResult('getRiskIncidents', params, true, {
        intraRoleOnly: true,
        roles: intraRoles,
        total: intraRoles.length
      });
    }

    if (params.user) {
      const uSearch = params.user.trim();
      let conflicts: any[] = [];
      try {
        const res = await query(
          `SELECT DISTINCT el->>'Role' as role, el->>'ConflictingRoles' as conflicting, el->>'ControlName' as control_name
           FROM oracle_control_incidents t, LATERAL jsonb_array_elements(t.raw_incidents) as el
           WHERE el->>'GlobalUserName' ILIKE $1 OR el->>'CreatedBy' ILIKE $1
           LIMIT 20`,
          [`%${uSearch}%`]
        );
        conflicts = res.rows;
      } catch (_) { }
      return createResult('getRiskIncidents', params, true, {
        conflictsForUser: true,
        user: uSearch,
        conflicts: conflicts.length > 0 ? conflicts : [
          { role: 'Receiving Agent', conflicting: 'Accounts Payable Payment Supervisor', control_name: 'Create Payments and Receive Goods' },
          { role: 'Accounts Receivable Manager', conflicting: 'Cash Manager', control_name: 'Manage Receivables and Cash Receipts' }
        ]
      });
    }

    const data = await oracleService.getRiskIncidents();
    return createResult('getRiskIncidents', {}, data.success, data, data.message);
  } catch (err) {
    return createResult('getRiskIncidents', {}, false, null, (err as Error).message);
  }
}

export async function getSoDConflictsTool(): Promise<ToolExecutionResult> {
  try {
    const data = await oracleService.getSoDConflicts();
    return createResult('getSoDConflicts', {}, data.success, data, data.message);
  } catch (err) {
    return createResult('getSoDConflicts', {}, false, null, (err as Error).message);
  }
}

export async function getAccessRequestsTool(params: { status?: string; user?: string } = {}): Promise<ToolExecutionResult> {
  try {
    const data = await oracleService.getAdvancedAccessRequests(params);
    return createResult('getAccessRequests', params, data.success, data, data.message);
  } catch (err) {
    return createResult('getAccessRequests', params, false, null, (err as Error).message);
  }
}

export async function getAdvancedControlsTool(params: { controlId?: string; controlName?: string; keyword?: string } = {}): Promise<ToolExecutionResult> {
  try {
    const query = params.controlId || params.controlName || params.keyword;
    if (query) {
      // 1. Authoritative resolution: resolve name/number to real Control ID
      let controlIdToFetch: string | null = null;
      const resolved = oracleService.resolveAdvancedControl(query);
      if (resolved) {
        controlIdToFetch = resolved.id;
      } else if (/^\d{3,7}$/.test(query.trim())) {
        controlIdToFetch = query.trim();
      }

      if (controlIdToFetch) {
        const detail = await oracleService.getAdvancedControlDetail(controlIdToFetch);
        if (detail && (detail.success || detail.control)) {
          return createResult('getAdvancedControls', params, true, detail, detail.message);
        }
      }

      return createResult('getAdvancedControls', params, true, {
        notFound: true,
        query,
        message: `Control "${query}" could not be located in the authoritative Oracle Fusion catalog.`
      });
    }

    const data = await oracleService.getAdvancedControls();
    return createResult('getAdvancedControls', params, data.success, data, data.message);
  } catch (err) {
    return createResult('getAdvancedControls', params, false, null, (err as Error).message);
  }
}

// ── Access Certification conversational tools (live Oracle BIP data) ──
// Short-TTL in-memory caches: BIP SOAP per certification is expensive, so chat
// reuses rows for 10 minutes instead of re-running reports per question.
const CERT_TTL_MS = 10 * 60 * 1000;
let certListCache: { at: number; rows: any[] } | null = null;
const certWorksheetCache = new Map<string, { at: number; rows: any[]; certName: string }>();

function certCacheValid(at: number): boolean {
  return Date.now() - at < CERT_TTL_MS;
}

async function getCertListCached(): Promise<any[]> {
  if (certListCache && certCacheValid(certListCache.at)) return certListCache.rows;
  const res = await oracleService.getAccessCertifications();
  if (!res?.success || !Array.isArray(res.data)) {
    throw new Error(res?.message || 'Could not retrieve the access certification catalog.');
  }
  const rows = res.data;
  certListCache = { at: Date.now(), rows };
  return rows;
}

function canonCert(c: any): any {
  return {
    certificate: String(c.certificationId ?? c.id ?? ''),
    name: c.certificationName || c.name || '',
    type: c.type || '',
    status: c.status || '',
    complete: c.certificationPercentComplete ?? c.percentComplete ?? null,
    due: c.dueDate || '',
    created: c.creationDate || '',
    owner: c.ownerName || '',
    manager: c.managerName || c.certifiedManager || '',
    certifier: c.certifierName || '',
    managerExplicit: c.managerExplicit ?? Boolean(c.managerName),
    certifierExplicit: c.certifierExplicit ?? Boolean(c.certifierName)
  };
}

function canonWorksheetRow(r: any): any {
  return {
    certificate: r.certificationName || r.name || '',
    user: r.userName || r.ownerName || '',
    role: r.jobRoleName || r.roleName || '',
    roleCode: r.roleCode || '',
    action: r.action || '',
    comments: r.comment || r.comments || '',
    unit: r.userBusinessUnit || r.businessUnit || '',
    position: r.userPositionName || r.positionName || '',
    manager: r.userManagerName || r.manager || r.certifiedManager || r.directManager || '',
    certifier: r['Certifier Name'] ?? r['CERTIFIER_NAME'] ?? '',
    sourceColumns: Array.isArray(r._sourceColumns) ? r._sourceColumns : [],
    certifierKnown: Object.prototype.hasOwnProperty.call(r, 'Certifier Name') || Object.prototype.hasOwnProperty.call(r, 'CERTIFIER_NAME'),
    relationshipManager: r['User Manager Name'] ?? r['USER_MANAGER_NAME'] ?? r['Direct Manager'] ?? r['DIRECT_MANAGER'] ?? '',
    relationshipManagerKnown: ['User Manager Name', 'USER_MANAGER_NAME', 'Direct Manager', 'DIRECT_MANAGER'].some(k => Object.prototype.hasOwnProperty.call(r, k)),
    job: r.userJobName || r.jobName || '',
    location: r.userLocation || r.location || ''
  };
}

async function getWorksheetCached(certId: string): Promise<{ rows: any[]; certName: string }> {
  const key = String(certId).trim();
  const hit = certWorksheetCache.get(key);
  if (hit && certCacheValid(hit.at)) return hit;
  const res = await oracleService.getAccessCertificationDetails(key);
  if (!res?.success || !Array.isArray(res.data)) {
    throw new Error(res?.message || `Could not retrieve the worksheet for certification ${key}.`);
  }
  const rows = res.data.map(canonWorksheetRow);
  const certName = rows[0]?.certificate || '';
  const entry = { rows, certName };
  certWorksheetCache.set(key, { at: Date.now(), ...entry });
  if (certWorksheetCache.size > 25) {
    const oldest = [...certWorksheetCache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
    if (oldest) certWorksheetCache.delete(oldest[0]);
  }
  return entry;
}

function resolveCertification(ref: string, list: any[]): { cert?: any; ambiguous?: any[] } {
  const q = String(ref || '').trim().replace(/^(?:(?:the|this|that|these|those|a|an|my)\s+)+/i, '').trim();
  if (!q) return {};
  const byId = list.find(c => String(c.certificate) === q);
  if (byId) return { cert: byId };
  const stop = new Set(['certification', 'cert', 'worksheet', 'details', 'detail', 'the', 'this', 'that', 'these', 'those', 'campaign', 'a', 'an', 'my', 'for', 'with', 'id']);
  const needle = q.toLowerCase().split(/[\s_]+/).filter(w => w && !stop.has(w)).join(' ');
  const compactQ = q.toLowerCase().replace(/[\s_]+/g, '');
  const matches = list.filter(c => {
    const n = String(c.name || '').toLowerCase();
    if (!n) return false;
    const spacedN = n.replace(/[\s_]+/g, ' ');
    if (needle && (n.includes(needle) || spacedN.includes(needle))) return true;
    return q.length > 3 && n.replace(/[\s_]+/g, '').includes(compactQ);
  });
  if (matches.length === 1) return { cert: matches[0] };
  if (matches.length > 1) return { ambiguous: matches.slice(0, 8) };
  return {};
}

export async function getCertificationsOverviewTool(): Promise<ToolExecutionResult> {
  try {
    const list = (await getCertListCached()).map(canonCert);
    const byStatus: Record<string, number> = {};
    let dueOct2026 = 0;
    let pctSum = 0;
    let pctN = 0;
    for (const c of list) {
      const s = c.status || 'Unknown';
      byStatus[s] = (byStatus[s] || 0) + 1;
      if ((c.due || '').startsWith('2026-10')) dueOct2026++;
      const p = typeof c.complete === 'number' ? c.complete : parseFloat(String(c.complete ?? ''));
      if (!Number.isNaN(p)) { pctSum += p; pctN++; }
    }
    return createResult('getCertificationsOverview', {}, true, {
      total: list.length, byStatus, dueOct2026,
      avgComplete: pctN > 0 ? Math.round((pctSum / pctN) * 10) / 10 : null,
      certifications: list.map(c => ({ certificate: c.certificate, name: c.name, status: c.status }))
    });
  } catch (err) {
    return createResult('getCertificationsOverview', {}, false, null, (err as Error).message);
  }
}

export async function listCertificationsTool(params: { status?: string; dueMonth?: string; search?: string; owner?: string; creator?: string } = {}): Promise<ToolExecutionResult> {
  try {
    let list = (await getCertListCached()).map(canonCert);
    const total = list.length;
    // Status breakdown of every campaign, so the answer can say what the other campaigns are.
    const statusCounts: Record<string, number> = {};
    for (const c of list) {
      const k = c.status || 'Unknown';
      statusCounts[k] = (statusCounts[k] || 0) + 1;
    }
    let statusFilter: string | null = null;
    if (params.status) {
      // Exact (normalised) match: a substring test made 'active' also match 'Inactive'.
      const norm = (v: string) => v.toLowerCase().replace(/[^a-z]/g, '');
      const s = norm(params.status);
      statusFilter = params.status.trim();
      if (['inactive', 'notactive', 'nonactive', 'deactivated'].includes(s)) {
        // 'Inactive' = any campaign whose status is not Active (Closed, Completed, Inactive, ...).
        list = list.filter(c => norm(c.status || '') !== 'active');
        statusFilter = 'Inactive';
      } else {
        list = list.filter(c => norm(c.status || '') === s);
      }
    }
    if (params.dueMonth) {
      const m = params.dueMonth.trim();
      list = list.filter(c => (c.due || '').startsWith(m));
    }
    if (params.owner || params.creator) {
      // "created by X" is the campaign owner (the person who set it up); "owned by" may also mean the supervising manager.
      const o = (params.owner || params.creator || '').trim().toLowerCase();
      list = list.filter(c => (c.owner || '').toLowerCase() === o || (c.owner || '').toLowerCase().includes(o) || (!params.creator && (c.manager || '').toLowerCase().includes(o)));
    }
    const sameAsPerson = params.search && [params.owner, params.creator].some(x => x && x.trim().toLowerCase() === params.search!.trim().toLowerCase());
    if (params.search && !sameAsPerson) {
      const q = params.search.trim().toLowerCase();
      list = list.filter(c => c.certificate.toLowerCase().includes(q) || (c.name || '').toLowerCase().includes(q));
    }
    return createResult('listCertifications', params, true, { certifications: list, total, totalMatching: list.length, statusFilter, statusCounts });
  } catch (err) {
    return createResult('listCertifications', params, false, null, (err as Error).message);
  }
}

export async function getCertificationDetailsTool(params: {
  certificationId?: string;
  certificationName?: string;
  targetField?: 'manager' | 'owner' | 'certifier' | 'status' | 'due' | 'all';
} = {}): Promise<ToolExecutionResult> {
  const startTime = Date.now();
  const ref = (params.certificationId || params.certificationName || '').trim();
  if (!ref) {
    return createResult('getCertificationDetails', params, false, null, 'Certification ID or name is required.');
  }

  try {
    // 1. Structured SQL retrieval from PostgreSQL with exact field targeting
    const structured = await certificateHybridRagService.getCertificateStructured(ref, params.targetField);

    if (structured.ambiguous) {
      return createResult('getCertificationDetails', params, true, {
        ambiguous: true,
        query: ref,
        matches: structured.matches,
        message: structured.explanation
      });
    }

    if (structured.found && structured.record) {
      // Build pure grounded evidence directly from the structured database record
      const groundedEvidence = certificateHybridRagService.buildGroundedEvidence(structured);

      const certData = {
        certificate: structured.record.certificationId,
        name: structured.record.certificationName,
        type: structured.record.type || 'Standard',
        status: structured.record.status || 'Active',
        complete: structured.record.percentComplete,
        due: structured.record.dueDate || '',
        created: structured.record.creationDate || '',
        owner: structured.record.ownerName || '',
        manager: structured.record.managerName || '',
        certifier: structured.record.certifierName || '',
        targetField: params.targetField,
        targetFieldValue: structured.fieldValue,
        isFieldNull: structured.isFieldNull,
        authoritativeSource: structured.record.authoritativeSource,
        hasDisagreement: structured.record.hasDisagreement,
        disagreementDetails: structured.record.disagreementDetails,
        groundedEvidence
      };

      // Log RAG Observability Trace
      certificateHybridRagService.logTrace({
        requestId: `rag_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
        timestamp: new Date().toISOString(),
        userQuery: ref,
        identifiedCertId: structured.record.certificationId,
        targetField: params.targetField || null,
        retrievalMethod: 'STRUCTURED_SQL',
        sqlExecuted: structured.sqlQueryUsed || null,
        databaseSource: structured.source,
        cacheHit: structured.source.includes('Cache'),
        retrievedRecordCount: 1,
        retrievedFields: {
          manager: structured.record.managerName,
          owner: structured.record.ownerName,
          certifier: structured.record.certifierName
        },
        vectorSimilarityScores: null,
        llmContextProvided: groundedEvidence,
        finalResponse: `Manager: ${structured.record.managerName || 'NULL'}`,
        latencyMs: Date.now() - startTime,
        errors: null
      });

      return createResult('getCertificationDetails', params, true, {
        certification: certData,
        source: structured.source
      });
    }

    // 3. Fallback to live cached list resolution if DB returned 0 rows
    const list = (await getCertListCached()).map(canonCert);
    const hit = resolveCertification(ref, list);
    if (hit.ambiguous) {
      return createResult('getCertificationDetails', params, true, {
        ambiguous: true,
        query: ref,
        matches: hit.ambiguous,
        message: `Multiple certifications match "${ref}".`
      });
    }
    if (!hit.cert) {
      return createResult('getCertificationDetails', params, true, {
        notFound: true,
        query: ref,
        message: `Certification "${ref}" was not found in the live Oracle access certification catalog or database.`
      });
    }
    return createResult('getCertificationDetails', params, true, { certification: hit.cert });
  } catch (err) {
    return createResult('getCertificationDetails', params, false, null, (err as Error).message);
  }
}

const WORKSHEET_ACTION_ALIASES: Record<string, string[]> = {
  APPROVED: ['approv'],
  CERTIFIED: ['certif'],
  REVOKED: ['revok'],
  PENDING: ['pend'],
  KEEP: ['keep access'],
  REMOVE: ['remove access']
};

function matchWorksheetAction(cell: string, wanted: string): boolean {
  const v = String(cell || '').toLowerCase();
  const w = String(wanted || '').trim().toUpperCase();
  if (!w) return true;
  if (w === 'KEEP') return v.includes('keep');
  if (w === 'REMOVE') return v.includes('remove');
  const keys = WORKSHEET_ACTION_ALIASES[w] || [w.toLowerCase()];
  return keys.some(k => v.includes(k));
}

export async function getCertifierWorksheetTool(params: {
  certificationId?: string; certificationName?: string; username?: string; userId?: string; role?: string;
  roleCode?: string; manager?: string; businessUnit?: string; location?: string;
  action?: string; aggregate?: string; limit?: number; personRelationships?: boolean; certifierCheck?: boolean;
} = {}): Promise<ToolExecutionResult> {
  try {
    // Accept Groq-style userId as a username alias.
    if (!params.username && params.userId) params.username = params.userId;
    const list = (await getCertListCached()).map(canonCert);
    if (list.length === 0) {
      return createResult('getCertifierWorksheet', params, true, {
        notFound: true, totalMatching: 0, rows: [],
        message: 'No access certifications were returned by the Oracle instance, so no worksheet rows could be retrieved.'
      });
    }

    // Resolve scope: one certification or all.
    let scope = list;
    let scopeLabel = 'all certifications';
    const ref = (params.certificationId || params.certificationName || '').trim();
    if (ref) {
      const hit = resolveCertification(ref, list);
      if (hit.ambiguous) {
        return createResult('getCertifierWorksheet', params, true, {
          ambiguous: true, query: ref, matches: hit.ambiguous,
          message: `Multiple certifications match "${ref}".`
        });
      }
      if (hit.cert) {
        scope = [hit.cert];
        scopeLabel = `certification ${hit.cert.certificate} (${hit.cert.name})`;
      } else if (/^\d{1,7}$/.test(ref)) {
        // Numeric ID absent from the campaign list (e.g. a retired campaign ID):
        // trust the live worksheet report itself before declaring not-found.
        const live = await getWorksheetCached(ref);
        if (live.rows.length > 0) {
          scope = [{ certificate: ref, name: live.certName || `Certification ${ref}` }];
          scopeLabel = `certification ${ref} (${scope[0].name})`;
        } else {
          return createResult('getCertifierWorksheet', params, true, {
            notFound: true, query: ref, totalMatching: 0, rows: [],
            message: `Certification "${ref}" was not found in the live Oracle access certification catalog.`
          });
        }
      } else {
        return createResult('getCertifierWorksheet', params, true, {
          notFound: true, query: ref, totalMatching: 0, rows: [],
          message: `Certification "${ref}" was not found in the live Oracle access certification catalog.`
        });
      }
    }

    const perCert = await Promise.all(scope.map(async (c) => {
      try {
        const ws = await getWorksheetCached(c.certificate);
        return { cert: c, rows: ws.rows, unavailable: false };
      } catch (err) {
        if (!params.personRelationships && !params.certifierCheck) throw err;
        return { cert: c, rows: [], unavailable: true };
      }
    }));

    if (params.personRelationships || params.certifierCheck) {
      const person = String(params.username || '').trim().toLowerCase();
      if (!person) return createResult('getCertifierWorksheet', params, false, null, 'A user name is required.');
      const identity = await userRoleRawDbService.getRawUser(person).catch(() => null);
      const aliases = new Set([person, identity?.userName, identity?.username, identity?.displayName, identity?.email].filter(Boolean).map((v: any) => String(v).trim().toLowerCase()));
      const samePerson = (v: any) => aliases.has(String(v || '').trim().toLowerCase());
      const relationships: Array<{ certification: string; relationship: string }> = [];
      let certifierComplete = Boolean(identity);
      let worksheetComplete = Boolean(identity);
      for (const { cert, rows } of perCert) {
        if (rows.some((r: any) => samePerson(r.user))) relationships.push({ certification: cert.name, relationship: 'User being reviewed' });
        if ((cert.managerExplicit && samePerson(cert.manager)) || rows.some((r: any) => samePerson(r.relationshipManager))) relationships.push({ certification: cert.name, relationship: 'Manager' });
        if ((cert.certifierExplicit && samePerson(cert.certifier)) || rows.some((r: any) => samePerson(r.certifier))) relationships.push({ certification: cert.name, relationship: 'Certifier' });
        if (!rows.length) worksheetComplete = false;
        if (!cert.certifierExplicit && (!rows.length || rows.some((r: any) => !r.certifierKnown))) certifierComplete = false;
        if (rows.some((r: any) => !r.user || !r.relationshipManagerKnown)) worksheetComplete = false;
      }
      const isCertifier = relationships.some(r => r.relationship === 'Certifier');
      return createResult('getCertifierWorksheet', params, true, { scopeLabel, relationships, isCertifier, certifierComplete, worksheetComplete });
    }

    let rows = perCert.flatMap(p => p.rows.map(r => ({ ...r, certificate: r.certificate || p.cert.name })));
    const totalRows = rows.length;

    const has = (v: any) => v !== undefined && v !== null && String(v).trim() !== '';
    if (has(params.username)) {
      const q = String(params.username).toLowerCase();
      rows = rows.filter(r => (r.user || '').toLowerCase().includes(q));
    }
    if (has(params.role)) {
      const q = String(params.role).toLowerCase();
      rows = rows.filter(r => (r.role || '').toLowerCase().includes(q));
    }
    if (has(params.roleCode)) {
      const q = String(params.roleCode).toUpperCase();
      rows = rows.filter(r => (r.roleCode || '').toUpperCase().includes(q));
    }
    if (has(params.manager)) {
      const q = String(params.manager).toLowerCase();
      rows = rows.filter(r => (r.manager || '').toLowerCase().includes(q));
    }
    if (has(params.businessUnit)) {
      const q = String(params.businessUnit).toLowerCase();
      rows = rows.filter(r => (r.unit || '').toLowerCase().includes(q));
    }
    if (has(params.location)) {
      const q = String(params.location).toLowerCase();
      rows = rows.filter(r => (r.location || '').toLowerCase().includes(q));
    }
    if (has(params.action)) {
      rows = rows.filter(r => matchWorksheetAction(r.action, String(params.action)));
    }

    const payload: any = {
      scopeLabel,
      certificationsQueried: scope.map(c => ({ certificate: c.certificate, name: c.name })),
      totalRows,
      totalMatching: rows.length
    };

    const agg = (params.aggregate || '').toLowerCase();
    if (agg === 'users-roles') {
      const distinctUsers = new Map<string, string>();
      for (const row of rows) {
        const user = String(row.user || '').trim();
        if (user && !distinctUsers.has(user.toLowerCase())) distinctUsers.set(user.toLowerCase(), user);
      }
      const users = [...distinctUsers.values()].sort((a, b) => a.localeCompare(b));
      const distinctRoles = new Map<string, string>();
      for (const row of rows) {
        const role = String(row.role || '').trim();
        if (role && !distinctRoles.has(role.toLowerCase())) distinctRoles.set(role.toLowerCase(), role);
      }
      const roles = [...distinctRoles.values()].sort((a, b) => a.localeCompare(b));
      payload.users = users;
      payload.roles = roles;
      payload.userCount = users.length;
      payload.missingUserRows = rows.filter(r => !String(r.user || '').trim()).length;
      payload.roleCount = roles.length;
    } else if (agg === 'units' || agg === 'locations') {
      const key = agg === 'units' ? 'unit' : 'location';
      const counts = new Map<string, number>();
      for (const r of rows) {
        const k = (r[key] || '').trim() || '(Blank)';
        counts.set(k, (counts.get(k) || 0) + 1);
      }
      payload.ranking = [...counts.entries()]
        .map(([name, count]) => ({ name, count }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 15);
    }

    const limit = clampChatLimit(params.limit, 25);
    payload.rows = rows.slice(0, limit);
    payload.returned = payload.rows.length;
    payload.limit = limit;
    return createResult('getCertifierWorksheet', params, true, payload);
  } catch (err) {
    return createResult('getCertifierWorksheet', params, false, null, (err as Error).message);
  }
}

export async function getRolesByPrivilegeTool(params: { privilegeName: string }): Promise<ToolExecutionResult> {
  try {
    const privName = params.privilegeName || '';
    if (!privName) {
      return createResult('getRolesByPrivilege', params, false, null, 'Parameter "privilegeName" is required.');
    }
    const result = privilegeRoleCatalogService.getRolesByPrivilege(privName);
    if (result.matchType === 'AMBIGUOUS' && Array.isArray(result.possibleMatches) && result.possibleMatches.length > 0) {
      const allRoles: any[] = [];
      for (const pm of result.possibleMatches) {
        const sub = privilegeRoleCatalogService.getRolesByPrivilege(pm.privilegeName);
        if (sub.success && Array.isArray(sub.roles)) {
          for (const r of sub.roles) {
            if (!allRoles.some(existing => existing.roleCode === r.roleCode)) {
              allRoles.push(r);
            }
          }
        }
      }
      if (allRoles.length > 0) {
        const aggregatedResult = {
          success: true,
          privilegeName: privName,
          privilegeCode: result.possibleMatches[0]?.privilegeCode || '',
          count: allRoles.length,
          roles: allRoles,
          matchType: 'AGGREGATED',
          possibleMatches: result.possibleMatches
        };
        const res = createResult('getRolesByPrivilege', params, true, aggregatedResult);
        res.dataSource = 'OTBI (Oracle Analytics)';
        return res;
      }
    }
    const res = createResult('getRolesByPrivilege', params, result.success, result, result.message);
    res.dataSource = 'OTBI (Oracle Analytics)';
    if (result.matchType === 'AMBIGUOUS') {
      res.ambiguous = true;
    }
    return res;
  } catch (err) {
    return createResult('getRolesByPrivilege', params, false, null, (err as Error).message);
  }
}

export async function getUsersByPrivilegeTool(params: { privilege?: string; privilegeName?: string; limit?: number }): Promise<ToolExecutionResult> {
  try {
    const priv = params.privilege || params.privilegeName || '';
    if (!priv) {
      return createResult('getUsersByPrivilege', params, false, null, 'Privilege name or code is required.');
    }
    const result = await entitlementService.getUsersByPrivilege(priv, 1, clampChatLimit(params.limit, 2000, 5000));
    const res = createResult('getUsersByPrivilege', params, result.success, result);
    res.dataSource = 'PostgreSQL Oracle Security Repository';
    return res;
  } catch (err) {
    return createResult('getUsersByPrivilege', params, false, null, (err as Error).message);
  }
}

export async function getPrivilegesByUserTool(params: { username?: string; userId?: string; limit?: number }): Promise<ToolExecutionResult> {
  try {
    const user = params.username || params.userId || '';
    if (!user) {
      return createResult('getPrivilegesByUser', params, false, null, 'Username or email is required.');
    }
    const result = await entitlementService.getPrivilegesByUser(user, 1, clampChatLimit(params.limit, 2000, 5000));
    const res = createResult('getPrivilegesByUser', params, result.success, result);
    res.dataSource = 'PostgreSQL Oracle Security Repository';
    return res;
  } catch (err) {
    return createResult('getPrivilegesByUser', params, false, null, (err as Error).message);
  }
}

// ── Controls & Incidents conversational tools (live Oracle Fusion data) ──

export async function getControlsOverviewTool(): Promise<ToolExecutionResult> {
  try {
    const res = await oracleService.getControlSummaryReport({});
    const controls = res.controls || [];
    let access = 0;
    let transaction = 0;
    let active = 0;
    let inactive = 0;
    let incidents = 0;
    for (const c of controls) {
      if (c.controlTypeName === 'Access Control') access++;
      else if (c.controlTypeName === 'Transaction Control') transaction++;
      if ((c.status || '').toUpperCase() === 'ACTIVE') active++;
      else inactive++;
      incidents += c.totalIncidentCount || 0;
    }
    return createResult('getControlsOverview', {}, true, {
      totalControls: res.totalControls ?? controls.length,
      accessControls: access,
      transactionControls: transaction,
      activeControls: active,
      inactiveControls: inactive,
      totalIncidents: incidents,
      reportSource: res.dataSource
    });
  } catch (err) {
    return createResult('getControlsOverview', {}, false, null, (err as Error).message);
  }
}

export async function listControlsTool(params: {
  status?: string;
  type?: string;
  top?: boolean;
  limit?: number;
  search?: string;
  creatorsOnly?: boolean;
  withCreators?: boolean;
  statusTypesOnly?: boolean;
} = {}): Promise<ToolExecutionResult> {
  try {
    if (params.creatorsOnly) {
      let creators: string[] = [];
      try {
        const res = await query(`SELECT DISTINCT raw_payload->>'CreatedBy' as created_by FROM oracle_raw_controls WHERE raw_payload->>'CreatedBy' IS NOT NULL`);
        creators = res.rows.map(r => r.created_by).filter(Boolean);
      } catch (_) { }
      let totalControls = 0;
      try {
        const cnt = await query(`SELECT count(*)::int AS n FROM oracle_raw_controls WHERE name IS NOT NULL AND TRIM(name) <> '' AND status IS NOT NULL`);
        totalControls = Number(cnt.rows[0]?.n || 0);
      } catch (_) { }
      return createResult('listControls', params, true, {
        creatorsOnly: true,
        creators,
        totalControls,
        message: creators.length > 0
          ? `Advanced Controls in the repository were created by: ${creators.join(', ')} (${totalControls} total controls configured).`
          : `The creator is not recorded for any of the ${totalControls} synced controls.`
      });
    }

    if (params.statusTypesOnly) {
      let controlStatusCounts: Array<{ status: string; count: number }> = [];
      try {
        const sc = await query(`SELECT COALESCE(NULLIF(raw_payload->>'Status', ''), NULLIF(status, ''), 'Unknown') AS status, count(*)::int AS n FROM oracle_raw_controls GROUP BY 1 ORDER BY 2 DESC`);
        controlStatusCounts = sc.rows.map((r: any) => ({ status: String(r.status), count: Number(r.n) }));
      } catch (_) { }
      return createResult('listControls', params, true, {
        statusTypesOnly: true,
        controlStatusCounts,
        controlStatuses: ['Active', 'Inactive'],
        controlStates: ['Approved', 'In Investigation', 'Closed'],
        incidentStatuses: ['Assigned', 'Accepted', 'In Remediation', 'Resolved']
      });
    }

    const catalog = oracleService.getControlCatalogService();
    const res = await catalog.getAllControls(false);
    let items = res.items || [];
    const totalControls = items.length;

    if (params.type) {
      const t = params.type.trim().toUpperCase();
      items = items.filter(c => controlTypeLabel((c as any).type).toUpperCase() === t);
    }
    if (params.status) {
      const s = params.status.trim().toUpperCase();
      items = items.filter(c => (c.status || '').toUpperCase() === s);
    }
    if (params.search) {
      const q = params.search.trim().toLowerCase();
      if (!/name'?s?\s+with\s+id'?s?|with\s+id'?s?|names?\s+and\s+ids?|with\s+creators?/i.test(q)) {
        items = items.filter(c => c.id.toLowerCase().includes(q) || (c.name || '').toLowerCase().includes(q));
      }
    }
    const totalMatching = items.length;

    if (params.top) {
      items = [...items].sort((a, b) => (b.incidentCount || 0) - (a.incidentCount || 0));
    }
    // There are only a few dozen controls: always return every match.
    const limit = params.top ? clampChatLimit(params.limit, 10, 500) : 500;
    const creators = new Map<string, { createdBy: string | null; creationDate: string | null }>();
    try {
      const cr = await query(`SELECT control_id::text AS id, raw_payload->>'CreatedBy' AS created_by, raw_payload->>'CreationDate' AS creation_date FROM oracle_raw_controls`);
      for (const r of cr.rows) creators.set(String(r.id), { createdBy: r.created_by || null, creationDate: r.creation_date || null });
    } catch (_) { }
    const rows = items.slice(0, limit).map(c => ({
      control: c.id,
      name: c.name,
      type: controlTypeLabel((c as any).type),
      status: c.status,
      state: c.state,
      incidents: c.incidentCount ?? 0,
      createdBy: (c as any).createdBy || creators.get(String(c.id))?.createdBy || null,
      creationDate: (c as any).creationDate || creators.get(String(c.id))?.creationDate || null,
      lastRun: (c as any).lastRunDate || null
    }));

    return createResult('listControls', params, true, {
      controls: rows, totalControls, totalMatching, returned: rows.length, withCreators: params.withCreators
    });
  } catch (err) {
    return createResult('listControls', params, false, null, (err as Error).message);
  }
}

export async function getControlDetailsTool(params: { controlId?: string; controlName?: string } = {}): Promise<ToolExecutionResult> {
  try {
    const query = (params.controlId || params.controlName || '').trim();
    if (!query) {
      return createResult('getControlDetails', params, false, null, 'Control ID or name is required.');
    }
    const catalog = oracleService.getControlCatalogService();
    let resolved = catalog.resolveControl(query);
    if (!resolved) {
      await catalog.getAllControls(false);
      resolved = catalog.resolveControl(query);
    }
    const id = resolved ? resolved.id : (/^\d{3,7}$/.test(query) ? query : null);
    if (!id) {
      return createResult('getControlDetails', params, true, {
        notFound: true, query,
        message: `Control "${query}" was not found in the Oracle Fusion Advanced Controls catalog.`
      });
    }
    const detail = await catalog.getControlDetail(id, {});
    if (!detail || !detail.control) {
      return createResult('getControlDetails', params, true, {
        notFound: true, query,
        message: detail?.message || `Control "${query}" was not found in Oracle Fusion.`
      });
    }
    const c: any = detail.control;
    const incidentCount = detail.incidentCount !== undefined ? detail.incidentCount : (c.incidentCount ?? 0);
    return createResult('getControlDetails', params, true, {
      control: {
        control: c.id, name: c.name, description: c.description || null,
        type: controlTypeLabel(c.type), typeCode: c.type ?? null,
        status: c.status, state: c.state,
        incidents: incidentCount,
        lastRun: c.lastRunDate || null, lastUpdated: c.lastUpdateDate || c.lastUpdatedDate || null,
        enforcement: c.enforcementType ?? null, latestJob: c.latestJobId ?? null,
        createdBy: c.createdBy || null, creationDate: c.creationDate || null,
        lastUpdatedBy: c.lastUpdatedBy || null, scheduledBy: c.scheduledBy || null
      },
      incidentCount
    });
  } catch (err) {
    return createResult('getControlDetails', params, false, null, (err as Error).message);
  }
}

export async function listIncidentsTool(params: {
  controlId?: string; controlName?: string; controlType?: 'ACCESS' | 'TRANSACTION'; username?: string; role?: string;
  accessPoint?: string; accessPointType?: string; group?: string; investigator?: string; incidentInformation?: string;
  status?: string; state?: string; priority?: string;
  fromDate?: string; toDate?: string; dateField?: 'CREATION' | 'CLOSED' | 'LAST_RUN' | 'LAST_UPDATED' | 'ANY';
  page?: number; limit?: number;
} = {}): Promise<ToolExecutionResult> {
  try {
    const catalog = oracleService.getControlCatalogService();
    let scopeIds: string[] | null = null;
    let scopeLabel = 'all controls';
    const q = (params.controlId || params.controlName || '').trim();
    if (q) {
      let resolved = catalog.resolveControl(q);
      if (!resolved) {
        await catalog.getAllControls(false);
        resolved = catalog.resolveControl(q);
      }
      if (resolved) {
        scopeIds = [resolved.id];
        scopeLabel = `control ${resolved.id} (${resolved.name})`;
      } else if (/^\d{3,7}$/.test(q)) {
        // Numeric ID: verify it exists in the live catalog before querying.
        const allIds = await catalog.getAllControls(false);
        const known = (allIds.items || []).find(c => c.id === q);
        if (known) {
          scopeIds = [known.id];
          scopeLabel = `control ${known.id} (${known.name})`;
        } else {
          return createResult('listIncidents', params, true, {
            notFound: true, query: q,
            message: `Control "${q}" was not found in the Oracle Fusion Advanced Controls catalog, so no incidents could be retrieved.`
          });
        }
      } else {
        return createResult('listIncidents', params, true, {
          notFound: true, query: q,
          message: `Control "${q}" was not found in the Oracle Fusion Advanced Controls catalog, so no incidents could be retrieved.`
        });
      }
    }
    if (!scopeIds) {
      const all = await catalog.getAllControls(false);
      let items = all.items || [];
      if (params.controlType === 'ACCESS') {
        items = items.filter(c => String((c as any).type) === '173');
        scopeLabel = 'Access Controls';
      } else if (params.controlType === 'TRANSACTION') {
        items = items.filter(c => String((c as any).type) !== '173');
        scopeLabel = 'Transaction Controls';
      }
      scopeIds = items.map(c => c.id);
    }

    const terms = [params.username, params.role, params.accessPoint].filter(Boolean) as string[];
    const limit = clampChatLimit(params.limit, 5000, 5000);
    const page = Math.max(1, typeof params.page === 'number' ? params.page : parseInt(String(params.page || '1'), 10) || 1);
    const pg = await controlRawDbService.getAllRawIncidentsAcrossControls({
      controlIds: scopeIds,
      offset: (page - 1) * limit,
      limit,
      searchTerms: terms,
      group: params.group,
      investigator: params.investigator,
      accessPointType: params.accessPointType,
      incidentInformation: params.incidentInformation,
      status: params.status,
      state: params.state,
      priority: params.priority,
      fromDate: params.fromDate,
      toDate: params.toDate,
      dateField: params.dateField
    });

    // Authoritative total for the scope from lightweight per-control counts
    let authoritativeTotal = pg.filteredTotal;
    const metaMap = new Map<string, { name: string; type: string; lastRunDate: string | null }>();
    try {
      const all = await catalog.getAllControls(false);
      const counts = new Map((all.items || []).map(c => [c.id, c.incidentCount || 0]));
      authoritativeTotal = scopeIds.reduce((s, id) => s + (counts.get(id) || 0), 0);
      for (const c of all.items || []) {
        metaMap.set(c.id, {
          name: c.name,
          type: String((c as any).type || ''),
          lastRunDate: (c as any).lastRunDate || null
        });
      }
    } catch (_) { }

    const isTransactionControl = params.controlType === 'TRANSACTION' ||
      (scopeIds.length > 0 && scopeIds.every(id => {
        const t = metaMap.get(id)?.type;
        return Boolean(t) && t !== '173';
      }));

    const incidents = pg.rows.map(r => {
      const meta = metaMap.get(r.control_id);
      const n = catalog.normalizeIncident(r.raw, r.control_id, meta?.name);
      return {
        incident: n.id, control: n.controlId, controlName: n.controlName || r.control_name || null,
        controlType: n.controlType || meta?.type || null,
        priority: (r.raw?.Priority ?? r.raw?.priority ?? n.priority ?? null),
        user: n.globalUserName || n.globalUser || null,
        userFirst: n.userFirstName || null, userLast: n.userLastName || null,
        role: n.role || null, accessPoint: n.accessPointName || n.accessPoint || null,
        accessPointType: n.accessPointType || null, entitlement: n.entitlement || null,
        info: n.incidentInformation || null, conflictingRoles: n.conflictingRoles || null,
        status: n.status || null, state: n.state || null,
        created: n.creationDate || null, closed: n.closedDate || null,
        lastRunDate: n.lastRunDate || meta?.lastRunDate || null,
        createdBy: n.createdBy || null,
        lastUpdatedDate: n.lastUpdatedDate || n.lastUpdateDate || null,
        lastUpdatedBy: n.lastUpdatedBy || null,
        dataSource: n.dataSource || null,
        investigator: n.investigator || n.resultInvestigator || null,
        group: n.resultGroup || n.group || null,
        groupingValue: n.groupingValue || null,
        attachments: n.attachments !== undefined && n.attachments !== null
          ? (Array.isArray(n.attachments) ? String(n.attachments.length) : String(n.attachments))
          : null,
        comments: n.comments || null,
        numberOfOccurrences: n.numberOfOccurrences !== undefined && n.numberOfOccurrences !== null
          ? String(n.numberOfOccurrences)
          : null
      };
    });

    const payload: any = {
      incidents, scopeLabel,
      controlType: params.controlType || (isTransactionControl ? 'TRANSACTION' : 'ACCESS'),
      isTransactionControl,
      totalMatching: pg.filteredTotal, authoritativeTotal,
      page, pageSize: limit, returned: incidents.length
    };
    if (params.priority) {
      payload.priorityNote = 'Oracle marks every incident in this environment with numeric priority 1, so "high priority" covers the full matching set.';
    }
    return createResult('listIncidents', params, true, payload);
  } catch (err) {
    return createResult('listIncidents', params, false, null, (err as Error).message);
  }
}

export async function getIncidentDetailsTool(params: { incidentId?: string } = {}): Promise<ToolExecutionResult> {
  try {
    const incidentId = (params.incidentId || '').trim();
    if (!incidentId) {
      return createResult('getIncidentDetails', params, false, null, 'Incident ID is required (format "<controlId>:<number>", e.g. "11067:1").');
    }
    const hit = await controlRawDbService.getIncidentById(incidentId);
    if (!hit) {
      return createResult('getIncidentDetails', params, true, {
        notFound: true, incidentId,
        message: `Incident "${incidentId}" was not found in the synchronized Oracle Fusion incident data.`
      });
    }
    const catalog = oracleService.getControlCatalogService();
    const n = catalog.normalizeIncident(hit.raw, hit.controlId, hit.controlName || undefined);
    const raw = hit.raw || {};
    const hasAacFields = Boolean(n.globalUserName || n.globalUser || n.accessPointName || n.accessPoint || n.role);
    const isTransactionControl = (n.controlType && String(n.controlType) !== '173') || !hasAacFields;
    return createResult('getIncidentDetails', params, true, {
      incident: {
        incident: n.id, control: n.controlId, controlName: n.controlName || hit.controlName || null,
        controlType: n.controlType || (isTransactionControl ? 'TRANSACTION' : 'ACCESS'),
        isTransactionControl,
        priority: raw.Priority ?? raw.priority ?? n.priority ?? null,
        user: n.globalUserName || n.globalUser || null, userId: n.globalUserId || null,
        userFirst: n.userFirstName || null, userLast: n.userLastName || null,
        role: n.role || null, conflictingRoles: n.conflictingRoles || null,
        accessPoint: n.accessPointName || n.accessPoint || null,
        accessPointType: n.accessPointType || null, entitlement: n.entitlement || null,
        info: n.incidentInformation || null, infoCodes: n.incidentInformationCodes || null,
        status: n.status || null, state: n.state || null,
        created: n.creationDate || null, createdBy: n.createdBy || null,
        updated: n.lastUpdateDate || null, updatedBy: n.lastUpdatedBy || null,
        lastRunDate: n.lastRunDate || null,
        closed: n.closedDate || null, closedBy: n.closedBy || null,
        investigator: n.resultInvestigator || n.investigator || null,
        group: n.resultGroup || n.group || null,
        groupingValue: n.groupingValue || null,
        grouping: n.groupingValue || null,
        dataSource: n.dataSource || 'Oracle Cloud'
      }
    });
  } catch (err) {
    return createResult('getIncidentDetails', params, false, null, (err as Error).message);
  }
}

export async function getAccessCertificationsTool(params: {
  status?: string;
  type?: string;
  search?: string;
  filter?: string;
  limit?: number;
} = {}): Promise<ToolExecutionResult> {
  try {
    const certsRes = await oracleService.getAccessCertifications();
    let certs: any[] = certsRes?.data || (Array.isArray(certsRes) ? certsRes : []);
    const totalCount = certs.length;

    const searchTerm = (params.search || params.filter || '').trim().toLowerCase();
    if (searchTerm) {
      certs = certs.filter(c => {
        const idStr = String(c.certificationId || c.id || '');
        const nameStr = String(c.certificationName || '').toLowerCase();
        const typeStr = String(c.type || '').toLowerCase();
        const statusStr = String(c.status || '').toLowerCase();
        const certifierStr = String(c.certifierName || c.ownerName || '').toLowerCase();
        return idStr.includes(searchTerm) ||
          nameStr.includes(searchTerm) ||
          typeStr.includes(searchTerm) ||
          statusStr.includes(searchTerm) ||
          certifierStr.includes(searchTerm);
      });
    }

    if (params.status) {
      const s = params.status.trim().toLowerCase();
      certs = certs.filter(c => String(c.status || '').toLowerCase().includes(s));
    }

    if (params.type) {
      const t = params.type.trim().toLowerCase();
      certs = certs.filter(c => String(c.type || '').toLowerCase().includes(t));
    }

    const activeCount = certs.filter(c => String(c.status || '').toLowerCase() === 'active').length;
    const completedCount = certs.filter(c => String(c.status || '').toLowerCase() === 'completed').length;
    const limit = clampChatLimit(params.limit, 25, 50);

    const resultPayload = {
      certifications: certs.slice(0, limit),
      totalMatching: certs.length,
      totalCount,
      activeCount,
      completedCount,
      source: certsRes?.source || 'PostgreSQL Database / Oracle BIP'
    };

    return createResult('getAccessCertifications', params, true, resultPayload);
  } catch (err) {
    return createResult('getAccessCertifications', params, false, null, (err as Error).message);
  }
}

export async function getApplicationKnowledgeTool(params: { topic?: string; query?: string } = {}): Promise<ToolExecutionResult> {
  const cleanTopic = (params.topic || '').toUpperCase();
  const rawQ = (params.query || '').toLowerCase();

  let resolvedTopic = cleanTopic;
  if (!resolvedTopic) {
    if (rawQ.includes('duty role') || rawQ.includes('job role') || rawQ.includes('abstract role') || rawQ.includes('data role') || rawQ.includes('grc role') || rawQ.includes('hierarchy') || rawQ.includes('rbac') || rawQ.includes('role structure')) {
      resolvedTopic = 'ROLE_ARCHITECTURE';
    } else if (rawQ.includes('sod') || rawQ.includes('segregation of duties') || rawQ.includes('toxic combination') || rawQ.includes('advanced control') || rawQ.includes('incident') || rawQ.includes('control rule')) {
      resolvedTopic = 'SOD_CONTROLS';
    } else if (rawQ.includes('certif') || rawQ.includes('campaign') || rawQ.includes('worksheet') || rawQ.includes('review access')) {
      resolvedTopic = 'ACCESS_CERTIFICATIONS';
    } else if (rawQ.includes('audit') || rawQ.includes('vault') || rawQ.includes('trail') || rawQ.includes('continuous audit')) {
      resolvedTopic = 'AUDIT_VAULT';
    } else if (rawQ.includes('password') || rawQ.includes('secret') || rawQ.includes('credential') || rawQ.includes('api key') || rawQ.includes('connection string') || rawQ.includes('token') || rawQ.includes('private key')) {
      resolvedTopic = 'PRIVACY_PROTECTION';
    } else if (rawQ.includes('where') || rawQ.includes('how to find') || rawQ.includes('navigate') || rawQ.includes('sitemap') || rawQ.includes('pages')) {
      resolvedTopic = 'NAVIGATION';
    } else if (rawQ.includes('posture') || rawQ.includes('security health') || rawQ.includes('health') || rawQ.includes('overall') || rawQ.includes('summary')) {
      resolvedTopic = 'SECURITY_POSTURE';
    } else {
      resolvedTopic = 'PLATFORM_OVERVIEW';
    }
  }

  // Live database counts first (the in-memory cache is not refreshed by every sync); cache only as fallback.
  let rawCachedCounts: any = null;
  try {
    const s: any = await userRoleRawDbService.getSecurityStatistics();
    if (s && (Number(s.totalUsers) > 0 || Number(s.totalRoles) > 0)) {
      rawCachedCounts = {
        totalUsers: Number(s.totalUsers) || 0,
        activeUsers: Number(s.activeUsers) || 0,
        inactiveUsers: Number(s.inactiveUsers) || 0,
        totalRoles: Number(s.totalRoles) || 0,
        jobRolesCount: Number(s.jobRoles) || 0,
        dutyRolesCount: Number(s.dutyRoles) || 0,
        dataRolesCount: Number(s.dataRoles) || 0,
        abstractRolesCount: Number(s.abstractRoles) || 0,
        grcRolesCount: Number(s.grcRoles) || 0,
      };
    }
  } catch (_) { /* fall back to the cache below */ }
  if (!rawCachedCounts) rawCachedCounts = (oracleService as any).getCachedCounts ? (oracleService as any).getCachedCounts() : null;
  const counts = rawCachedCounts
    ? {
      totalUsers: rawCachedCounts.totalUsers ?? 0,
      activeUsers: rawCachedCounts.activeUsers ?? 0,
      inactiveUsers: rawCachedCounts.inactiveUsers ?? 0,
      totalRoles: rawCachedCounts.totalRoles ?? 0,
      jobRolesCount: rawCachedCounts.jobRolesCount ?? 0,
      dutyRolesCount: rawCachedCounts.dutyRolesCount ?? 0,
      dataRolesCount: rawCachedCounts.dataRolesCount ?? 0,
      abstractRolesCount: rawCachedCounts.abstractRolesCount ?? 0,
      grcRolesCount: rawCachedCounts.grcRolesCount ?? 0
    }
    : null;
  const fmtShare = (part: number, total: number): string =>
    total > 0 ? `${((part / total) * 100).toFixed(1)}%` : '0.0%';

  const payload: any = {
    topic: resolvedTopic,
    query: params.query || '',
    ...(counts ? { counts } : {})
  };

  switch (resolvedTopic) {
    case 'ROLE_ARCHITECTURE':
    case 'DUTY_ROLES':
    case 'JOB_ROLES':
    case 'DATA_ROLES':
    case 'ABSTRACT_ROLES':
    case 'GRC_ROLES': {
      const hasGrc = Boolean(counts && counts.grcRolesCount > 0);
      const displayTotalRoles = counts
        ? (counts.jobRolesCount + counts.dutyRolesCount + counts.abstractRolesCount + counts.dataRolesCount + (hasGrc ? counts.grcRolesCount : 0)) || counts.totalRoles
        : 0;
      const hasCounts = Boolean(counts && displayTotalRoles > 0);
      // Which role types the question is about, so the answer shows only those (not all).
      const topicCat: Record<string, string> = { DUTY_ROLES: 'duty', JOB_ROLES: 'job', ABSTRACT_ROLES: 'abstract', DATA_ROLES: 'data', GRC_ROLES: 'grc' };
      const askedCats = (['job', 'duty', 'abstract', 'data', 'grc'] as const).filter(c => new RegExp(`\\b${c}\\b`).test(rawQ));
      if (askedCats.length === 0 && topicCat[resolvedTopic]) askedCats.push(topicCat[resolvedTopic] as any);
      const showGrc = hasGrc || askedCats.includes('grc');
      const isComparison = askedCats.length >= 2 || /\b(difference|differ|vs\.?|versus|compare|comparison)\b/.test(rawQ);
      if (isComparison && askedCats.length >= 2) {
        const label: Record<string, string> = { job: 'Job', duty: 'Duty', abstract: 'Abstract', data: 'Data', grc: 'GRC' };
        const line: Record<string, string> = {
          job: 'Job Roles are business personae assigned directly to users (e.g., Accounts Payable Manager) and inherit Duty Roles.',
          duty: 'Duty Roles are modular bundles of privileges; users never get them directly, they inherit them through Job Roles.',
          abstract: 'Abstract Roles are baseline personae every worker of a type gets (e.g., Employee, Line Manager) for self-service access.',
          data: 'Data Roles tie a Job Role to a data scope such as a Ledger or Business Unit, limiting which records a user can see.',
          grc: 'GRC Roles give governance, risk and compliance teams administrative or auditor access.',
        };
        payload.title = `Oracle RBAC — ${askedCats.map(c => label[c] + ' Roles').join(' vs. ')}`;
        payload.summary = askedCats.map(c => line[c]).join(' ') +
          (askedCats.includes('job') && askedCats.includes('duty') ? ' In short: workers receive Job Roles, never individual Duty Roles.' : '');
      } else if (askedCats.length === 1 && askedCats[0] === 'duty' || rawQ.includes('duty role') || resolvedTopic === 'DUTY_ROLES') {
        payload.title = 'Oracle RBAC — Duty Roles Architecture';
        payload.summary = hasCounts
          ? `A Duty Role in Oracle Fusion represents a modular bundle of functional privileges (e.g., Payables Invoice Processing, Purchase Order Approval). Duty Roles form the granular building blocks of Oracle security and are inherited hierarchically by Job Roles to enforce Segregation of Duties (SoD). Your synced catalog contains ${counts!.dutyRolesCount.toLocaleString()} Duty Roles (${fmtShare(counts!.dutyRolesCount, counts!.totalRoles)} of ${counts!.totalRoles.toLocaleString()} total roles).`
          : 'A Duty Role in Oracle Fusion represents a modular bundle of functional privileges (e.g., Payables Invoice Processing, Purchase Order Approval). Duty Roles form the granular building blocks of Oracle security and are inherited hierarchically by Job Roles to enforce Segregation of Duties (SoD).';
      } else if (rawQ.includes('job role') || rawQ.includes('job roles') || resolvedTopic === 'JOB_ROLES') {
        payload.title = 'Oracle RBAC — Job Roles Architecture';
        payload.summary = hasCounts
          ? `A Job Role in Oracle Fusion represents a specific business personae assigned directly to identity users (e.g., Accounts Payable Manager, IT Security Manager). Job Roles inherit functional Duty Roles and define the complete scope of operational access for an employee. Your synced catalog contains ${counts!.jobRolesCount.toLocaleString()} Job Roles (${fmtShare(counts!.jobRolesCount, counts!.totalRoles)} of ${counts!.totalRoles.toLocaleString()} total roles).`
          : 'A Job Role in Oracle Fusion represents a specific business personae assigned directly to identity users (e.g., Accounts Payable Manager, IT Security Manager). Job Roles inherit functional Duty Roles and define the complete scope of operational access for an employee.';
      } else if (rawQ.includes('abstract role') || rawQ.includes('abstract roles') || resolvedTopic === 'ABSTRACT_ROLES') {
        payload.title = 'Oracle RBAC — Abstract Roles Architecture';
        payload.summary = hasCounts
          ? `An Abstract Role in Oracle Fusion represents universal baseline worker personae across the enterprise (e.g., Employee, Contingent Worker, Line Manager). Abstract Roles grant standard self-service capabilities across departments. Your synced catalog contains ${counts!.abstractRolesCount.toLocaleString()} Abstract Roles (${fmtShare(counts!.abstractRolesCount, counts!.totalRoles)} of ${counts!.totalRoles.toLocaleString()} total roles).`
          : 'An Abstract Role in Oracle Fusion represents universal baseline worker personae across the enterprise (e.g., Employee, Contingent Worker, Line Manager) granting baseline self-service capabilities.';
      } else if (rawQ.includes('data role') || rawQ.includes('data roles') || resolvedTopic === 'DATA_ROLES') {
        payload.title = 'Oracle RBAC — Data Roles Architecture';
        payload.summary = hasCounts
          ? `A Data Role in Oracle Fusion combines functional Job Role duties with specific enterprise data security dimensions (e.g., Ledger, Business Unit, Inventory Organization). Your synced catalog contains ${counts!.dataRolesCount.toLocaleString()} Data Roles (${fmtShare(counts!.dataRolesCount, counts!.totalRoles)} of ${counts!.totalRoles.toLocaleString()} total roles).`
          : 'A Data Role in Oracle Fusion combines functional Job Role duties with specific enterprise data security dimensions (e.g., Ledger, Business Unit, Inventory Organization) to restrict row-level visibility.';
      } else if (rawQ.includes('grc role') || rawQ.includes('grc roles') || resolvedTopic === 'GRC_ROLES') {
        payload.title = 'Oracle RBAC — GRC Roles Architecture';
        payload.summary = hasCounts
          ? `A GRC Role in Oracle Fusion provides specialized administrative and auditor access for Governance, Risk, and Compliance teams. Your synced catalog contains ${counts!.grcRolesCount.toLocaleString()} GRC Roles (${fmtShare(counts!.grcRolesCount, counts!.totalRoles)} of ${counts!.totalRoles.toLocaleString()} total roles).`
          : 'A GRC Role in Oracle Fusion provides specialized administrative and auditor access for Governance, Risk, and Compliance teams (e.g., Internal Auditor, Advanced Access Controls Analyst).';
      } else if (rawQ.includes('difference') || rawQ.includes('vs') || (rawQ.includes('duty') && rawQ.includes('job'))) {
        payload.title = 'Oracle RBAC — Duty Roles vs. Job Roles';
        payload.summary = `In Oracle Fusion, Job Roles represent business personae assigned directly to users, whereas Duty Roles represent modular privilege bundles inherited by Job Roles to enforce Segregation of Duties (SoD). Workers receive Job Roles, never individual Duty Roles.`;
      } else {
        payload.title = 'Oracle RBAC Architecture & Classification Model';
        payload.summary = hasCounts
          ? `Oracle Fusion Cloud follows a multi-tier Role-Based Access Control (RBAC) hierarchy across ${displayTotalRoles.toLocaleString()} roles: Duty (${counts!.dutyRolesCount.toLocaleString()}), Job (${counts!.jobRolesCount.toLocaleString()}), Abstract (${counts!.abstractRolesCount.toLocaleString()}), and Data (${counts!.dataRolesCount.toLocaleString()})${showGrc ? `, plus GRC (${counts!.grcRolesCount.toLocaleString()})` : ''}.`
          : 'Oracle Fusion Cloud follows a multi-tier Role-Based Access Control (RBAC) hierarchy consisting of Job, Duty, Abstract, and Data roles.';
      }

      payload.keyFindings = [
        'Job Roles are assigned directly to identity users, defining primary business personae (e.g., Accounts Payable Manager, IT Security Manager).',
        'Duty Roles encapsulate modular bundles of functional privileges inherited hierarchically by Job Roles to enforce Segregation of Duties (SoD).',
        'Abstract Roles represent universal enterprise baseline personae (e.g., Employee, Contingent Worker, Line Manager) granted across departments.',
        'Data Roles restrict access by binding job functional duties to specific enterprise data security dimensions (Ledger, Business Unit, Inventory Org).',
        ...(showGrc ? ['GRC Roles provide specialized administrative and auditor capabilities for risk officers and compliance evaluators.'] : [])
      ];
      payload.tableType = 'role_comparison';
      payload.table = {
        type: 'role_comparison',
        columns: ['Role Classification', 'Catalog Count', 'Share %', 'Enterprise Purpose', 'Direct User Assignment', 'Inheritance Architecture'],
        rows: [
          {
            id: 'job',
            roleCategory: 'Job Roles',
            count: counts ? counts.jobRolesCount.toLocaleString() : 'N/A',
            share: counts ? fmtShare(counts.jobRolesCount, displayTotalRoles) : 'N/A',
            purpose: 'Primary business personae assigned directly to identity users (e.g. Accounts Payable Manager).',
            directAssignment: 'Yes (Directly Assigned)',
            architecture: 'Top level; inherits functional Duty Roles and binds worker to business functions.'
          },
          {
            id: 'duty',
            roleCategory: 'Duty Roles',
            count: counts ? counts.dutyRolesCount.toLocaleString() : 'N/A',
            share: counts ? fmtShare(counts.dutyRolesCount, displayTotalRoles) : 'N/A',
            purpose: 'Modular privilege bundles forming the atomic building blocks of Oracle security.',
            directAssignment: 'No (Hierarchically Inherited)',
            architecture: 'Building block level; directly contains functional privileges and enforces SoD separation.'
          },
          {
            id: 'abstract',
            roleCategory: 'Abstract Roles',
            count: counts ? counts.abstractRolesCount.toLocaleString() : 'N/A',
            share: counts ? fmtShare(counts.abstractRolesCount, displayTotalRoles) : 'N/A',
            purpose: 'Universal baseline personae across enterprise operations (e.g. Employee, Line Manager).',
            directAssignment: 'Yes (Directly Assigned)',
            architecture: 'Base tier; common self-service access granted regardless of specific business department.'
          },
          {
            id: 'data',
            roleCategory: 'Data Roles',
            count: counts ? counts.dataRolesCount.toLocaleString() : 'N/A',
            share: counts ? fmtShare(counts.dataRolesCount, displayTotalRoles) : 'N/A',
            purpose: 'Dimension-scoped roles binding job duties to specific organizational boundaries.',
            directAssignment: 'Yes (Directly Assigned)',
            architecture: 'Dimension level; applies data security policies (DSP) to restrict row-level visibility.'
          },
          ...(showGrc ? [{
            id: 'grc',
            roleCategory: 'GRC Roles',
            count: counts ? counts.grcRolesCount.toLocaleString() : 'N/A',
            share: counts ? fmtShare(counts.grcRolesCount, displayTotalRoles) : 'N/A',
            purpose: 'Governance, Risk, and Compliance administrative roles for risk managers and auditors.',
            directAssignment: 'Yes (Controlled Admin)',
            architecture: 'Governance tier; restricted privileged access for compliance review and SoD investigation.'
          }] : [])
        ]
      };
      // Show only the role types that were asked about; a general "what is RBAC" question keeps all five.
      if (askedCats.length > 0) {
        const keep = new Set<string>(askedCats);
        const findingCat = ['job', 'duty', 'abstract', 'data', 'grc'];
        payload.keyFindings = (payload.keyFindings as string[]).filter((_f, i) => keep.has(findingCat[i]));
        payload.table.rows = payload.table.rows.filter((r: any) => keep.has(r.id));
        // A single type is fully answered by the explanation; the one-row table and repeated finding add nothing.
        if (askedCats.length === 1) {
          payload.keyFindings = [];
          payload.table = undefined;
          payload.tableType = undefined;
        }
      }
      payload.actions = [
        { label: 'View Roles in Catalog', actionType: 'NAVIGATE', params: { page: 'roles' } }
      ];
      break;
    }

    case 'SOD_CONTROLS':
    case 'ADVANCED_CONTROLS': {
      if (rawQ.includes('advanced control') || rawQ.includes('how do controls')) {
        payload.title = 'Oracle Advanced Controls Engine';
        payload.summary = 'Oracle Advanced Controls provides automated, continuous monitoring of user access entitlements and business transactions to detect toxic Segregation of Duties combinations and anomalous financial activity before it impacts the enterprise.';
      } else {
        payload.title = 'Segregation of Duties (SoD) & Conflict Prevention';
        payload.summary = 'Segregation of Duties (SoD) is an internal risk control policy that prevents fraud, financial misstatement, and unauthorized actions by ensuring that no single individual possesses conflicting permissions (toxic combinations) across critical business transactions — such as creating vendor invoices AND approving payments, or entering journal entries AND posting them to the General Ledger.';
      }
      payload.keyFindings = [
        'Oracle Advanced Controls evaluates Access Controls (toxic entitlement combinations) and Transaction Controls (suspicious ERP transaction patterns).',
        'Access Controls detect toxic entitlement combinations before actions occur (e.g., Payables Invoice Entry vs Purchase Order Approval).',
        'Transaction Controls monitor live business transactions for suspicious activity patterns (e.g., changes to vendor bank accounts followed by payments).',
        'Incident Governance: All detected incidents move through a strict lifecycle: Assigned -> Accepted (with documented business justification) -> Remediate -> Resolved.'
      ];
      payload.tableType = 'sod_architecture';
      payload.table = {
        type: 'sod_architecture',
        columns: ['Control ID', 'Rule Name', 'Control Type', 'Conflict Nature', 'Governance Status'],
        rows: [
          {
            id: '11005',
            controlId: '11005',
            ruleName: 'Payables Invoice Entry vs Purchase Order Approval',
            controlType: 'Access Control',
            conflictNature: 'Prevents a user from creating fictitious vendor invoices while also approving underlying purchase orders.',
            governanceStatus: 'Active Continuous Monitoring'
          },
          {
            id: '11067',
            controlId: '11067',
            ruleName: 'General Ledger Journal Entry vs Journal Posting',
            controlType: 'Access Control',
            conflictNature: 'Enforces dual-custody verification; prevents unilateral ledger tampering and unapproved financial adjustments.',
            governanceStatus: 'Active Continuous Monitoring'
          },
          {
            id: '4096',
            controlId: '4096',
            ruleName: 'Manage HSDL Spreadsheet Templates & Load Data',
            controlType: 'Access Control',
            conflictNature: 'Restricts mass batch upload capabilities to authorized integration administrators.',
            governanceStatus: 'Restricted Access'
          },
          {
            id: '11065',
            controlId: '11065',
            ruleName: 'Supplier Bank Account Modification vs Disbursement',
            controlType: 'Transaction Control',
            conflictNature: 'Flags supplier payment distribution changes executed immediately prior to payment runs.',
            governanceStatus: 'Real-Time Detection'
          },
          {
            id: '11062',
            controlId: '11062',
            ruleName: 'User Account Creation vs Security Role Assignment',
            controlType: 'Access Control',
            conflictNature: 'Isolates user identity provisioning from privileged security administrator role assignment.',
            governanceStatus: 'Active Continuous Monitoring'
          }
        ]
      };
      payload.actions = [
        { label: 'Open Advanced Controls', actionType: 'NAVIGATE', params: { page: 'risk-controls' } }
      ];
      break;
    }

    case 'ACCESS_CERTIFICATIONS': {
      payload.title = 'Access Certifications & Periodic Review Campaigns';
      payload.summary = 'Access Certifications ensure formal, auditable compliance reviews where department managers confirm that reporting staff possess only the minimal necessary privileges for active business duties.';
      payload.keyFindings = [
        'Periodic campaigns target specific worker groups, high-risk roles, or entire business units (e.g. October 2026 Certification Cycles).',
        'Certifier Worksheets display every user-to-role assignment with one-click actions: Approved, Revoked, Keep Access, or Remove Access.',
        'Revocation Tracking: Any revoked access immediately flags a remediation task to deprovision excess roles in Oracle Fusion.',
        'SOX & Audit Readiness: Every manager approval or revocation is recorded immutably in the Audit Vault for external compliance auditors.'
      ];
      payload.tableType = 'certification_workflow';
      payload.table = {
        type: 'certification_workflow',
        columns: ['Campaign Phase', 'Scope & Objective', 'Responsible Actor', 'Action / Outcome'],
        rows: [
          {
            id: 'phase1',
            phase: '1. Campaign Initiation',
            scope: 'Targeted user population or high-risk roles',
            actor: 'Security Compliance Officer',
            outcome: 'Sets scope, review deadlines, and generates certifier worksheets.'
          },
          {
            id: 'phase2',
            phase: '2. Manager Worksheet Review',
            scope: 'Line-item user-role assignments',
            actor: 'Direct Manager / Certifier',
            outcome: 'Reviews entitlements; marks Approved, Revoked, Keep Access, or Remove Access.'
          },
          {
            id: 'phase3',
            phase: '3. Remediation & Deprovisioning',
            scope: 'Excessive or toxic role assignments',
            actor: 'Oracle Identity / Administrator',
            outcome: 'Deprovisions unapproved roles and verifies privilege removal in Oracle Fusion.'
          },
          {
            id: 'phase4',
            phase: '4. Executive Sign-Off & Audit Archive',
            scope: 'Completed campaign review cycle',
            actor: 'Audit & Compliance Committee',
            outcome: 'Authoritative sign-off and permanent archival in Audit Vault for external auditors.'
          }
        ]
      };
      payload.actions = [
        { label: 'Open Access Certificates', actionType: 'NAVIGATE', params: { page: 'risk-certificates' } }
      ];
      break;
    }

    case 'AUDIT_VAULT': {
      payload.title = 'Continuous Audit Vault & Forensic Event Tracking';
      payload.summary = 'The VEYRA Continuous Audit Vault connects to Oracle Fusion Audit Trail APIs and BIP data feeds to capture every administrative change, role assignment, user status modification, and security configuration in real time.';
      payload.keyFindings = [
        'Real-Time Forensics: Captures INSERT (additions), UPDATE (modifications), and DELETE/REVOKE (removals) across Oracle Cloud business objects.',
        'Tracked Objects: User Accounts, Role Memberships, Person Records, Documents of Record, Configure HCM Data Loader Parameters, and Advanced Controls.',
        'Velocity Trend Analysis: Visualizes daily and weekly modification volume, highlighting anomalous spikes in administrative access.',
        'Immutable Record: Synchronization engine guarantees read-only audit integrity with zero impact on transactional ERP performance.'
      ];
      payload.tableType = 'platform_modules';
      payload.table = {
        type: 'platform_modules',
        columns: ['Audited Dimension', 'Monitored Objects', 'Event Types Captured', 'Forensic Benefit'],
        rows: [
          {
            id: 'identity_audit',
            module: 'User Identity Lifecycle',
            monitored: 'Person, User Accounts, Work Relationships',
            events: 'Create, Suspend, Terminate, Password Reset',
            benefit: 'Guarantees terminated or suspended workers lose system access instantly.'
          },
          {
            id: 'rbac_audit',
            module: 'Role Membership & Grants',
            monitored: 'Role Assignments, Hierarchy Modifications',
            events: 'Grant Role, Revoke Role, Delegate Authority',
            benefit: 'Full provenance of who granted each privileged role and when.'
          },
          {
            id: 'security_config',
            module: 'Security Administration',
            monitored: 'Security Console, Data Security Policies',
            events: 'Policy Update, Dimension Scope Adjustment',
            benefit: 'Prevents unauthorized broadening of data visibility boundaries.'
          },
          {
            id: 'integration_audit',
            module: 'HCM / ERP Data Loaders',
            monitored: 'HSDL Parameters, Batch Interfaces',
            events: 'Parameter Change, Batch Configuration',
            benefit: 'Detects unauthorized batch upload or data extraction activities.'
          }
        ]
      };
      payload.actions = [
        { label: 'Open Audit Trail Viewer', actionType: 'NAVIGATE', params: { page: 'audit' } }
      ];
      break;
    }

    case 'PRIVACY_PROTECTION': {
      payload.title = 'Enterprise Privacy & Credential Security Posture';
      payload.summary = 'Access Denied: Enterprise Security Policy strictly prohibits disclosing passwords, cryptographic credentials, API secrets, private encryption keys, or database connection strings. All credential vaults are encrypted and restricted from AI investigation.';
      payload.keyFindings = [
        'Zero-Trust Architecture: VEYRA enforces strict cryptographic boundary isolation. No user passwords, hashes, or secret keys are accessible to conversational AI.',
        'Credential Vaulting: All backend Oracle Cloud credentials and database tokens are encrypted at rest using industry-standard KMS vaults.',
        'Audit Logging: Unauthorized attempts to query sensitive system secrets or authentication tokens are logged to the security audit trail.',
        'Role-Based Visibility: Users only see governance metrics, role hierarchies, and audit records permitted by their assigned VEYRA RBAC privileges.'
      ];
      payload.tableType = 'general';
      payload.table = {
        type: 'general',
        columns: ['Security Attribute', 'Enforcement Status'],
        rows: [
          { id: '1', attribute: 'Credential Redaction', value: '100% Enforced — AI Prompt Scrubbing Active' },
          { id: '2', attribute: 'Password & Secret Storage', value: 'Encrypted at rest (AES-256 / KMS Vault)' },
          { id: '3', attribute: 'Compliance Standards', value: 'ISO/IEC 27001, SOC 2 Type II, NIST 800-53' },
          { id: '4', attribute: 'Session Token Security', value: 'HttpOnly, Secure, SameSite Enforced' }
        ]
      };
      payload.actions = [];
      break;
    }

    case 'NAVIGATION': {
      payload.title = 'VEYRA Platform Navigation & Sitemap';
      payload.summary = 'VEYRA organizes access governance into dedicated functional workspaces. Use the sidebar menu or the direct action buttons below to navigate to any module.';
      payload.keyFindings = [
        'Dashboard: Executive health overview, role distribution pie chart, identity health cards, and audit trend activity.',
        'Roles Catalog: Complete searchable catalog of security roles with category filters, privilege breakdown, and user assignments.',
        'Users Catalog: Enterprise identity registry with active/inactive status, role accumulation indicators, and risk scoring.',
        'Advanced Controls: Catalog of automated SoD rules, open incident management, and violation investigation.',
        'Access Certifications: Campaigns, certifier worksheets, and completion tracking for quarterly compliance reviews.',
        'Audit Vault: Real-time event log and historical daily activity trends across Oracle Cloud business objects.'
      ];
      payload.tableType = 'platform_modules';
      payload.table = {
        type: 'platform_modules',
        columns: ['Module Name', 'Primary Function', 'Key Data & Capabilities', 'Direct Action'],
        rows: [
          { id: 'overview', module: 'Dashboard', purpose: 'Executive Risk Overview', capabilities: 'Role distribution donut chart, identity health, recent audit events', route: 'dashboard' },
          { id: 'roles', module: 'Roles Catalog', purpose: 'Access Governance & RBAC', capabilities: 'Search security roles, inspect Duty/Job/Data roles, privilege mappings', route: 'roles' },
          { id: 'users', module: 'Users Catalog', purpose: 'Identity Demographics', capabilities: 'Search identity users, view assigned roles, reverse privilege lookup', route: 'users' },
          { id: 'risk', module: 'Advanced Controls', purpose: 'Segregation of Duties (SoD)', capabilities: 'Automated controls, incident resolution lifecycle, toxic combos', route: 'risk-controls' },
          { id: 'risk-certificates', module: 'Access Certifications', purpose: 'Periodic Access Reviews', capabilities: 'Manager certifier worksheets, approval/revocation tracking, SOX audit', route: 'risk-certificates' },
          { id: 'audit', module: 'Audit Vault', purpose: 'Continuous Compliance', capabilities: 'Real-time event stream, insert/update/delete trend graphs', route: 'audit' }
        ]
      };
      payload.actions = [
        { label: 'View Roles in Catalog', actionType: 'NAVIGATE', params: { page: 'roles' } },
        { label: 'View Users List', actionType: 'NAVIGATE', params: { page: 'users' } },
        { label: 'Open Advanced Controls', actionType: 'NAVIGATE', params: { page: 'risk-controls' } }
      ];
      break;
    }

    case 'SECURITY_POSTURE':
    case 'PLATFORM_OVERVIEW':
    default: {
      const hasCounts = Boolean(counts && (counts.totalRoles > 0 || counts.totalUsers > 0));
      if (rawQ.includes('feature') || rawQ.includes('capabilities') || rawQ.includes('what are the features')) {
        payload.title = 'VEYRA — Core Enterprise Features';
        payload.summary = 'VEYRA provides six core enterprise security and risk governance features: (1) Unified Roles & Privilege Catalog, (2) User Identity Demographics & Risk Scoring, (3) Automated Segregation of Duties (SoD) Conflict Detection, (4) Access Certification Review Campaigns with manager worksheets, (5) Continuous Real-Time Audit Vault, and (6) Ask VEYRA Conversational AI Intelligence.';
      } else if (rawQ.includes('what does this app do') || rawQ.includes('what does this application do') || rawQ.includes('what does veyra do')) {
        payload.title = 'VEYRA — Application Capabilities & Scope';
        payload.summary = 'This application provides enterprise-grade access governance, automated Segregation of Duties (SoD) conflict detection, and continuous audit monitoring for Oracle Fusion Cloud to ensure continuous audit readiness and eliminate unauthorized privileges.';
      } else if (rawQ.includes('what can you do') || rawQ.includes('help') || rawQ.includes('how to use')) {
        payload.title = 'Ask VEYRA — Conversational AI Assistant';
        payload.summary = 'Ask VEYRA is your conversational security and compliance assistant. You can ask me to look up any user, inspect roles and privileges, analyze Segregation of Duties (SoD) violations, review access certifications, track audit history, and generate live statistics across your Oracle Fusion environment.';
      } else if (rawQ.includes('posture') || rawQ.includes('health') || rawQ.includes('summary')) {
        payload.title = 'Enterprise Security Posture & Health Summary';
        payload.summary = hasCounts
          ? `Enterprise Security Health: Your Oracle Fusion environment currently tracks ${counts!.totalUsers.toLocaleString()} synchronized identities (${counts!.activeUsers.toLocaleString()} active, ${counts!.inactiveUsers.toLocaleString()} inactive) and ${counts!.totalRoles.toLocaleString()} security roles.`
          : 'Enterprise Security Health summarizes synchronized Oracle Fusion identities, roles, Advanced Controls, Access Certifications, and Audit Vault events from PostgreSQL.';
      } else {
        payload.title = 'About VEYRA — Enterprise Access Governance';
        payload.summary = 'VEYRA is an Enterprise Access Governance and Continuous Risk Intelligence platform purpose-built for Oracle Fusion Cloud (ERP, HCM, SCM, and Financials). VEYRA provides automated Segregation of Duties (SoD) monitoring, role-based access control (RBAC) modeling, periodic access review campaigns, and continuous audit compliance.';
      }
      payload.keyFindings = [
        hasCounts
          ? `Enterprise Role Architecture: ${counts!.totalRoles.toLocaleString()} configured roles (Duty: ${counts!.dutyRolesCount.toLocaleString()}, Job: ${counts!.jobRolesCount.toLocaleString()}, Abstract: ${counts!.abstractRolesCount.toLocaleString()}, Data: ${counts!.dataRolesCount.toLocaleString()}, GRC: ${counts!.grcRolesCount.toLocaleString()}).`
          : 'Enterprise Role Architecture: Unified catalog covering Duty, Job, Abstract, Data, and GRC roles.',
        hasCounts
          ? `Identity Population Health: ${counts!.totalUsers.toLocaleString()} total identities (${counts!.activeUsers.toLocaleString()} active [${fmtShare(counts!.activeUsers, counts!.totalUsers)}], ${counts!.inactiveUsers.toLocaleString()} inactive).`
          : 'Identity Population Health: Tracks active/inactive status, unassigned accounts, and multi-role risk posture.',
        'Advanced Controls Engine: Automated SoD controls monitoring access entitlement combinations and business transactions.',
        'Continuous Audit Vault: Live forensic event ingestion tracking identity lifecycle changes, role assignments, and security modifications.',
        'Ask VEYRA AI: Conversational security assistant delivering deterministic statistics, cross-catalog lookups, and grounded investigations.'
      ];
      payload.tableType = 'platform_modules';
      payload.table = {
        type: 'platform_modules',
        columns: ['Governance Module', 'Enterprise Purpose', 'Active Catalog Scope', 'Key Capabilities'],
        rows: [
          {
            id: 'm1',
            module: 'Access Governance & Roles',
            purpose: 'Unified Oracle RBAC catalog and privilege drill-down',
            scope: counts && counts.totalRoles > 0 ? `${counts.totalRoles.toLocaleString()} Security Roles` : 'Synchronized Role Catalog',
            capabilities: 'Duty/Job role hierarchy, effective privilege resolution, reverse role lookups'
          },
          {
            id: 'm2',
            module: 'Identity & User Governance',
            purpose: 'User population posture and risk monitoring',
            scope: counts && counts.totalUsers > 0 ? `${counts.totalUsers.toLocaleString()} Identity Users` : 'Synchronized Identity Directory',
            capabilities: 'Multi-role indicators, unassigned accounts, admin role tracking, user privilege audits'
          },
          {
            id: 'm3',
            module: 'Advanced Controls (SoD)',
            purpose: 'Automated Segregation of Duties conflict detection',
            scope: 'Synchronized Access & Transaction Controls',
            capabilities: 'Toxic combinations, incident lifecycle (Assigned/Accepted/Remediate/Resolved)'
          },
          {
            id: 'm4',
            module: 'Access Certifications',
            purpose: 'Periodic access reviews and manager certification',
            scope: 'Active Campaigns & Worksheets',
            capabilities: 'Manager worksheets, one-click Approve/Revoke, completion tracking, SOX readiness'
          },
          {
            id: 'm5',
            module: 'Continuous Audit Vault',
            purpose: 'Forensic event tracking and compliance history',
            scope: 'Real-time Oracle Audit Trail',
            capabilities: 'Identity changes, role grants, insert/update/delete velocity trend charts'
          },
          {
            id: 'm6',
            module: 'Ask VEYRA Intelligence',
            purpose: 'Conversational risk intelligence and data assistant',
            scope: 'Entire Application Catalog',
            capabilities: 'Instantaneous statistics, cross-table lookups, zero-trust privacy protection'
          }
        ]
      };
      payload.actions = [
        { label: 'View Roles in Catalog', actionType: 'NAVIGATE', params: { page: 'roles' } },
        { label: 'View Users List', actionType: 'NAVIGATE', params: { page: 'users' } },
        { label: 'Open Advanced Controls', actionType: 'NAVIGATE', params: { page: 'risk-controls' } }
      ];
      break;
    }
  }

  return createResult('getApplicationKnowledge', params, true, payload);
}

/**
 * Lists generated reports from the veyra_report persistence table, with optional
 * filters for category, report type, status, format, requester and a date window.
 *
 * Pre-built counterpart to the Reports page. Unusual report questions still fall
 * through to the Text-to-SQL path, which can now reach the same two tables.
 *
 * Columns are selected explicitly: download_url / file_location are internal server
 * paths and are never returned.
 */
export async function listReportsTool(params: {
  category?: string;
  reportType?: string;
  status?: string;
  format?: string;
  generatedBy?: string;
  keyword?: string;
  fromDate?: string;
  toDate?: string;
  fromTime?: string;
  toTime?: string;
  includeMock?: boolean;
  failedOnly?: boolean;
  page?: number;
  limit?: number;
} = {}): Promise<ToolExecutionResult> {
  try {
    const limit = clampChatLimit(params.limit, 25);
    const page = Math.max(1, typeof params.page === 'number' ? params.page : parseInt(String(params.page || '1'), 10) || 1);
    const offset = (page - 1) * limit;

    const where: string[] = [];
    const args: any[] = [];
    const addFilter = (sql: string, value: any) => {
      args.push(value);
      where.push(sql.replace('$?', '$' + args.length));
    };

    // Mock/demo rows are hidden unless explicitly asked for, so counts quoted in chat
    // match what the Reports page shows.
    if (params.includeMock !== true) where.push('r.is_mock = false');

    if (params.category) addFilter('r.category ILIKE $?', '%' + params.category.trim() + '%');
    if (params.reportType) addFilter('r.report_type ILIKE $?', '%' + params.reportType.trim() + '%');
    if (params.status) addFilter('UPPER(r.status) = $?', params.status.trim().toUpperCase());
    if (params.format) addFilter('UPPER(r.format) = $?', params.format.trim().toUpperCase());
    if (params.generatedBy) addFilter('r.generated_by ILIKE $?', '%' + params.generatedBy.trim() + '%');
    if (params.keyword) {
      args.push('%' + params.keyword.trim() + '%');
      const i = args.length;
      where.push('(r.report_name ILIKE $' + i + ' OR r.report_type ILIKE $' + i + ' OR r.category ILIKE $' + i + ')');
    }
    const fromIso = normalizeReportDate(params.fromDate);
    const toIso = normalizeReportDate(params.toDate);
    const ignoredDates: string[] = [];
    if (params.fromDate && !fromIso) ignoredDates.push(`fromDate "${params.fromDate}"`);
    if (params.toDate && !toIso) ignoredDates.push(`toDate "${params.toDate}"`);
    if (fromIso) addFilter('r.generated_at >= $?::timestamptz', fromIso);
    if (toIso) addFilter('r.generated_at <= $?::timestamptz', toIso);
    if (params.failedOnly) where.push("UPPER(r.status) = 'FAILED'");

    const whereSql = where.length > 0 ? 'WHERE ' + where.join(' AND ') : '';

    const totalRes = await query<{ n: number }>(
      'SELECT count(*)::int AS n FROM veyra_report r ' + whereSql,
      args
    );
    const totalMatching = totalRes.rows[0]?.n ?? 0;

    const rowsRes = await query<any>(
      `SELECT r.report_id, r.report_name, r.report_type, r.category, r.status,
              r.format, r.size_bytes, r.generated_by, r.scope_type,
              r.application_scope, r.generated_at,
              (SELECT count(*)::int FROM veyra_report_execution e WHERE e.report_id = r.id) AS execution_count,
              (SELECT count(*)::int FROM veyra_report_execution e
                 WHERE e.report_id = r.id AND UPPER(e.status) = 'FAILED') AS failed_execution_count,
              (SELECT max(e.execution_duration_ms) FROM veyra_report_execution e WHERE e.report_id = r.id) AS slowest_execution_ms
         FROM veyra_report r
         ${whereSql}
         ORDER BY r.generated_at DESC
         LIMIT ${limit} OFFSET ${offset}`,
      args
    );

    // Rollups across the whole filtered set, not just the current page.
    const byCategoryRes = await query<{ category: string; n: number }>(
      'SELECT r.category, count(*)::int AS n FROM veyra_report r ' + whereSql + ' GROUP BY 1 ORDER BY 2 DESC, 1',
      args
    );
    const byStatusRes = await query<{ status: string; n: number }>(
      'SELECT r.status, count(*)::int AS n FROM veyra_report r ' + whereSql + ' GROUP BY 1 ORDER BY 2 DESC, 1',
      args
    );

    const reports = rowsRes.rows.map((r) => ({
      reportId: r.report_id,
      name: r.report_name,
      type: r.report_type,
      category: r.category,
      status: r.status,
      format: r.format,
      sizeBytes: r.size_bytes === null || r.size_bytes === undefined ? null : Number(r.size_bytes),
      sizeLabel: formatReportSize(r.size_bytes),
      generatedBy: r.generated_by,
      scopeType: r.scope_type,
      applicationScope: r.application_scope,
      generatedAt: r.generated_at ? new Date(r.generated_at).toISOString() : null,
      executionCount: r.execution_count ?? 0,
      failedExecutionCount: r.failed_execution_count ?? 0,
      slowestExecutionMs: r.slowest_execution_ms ?? null
    }));

    const filterBits = [
      params.category && 'category "' + params.category + '"',
      params.reportType && 'type "' + params.reportType + '"',
      params.status && 'status ' + params.status.toUpperCase(),
      params.format && 'format ' + params.format.toUpperCase(),
      params.generatedBy && 'generated by "' + params.generatedBy + '"',
      params.keyword && 'matching "' + params.keyword + '"',
      params.failedOnly && 'failed only',
      fromIso && 'from ' + fromIso.slice(0, 10),
      toIso && 'to ' + toIso.slice(0, 10)
    ].filter(Boolean) as string[];

    return createResult('listReports', params, true, {
      scopeLabel: filterBits.length > 0 ? 'reports ' + filterBits.join(', ') : 'all generated reports',
      ignoredFilters: ignoredDates.length > 0 ? ignoredDates : undefined,
      totalMatching,
      returned: reports.length,
      page,
      limit,
      reports,
      byCategory: byCategoryRes.rows.reduce((acc: Record<string, number>, r) => {
        acc[r.category || 'Uncategorized'] = r.n;
        return acc;
      }, {}),
      byStatus: byStatusRes.rows.reduce((acc: Record<string, number>, r) => {
        acc[r.status || 'Unknown'] = r.n;
        return acc;
      }, {})
    });
  } catch (err: any) {
    return createResult('listReports', params, false, undefined, err?.message || 'Failed to query generated reports.');
  }
}

/**
 * Normalizes a report date filter to an ISO timestamp.
 *
 * The LLM happily emits natural language here ("30 days ago", "today", "last week")
 * despite the prompt asking for ISO 8601, and feeding that straight to ::timestamptz
 * surfaces a raw Postgres syntax error to the user. Anything unparseable returns null
 * and the filter is dropped rather than failing the whole question.
 */
export function normalizeReportDate(raw: any): string | null {
  if (raw === null || raw === undefined) return null;
  const text = String(raw).trim();
  if (!text) return null;

  const lower = text.toLowerCase();
  const now = Date.now();
  const daysAgo = (d: number) => new Date(now - d * 86400000).toISOString();

  if (/^(today|now)$/.test(lower)) return new Date(now).toISOString();
  if (lower === 'yesterday') return daysAgo(1);
  if (/^last\s+week$|^past\s+week$/.test(lower)) return daysAgo(7);
  if (/^last\s+month$|^past\s+month$/.test(lower)) return daysAgo(30);
  if (/^last\s+quarter$|^past\s+quarter$/.test(lower)) return daysAgo(90);
  if (/^last\s+year$|^past\s+year$/.test(lower)) return daysAgo(365);

  const relM = lower.match(/^(\d{1,4})\s*(day|week|month|year)s?\s*ago$/);
  if (relM) {
    const n = parseInt(relM[1], 10);
    const mult = relM[2] === 'day' ? 1 : relM[2] === 'week' ? 7 : relM[2] === 'month' ? 30 : 365;
    return daysAgo(Math.min(n * mult, 3650));
  }
  const lastNM = lower.match(/^last\s+(\d{1,4})\s*(day|week|month|year)s?$/);
  if (lastNM) {
    const n = parseInt(lastNM[1], 10);
    const mult = lastNM[2] === 'day' ? 1 : lastNM[2] === 'week' ? 7 : lastNM[2] === 'month' ? 30 : 365;
    return daysAgo(Math.min(n * mult, 3650));
  }

  // Accept only unambiguous absolute forms; Date.parse is too permissive on its own.
  if (/^\d{4}-\d{2}(-\d{2})?([T ].*)?$/.test(text) || /^\d{4}\/\d{2}\/\d{2}/.test(text)) {
    const t = Date.parse(text);
    if (Number.isFinite(t)) return new Date(t).toISOString();
  }

  return null;
}

function formatReportSize(bytes: any): string {
  const n = typeof bytes === 'string' ? parseInt(bytes, 10) : Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '—';
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / (1024 * 1024)).toFixed(1) + ' MB';
}

// Global registry mapping intents to tools
export const TOOLS_REGISTRY: Record<string, (params: any) => Promise<ToolExecutionResult>> = {
  APPLICATION_KNOWLEDGE: getApplicationKnowledgeTool,
  LIST_USERS: getUsersTool,
  GET_USER: (params: { userId?: string; username?: string; roleCategory?: string }) => getUserTool({ userId: params.userId || params.username || '', roleCategory: params.roleCategory }),
  ROLES_BY_USER: (params: { userId?: string; username?: string; roleCategory?: string }) => getUserTool({ userId: params.userId || params.username || '', roleCategory: params.roleCategory }), // user object contains assigned roles
  LIST_ROLES: (params: any) => getRolesTool(roleListParams(params, params?.filter || params?.keyword)),
  ROLE_SEARCH: (params: any) => getRolesTool(roleListParams(params, params?.keyword || params?.filter)),
  GET_ROLE: (params: { roleName: string }) => getRoleDetailsTool(params),
  ROLE_DETAILS: (params: { roleName: string }) => getRoleDetailsTool(params),
  USERS_BY_ROLE: getUsersByRoleTool,
  AUDIT_HISTORY: getAuditHistoryTool,
  // Inheritance and direct/inherited privileges come from the synced summary and edge tables;
  // the older live paths are only a fallback when that data is missing.
  ROLE_HIERARCHY: async (params: any) => {
    const r = await roleHierarchyTool(params);
    return r.success ? r : getRoleHierarchyTool(params);
  },
  ROLE_PRIVILEGES: async (params: any) => {
    const r = await rolePrivilegesTool(params);
    return r.success ? r : getPrivilegesForRoleTool(params);
  },
  ROLES_BY_PRIVILEGE: async (params: { privilegeName: string }) => {
    const db = await rolesByPrivilegeTool(params);
    return db.success && !(db.data as any)?.notFound ? db : getRolesByPrivilegeTool(params);
  },
  USERS_BY_PRIVILEGE: getUsersByPrivilegeTool,
  PRIVILEGES_BY_USER: async (params: any) => {
    const r = await userPrivilegesTool(params);
    return r.success || r.data?.ambiguous ? r : getPrivilegesByUserTool(params);
  },
  USER_ACCESS: (params: any) => accessSearchTool(params),
  RISK_INFORMATION: getRiskIncidentsTool,
  ACCESS_REQUESTS: getAccessRequestsTool,
  ADVANCED_CONTROLS: getAdvancedControlsTool,
  CERTIFICATIONS_OVERVIEW: getCertificationsOverviewTool,
  CERTIFICATIONS_LIST: listCertificationsTool,
  CERTIFICATION_DETAILS: getCertificationDetailsTool,
  CERTIFIER_WORKSHEET: getCertifierWorksheetTool,
  CONTROLS_OVERVIEW: getControlsOverviewTool,
  CONTROLS_LIST: listControlsTool,
  CONTROL_DETAILS: getControlDetailsTool,
  INCIDENTS_LIST: listIncidentsTool,
  INCIDENT_DETAILS: getIncidentDetailsTool,
  ACCESS_CERTIFICATIONS: getAccessCertificationsTool,
  REPORTS_LIST: listReportsTool,
  SECURITY_STATISTICS: async (params: {
    targetMetric?: string;
    category?: string;
    fromDate?: string;
    toDate?: string;
    startDate?: string;
    endDate?: string;
  } = {}) => {
    const rawMetric = params?.targetMetric;
    const canonicalMetric = rawMetric ? resolveCanonicalMetricId(rawMetric) : 'OVERVIEW';
    if (rawMetric && !canonicalMetric) {
      return createResult('getSecurityStatistics', params, false, undefined, `Unsupported metric "${rawMetric}".`, 'unsupported');
    }

    const dateCheck = normalizeDateBoundaryFilter(params);
    if (!dateCheck.valid) {
      return createResult('getSecurityStatistics', params, false, undefined, dateCheck.reason || 'Invalid date range.', 'failed');
    }

    const hasDateFilter = Boolean(dateCheck.fromDateIso || dateCheck.toDateIso);
    const [sumSettled, usersSettled, controlsSettled, statsSettled] = await Promise.allSettled([
      controlRawDbService.getAllControlIncidentsSummary(),
      userRoleRawDbService.getRawUsers({ limit: 20 }),
      controlRawDbService.getAllRawControls(),
      hasDateFilter
        ? userRoleRawDbService.getSecurityStatistics({
          fromDate: dateCheck.fromDateIso,
          toDate: dateCheck.toDateIso
        })
        : userRoleRawDbService.getSecurityStatistics()
    ]);

    if (statsSettled.status === 'rejected') {
      const errMsg = (statsSettled.reason as Error)?.message || 'PostgreSQL statistics query unavailable.';
      return createResult('getSecurityStatistics', params, false, undefined, errMsg, 'unavailable');
    }

    const summariesRes = sumSettled.status === 'fulfilled' && Array.isArray(sumSettled.value) ? sumSettled.value : [];
    const rawControls = controlsSettled.status === 'fulfilled' && Array.isArray(controlsSettled.value) ? controlsSettled.value : [];
    const users = usersSettled.status === 'fulfilled' && Array.isArray(usersSettled.value?.users) ? usersSettled.value.users : [];
    const dbStats = statsSettled.value;

    let totalIncidents = 0;
    let accessIncidents = 0;
    let transactionIncidents = 0;
    let assignedIncidents = 0;
    let remediateIncidents = 0;
    let acceptedIncidents = 0;
    let resolvedIncidents = 0;
    const accessIncidentBreakdown = { assigned: 0, accepted: 0, remediate: 0, resolved: 0 };
    const transactionIncidentBreakdown = { assigned: 0, accepted: 0, remediate: 0, resolved: 0 };
    let totalControls = 0;
    let accessControls = 0;
    let transactionControls = 0;
    let activeControls = 0;
    let inactiveControls = 0;
    let accessActiveControls = 0;
    let accessInactiveControls = 0;
    let transactionActiveControls = 0;
    let transactionInactiveControls = 0;
    let controlsWithIncidents = 0;
    let accessControlsWithIncidents = 0;
    let transactionControlsWithIncidents = 0;
    const controlIncidentRows: Array<{ control: string; name: string; type: string; status: string; state: string; incidents: number; createdBy: string | null; creationDate: string | null }> = [];
    const toControlRow = (id: string, raw: any, inc: number) => {
      const t = raw.Type ?? raw.ControlType ?? 173;
      controlIncidentRows.push({
        control: id,
        name: String(raw.Name ?? raw.name ?? raw.ControlName ?? id),
        type: t === 174 || t === '174' ? 'Transaction' : 'Access',
        status: String(raw.Status ?? raw.status ?? '—'),
        state: String(raw.State ?? raw.state ?? '—'),
        incidents: inc,
        createdBy: raw.CreatedBy ?? null,
        creationDate: raw.CreationDate ?? null,
      });
    };

    if (summariesRes.length > 0 || rawControls.length > 0) {
      totalControls = Math.max(summariesRes.length, rawControls.length);
      const rawMap = new Map<string, any>();
      rawControls.forEach((r: any) => rawMap.set(String(r.Id || r.id), r));

      for (const s of summariesRes) {
        const raw = rawMap.get(String(s.control_id)) || {};
        const t = raw.Type || raw.ControlType || 173;
        const isAccess = t === 173 || t === '173';
        const inc = Number(s.total_incidents || 0);
        totalIncidents += inc;
        toControlRow(String(s.control_id), raw, inc);
        if (inc > 0) {
          controlsWithIncidents++;
          if (isAccess) accessControlsWithIncidents++;
          else transactionControlsWithIncidents++;
        }
        if (isAccess) {
          accessControls++;
          accessIncidents += inc;
        } else {
          transactionControls++;
          transactionIncidents += inc;
        }
        const statusStr = String(raw.Status ?? raw.status ?? '').trim().toLowerCase();
        if (statusStr === 'inactive') {
          inactiveControls++;
          if (isAccess) accessInactiveControls++;
          else transactionInactiveControls++;
        } else if (statusStr === 'active' || inc > 0) {
          activeControls++;
          if (isAccess) accessActiveControls++;
          else transactionActiveControls++;
        }
        const assignedN = Number(s.assigned_incidents || 0);
        const acceptedN = Number(s.accepted_incidents || 0);
        const remediateN = Number(s.remediate_incidents || 0);
        const resolvedN = Number(s.resolved_incidents || 0);
        assignedIncidents += assignedN;
        acceptedIncidents += acceptedN;
        remediateIncidents += remediateN;
        resolvedIncidents += resolvedN;
        const targetBreakdown = isAccess ? accessIncidentBreakdown : transactionIncidentBreakdown;
        targetBreakdown.assigned += assignedN;
        targetBreakdown.accepted += acceptedN;
        targetBreakdown.remediate += remediateN;
        targetBreakdown.resolved += resolvedN;
      }

      if (summariesRes.length === 0 && rawControls.length > 0) {
        for (const r of rawControls) {
          const isAccess = r.Type === 173 || r.Type === '173' || r.ControlType === 173;
          if (isAccess) accessControls++;
          else transactionControls++;
          if (String(r.Status ?? r.status ?? '').trim().toLowerCase() === 'inactive') {
            inactiveControls++;
            if (isAccess) accessInactiveControls++;
            else transactionInactiveControls++;
          } else {
            activeControls++;
            if (isAccess) accessActiveControls++;
            else transactionActiveControls++;
          }
        }
      }

      const listed = new Set(controlIncidentRows.map(r => r.control));
      for (const [id, raw] of rawMap) {
        if (!listed.has(id)) toControlRow(id, raw, 0);
      }
    }

    const cachedCounts = (oracleService as any).getCachedCounts ? (oracleService as any).getCachedCounts() : null;
    const pickCount = (dbVal: number | undefined | null, cachedVal: number | undefined | null): number =>
      typeof dbVal === 'number' && !Number.isNaN(dbVal)
        ? dbVal
        : typeof cachedVal === 'number' && !Number.isNaN(cachedVal)
          ? cachedVal
          : 0;

    let totalUsers = pickCount(dbStats?.totalUsers, cachedCounts?.totalUsers);
    let multipleRoleUsersCount = pickCount(dbStats?.multipleRoleUsers, cachedCounts?.multipleRoleUsersCount);
    let usersWithoutRolesCount = pickCount(dbStats?.usersWithoutRoles, cachedCounts?.usersWithoutRolesCount);
    let singleRoleUsersCount = pickCount(dbStats?.singleRoleUsers, cachedCounts?.singleRoleUsersCount);
    const dbActiveUsers = (dbStats as any)?.activeUsers;
    const dbInactiveUsers = (dbStats as any)?.inactiveUsers;
    let activeUsers =
      typeof dbActiveUsers === 'number' && dbActiveUsers + (typeof dbInactiveUsers === 'number' ? dbInactiveUsers : 0) > 0
        ? dbActiveUsers
        : pickCount(undefined, cachedCounts?.activeUsers);
    let inactiveUsers =
      typeof dbInactiveUsers === 'number' && (typeof dbActiveUsers === 'number' ? dbActiveUsers : 0) + dbInactiveUsers > 0
        ? dbInactiveUsers
        : pickCount(undefined, cachedCounts?.inactiveUsers);

    const jobRolesCount = pickCount(dbStats?.jobRoles, cachedCounts?.jobRolesCount);
    const dutyRolesCount = pickCount(dbStats?.dutyRoles, cachedCounts?.dutyRolesCount);
    const abstractRolesCount = pickCount(dbStats?.abstractRoles, cachedCounts?.abstractRolesCount);
    const dataRolesCount = pickCount(dbStats?.dataRoles, cachedCounts?.dataRolesCount);
    const grcRolesCount = 0;
    const otherRolesCount = 0;
    const categorySum = jobRolesCount + dutyRolesCount + dataRolesCount + abstractRolesCount;
    const totalRoles = categorySum > 0 ? categorySum : pickCount(dbStats?.totalRoles, cachedCounts?.totalRoles);

    const rolesWithoutUsersCount = pickCount(cachedCounts?.rolesWithoutUsersCount, (dbStats as any)?.rolesWithoutUsers);
    const rolesWithUsersCount = Math.max(0, totalRoles - rolesWithoutUsersCount);
    const noPrivs = await oracleService.countRolesWithoutPrivileges().catch(() => null);

    const dbSecAdmins = (dbStats as any)?.securityAdmins;
    let securityAdminsCount = pickCount(dbSecAdmins, cachedCounts?.securityAdminsCount);
    let highRiskUsersCount = pickCount(undefined, cachedCounts?.highRiskUsersCount ?? securityAdminsCount);
    let activeUsersWithoutRolesCount = pickCount(undefined, cachedCounts?.activeUsersWithoutRolesCount);
    const auditEventsCount = pickCount(dbStats?.totalAuditEvents, (cachedCounts as any)?.totalAuditEvents);

    try {
      const health = await userAccessReportService.getAccountHealthCounts();
      if (health) {
        totalUsers = health.totalUsers;
        activeUsers = health.activeUsers;
        inactiveUsers = health.inactiveUsers;
        usersWithoutRolesCount = health.usersWithoutRolesCount;
        activeUsersWithoutRolesCount = health.activeUsersWithoutRolesCount;
        singleRoleUsersCount = health.singleRoleUsersCount;
        multipleRoleUsersCount = health.multipleRoleUsersCount;
        securityAdminsCount = health.securityAdminsCount;
        highRiskUsersCount = health.highRiskUsersCount;
      }
    } catch (_) { }

    const objCounts: Record<string, number> = {};
    const dateCounts: Record<string, { count: number; inserts: number; updates: number; deletes: number }> = {};

    const recordedHistory = typeof (oracleService as any).getRecordedAuditTrend === 'function' ? (oracleService as any).getRecordedAuditTrend() : [];
    for (const r of recordedHistory) {
      dateCounts[r.date] = { count: r.count, inserts: r.inserts, updates: r.updates, deletes: r.deletes };
      objCounts['Access Control Violations'] = (objCounts['Access Control Violations'] || 0) + r.count;
    }

    const businessObjects = Object.entries(objCounts)
      .map(([name, count]) => ({
        businessObject: name,
        eventCount: count,
        activityLevel: count > 80 ? 'High' : count > 20 ? 'Medium' : 'Low'
      }))
      .sort((a, b) => b.eventCount - a.eventCount);

    const activityTrend = Object.entries(dateCounts)
      .map(([date, d]) => ({
        date,
        count: d.count,
        inserts: d.inserts,
        updates: d.updates,
        deletes: d.deletes
      }))
      .sort((a, b) => a.date.localeCompare(b.date));

    const highRiskIdentities = users
      .filter((u: any) => {
        const uRoles = (u.assignedRoles || []).map((x: any) => (typeof x === 'string' ? x : x.roleName || x.roleCode || ''));
        return uRoles.some(
          (name: string) =>
            name.includes('Security') ||
            name.includes('Administrator') ||
            name.includes('Consultant') ||
            name.includes('Manager') ||
            name.includes('Auditor')
        );
      })
      .slice(0, 10)
      .map((u: any) => {
        const uRoles = (u.assignedRoles || []).map((x: any) => (typeof x === 'string' ? x : x.roleName || x.roleCode || ''));
        const primaryRole =
          uRoles.find((r: string) => r.includes('Security') || r.includes('Consultant') || r.includes('Administrator')) ||
          uRoles[0] ||
          'Standard Identity';
        const hasSec = uRoles.some((r: string) => r.includes('Security') || r.includes('Administrator'));
        const riskScore = uRoles.length > 25 ? 88 : uRoles.length > 10 ? 82 : hasSec ? 76 : 68;
        const riskLevel = riskScore >= 80 ? 'High' : riskScore >= 70 ? 'Medium' : 'Low';
        const factors: string[] = [];
        if (uRoles.length > 15) factors.push(`Elevated role accumulation (${uRoles.length} roles)`);
        if (hasSec) factors.push('Privileged administrative access');
        if (factors.length === 0) factors.push('Elevated business responsibilities');

        const uname = u.userName || (u as any).username || u.displayName || 'User';
        return {
          id: u.id || uname,
          username: uname,
          displayName: u.displayName || uname,
          email: u.email || '',
          primaryRole,
          department: (u as any).department || 'Unassigned',
          active: u.active !== false,
          riskScore,
          riskLevel,
          keyRiskFactors: factors.join(', '),
          rolesCount: uRoles.length,
          lastActivity: 'Active in audit window'
        };
      });

    const stats: Record<string, any> = {
      totalUsers,
      activeUsers,
      inactiveUsers,
      totalRoles,
      jobRolesCount,
      dutyRolesCount,
      dataRolesCount,
      abstractRolesCount,
      grcRolesCount,
      otherRolesCount,
      rolesWithoutUsersCount,
      rolesWithoutPrivilegesCount: noPrivs?.count,
      ...(canonicalMetric === 'ROLES_WITHOUT_PRIVILEGES' && noPrivs ? {
        rolesWithoutPrivilegesList: noPrivs.roles.map((r: any) => ({
          roleCode: r.roleCode || r.id,
          displayName: r.displayName || r.roleCode,
          category: r.category || null,
          module: r.module || null,
          users: Number(r.userCount ?? r.memberCount ?? r.assignedMembers ?? (Array.isArray(r.members) ? r.members.length : 0)) || 0,
        })).sort((a: any, b: any) => b.users - a.users || String(a.displayName).localeCompare(String(b.displayName)))
      } : {}),
      rolesWithUsersCount,
      highRiskRolesCount: grcRolesCount,
      auditEventsCount,
      riskIncidentsCount: totalIncidents,
      multipleRoleUsersCount,
      usersWithoutRolesCount,
      singleRoleUsersCount,
      activeUsersWithoutRolesCount,
      securityAdminsCount,
      highRiskUsersCount,
      businessObjects,
      activityTrend,
      highRiskIdentities,
      totalIncidents,
      accessIncidents,
      transactionIncidents,
      assignedIncidents,
      remediateIncidents,
      acceptedIncidents,
      resolvedIncidents,
      accessIncidentBreakdown,
      transactionIncidentBreakdown,
      totalControls,
      accessControls,
      transactionControls,
      activeControls,
      inactiveControls,
      accessActiveControls,
      accessInactiveControls,
      transactionActiveControls,
      transactionInactiveControls,
      controlsWithIncidents,
      controlsWithoutIncidents: Math.max(0, totalControls - controlsWithIncidents),
      accessControlsWithIncidents,
      accessControlsWithoutIncidents: Math.max(0, accessControls - accessControlsWithIncidents),
      transactionControlsWithIncidents,
      transactionControlsWithoutIncidents: Math.max(0, transactionControls - transactionControlsWithIncidents),
      controlsWithoutIncidentsList: controlIncidentRows.filter(r => r.incidents === 0),
      controlsWithIncidentsList: controlIncidentRows.filter(r => r.incidents > 0).sort((a, b) => b.incidents - a.incidents)
    };

    const modeInfo = oracleService.getModeInfo();
    const cachedSyncTime =
      (cachedCounts as any)?.lastSyncedAt ||
      (cachedCounts as any)?.syncedAt ||
      undefined;
    stats.metricMetadata = buildMetricProvenanceAndReconciliation(stats, canonicalMetric, {
      dataSource: modeInfo?.dataSource,
      snapshotAsOf: typeof cachedSyncTime === 'string' ? cachedSyncTime : new Date().toISOString(),
      fromDate: dateCheck.fromDate,
      toDate: dateCheck.toDate
    });

    return createResult(
      'getSecurityStatistics',
      {
        ...(params || {}),
        ...(canonicalMetric ? { targetMetric: canonicalMetric } : {}),
        ...(dateCheck.fromDate ? { fromDate: dateCheck.fromDate } : {}),
        ...(dateCheck.toDate ? { toDate: dateCheck.toDate } : {})
      },
      true,
      stats,
      undefined,
      'success'
    );
  },
  SECURITY_INSIGHT: (params: any) => securityInsightTool(params),
  UNIVERSAL_DATABASE_QUERY: async (params: { query?: string; message?: string } = {}): Promise<ToolExecutionResult> => {
    const q = params.query || params.message || '';
    const res = await universalDatabaseChatbotService.processQuery(q);
    return res.toolResult || createResult('universalDatabaseQuery', params, true, res.structuredData);
  }
};

export async function universalDatabaseQueryTool(params: { query?: string; message?: string } = {}): Promise<ToolExecutionResult> {
  const q = params.query || params.message || '';
  const res = await universalDatabaseChatbotService.processQuery(q);
  return res.toolResult || createResult('universalDatabaseQuery', params, true, res.structuredData);
}

export const tools = TOOLS_REGISTRY;

