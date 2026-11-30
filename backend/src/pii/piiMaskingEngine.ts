/**
 * PII Module — Generic Masking Engine
 * Story: BE-PII-003
 *
 * Transforms PII values according to their masking rules.
 * Three strategies: FULL, PARTIAL, EMAIL.
 *
 * - Never mutates the original object
 * - Never returns an unmasked value on error (fails closed)
 * - Same engine used by production responses and admin preview
 */

import { piiClassificationService } from './piiClassificationService.js';
import type { PiiResolvedRule, MaskingType } from './piiTypes.js';

const DEFAULT_MASK_CHAR = '*';

/**
 * Mask a single value using the given rule.
 */
export function maskValue(value: unknown, rule: PiiResolvedRule): string {
  if (value === null || value === undefined) return '';
  const str = String(value).trim();
  if (str.length === 0) return '';

  switch (rule.maskingType) {
    case 'FULL':
      return maskFull(str, rule.maskCharacter || DEFAULT_MASK_CHAR);
    case 'PARTIAL':
      return maskPartial(str, rule.maskCharacter || DEFAULT_MASK_CHAR, rule.visiblePrefix, rule.visibleSuffix);
    case 'EMAIL':
      return maskEmail(str, rule.maskCharacter || DEFAULT_MASK_CHAR);
    default:
      return maskFull(str, rule.maskCharacter || DEFAULT_MASK_CHAR);
  }
}

/**
 * FULL: Replace every character with mask character.
 * "123 Main St" → "***********"
 */
export function maskFull(value: string, maskChar: string): string {
  return maskChar.repeat(value.length);
}

/**
 * PARTIAL: Keep visiblePrefix chars at start and visibleSuffix chars at end.
 * "123-45-6789" with prefix=0, suffix=4 → "*******6789"
 * "ABCDE12345" with prefix=2, suffix=3 → "AB*****345"
 */
export function maskPartial(
  value: string,
  maskChar: string,
  visiblePrefix: number,
  visibleSuffix: number
): string {
  const len = value.length;
  const safePrefix = Math.max(0, Math.min(visiblePrefix, len));
  const safeSuffix = Math.max(0, Math.min(visibleSuffix, len - safePrefix));
  const maskedLength = len - safePrefix - safeSuffix;

  if (maskedLength <= 0) {
    return maskChar.repeat(len);
  }

  const start = value.slice(0, safePrefix);
  const end = value.slice(len - safeSuffix || len);
  const middle = maskChar.repeat(maskedLength);

  return safeSuffix > 0 ? start + middle + end : start + middle;
}

/**
 * EMAIL: Mask the local part, keep first char and domain.
 * "john.doe@example.com" → "j***@example.com"
 * Falls back to FULL mask if no @ found.
 */
export function maskEmail(value: string, maskChar: string): string {
  const atIndex = value.lastIndexOf('@');
  if (atIndex <= 0) {
    return maskFull(value, maskChar);
  }

  const local = value.slice(0, atIndex);
  const domain = value.slice(atIndex);
  const firstChar = local[0];
  const maskedLocal = firstChar + maskChar.repeat(local.length - 1);

  return maskedLocal + domain;
}

/**
 * Deep-clone an object and mask all PII fields in-place on the clone.
 * The original object is never mutated.
 */
export function maskObject<T>(obj: T): T {
  if (obj === null || obj === undefined) return obj;
  if (typeof obj !== 'object') return obj;

  let clone: T;
  try {
    clone = structuredClone(obj);
  } catch {
    clone = JSON.parse(JSON.stringify(obj));
  }
  applyMasking(clone);
  return clone;
}

function applyMasking(obj: any): void {
  if (obj === null || obj === undefined || typeof obj !== 'object') return;

  if (Array.isArray(obj)) {
    for (const item of obj) {
      applyMasking(item);
    }
    return;
  }

  for (const key of Object.keys(obj)) {
    const value = obj[key];
    const rule = piiClassificationService.classify(key);

    if (rule && value !== null && value !== undefined) {
      if (Array.isArray(value)) {
        obj[key] = value.map((item) =>
          item !== null && item !== undefined ? maskValue(item, rule) : item
        );
      } else if (typeof value === 'object') {
        applyMasking(value);
      } else {
        obj[key] = maskValue(value, rule);
      }
    } else if (value !== null && typeof value === 'object') {
      applyMasking(value);
    }
  }
}
