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
