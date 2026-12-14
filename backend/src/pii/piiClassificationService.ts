/**
 * PII Module — Centralized Field Classification
 * Story: BE-PII-002
 *
 * Builds a canonical lookup map from the field registry so that
 * any property name (field key, alias, or nested path) resolves
 * to the correct masking rule. Case-insensitive.
 *
 * Used by the masking engine and response serializer to classify
 * every field in an outbound JSON payload.
 */

import { piiPolicyService } from './piiPolicyService.js';
import type { PiiResolvedRule } from './piiTypes.js';

class PiiClassificationService {
  private lookupMap: Map<string, PiiResolvedRule> = new Map();
  private version = -1;

  /**
   * Rebuild the lookup map from the current policy snapshot.
   * Called once after policy load and again after any reload.
   */
  buildLookup(): void {
    const snapshot = piiPolicyService.getSnapshot();
    this.lookupMap.clear();

    for (const rule of snapshot.rules) {
      // Map the canonical field key
      this.lookupMap.set(rule.fieldKey.toLowerCase(), rule);

      // Map every alias
      for (const alias of rule.aliases) {
        const normalized = alias.toLowerCase().trim();
        if (normalized && !this.lookupMap.has(normalized)) {
          this.lookupMap.set(normalized, rule);
        }
      }
    }

    this.version = snapshot.policy.policyVersion;
    console.log(
      `[PII Classification] Lookup built — ${this.lookupMap.size} keys mapped, ` +
      `policy v${this.version}`
    );
  }

  /**
   * Resolve a property name or path segment to its masking rule.
   * Returns undefined if the field is not registered PII.
   */
  classify(fieldName: string): PiiResolvedRule | undefined {
    this.ensureFresh();
    return this.lookupMap.get(fieldName.toLowerCase().trim());
  }

  /**
   * Check whether a field name is registered PII.
   */
  isSensitive(fieldName: string): boolean {
    return this.classify(fieldName) !== undefined;
  }

  /**
   * Recursively classify and collect all PII fields found in an object.
   * Returns an array of { path, rule } for every sensitive field.
   */
  classifyObject(
    obj: unknown,
    parentPath = ''
  ): Array<{ path: string; rule: PiiResolvedRule }> {
    const results: Array<{ path: string; rule: PiiResolvedRule }> = [];
    if (obj === null || obj === undefined || typeof obj !== 'object') {
      return results;
    }

    if (Array.isArray(obj)) {
      for (let i = 0; i < obj.length; i++) {
        const itemPath = parentPath ? `${parentPath}[${i}]` : `[${i}]`;
        results.push(...this.classifyObject(obj[i], itemPath));
      }
      return results;
    }

    for (const [key, value] of Object.entries(obj)) {
      const currentPath = parentPath ? `${parentPath}.${key}` : key;
      const rule = this.classify(key);

      if (rule) {
        results.push({ path: currentPath, rule });
      }

      if (value !== null && typeof value === 'object') {
        results.push(...this.classifyObject(value, currentPath));
      }
    }

    return results;
  }

  /**
   * Get all registered lookup keys (for diagnostics).
   */
  getRegisteredKeys(): string[] {
    this.ensureFresh();
    return Array.from(this.lookupMap.keys());
  }

  getVersion(): number {
    return this.version;
  }

  private ensureFresh(): void {
    if (piiPolicyService.isReady() && piiPolicyService.getPolicyVersion() !== this.version) {
      this.buildLookup();
    }
  }
}

export const piiClassificationService = new PiiClassificationService();
