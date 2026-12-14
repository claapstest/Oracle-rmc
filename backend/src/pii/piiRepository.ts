/**
 * PII Module — Database Repository
 * Story: BE-PII-001
 *
 * Reads the global policy, field registry and rules from PostgreSQL.
 */

import { query } from '../db.js';
import type {
  PiiGlobalPolicy,
  PiiFieldRegistryEntry,
  PiiResolvedRule,
} from './piiTypes.js';

export async function loadGlobalPolicy(): Promise<PiiGlobalPolicy | null> {
  const result = await query<any>(
    `SELECT id, policy_name, enforcement_enabled, policy_version,
            description, created_at, updated_at
     FROM pii_global_policy
     WHERE policy_name = 'VEYRA_GLOBAL_PII_POLICY'
     LIMIT 1`
  );
  const row = result.rows[0];
  if (!row) return null;
  return {
    id: row.id,
    policyName: row.policy_name,
    enforcementEnabled: row.enforcement_enabled,
    policyVersion: row.policy_version,
    description: row.description,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function loadFieldRegistry(): Promise<PiiFieldRegistryEntry[]> {
  const result = await query<any>(
    `SELECT id, field_key, display_name, category, aliases, data_type,
            mandatory, description
     FROM pii_field_registry
     ORDER BY field_key`
  );
  return result.rows.map((row: any) => ({
    id: row.id,
    fieldKey: row.field_key,
    displayName: row.display_name,
    category: row.category,
    aliases: row.aliases || [],
    dataType: row.data_type,
    mandatory: row.mandatory,
    description: row.description,
  }));
}

export async function loadResolvedRules(): Promise<PiiResolvedRule[]> {
  const result = await query<any>(
    `SELECT r.id, r.registry_id, r.masking_type, r.mask_character,
            r.visible_prefix, r.visible_suffix,
            f.field_key, f.aliases, f.category, f.data_type, f.mandatory
     FROM pii_field_rules r
     JOIN pii_field_registry f ON f.id = r.registry_id
     ORDER BY f.field_key`
  );
  return result.rows.map((row: any) => ({
    id: row.id,
    registryId: row.registry_id,
    maskingType: row.masking_type,
    maskCharacter: row.mask_character,
    visiblePrefix: row.visible_prefix,
    visibleSuffix: row.visible_suffix,
    fieldKey: row.field_key,
    aliases: row.aliases || [],
    category: row.category,
    dataType: row.data_type,
    mandatory: row.mandatory,
  }));
}
