/**
 * PII Module — Policy Service
 * Story: BE-PII-001
 *
 * Loads and validates the global PII policy at startup.
 * Exposes an immutable snapshot that the masking engine and
 * response serializer consume. Business APIs must not serve
 * data until isReady() returns true.
 */

import {
  loadGlobalPolicy,
  loadFieldRegistry,
  loadResolvedRules,
} from './piiRepository.js';
import type { PiiPolicySnapshot, PiiResolvedRule } from './piiTypes.js';

class PiiPolicyService {
  private snapshot: PiiPolicySnapshot | null = null;
  private ready = false;
  private initError: string | null = null;

  async initialize(): Promise<void> {
    try {
      const policy = await loadGlobalPolicy();
      if (!policy) {
        this.initError = 'Global PII policy row not found in database';
        console.error(`[PII] FATAL: ${this.initError}`);
        return;
      }

      if (!policy.enforcementEnabled) {
        this.initError = 'PII enforcement is disabled — this should be impossible (DB constraint)';
        console.error(`[PII] FATAL: ${this.initError}`);
        return;
      }

      const fields = await loadFieldRegistry();
      if (fields.length === 0) {
        this.initError = 'PII field registry is empty — no fields to protect';
        console.error(`[PII] FATAL: ${this.initError}`);
        return;
      }

      const rules = await loadResolvedRules();

      const mandatoryFields = fields.filter((f) => f.mandatory);
      const fieldsWithRules = new Set(rules.map((r) => r.fieldKey));
      const missingRules = mandatoryFields.filter((f) => !fieldsWithRules.has(f.fieldKey));
      if (missingRules.length > 0) {
        this.initError = `Mandatory fields missing masking rules: ${missingRules.map((f) => f.fieldKey).join(', ')}`;
        console.error(`[PII] FATAL: ${this.initError}`);
        return;
      }

      this.snapshot = Object.freeze({
        policy,
        fields,
        rules,
        loadedAt: new Date().toISOString(),
      }) as PiiPolicySnapshot;

      this.ready = true;
      this.initError = null;

      console.log(
        `[PII] Policy loaded — version=${policy.policyVersion}, ` +
        `fields=${fields.length}, rules=${rules.length}`
      );
    } catch (err: any) {
      this.initError = err?.message || 'Unknown error loading PII policy';
      console.error(`[PII] FATAL: Failed to load PII policy: ${this.initError}`);
    }
  }

  isReady(): boolean {
    return this.ready;
  }

  getSnapshot(): PiiPolicySnapshot {
    if (!this.snapshot) {
      throw new Error('PII policy not loaded — business APIs must not serve data');
    }
    return this.snapshot;
  }

  getError(): string | null {
    return this.initError;
  }

  getPolicyVersion(): number {
    return this.snapshot?.policy.policyVersion ?? -1;
  }

  getRuleForField(fieldKey: string): PiiResolvedRule | undefined {
    return this.snapshot?.rules.find((r) => r.fieldKey === fieldKey);
  }

  async reload(): Promise<void> {
    await this.initialize();
  }

  getHealthStatus(): {
    status: string;
    policyVersion: number;
    registeredFields: number;
    configuredRules: number;
    lastLoaded: string | null;
    error: string | null;
  } {
    return {
      status: this.ready ? 'HEALTHY' : 'UNAVAILABLE',
      policyVersion: this.snapshot?.policy.policyVersion ?? -1,
      registeredFields: this.snapshot?.fields.length ?? 0,
      configuredRules: this.snapshot?.rules.length ?? 0,
      lastLoaded: this.snapshot?.loadedAt ?? null,
      error: this.initError,
    };
  }
}

export const piiPolicyService = new PiiPolicyService();
