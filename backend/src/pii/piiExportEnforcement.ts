/**
 * PII Module — Exports, Logs and Background Job Enforcement
 * Story: BE-PII-007
 *
 * Covers data paths that bypass res.json() and therefore skip
 * the piiEnforcementMiddleware:
 *
 *   1. Report/export downloads (res.send with CSV/JSON/text content)
 *   2. Log and error message sanitization
 *   3. Cached data masking helper
 *   4. Background job output masking
 *
 * Each function uses the same masking engine as production API responses.
 */

import { piiPolicyService } from './piiPolicyService.js';
import { piiClassificationService } from './piiClassificationService.js';
import { maskValue, maskObject } from './piiMaskingEngine.js';
import type { PiiResolvedRule } from './piiTypes.js';

/**
 * Mask PII in a CSV string. Parses rows, masks columns whose header
 * matches a registered PII field, and returns the masked CSV.
 */
export function maskCsvContent(csvText: string): string {
  if (!piiPolicyService.isReady()) return '';

  const lines = csvText.split('\n');
  if (lines.length === 0) return csvText;

  const headerLine = lines[0];
  const headers = parseCsvRow(headerLine);

  const columnRules: (PiiResolvedRule | undefined)[] = headers.map((h) =>
    piiClassificationService.classify(h.trim())
  );

  const hasPii = columnRules.some((r) => r !== undefined);
  if (!hasPii) return csvText;

  const maskedLines: string[] = [headerLine];

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) {
      maskedLines.push(line);
      continue;
    }

    const cells = parseCsvRow(line);
    const maskedCells = cells.map((cell, idx) => {
      const rule = columnRules[idx];
      if (rule && cell.trim()) {
        return maskValue(cell, rule);
      }
      return cell;
    });

    maskedLines.push(maskedCells.map(escapeCsvCell).join(','));
  }

  return maskedLines.join('\n');
}

/**
 * Mask PII in a JSON string (e.g. report content stored as text).
 * Parses, masks, re-serializes.
 */
export function maskJsonContent(jsonText: string): string {
  if (!piiPolicyService.isReady()) return '{}';

  try {
    const parsed = JSON.parse(jsonText);
    const masked = maskObject(parsed);
    return JSON.stringify(masked);
  } catch {
    return jsonText;
  }
}

/**
 * Mask PII in an array of record objects (report data rows,
 * background job output, cached query results).
 */
export function maskRecords<T>(records: T[]): T[] {
  if (!piiPolicyService.isReady()) return [];
  return records.map((r) => maskObject(r));
}

/**
 * Mask PII in a single record object.
 */
export function maskRecord<T>(record: T): T {
  if (!piiPolicyService.isReady()) {
    throw new Error('PII policy not loaded — cannot serve data');
  }
  return maskObject(record);
}

/**
 * Sanitize a log/error message by redacting any recognized PII field values.
 * Scans for patterns like key=value or "key":"value" and masks matching values.
 */
export function sanitizeLogMessage(message: string): string {
  if (!piiPolicyService.isReady() || !message) return message;

  let sanitized = message;

  const snapshot = piiPolicyService.getSnapshot();
  for (const rule of snapshot.rules) {
    const allKeys = [rule.fieldKey, ...rule.aliases];
    for (const key of allKeys) {
      // Match key=value patterns (log format)
      const kvPattern = new RegExp(
        `(${escapeRegex(key)})\\s*[=:]\\s*([^\\s,;}"']+)`,
        'gi'
      );
      sanitized = sanitized.replace(kvPattern, (_match, k, val) => {
        return `${k}=${maskValue(val, rule)}`;
      });

      // Match "key":"value" patterns (JSON in logs)
      const jsonPattern = new RegExp(
        `("${escapeRegex(key)}"\\s*:\\s*")([^"]+)(")`,
        'gi'
      );
      sanitized = sanitized.replace(jsonPattern, (_match, pre, val, post) => {
        return `${pre}${maskValue(val, rule)}${post}`;
      });
    }
  }

  return sanitized;
}

/**
 * Mask download content based on format.
 * Call this before res.send() on report downloads.
 */
export function maskDownloadContent(content: string | Buffer, format: string): string | Buffer {
  if (!piiPolicyService.isReady()) {
    throw new Error('PII policy not loaded — cannot serve download');
  }

  const fmt = format.toUpperCase();
  const text = typeof content === 'string' ? content : content.toString('utf-8');

  switch (fmt) {
    case 'CSV':
      return maskCsvContent(text);
    case 'JSON':
      return maskJsonContent(text);
    default:
      return content;
  }
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function parseCsvRow(line: string): string[] {
  const cells: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < line.length && line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      cells.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current);
  return cells;
}

function escapeCsvCell(value: string): string {
  if (value.includes(',') || value.includes('"') || value.includes('\n')) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
