/**
 * Zero-dependency recursive redaction helper for audit logs, SQL traces,
 * and tool telemetry (VEYRA-202 / VEYRA-503).
 */

export const DEFAULT_REDACT_KEYS = [
  'password',
  'passwordHash',
  'token',
  'accessToken',
  'refreshToken',
  'secret',
  'sessionSecret',
  'apiKey',
  'authorization',
  'credentials',
  'privateKey',
  'encryptionKey'
];

export function redactForAuditLog(value: unknown, extraKeys: string[] = []): any {
  const redactSet = new Set([...DEFAULT_REDACT_KEYS, ...extraKeys].map((k) => k.toLowerCase()));
  const seen = new WeakSet();

  const walk = (v: unknown): any => {
    if (v === null || v === undefined) return v;
    if (typeof v === 'string') return v.length > 500 ? `${v.slice(0, 500)}...[truncated]` : v;
    if (typeof v !== 'object') return v;
    if (seen.has(v)) return '[Circular]';
    seen.add(v);

    if (Array.isArray(v)) {
      return v.slice(0, 25).map(walk);
    }

    const out: Record<string, any> = {};
    for (const [k, val] of Object.entries(v as Record<string, any>)) {
      if (redactSet.has(k.toLowerCase())) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = walk(val);
      }
    }
    return out;
  };

  return walk(value);
}

/**
 * Scrubs connection-string passwords, Bearer tokens, API keys, and stack traces
 * from error messages before they are logged or returned in API/tool payloads.
 */
export function sanitizeErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err || 'Operation failed.');
  return raw
    .replace(/postgres(?:ql)?:\/\/[^\s"'`]+/gi, 'postgresql://[REDACTED]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/\b(?:sk|tgp_v1|gsk)[A-Za-z0-9._-]{8,}/g, '[REDACTED_KEY]')
    .replace(/(?:password|secret|token|api_key|apikey)\s*[:=]\s*["']?[^\s"',}]+["']?/gi, '[REDACTED_CREDENTIAL]')
    .split(/\r?\n\s+at\s+/)[0]
    .slice(0, 300);
}
