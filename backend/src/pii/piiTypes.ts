/**
 * PII Module — Shared Types
 * Story: BE-PII-001
 */

export type MaskingType = 'FULL' | 'PARTIAL' | 'EMAIL';
export type FieldCategory = 'IDENTITY' | 'FINANCIAL' | 'CONTACT' | 'GOVERNMENT' | 'EMPLOYMENT';
export type FieldDataType = 'STRING' | 'EMAIL' | 'PHONE' | 'NUMERIC' | 'ADDRESS';

export interface PiiGlobalPolicy {
  id: string;
  policyName: string;
  enforcementEnabled: boolean;
  policyVersion: number;
  description: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PiiFieldRegistryEntry {
  id: string;
  fieldKey: string;
  displayName: string;
  category: FieldCategory;
  aliases: string[];
  dataType: FieldDataType;
  mandatory: boolean;
  description: string | null;
}

export interface PiiFieldRule {
  id: string;
  registryId: string;
  maskingType: MaskingType;
  maskCharacter: string;
  visiblePrefix: number;
  visibleSuffix: number;
}

export interface PiiResolvedRule extends PiiFieldRule {
  fieldKey: string;
  aliases: string[];
  category: FieldCategory;
  dataType: FieldDataType;
  mandatory: boolean;
}

export interface PiiPolicySnapshot {
  policy: PiiGlobalPolicy;
  fields: PiiFieldRegistryEntry[];
  rules: PiiResolvedRule[];
  loadedAt: string;
}
