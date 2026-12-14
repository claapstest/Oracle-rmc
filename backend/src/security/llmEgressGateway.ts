/**
 * VEYRA-604: Central LLM Egress Gateway, Prompt-Data Classifier & Residency Controls
 *
 * All outbound LLM HTTP completions (Stage-1 NLU, Stage-2 Reasoning, Text-to-SQL,
 * Grounded Answer Synthesis) MUST pass through this gateway so that:
 *   1. Provider endpoint allowlist & HTTPS residency rules are enforced centrally.
 *   2. Runtime mode (`DISABLED` | `RESTRICTED` | `APPROVED`) cleanly governs egress.
 *      - DISABLED: Zero outbound LLM calls; callers degrade deterministically.
 *      - RESTRICTED: Redacts emails/personal markers, blocks raw audit payloads & raw JSON.
 *      - APPROVED: Standard enterprise mode with secret/credential & restricted-key scrubbing.
 *   3. Sensitive markers (Bearer tokens, API keys, private keys, DB connection strings,
 *      password hashes, SSN-like tokens, raw_payload/raw_incidents) are redacted or
 *      blocked before egress.
 *   4. Egress telemetry & errors never log API keys, raw prompts, or raw restricted records.
 */

import axios from 'axios';
import { config, DEFAULT_LLM_MODEL } from '../config.js';
import { redactForAuditLog } from './auditRedaction.js';

export type LlmEgressMode = 'DISABLED' | 'RESTRICTED' | 'APPROVED';
export type LlmCallPurpose = 'NLU_INTENT' | 'REASONING_SYNTHESIS' | 'TEXT_TO_SQL' | 'GROUNDED_SYNTHESIS';

export interface LlmEgressPolicyStatus {
  mode: LlmEgressMode;
  provider: string;
  endpoint: string;
  model: string;
  approvedRegion: string;
  retentionPolicy: string;
  trainingAllowed: false;
  apiKeyConfigured: boolean;
  enabled: boolean;
}

export interface OutboundSanitizationResult {
  blocked: boolean;
  blockReason?: string;
  redactionCount: number;
  sanitizedMessages: Array<{ role: string; content: string }>;
}

export class LlmEgressPolicyError extends Error {
  public readonly code: 'LLM_DISABLED' | 'UNAPPROVED_ENDPOINT' | 'BLOCKED_SENSITIVE_DATA';
  constructor(
    code: 'LLM_DISABLED' | 'UNAPPROVED_ENDPOINT' | 'BLOCKED_SENSITIVE_DATA',
    message: string
  ) {
    super(message);
    this.name = 'LlmEgressPolicyError';
    this.code = code;
  }
}

const DEFAULT_ALLOWED_HOSTS = new Set([
  'api.together.xyz',
  'api.groq.com'
]);

export function getLlmEgressMode(): LlmEgressMode {
  const raw = String(process.env.LLM_EGRESS_MODE || 'APPROVED').trim().toUpperCase();
  if (raw === 'DISABLED' || raw === 'OFF' || raw === 'FALSE') return 'DISABLED';
  if (raw === 'RESTRICTED' || raw === 'STRICT') return 'RESTRICTED';
  return 'APPROVED';
}

export function getLlmEgressPolicy(): LlmEgressPolicyStatus {
  const mode = getLlmEgressMode();
  const endpoint = config.llmEndpoint || 'https://api.together.xyz/v1/chat/completions';
  const model = config.togetherModel || config.groqModel || DEFAULT_LLM_MODEL;
  const apiKey = config.togetherApiKey || config.groqApiKey || '';

  return {
    mode,
    provider: endpoint.includes('groq.com') ? 'Groq' : 'Together AI',
    endpoint,
    model,
    approvedRegion: String(process.env.LLM_APPROVED_REGION || 'US').trim().toUpperCase(),
    retentionPolicy: 'ZERO_DATA_RETENTION_REQUIRED',
    trainingAllowed: false,
    apiKeyConfigured: Boolean(apiKey),
    enabled: mode !== 'DISABLED' && Boolean(apiKey)
  };
}

export function validateApprovedLlmEndpoint(endpointUrl: string): {
  approved: boolean;
  host?: string;
  reason?: string;
} {
  let parsed: URL;
  try {
    parsed = new URL(endpointUrl);
  } catch {
    return { approved: false, reason: 'Malformed LLM endpoint URL.' };
  }

  if (parsed.protocol !== 'https:') {
    return { approved: false, host: parsed.hostname, reason: 'Only HTTPS endpoints are permitted for LLM egress.' };
  }

  const customAllowlist = String(process.env.LLM_APPROVED_ENDPOINTS || '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  const allowedHosts = new Set([...DEFAULT_ALLOWED_HOSTS, ...customAllowlist]);

  if (!allowedHosts.has(parsed.hostname.toLowerCase())) {
    return {
      approved: false,
      host: parsed.hostname,
      reason: `LLM endpoint host "${parsed.hostname}" is not in approved provider/residency allowlist.`
    };
  }

  return { approved: true, host: parsed.hostname };
}

/**
 * Redacts credentials, tokens, private keys, DB connection strings, restricted
 * JSON fields, and (in RESTRICTED mode) personal emails/audit dumps prior to egress.
 */
export function sanitizeOutboundLlmMessages(
  messages: Array<{ role: string; content: string }>,
  mode: LlmEgressMode = getLlmEgressMode()
): OutboundSanitizationResult {
  let redactionCount = 0;
  const sanitizedMessages: Array<{ role: string; content: string }> = [];

  for (const msg of messages) {
    const role = String(msg?.role || 'user');
    let text = String(msg?.content || '');

    // Reject explicit full-dump audit vault raw records if submitted to non-system message
    if (role !== 'system' && /"raw_payload"\s*:|"raw_incidents"\s*:/i.test(text) && mode === 'RESTRICTED') {
      return {
        blocked: true,
        blockReason: 'Blocked restricted raw Oracle audit/incident payload in RESTRICTED LLM egress mode.',
        redactionCount: redactionCount + 1,
        sanitizedMessages: []
      };
    }

    const rules: Array<[RegExp, string]> = [
      [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY]'],
      [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [REDACTED_TOKEN]'],
      [/\b(?:sk|tgp_v1|gsk|eyJ)[A-Za-z0-9._-]{12,}/g, '[REDACTED_API_KEY]'],
      [/postgres(?:ql)?:\/\/[^\s"'`]+/gi, 'postgresql://[REDACTED_URI]'],
      [/(?:password|passwd|secret|api_key|apikey|access_token|refresh_token|oracle_password|encryption_key)\s*[:=]\s*["']?[^\s"',}]+["']?/gi, '[REDACTED_CREDENTIAL]'],
      [/\b\d{3}-\d{2}-\d{4}\b/g, '[REDACTED_GOV_ID]'],
      [/("(?:passwordHash|password_hash|sessionSecret|session_secret|private_pem|encryptionKey|encryption_key|raw_payload|raw_incidents)"\s*:\s*)(?:"[^"]*"|\{[^}]*\})/gi, '$1"[REDACTED_RESTRICTED]"']
    ];

    if (mode === 'RESTRICTED' && role !== 'system') {
      rules.push([/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[REDACTED_EMAIL]']);
    }

    for (const [pattern, replacement] of rules) {
      text = text.replace(pattern, () => {
        redactionCount++;
        return replacement;
      });
    }

    sanitizedMessages.push({ role, content: text });
  }

  return {
    blocked: false,
    redactionCount,
    sanitizedMessages
  };
}

export function sanitizeLlmError(err: any): string {
  const raw = String(err?.message || 'LLM provider call failed');
  return raw
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/\b(?:sk|tgp_v1|gsk)[A-Za-z0-9._-]{8,}/g, '[REDACTED_KEY]')
    .slice(0, 260);
}

/**
 * Central approved outbound completion dispatcher.
 */
export async function invokeApprovedLlmCompletion(request: {
  purpose: LlmCallPurpose;
  model?: string;
  messages: Array<{ role: string; content: string }>;
  response_format?: { type: string };
  temperature?: number;
  max_tokens?: number;
  timeoutMs?: number;
}): Promise<any> {
  const start = Date.now();
  const policy = getLlmEgressPolicy();

  if (policy.mode === 'DISABLED') {
    throw new LlmEgressPolicyError(
      'LLM_DISABLED',
      'Outbound LLM calls are disabled by security policy (LLM_EGRESS_MODE=DISABLED).'
    );
  }

  const apiKey = config.togetherApiKey || config.groqApiKey;
  if (!apiKey) {
    throw new LlmEgressPolicyError(
      'LLM_DISABLED',
      'LLM API key is not configured; using deterministic local path.'
    );
  }

  const endpoint = config.llmEndpoint || policy.endpoint;
  const endpointCheck = validateApprovedLlmEndpoint(endpoint);
  if (!endpointCheck.approved) {
    throw new LlmEgressPolicyError(
      'UNAPPROVED_ENDPOINT',
      endpointCheck.reason || 'Unapproved LLM egress endpoint blocked.'
    );
  }

  const sanitized = sanitizeOutboundLlmMessages(request.messages, policy.mode);
  if (sanitized.blocked) {
    console.warn(
      `[LLMEgressGateway] BLOCKED outbound call purpose=${request.purpose} mode=${policy.mode} host=${endpointCheck.host} reason=${sanitized.blockReason}`
    );
    throw new LlmEgressPolicyError(
      'BLOCKED_SENSITIVE_DATA',
      sanitized.blockReason || 'Outbound prompt contained blocked restricted data.'
    );
  }

  const resolvedModel = request.model || policy.model;
  const payload = {
    model: resolvedModel,
    messages: sanitized.sanitizedMessages,
    ...(request.response_format ? { response_format: request.response_format } : {}),
    temperature: request.temperature ?? 0.1,
    max_tokens: request.max_tokens ?? 800
  };

  try {
    const response = await axios.post(endpoint, payload, {
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      timeout: request.timeoutMs ?? 25000
    });

    // Safe metadata-only egress log (no prompt bodies, secrets, or restricted rows)
    console.log(
      `[LLMEgressGateway] purpose=${request.purpose} mode=${policy.mode} region=${policy.approvedRegion} host=${endpointCheck.host} model=${resolvedModel} redactions=${sanitized.redactionCount} latency=${Date.now() - start}ms`
    );
    return response;
  } catch (err: any) {
    // Preserve response property for downstream model-fallback detection while sanitizing message
    const safeMsg = sanitizeLlmError(err);
    const wrapped: any = new Error(safeMsg);
    wrapped.response = err?.response
      ? {
          status: err.response.status,
          data: redactForAuditLog(err.response.data)
        }
      : undefined;
    throw wrapped;
  }
}
