/**
 * VEYRA-202: Typed Tool Registry & Dispatcher
 *
 * Separates tool selection, authorization, argument validation, timeout enforcement,
 * result size bounding, and log redaction from the LLM/chat orchestrator:
 *   1. Allowlisted descriptor registry covering all tools in backend/src/tools/index.ts.
 *   2. Pre-execution validation rejecting unknown tools, malformed values, invalid enums,
 *      and model-supplied SQL/function execution requests before any DB/API access.
 *   3. Server-side permission enforcement from authenticated caller context only (never
 *      model-extracted parameters or client body overrides).
 *   4. Per-tool bounded execution timeouts and bounded result payloads.
 *   5. Secret/PII log redaction for audit telemetry.
 */

import { oracleService } from '../services/oracleService.js';
import { DEFAULT_REDACT_KEYS, redactForAuditLog, sanitizeErrorMessage } from '../security/auditRedaction.js';
export { redactForAuditLog };
import {
  TOOLS_REGISTRY,
  ToolExecutionResult,
  ToolResultStatus,
  classifyFailureStatus
} from './index.js';

export interface ToolCallerContext {
  userId?: string;
  email?: string;
  role: string;
  permissions: string[];
  isAdmin?: boolean;
  sessionId?: string;
}

export interface ToolAuditMetadata {
  action: string;
  sensitivity: 'LOW' | 'MEDIUM' | 'HIGH';
  redactKeys: string[];
}

export interface ToolValidationResult {
  valid: boolean;
  reason?: string;
  sanitized: Record<string, any>;
}

export interface ToolDescriptor {
  id: string;
  description: string;
  category: 'USERS' | 'ROLES' | 'PRIVILEGES' | 'AUDIT' | 'CONTROLS' | 'CERTIFICATIONS' | 'STATISTICS' | 'KNOWLEDGE' | 'REPORTS' | 'SQL';
  requiredPermissions: string[];
  deniedRoles: string[];
  timeoutMs: number;
  maxResultBytes: number;
  maxArrayItems: number;
  validateParams?: (params: Record<string, any>) => ToolValidationResult;
  auditMetadata: ToolAuditMetadata;
  handler: (params: Record<string, any>) => Promise<ToolExecutionResult>;
}

export interface DispatchToolRequest {
  toolId: string;
  params?: unknown;
  caller?: ToolCallerContext;
  timeoutMs?: number;
  maxResultBytes?: number;
  maxArrayItems?: number;
}

export const DEFAULT_TOOL_TIMEOUT_MS = 20_000;
export const DEFAULT_MAX_RESULT_BYTES = 512 * 1024;
export const DEFAULT_MAX_ARRAY_ITEMS = 500;

import {
  VALID_TARGET_METRICS,
  resolveCanonicalMetricId,
  normalizeDateBoundaryFilter
} from '../ai/metricCatalog.js';
export { VALID_TARGET_METRICS };

export const VALID_ROLE_CATEGORIES = new Set([
  'DUTY', 'JOB', 'ABSTRACT', 'DATA', 'GRC', 'OTHER', 'CUSTOM', 'HIGH RISK', 'ALL'
]);

export const VALID_USER_FILTER_TYPES = new Set([
  'NONE', 'ALL', 'ACTIVE', 'INACTIVE', 'MULTIPLE_ROLES', 'NO_ROLES', 'WITHOUT_ROLES',
  'USERS_WITHOUT_ROLES', 'SINGLE_ROLE', 'ADMIN_ROLES', 'SECURITY_ADMINS',
  'HIGH_RISK', 'DUPLICATE_USERS', 'PAYROLL_ACCESS'
]);

const FORBIDDEN_ARBITRARY_EXEC_KEYS = new Set([
  'sql',
  'rawsql',
  'sqlquery',
  'querysql',
  'generatedsql',
  'executablesql',
  'function',
  'fn',
  'handler',
  'eval',
  'exec',
  'command',
  'shell',
  'script'
]);

// DEFAULT_REDACT_KEYS imported from ../security/auditRedaction.js

const ARRAY_BOUND_KEYS = [
  'users',
  'roles',
  'controls',
  'incidents',
  'logs',
  'allLogs',
  'chatRows',
  'privileges',
  'worksheets',
  'certifications',
  'rows',
  'duplicateAccounts',
  'possibleMatches',
  'matches',
  'highRiskIdentities'
];

function isPlainObject(val: unknown): val is Record<string, any> {
  if (val === null || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function makeRejectedResult(
  toolId: string,
  params: any,
  status: ToolResultStatus,
  reason: string
): ToolExecutionResult {
  let modeInfo = { dataSource: 'VEYRA Policy Enforcement' };
  try {
    modeInfo = oracleService.getModeInfo();
  } catch {}
  return {
    tool: toolId,
    parameters: redactForAuditLog(params, DEFAULT_REDACT_KEYS),
    dataSource: modeInfo.dataSource,
    timestamp: new Date().toISOString(),
    success: false,
    status,
    error: reason,
    integrationRequired: false,
    ambiguous: false
  };
}

// redactForAuditLog imported & re-exported from ../security/auditRedaction.js

function validateBaseParams(
  rawParams: unknown,
  allowKeys?: string[]
): ToolValidationResult {
  const obj = rawParams === undefined || rawParams === null ? {} : rawParams;
  if (!isPlainObject(obj)) {
    return { valid: false, reason: 'Invalid tool arguments: expected parameter object.', sanitized: {} };
  }

  const sanitized: Record<string, any> = {};
  for (const key of Object.keys(obj)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      return { valid: false, reason: `Forbidden parameter key "${key}".`, sanitized: {} };
    }
    if (FORBIDDEN_ARBITRARY_EXEC_KEYS.has(key.toLowerCase())) {
      return {
        valid: false,
        reason: `Arbitrary SQL or function execution parameter "${key}" is prohibited.`,
        sanitized: {}
      };
    }
    if (allowKeys && allowKeys.length > 0 && !allowKeys.includes(key)) {
      // Ignore unrecognized metadata or prompt-injected noise cleanly; do not propagate auth override keys
      continue;
    }

    const val = obj[key];
    if (typeof val === 'function' || typeof val === 'symbol') {
      return { valid: false, reason: `Unsupported parameter value type for "${key}".`, sanitized: {} };
    }
    if (typeof val === 'string' && val.length > 2000) {
      return { valid: false, reason: `Parameter "${key}" exceeds maximum length (2000 chars).`, sanitized: {} };
    }
    sanitized[key] = val;
  }

  return { valid: true, sanitized };
}

function validateStatisticsParams(params: Record<string, any>): ToolValidationResult {
  if (params.targetMetric !== undefined && params.targetMetric !== null) {
    const canonical = resolveCanonicalMetricId(String(params.targetMetric));
    if (!canonical) {
      return {
        valid: false,
        reason: `Invalid targetMetric "${String(params.targetMetric)}".`,
        sanitized: {}
      };
    }
    params.targetMetric = canonical;
  }
  if (params.category !== undefined && params.category !== null) {
    const normCat = String(params.category).trim().toUpperCase();
    if (!VALID_ROLE_CATEGORIES.has(normCat)) {
      return {
        valid: false,
        reason: `Invalid role category "${String(params.category)}".`,
        sanitized: {}
      };
    }
  }
  const dateCheck = normalizeDateBoundaryFilter({
    fromDate: params.fromDate,
    toDate: params.toDate,
    startDate: params.startDate,
    endDate: params.endDate
  });
  if (!dateCheck.valid) {
    return {
      valid: false,
      reason: dateCheck.reason || 'Invalid date boundary.',
      sanitized: {}
    };
  }
  if (dateCheck.fromDateIso) params.fromDate = dateCheck.fromDate;
  if (dateCheck.toDateIso) params.toDate = dateCheck.toDate;
  return { valid: true, sanitized: params };
}

function validateUsersParams(params: Record<string, any>): ToolValidationResult {
  if (params.filterType !== undefined && params.filterType !== null) {
    const ft = String(params.filterType).trim().toUpperCase();
    if (!VALID_USER_FILTER_TYPES.has(ft)) {
      return {
        valid: false,
        reason: `Invalid filterType "${String(params.filterType)}".`,
        sanitized: {}
      };
    }
    params.filterType = ft;
  }
  if (params.roleCategory !== undefined && params.roleCategory !== null) {
    const rc = String(params.roleCategory).trim().toUpperCase();
    if (!VALID_ROLE_CATEGORIES.has(rc)) {
      return { valid: false, reason: `Invalid roleCategory "${String(params.roleCategory)}".`, sanitized: {} };
    }
  }
  if (params.count !== undefined && (typeof params.count !== 'number' && typeof params.count !== 'string')) {
    return { valid: false, reason: 'Invalid count parameter.', sanitized: {} };
  }
  return { valid: true, sanitized: params };
}

function validateRolesParams(params: Record<string, any>): ToolValidationResult {
  if (params.category !== undefined && params.category !== null) {
    const cat = String(params.category).trim().toUpperCase();
    if (!VALID_ROLE_CATEGORIES.has(cat)) {
      return { valid: false, reason: `Invalid category "${String(params.category)}".`, sanitized: {} };
    }
  }
  return { valid: true, sanitized: params };
}

function boundToolResult(
  result: ToolExecutionResult,
  maxResultBytes: number,
  maxArrayItems: number
): ToolExecutionResult {
  if (!result.data || typeof result.data !== 'object') return result;

  const clone: any = Array.isArray(result.data) ? [...result.data] : { ...result.data };
  let truncated = false;
  let originalCount: number | undefined;

  if (Array.isArray(clone)) {
    if (clone.length > maxArrayItems) {
      originalCount = clone.length;
      truncated = true;
      return {
        ...result,
        data: clone.slice(0, maxArrayItems)
      };
    }
    return result;
  }

  for (const key of ARRAY_BOUND_KEYS) {
    if (Array.isArray(clone[key]) && clone[key].length > maxArrayItems) {
      originalCount = originalCount ?? clone[key].length;
      clone[key] = clone[key].slice(0, maxArrayItems);
      truncated = true;
    }
  }

  const serializedBytes = Buffer.byteLength(JSON.stringify(clone), 'utf8');
  if (serializedBytes > maxResultBytes) {
    // Shrink largest arrays iteratively until within maxResultBytes
    for (const key of ARRAY_BOUND_KEYS) {
      if (Array.isArray(clone[key]) && clone[key].length > 10) {
        originalCount = originalCount ?? clone[key].length;
        clone[key] = clone[key].slice(0, Math.min(clone[key].length, 25));
        truncated = true;
      }
    }
    if (Buffer.byteLength(JSON.stringify(clone), 'utf8') > maxResultBytes) {
      return makeRejectedResult(
        result.tool,
        result.parameters,
        'failed',
        `Tool result exceeded maximum bounded payload size (${maxResultBytes} bytes).`
      );
    }
  }

  if (truncated) {
    clone.truncated = true;
    if (originalCount !== undefined) clone.truncatedFromCount = originalCount;
  }

  return { ...result, data: clone };
}

function makeDescriptor(
  id: string,
  category: ToolDescriptor['category'],
  description: string,
  opts: Partial<Omit<ToolDescriptor, 'id' | 'category' | 'description' | 'handler'>> = {}
): ToolDescriptor {
  const handler = TOOLS_REGISTRY[id];
  if (!handler) {
    throw new Error(`Dispatcher configuration error: TOOLS_REGISTRY missing handler for "${id}".`);
  }
  return {
    id,
    category,
    description,
    requiredPermissions: opts.requiredPermissions || ['ASK_VEYRA', 'ALL'],
    deniedRoles: opts.deniedRoles || ['AUDIT_SUPERVISOR'],
    timeoutMs: opts.timeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS,
    maxResultBytes: opts.maxResultBytes ?? DEFAULT_MAX_RESULT_BYTES,
    maxArrayItems: opts.maxArrayItems ?? DEFAULT_MAX_ARRAY_ITEMS,
    validateParams: opts.validateParams,
    auditMetadata: opts.auditMetadata || {
      action: `TOOL_${id}`,
      sensitivity: 'MEDIUM',
      redactKeys: DEFAULT_REDACT_KEYS
    },
    handler
  };
}

export const TOOL_DESCRIPTORS: Record<string, ToolDescriptor> = {
  APPLICATION_KNOWLEDGE: makeDescriptor('APPLICATION_KNOWLEDGE', 'KNOWLEDGE', 'Platform RBAC, SoD, and governance conceptual overview'),
  LIST_USERS: makeDescriptor('LIST_USERS', 'USERS', 'List or filter Oracle Fusion identity users', { validateParams: validateUsersParams, maxArrayItems: 5000, maxResultBytes: 4 * 1024 * 1024 }),
  GET_USER: makeDescriptor('GET_USER', 'USERS', 'Fetch single user security profile and assigned roles', { validateParams: validateUsersParams }),
  ROLES_BY_USER: makeDescriptor('ROLES_BY_USER', 'USERS', 'Fetch roles assigned to a specific user', { validateParams: validateUsersParams }),
  // Role lists return slim rows (~250 bytes), so a whole module (largest: SCM, 779 roles) fits in one answer.
  LIST_ROLES: makeDescriptor('LIST_ROLES', 'ROLES', 'List or filter security roles from catalog', { validateParams: validateRolesParams, maxArrayItems: 1000 }),
  ROLE_SEARCH: makeDescriptor('ROLE_SEARCH', 'ROLES', 'Search security roles by keyword or category', { validateParams: validateRolesParams, maxArrayItems: 1000 }),
  GET_ROLE: makeDescriptor('GET_ROLE', 'ROLES', 'Look up a single security role', { validateParams: validateRolesParams }),
  ROLE_DETAILS: makeDescriptor('ROLE_DETAILS', 'ROLES', 'Fetch detailed metadata for a security role', { validateParams: validateRolesParams }),
  USERS_BY_ROLE: makeDescriptor('USERS_BY_ROLE', 'USERS', 'List users holding one or more roles', { maxArrayItems: 5000, maxResultBytes: 4 * 1024 * 1024 }),
  AUDIT_HISTORY: makeDescriptor('AUDIT_HISTORY', 'AUDIT', 'Query Oracle Fusion audit trail events from Vault or Fusion API', { timeoutMs: 180_000, maxArrayItems: 5000, maxResultBytes: 4 * 1024 * 1024 }),
  ROLE_HIERARCHY: makeDescriptor('ROLE_HIERARCHY', 'ROLES', 'Inspect parent/child role inheritance hierarchy', { maxArrayItems: 2000 }),
  ROLE_PRIVILEGES: makeDescriptor('ROLE_PRIVILEGES', 'PRIVILEGES', 'List functional privileges granted by a security role', { maxArrayItems: 3000, maxResultBytes: 2 * 1024 * 1024 }),
  ROLES_BY_PRIVILEGE: makeDescriptor('ROLES_BY_PRIVILEGE', 'PRIVILEGES', 'Reverse lookup of roles granting a functional privilege'),
  USERS_BY_PRIVILEGE: makeDescriptor('USERS_BY_PRIVILEGE', 'PRIVILEGES', 'Find users holding a functional privilege'),
  PRIVILEGES_BY_USER: makeDescriptor('PRIVILEGES_BY_USER', 'PRIVILEGES', 'List effective privileges held by a user', { maxArrayItems: 5000, maxResultBytes: 2 * 1024 * 1024 }),
  USER_ACCESS: makeDescriptor('USER_ACCESS', 'PRIVILEGES', 'Users who hold an access area (roles or privileges matching a keyword)', { timeoutMs: 30_000, maxArrayItems: 5000, maxResultBytes: 4 * 1024 * 1024 }),
  RISK_INFORMATION: makeDescriptor('RISK_INFORMATION', 'CONTROLS', 'Summarize Oracle Fusion risk incidents'),
  ACCESS_REQUESTS: makeDescriptor('ACCESS_REQUESTS', 'CONTROLS', 'Fetch Oracle Advanced Access Requests', { timeoutMs: 30_000 }),
  ADVANCED_CONTROLS: makeDescriptor('ADVANCED_CONTROLS', 'CONTROLS', 'List Oracle Advanced Controls'),
  CERTIFICATIONS_OVERVIEW: makeDescriptor('CERTIFICATIONS_OVERVIEW', 'CERTIFICATIONS', 'Summarize Access Certification campaigns'),
  CERTIFICATIONS_LIST: makeDescriptor('CERTIFICATIONS_LIST', 'CERTIFICATIONS', 'List Access Certification campaigns'),
  CERTIFICATION_DETAILS: makeDescriptor('CERTIFICATION_DETAILS', 'CERTIFICATIONS', 'Get details for a specific certification campaign'),
  CERTIFIER_WORKSHEET: makeDescriptor('CERTIFIER_WORKSHEET', 'CERTIFICATIONS', 'Retrieve worksheet rows for a certification campaign', { timeoutMs: 45_000, maxArrayItems: 5000, maxResultBytes: 4 * 1024 * 1024 }),
  CONTROLS_OVERVIEW: makeDescriptor('CONTROLS_OVERVIEW', 'CONTROLS', 'Summarize Advanced Controls catalog'),
  CONTROLS_LIST: makeDescriptor('CONTROLS_LIST', 'CONTROLS', 'List or filter Advanced Controls'),
  CONTROL_DETAILS: makeDescriptor('CONTROL_DETAILS', 'CONTROLS', 'Fetch details and incident count for a control'),
  INCIDENTS_LIST: makeDescriptor('INCIDENTS_LIST', 'CONTROLS', 'List incidents filtered by control/status/user/role', { maxArrayItems: 5000, maxResultBytes: 4 * 1024 * 1024 }),
  INCIDENT_DETAILS: makeDescriptor('INCIDENT_DETAILS', 'CONTROLS', 'Fetch details for a single risk incident'),
  ACCESS_CERTIFICATIONS: makeDescriptor('ACCESS_CERTIFICATIONS', 'CERTIFICATIONS', 'List Access Certification campaigns (legacy alias)'),
  REPORTS_LIST: makeDescriptor('REPORTS_LIST', 'REPORTS', 'List generated reports with category/type/status/format/date filters and execution rollups'),
  SECURITY_STATISTICS: makeDescriptor('SECURITY_STATISTICS', 'STATISTICS', 'Deterministic security metrics & population statistics from PostgreSQL', {
    validateParams: validateStatisticsParams,
    maxArrayItems: 5000,
    maxResultBytes: 2 * 1024 * 1024
  }),
  SECURITY_INSIGHT: makeDescriptor('SECURITY_INSIGHT', 'STATISTICS', 'Targeted security insights (privilege counts, custom roles, incident status, ranked users/roles, module users, security changes, SoD conflicts)', {
    timeoutMs: 30_000,
    maxArrayItems: 5000,
    maxResultBytes: 4 * 1024 * 1024
  }),
  UNIVERSAL_DATABASE_QUERY: makeDescriptor('UNIVERSAL_DATABASE_QUERY', 'SQL', 'Read-only Text-to-SQL database query engine', {
    timeoutMs: 30_000
  })
};

/**
 * Checks authorization strictly against authenticated server caller context.
 */
export function authorizeToolCall(
  descriptor: ToolDescriptor,
  caller: ToolCallerContext
): { authorized: boolean; reason?: string } {
  const role = String(caller.role || '').trim().toUpperCase();
  const permissions = Array.isArray(caller.permissions)
    ? caller.permissions.map((p) => String(p).trim().toUpperCase())
    : [];
  const isAdmin = caller.isAdmin === true || role === 'SITE_ADMIN';

  if (descriptor.deniedRoles.includes(role)) {
    return {
      authorized: false,
      reason: `Access denied: role "${role}" is not permitted to invoke Ask VEYRA tool "${descriptor.id}".`
    };
  }

  if (isAdmin || permissions.includes('ALL')) {
    return { authorized: true };
  }

  const hasRequired = descriptor.requiredPermissions.some((reqPerm) =>
    permissions.includes(reqPerm.toUpperCase())
  );
  if (!hasRequired) {
    return {
      authorized: false,
      reason: `Access denied: caller lacks required privilege (${descriptor.requiredPermissions.join(' or ')}) for tool "${descriptor.id}".`
    };
  }

  return { authorized: true };
}

/**
 * Central typed tool dispatcher used by the Ask VEYRA orchestrator and tests.
 */
export async function dispatchTool(request: DispatchToolRequest): Promise<ToolExecutionResult> {
  const toolId = String(request.toolId || '').trim();

  // 1. Allowlist enforcement
  if (!toolId || !Object.prototype.hasOwnProperty.call(TOOL_DESCRIPTORS, toolId)) {
    return makeRejectedResult(
      toolId || 'UNKNOWN_TOOL',
      request.params,
      'unsupported',
      `Unknown or non-allowlisted tool "${toolId}" rejected before execution.`
    );
  }
  const descriptor = TOOL_DESCRIPTORS[toolId];

  // 2. Server-side authorization check (never trusted from model params)
  if (request.caller) {
    const authz = authorizeToolCall(descriptor, request.caller);
    if (!authz.authorized) {
      return makeRejectedResult(toolId, request.params, 'denied', authz.reason || 'Access denied.');
    }
  }

  // 3. Input schema & injection validation before data access
  const baseValidation = validateBaseParams(request.params);
  if (!baseValidation.valid) {
    return makeRejectedResult(
      toolId,
      request.params,
      baseValidation.reason?.includes('SQL or function') ? 'unsupported' : 'failed',
      baseValidation.reason || 'Invalid tool parameters.'
    );
  }

  let validatedParams = baseValidation.sanitized;
  if (descriptor.validateParams) {
    const specificValidation = descriptor.validateParams(validatedParams);
    if (!specificValidation.valid) {
      return makeRejectedResult(
        toolId,
        request.params,
        'failed',
        specificValidation.reason || 'Invalid tool parameters.'
      );
    }
    validatedParams = specificValidation.sanitized;
  }

  const timeoutMs = request.timeoutMs ?? descriptor.timeoutMs;
  const maxResultBytes = request.maxResultBytes ?? descriptor.maxResultBytes;
  const maxArrayItems = request.maxArrayItems ?? descriptor.maxArrayItems;

  // 4. Execute with bounded timeout
  let timer: NodeJS.Timeout | undefined;
  try {
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`Tool "${toolId}" timed out after ${timeoutMs}ms.`));
      }, timeoutMs);
    });

    const rawResult = await Promise.race([descriptor.handler(validatedParams), timeoutPromise]);
    const normalizedResult: ToolExecutionResult = {
      ...rawResult,
      ...(rawResult.error ? { error: sanitizeErrorMessage(rawResult.error) } : {}),
      status: rawResult.status || (rawResult.integrationRequired ? 'unavailable' : rawResult.success ? 'success' : classifyFailureStatus(rawResult.error))
    };

    // 5. Bound payload size
    return boundToolResult(normalizedResult, maxResultBytes, maxArrayItems);
  } catch (err: any) {
    const safeMsg = sanitizeErrorMessage(err);
    return makeRejectedResult(toolId, validatedParams, classifyFailureStatus(safeMsg), safeMsg);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function listRegisteredToolDescriptors(): Array<{
  id: string;
  category: ToolDescriptor['category'];
  description: string;
  timeoutMs: number;
  requiredPermissions: string[];
  deniedRoles: string[];
}> {
  return Object.values(TOOL_DESCRIPTORS).map((d) => ({
    id: d.id,
    category: d.category,
    description: d.description,
    timeoutMs: d.timeoutMs,
    requiredPermissions: d.requiredPermissions,
    deniedRoles: d.deniedRoles
  }));
}
