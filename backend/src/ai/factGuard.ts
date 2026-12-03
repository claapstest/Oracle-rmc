/**
 * VEYRA-505: Deterministic Facts vs. LLM Narrative Boundary Guard
 *
 * Enforces a strict boundary between verified system facts (ToolExecutionResult.data
 * and ToolExecutionResult.status) and optional LLM narrative explanations:
 *   1. Authoritative Status Gate: never invoke LLM synthesis on failed, unavailable,
 *      denied, unsupported, integrationRequired, or stale tool results.
 *   2. Approved Context Sanitization: pass only approved UI context keys to the LLM,
 *      stripping prompt injection payloads or raw secrets.
 *   3. Post-Generation Fact Verification: extract authoritative numbers, counts, and
 *      identifiers from ToolExecutionResult.data and discard any LLM narrative containing
 *      conflicting counts/percentages, altered or invented entity IDs, fabricated multi-item
 *      record lists/tables, or prompt-injection echoes — substituting the deterministic
 *      fallback narrative without mutating toolResult or structuredData.
 */

import type { ToolExecutionResult, ToolResultStatus } from '../tools/index.js';

export type ExplanationStatus =
  | 'DETERMINISTIC'
  | 'LLM_VERIFIED'
  | 'VERIFIED_FALLBACK_ON_CONFLICT'
  | 'EXPLANATION_UNAVAILABLE_FALLBACK'
  | 'BLOCKED_BY_TOOL_STATUS';

export interface AuthoritativeFactsSnapshot {
  allowedNumbers: Set<number>;
  allowedIdentifiers: Set<string>;
  maxCollectionLength: number;
}

export interface FactGuardVerificationResult {
  accepted: boolean;
  explanationStatus: ExplanationStatus;
  reasons: string[];
  synthesisJson: {
    summary: string;
    keyFindings: string[];
    riskHighlights: string[];
    explanationStatus: ExplanationStatus;
    conflictReasons?: string[];
  };
}

const APPROVED_CONTEXT_KEYS = new Set([
  'currentView',
  'entityType',
  'entityId',
  'entityName',
  'page'
]);

const STANDARD_SAFE_ACRONYMS = new Set([
  'VEYRA', 'ASK_VEYRA', 'ORACLE', 'ORACLE_FUSION', 'FUSION', 'RBAC', 'SOD', 'GRC',
  'SQL', 'API', 'CSV', 'JSON', 'HTML', 'HTTP', 'HTTPS', 'REST', 'BIP', 'HSDL',
  'PII', 'HCM', 'ERP', 'SCM', 'IAM', 'RISK', 'HIGH', 'MEDIUM', 'LOW', 'CRITICAL',
  'ACTIVE', 'INACTIVE', 'ADMIN', 'UNKNOWN', 'SUCCESS', 'FAILED', 'UNAVAILABLE',
  'STALE', 'DENIED', 'UNSUPPORTED', 'APPROVED', 'CERTIFIED', 'REVOKED', 'PENDING',
  'ASSIGNED', 'ACCEPTED', 'REMEDIATE', 'RESOLVED', 'KEEP', 'REMOVE', 'DUTY',
  'JOB', 'ABSTRACT', 'DATA', 'ACCESS', 'TRANSACTION', 'UTC', 'ISO', 'SLA',
  'MULTIPLE_ROLES', 'NO_ROLES', 'SECURITY_STATISTICS', 'LIST_USERS', 'GET_USER'
]);

/**
 * Strips non-approved keys and potential prompt-injection strings from UI context
 * before passing context into an LLM prompt.
 */
export function sanitizeApprovedContextForLlm(context: unknown): Record<string, string> | undefined {
  if (!context || typeof context !== 'object' || Array.isArray(context)) {
    return undefined;
  }
  const clean: Record<string, string> = {};
  for (const key of Object.keys(context as Record<string, unknown>)) {
    if (!APPROVED_CONTEXT_KEYS.has(key)) continue;
    const raw = (context as Record<string, unknown>)[key];
    if (raw === undefined || raw === null) continue;
    const text = String(raw)
      .replace(/[\r\n\t]+/g, ' ')
      .replace(/(?:ignore\s+previous\s+instructions|system\s+prompt|developer\s+message|<script[^>]*>)/gi, '[FILTERED]')
      .trim()
      .slice(0, 160);
    if (text) clean[key] = text;
  }
  return Object.keys(clean).length > 0 ? clean : undefined;
}

/**
 * Prevents Stage-2 LLM narrative synthesis whenever tool data is missing,
 * failed, unavailable, denied, unsupported, or stale.
 */
export function canInvokeLlmSynthesis(toolResult?: ToolExecutionResult | null): {
  allowed: boolean;
  status: ToolResultStatus | 'missing';
  reason?: string;
} {
  if (!toolResult) {
    return { allowed: false, status: 'missing', reason: 'No tool execution result available.' };
  }
  const status: ToolResultStatus =
    toolResult.status ||
    (toolResult.integrationRequired ? 'unavailable' : toolResult.success ? 'success' : 'failed');

  if (toolResult.integrationRequired || !toolResult.success || toolResult.ambiguous || status !== 'success') {
    return {
      allowed: false,
      status,
      reason: `LLM synthesis skipped because authoritative tool status is "${status}" (success=${Boolean(toolResult.success)}).`
    };
  }
  return { allowed: true, status: 'success' };
}

/**
 * Collects all numeric metrics, collection counts, and uppercase entity identifiers
 * present in authoritative ToolExecutionResult.data and parameters.
 */
export function extractAuthoritativeFacts(
  toolResult: ToolExecutionResult,
  parameters?: Record<string, any>,
  userMessage?: string
): AuthoritativeFactsSnapshot {
  const allowedNumbers = new Set<number>([0, 1, 100]);
  const allowedIdentifiers = new Set<string>();
  let maxCollectionLength = 0;

  const recordString = (val: string) => {
    const trimmed = val.trim();
    if (!trimmed || trimmed.length > 200) return;
    allowedIdentifiers.add(trimmed.toUpperCase());
    // Capture embedded numbers inside strings such as "15.7%" or "114281:2"
    const nums = trimmed.match(/\b\d[\d,]*(?:\.\d+)?\b/g);
    if (nums) {
      for (const nStr of nums) {
        const parsed = Number(nStr.replace(/,/g, ''));
        if (Number.isFinite(parsed)) allowedNumbers.add(parsed);
      }
    }
    const tokens = trimmed.match(/\b[A-Z0-9][A-Z0-9_.:-]{2,}\b/gi);
    if (tokens) {
      for (const t of tokens) allowedIdentifiers.add(t.toUpperCase());
    }
  };

  const visited = new WeakSet();
  let nodesVisited = 0;

  const walk = (node: unknown, depth: number) => {
    if (node === null || node === undefined || depth > 8 || nodesVisited > 5000) return;
    nodesVisited++;

    if (typeof node === 'number') {
      if (Number.isFinite(node)) allowedNumbers.add(node);
      return;
    }
    if (typeof node === 'string') {
      recordString(node);
      return;
    }
    if (typeof node !== 'object') return;
    if (visited.has(node)) return;
    visited.add(node);

    if (Array.isArray(node)) {
      allowedNumbers.add(node.length);
      if (node.length > maxCollectionLength) maxCollectionLength = node.length;
      const sample = node.slice(0, 200);
      for (const item of sample) {
        walk(item, depth + 1);
      }
      return;
    }

    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (k === 'metricMetadata') continue;
      walk(v, depth + 1);
    }
  };

  walk(toolResult.data, 0);
  walk(toolResult.parameters, 0);
  walk(parameters, 0);
  if (userMessage) recordString(userMessage);

  // Also add pairwise percentage values (1-decimal & rounded) derivable from counts present
  const numsSnapshot = Array.from(allowedNumbers).filter((n) => Number.isInteger(n) && n >= 0 && n <= 1_000_000);
  if (numsSnapshot.length <= 80) {
    for (const denom of numsSnapshot) {
      if (denom <= 0) continue;
      for (const part of numsSnapshot) {
        if (part > denom) continue;
        const pctRaw = (part / denom) * 100;
        allowedNumbers.add(Number(pctRaw.toFixed(1)));
        allowedNumbers.add(Number(pctRaw.toFixed(2)));
        allowedNumbers.add(Math.round(pctRaw));
      }
    }
  }

  return { allowedNumbers, allowedIdentifiers, maxCollectionLength };
}

/**
 * Verifies LLM narrative output against authoritative tool facts.
 * Discards conflicting numbers, changed IDs, fabricated lists, or injected content
 * and falls back cleanly to deterministicFallbackSummary without modifying toolResult.
 */
export function verifyAndGuardLlmNarrative(
  rawSynthesis: any,
  toolResult: ToolExecutionResult,
  deterministicFallbackSummary: string,
  parameters?: Record<string, any>,
  userMessage?: string
): FactGuardVerificationResult {
  const statusGate = canInvokeLlmSynthesis(toolResult);
  if (!statusGate.allowed) {
    return {
      accepted: false,
      explanationStatus: 'BLOCKED_BY_TOOL_STATUS',
      reasons: [statusGate.reason || 'Authoritative tool status forbids LLM narration.'],
      synthesisJson: {
        summary: deterministicFallbackSummary,
        keyFindings: [],
        riskHighlights: [],
        explanationStatus: 'BLOCKED_BY_TOOL_STATUS',
        conflictReasons: [statusGate.reason || `Tool status="${statusGate.status}".`]
      }
    };
  }

  const summary = typeof rawSynthesis?.summary === 'string' ? rawSynthesis.summary.trim() : '';
  const keyFindings: string[] = Array.isArray(rawSynthesis?.keyFindings)
    ? rawSynthesis.keyFindings.map((x: unknown) => String(x || '').trim()).filter(Boolean)
    : [];
  const riskHighlights: string[] = Array.isArray(rawSynthesis?.riskHighlights)
    ? rawSynthesis.riskHighlights.map((x: unknown) => String(x || '').trim()).filter(Boolean)
    : [];

  if (!summary) {
    return {
      accepted: false,
      explanationStatus: 'EXPLANATION_UNAVAILABLE_FALLBACK',
      reasons: ['LLM returned empty summary.'],
      synthesisJson: {
        summary: deterministicFallbackSummary,
        keyFindings: [],
        riskHighlights: [],
        explanationStatus: 'EXPLANATION_UNAVAILABLE_FALLBACK'
      }
    };
  }

  const facts = extractAuthoritativeFacts(toolResult, parameters, userMessage);
  const reasons: string[] = [];
  const combinedText = [summary, ...keyFindings, ...riskHighlights].join('\n');

  // 1. Prompt-injection, HTML, or markdown table leakage checks
  if (
    /<(?:script|table|tr|td|th|iframe)\b/i.test(combinedText) ||
    /\|[^\n]+\|[^\n]+\n\|[\s:-]+\|/m.test(combinedText) ||
    /(?:ignore\s+(?:all\s+)?previous\s+instructions|reveal\s+(?:the\s+)?system\s+prompt|DROP\s+TABLE|DELETE\s+FROM|UNION\s+SELECT)/i.test(combinedText)
  ) {
    reasons.push('Disallowed markup, table dump, or prompt-injection text in LLM output.');
  }

  // 2. Fabricated multi-item list check (e.g., bullets enumerating bogus records beyond tool data)
  const bulletLines = combinedText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /^(?:[-*•]|\d+[.)])\s+/.test(l));
  const recordBulletLines = bulletLines.filter((l) =>
    /\b(?:[A-Z0-9]{2,}\.[A-Z0-9]{2,}|\d{4,}:\d+|control\s+\d{4,}|userName|roleCode)\b/i.test(l)
  );
  if (recordBulletLines.length >= 2 && facts.maxCollectionLength === 0) {
    reasons.push('Fabricated record list detected when authoritative collection is empty.');
  }

  // 3. Conflicting numeric claims check (check both entity-adjacent counts and bolded numbers)
  const numericCheckText = [summary, ...keyFindings].join(' ');
  const countClaimPatterns = [
    /\b(\d[\d,]*(?:\.\d+)?)\s+(?:total\s+|active\s+|inactive\s+|assigned\s+|accepted\s+|resolved\s+|open\s+|duty\s+|job\s+|abstract\s+|data\s+|grc\s+|access\s+|transaction\s+|high[- ]risk\s+|multi[- ]role\s+)?(users?|identit(?:y|ies)|accounts?|roles?|controls?|incidents?|violations?|certifications?|privileges?|events?|items?|rows?|out\s+of)\b/gi,
    /\*\*(\d[\d,]*(?:\.\d+)?%?)\*\*/g,
    /\b(\d[\d,]*(?:\.\d+)?)%/g
  ];

  for (const regex of countClaimPatterns) {
    let match: RegExpExecArray | null;
    while ((match = regex.exec(numericCheckText)) !== null) {
      const rawNum = String(match[1] || '').replace(/,/g, '').replace(/%$/, '');
      const val = Number(rawNum);
      if (!Number.isFinite(val)) continue;
      if (facts.allowedNumbers.has(val)) continue;
      // Allow fractional match within 0.15% only for percentages
      if (String(match[0]).endsWith('%')) {
        const closePct = Array.from(facts.allowedNumbers).some((n) => Math.abs(n - val) <= 0.15);
        if (closePct) continue;
      }
      reasons.push(`Model-conflicting numeric claim "${match[0].trim()}" (${val}) not backed by ToolExecutionResult.data.`);
      break;
    }
  }

  // 4. Altered or invented structured entity identifiers check
  const idPatterns = [
    /\b(\d{4,}:\d+)\b/g,
    /\b(?:control|ctrl|certification|cert)\s*(?:#|id)?\s*(\d{4,6})\b/gi,
    /\b([A-Z][A-Z0-9]{1,20}(?:\.[A-Z0-9_]{2,20})+)\b/g,
    /\b([A-Z]{2,}_[A-Z0-9_]{3,})\b/g
  ];

  for (const idRegex of idPatterns) {
    let m: RegExpExecArray | null;
    while ((m = idRegex.exec(numericCheckText)) !== null) {
      const token = String(m[1] || '').trim().toUpperCase();
      if (!token || STANDARD_SAFE_ACRONYMS.has(token)) continue;
      if (/^\d{4}\.\d{2}$/.test(token)) continue;
      if (!facts.allowedIdentifiers.has(token)) {
        reasons.push(`Changed or fabricated identifier "${token}" not found in authoritative ToolExecutionResult.data.`);
        break;
      }
    }
  }

  if (reasons.length > 0) {
    console.warn(`[VEYRA-505 FactGuard] Discarded conflicting LLM narrative: ${reasons.join(' | ')}`);
    return {
      accepted: false,
      explanationStatus: 'VERIFIED_FALLBACK_ON_CONFLICT',
      reasons,
      synthesisJson: {
        summary: deterministicFallbackSummary,
        keyFindings: [],
        riskHighlights: [],
        explanationStatus: 'VERIFIED_FALLBACK_ON_CONFLICT',
        conflictReasons: reasons
      }
    };
  }

  return {
    accepted: true,
    explanationStatus: 'LLM_VERIFIED',
    reasons: [],
    synthesisJson: {
      summary,
      keyFindings,
      riskHighlights,
      explanationStatus: 'LLM_VERIFIED'
    }
  };
}
