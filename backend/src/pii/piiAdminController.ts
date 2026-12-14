/**
 * PII Module — Configuration and Audit Admin APIs
 * Story: BE-PII-006
 *
 * GET  /api/admin/pii/policy        — Global policy status
 * GET  /api/admin/pii/fields        — Paginated field registry with rules
 * POST /api/admin/pii/fields        — Register a new PII field + rule
 * PUT  /api/admin/pii/fields/:fieldKey/rule — Update a masking rule
 * DELETE /api/admin/pii/fields/:fieldKey    — Delete a non-mandatory PII field + rule
 * GET  /api/admin/pii/audit         — Configuration change history
 * GET  /api/admin/pii/health        — Enforcement health status
 */

import type { Request, Response } from 'express';
import { query } from '../db.js';
import { piiPolicyService } from './piiPolicyService.js';
import type { MaskingType, FieldCategory, FieldDataType } from './piiTypes.js';

const VALID_MASKING_TYPES: MaskingType[] = ['FULL', 'PARTIAL', 'EMAIL'];
const VALID_CATEGORIES: FieldCategory[] = ['IDENTITY', 'FINANCIAL', 'CONTACT', 'GOVERNMENT', 'EMPLOYMENT'];
const VALID_DATA_TYPES: FieldDataType[] = ['STRING', 'EMAIL', 'PHONE', 'NUMERIC', 'ADDRESS'];

// ─── GET /api/admin/pii/policy ───────────────────────────────────────────────

export async function handleGetPolicy(_req: Request, res: Response): Promise<void> {
  try {
    const snapshot = piiPolicyService.getSnapshot();
    const p = snapshot.policy;
    res.json({
      success: true,
      policyName: p.policyName,
      enforcementEnabled: p.enforcementEnabled,
      policyVersion: p.policyVersion,
      registeredFields: snapshot.fields.length,
      configuredRules: snapshot.rules.length,
      lastUpdated: p.updatedAt,
      description: p.description,
    });
  } catch (err: any) {
    res.status(503).json({ success: false, code: 'PII_POLICY_UNAVAILABLE', message: 'PII policy not loaded.' });
  }
}

// ─── GET /api/admin/pii/fields ───────────────────────────────────────────────

export async function handleGetFields(req: Request, res: Response): Promise<void> {
  try {
    const page = Math.max(1, parseInt(req.query.page as string) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 20));
    const search = (req.query.search as string || '').trim().toLowerCase();
    const category = (req.query.category as string || '').trim().toUpperCase();
    const offset = (page - 1) * limit;

    let whereClause = '';
    const params: any[] = [];
    const conditions: string[] = [];

    if (search) {
      params.push(`%${search}%`);
      conditions.push(`(LOWER(f.field_key) LIKE $${params.length} OR LOWER(f.display_name) LIKE $${params.length})`);
    }
    if (category && VALID_CATEGORIES.includes(category as FieldCategory)) {
      params.push(category);
      conditions.push(`f.category = $${params.length}`);
    }

    if (conditions.length > 0) {
      whereClause = 'WHERE ' + conditions.join(' AND ');
    }

    const countResult = await query(
      `SELECT COUNT(*)::int AS total FROM pii_field_registry f ${whereClause}`,
      params
    );
    const total = countResult.rows[0]?.total || 0;

    const dataParams = [...params, limit, offset];
    const dataResult = await query(
      `SELECT f.id, f.field_key, f.display_name, f.category, f.aliases, f.data_type,
              f.mandatory, f.description,
              r.id AS rule_id, r.masking_type, r.mask_character,
              r.visible_prefix, r.visible_suffix
       FROM pii_field_registry f
       LEFT JOIN pii_field_rules r ON r.registry_id = f.id
       ${whereClause}
       ORDER BY f.field_key
       LIMIT $${dataParams.length - 1} OFFSET $${dataParams.length}`,
      dataParams
    );

    const fields = dataResult.rows.map((row: any) => ({
      id: row.id,
      fieldKey: row.field_key,
      displayName: row.display_name,
      category: row.category,
      aliases: row.aliases || [],
      dataType: row.data_type,
      mandatory: row.mandatory,
      description: row.description,
      rule: row.rule_id ? {
        id: row.rule_id,
        maskingType: row.masking_type,
        maskCharacter: row.mask_character,
        visiblePrefix: row.visible_prefix,
        visibleSuffix: row.visible_suffix,
      } : null,
    }));

    res.json({
      success: true,
      fields,
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    });
  } catch (err: any) {
    console.error('[PII Admin] GET fields error:', err.message);
    res.status(500).json({ success: false, code: 'INTERNAL_ERROR', message: 'Failed to retrieve PII fields.' });
  }
}

// ─── POST /api/admin/pii/fields ──────────────────────────────────────────────

export async function handleCreateField(req: Request, res: Response): Promise<void> {
  try {
    const { fieldKey, displayName, category, aliases, dataType, description, rule } = req.body || {};
    const changedBy = res.locals.email || 'admin';

    if (!fieldKey || typeof fieldKey !== 'string' || !/^[A-Z][A-Z0-9_]*$/.test(fieldKey)) {
      res.status(400).json({ success: false, code: 'INVALID_FIELD_KEY', message: 'fieldKey must be uppercase alphanumeric with underscores (e.g. MY_FIELD).' });
      return;
    }
    if (!displayName || typeof displayName !== 'string') {
      res.status(400).json({ success: false, code: 'INVALID_DISPLAY_NAME', message: 'displayName is required.' });
      return;
    }
    if (!VALID_CATEGORIES.includes(category)) {
      res.status(400).json({ success: false, code: 'INVALID_CATEGORY', message: `category must be one of: ${VALID_CATEGORIES.join(', ')}` });
      return;
    }
    if (!VALID_DATA_TYPES.includes(dataType || 'STRING')) {
      res.status(400).json({ success: false, code: 'INVALID_DATA_TYPE', message: `dataType must be one of: ${VALID_DATA_TYPES.join(', ')}` });
      return;
    }
    if (!rule || !VALID_MASKING_TYPES.includes(rule.maskingType)) {
      res.status(400).json({ success: false, code: 'INVALID_RULE', message: 'A valid masking rule with maskingType is required.' });
      return;
    }

    const safeAliases = Array.isArray(aliases) ? aliases.filter((a: any) => typeof a === 'string') : [];
    const safeDataType = dataType || 'STRING';

    const existing = await query('SELECT id FROM pii_field_registry WHERE field_key = $1', [fieldKey]);
    if (existing.rows.length > 0) {
      res.status(409).json({ success: false, code: 'DUPLICATE_FIELD', message: `Field '${fieldKey}' already exists.` });
      return;
    }

    // Insert field + rule + audit + version bump in one transaction
    const result = await query(
      `WITH new_field AS (
        INSERT INTO pii_field_registry (field_key, display_name, category, aliases, data_type, mandatory, description)
        VALUES ($1, $2, $3, $4::text[], $5, FALSE, $6)
        RETURNING id, field_key
      ),
      new_rule AS (
        INSERT INTO pii_field_rules (registry_id, masking_type, mask_character, visible_prefix, visible_suffix)
        SELECT nf.id, $7, $8, $9, $10
        FROM new_field nf
        RETURNING id
      ),
      bump AS (
        UPDATE pii_global_policy
        SET policy_version = policy_version + 1, updated_at = now()
        WHERE policy_name = 'VEYRA_GLOBAL_PII_POLICY'
        RETURNING policy_version
      ),
      audit AS (
        INSERT INTO pii_configuration_audit (policy_version, field_key, action, old_configuration, new_configuration, changed_by)
        SELECT b.policy_version, $1, 'CREATE_FIELD', NULL,
               jsonb_build_object('displayName', $2, 'category', $3, 'dataType', $5, 'maskingType', $7, 'maskCharacter', $8, 'visiblePrefix', $9, 'visibleSuffix', $10),
               $11
        FROM bump b
        RETURNING policy_version
      )
      SELECT a.policy_version FROM audit a`,
      [
        fieldKey, displayName, category, safeAliases, safeDataType, description || null,
        rule.maskingType, rule.maskCharacter || '*',
        typeof rule.visiblePrefix === 'number' ? rule.visiblePrefix : 0,
        typeof rule.visibleSuffix === 'number' ? rule.visibleSuffix : 0,
        changedBy,
      ]
    );

    const newVersion = result.rows[0]?.policy_version;
    await piiPolicyService.reload();

    res.status(201).json({
      success: true,
      fieldKey,
      policyVersion: newVersion,
    });
  } catch (err: any) {
    console.error('[PII Admin] POST field error:', err.message);
    res.status(500).json({ success: false, code: 'INTERNAL_ERROR', message: 'Failed to create PII field.' });
  }
}

// ─── PUT /api/admin/pii/fields/:fieldKey/rule ────────────────────────────────

export async function handleUpdateRule(req: Request, res: Response): Promise<void> {
  try {
    const { fieldKey } = req.params;
    const { maskingType, maskCharacter, visiblePrefix, visibleSuffix } = req.body || {};
    const changedBy = res.locals.email || 'admin';

    if (!VALID_MASKING_TYPES.includes(maskingType)) {
      res.status(400).json({ success: false, code: 'INVALID_MASKING_TYPE', message: `maskingType must be one of: ${VALID_MASKING_TYPES.join(', ')}` });
      return;
    }

    const safeMaskChar = (typeof maskCharacter === 'string' && maskCharacter.length === 1) ? maskCharacter : '*';
    const safePrefix = (typeof visiblePrefix === 'number' && visiblePrefix >= 0) ? visiblePrefix : 0;
    const safeSuffix = (typeof visibleSuffix === 'number' && visibleSuffix >= 0) ? visibleSuffix : 0;

    const result = await query(
      `SELECT * FROM pii_update_rule_with_version($1, $2, $3, $4, $5, $6)`,
      [fieldKey, maskingType, safeMaskChar, safePrefix, safeSuffix, changedBy]
    );

    if (result.rows.length === 0) {
      res.status(404).json({ success: false, code: 'FIELD_NOT_FOUND', message: `Field '${fieldKey}' not found.` });
      return;
    }

    const newVersion = result.rows[0].new_policy_version;
    await piiPolicyService.reload();

    res.json({
      success: true,
      fieldKey,
      policyVersion: newVersion,
    });
  } catch (err: any) {
    if (err.message?.includes('PII field not found')) {
      res.status(404).json({ success: false, code: 'FIELD_NOT_FOUND', message: err.message });
      return;
    }
    console.error('[PII Admin] PUT rule error:', err.message);
    res.status(500).json({ success: false, code: 'INTERNAL_ERROR', message: 'Failed to update masking rule.' });
  }
}

// ─── DELETE /api/admin/pii/fields/:fieldKey ──────────────────────────────────

export async function handleDeleteField(req: Request, res: Response): Promise<void> {
  try {
    const fieldKey = String(req.params.fieldKey || '').trim().toUpperCase();
    const changedBy = res.locals.email || 'admin';

    if (!fieldKey) {
      res.status(400).json({ success: false, code: 'INVALID_FIELD_KEY', message: 'fieldKey is required.' });
      return;
    }

    const existing = await query(
      `SELECT f.id, f.field_key, f.display_name, f.category, f.data_type, f.mandatory,
              r.masking_type, r.mask_character, r.visible_prefix, r.visible_suffix
       FROM pii_field_registry f
       LEFT JOIN pii_field_rules r ON r.registry_id = f.id
       WHERE f.field_key = $1`,
      [fieldKey]
    );

    if (existing.rows.length === 0) {
      res.status(404).json({ success: false, code: 'FIELD_NOT_FOUND', message: `Field '${fieldKey}' not found.` });
      return;
    }

    const row = existing.rows[0];
    if (row.mandatory) {
      res.status(403).json({
        success: false,
        code: 'MANDATORY_FIELD_PROTECTED',
        message: `Mandatory PII field '${fieldKey}' cannot be deleted.`,
      });
      return;
    }

    const oldConfig = {
      displayName: row.display_name,
      category: row.category,
      dataType: row.data_type,
      ...(row.masking_type ? {
        maskingType: row.masking_type,
        maskCharacter: row.mask_character,
        visiblePrefix: row.visible_prefix,
        visibleSuffix: row.visible_suffix,
      } : {}),
    };

    const result = await query(
      `WITH deleted_field AS (
        DELETE FROM pii_field_registry
        WHERE field_key = $1 AND mandatory = FALSE
        RETURNING id, field_key
      ),
      bump AS (
        UPDATE pii_global_policy
        SET policy_version = policy_version + 1, updated_at = now()
        FROM deleted_field df
        WHERE policy_name = 'VEYRA_GLOBAL_PII_POLICY'
        RETURNING policy_version
      ),
      audit AS (
        INSERT INTO pii_configuration_audit (policy_version, field_key, action, old_configuration, new_configuration, changed_by)
        SELECT b.policy_version, df.field_key, 'DELETE_FIELD', $2::jsonb, NULL, $3
        FROM bump b
        CROSS JOIN deleted_field df
        RETURNING policy_version
      )
      SELECT a.policy_version FROM audit a`,
      [fieldKey, JSON.stringify(oldConfig), changedBy]
    );

    if (result.rows.length === 0) {
      res.status(404).json({ success: false, code: 'FIELD_NOT_FOUND', message: `Field '${fieldKey}' not found.` });
      return;
    }

    const newVersion = result.rows[0].policy_version;
    await piiPolicyService.reload();

    res.json({
      success: true,
      fieldKey,
      policyVersion: newVersion,
    });
  } catch (err: any) {
    console.error('[PII Admin] DELETE field error:', err.message);
    res.status(500).json({ success: false, code: 'INTERNAL_ERROR', message: 'Failed to delete PII field.' });
  }
}

// ─── GET /api/admin/pii/audit ────────────────────────────────────────────────

export async function handleGetAudit(req: Request, res: Response): Promise<void> {
  try {
    const page = Math.max(1, parseInt(req.query.page as string) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 20));
    const offset = (page - 1) * limit;

    const conditions: string[] = [];
    const params: any[] = [];

    const fieldKey = (req.query.fieldKey as string || '').trim();
    if (fieldKey) {
      params.push(fieldKey);
      conditions.push(`field_key = $${params.length}`);
    }

    const changedBy = (req.query.changedBy as string || '').trim();
    if (changedBy) {
      params.push(`%${changedBy}%`);
      conditions.push(`LOWER(changed_by) LIKE LOWER($${params.length})`);
    }

    const from = (req.query.from as string || '').trim();
    if (from) {
      params.push(from);
      conditions.push(`changed_at >= $${params.length}::timestamptz`);
    }

    const to = (req.query.to as string || '').trim();
    if (to) {
      params.push(to);
      conditions.push(`changed_at <= $${params.length}::timestamptz`);
    }

    const whereClause = conditions.length > 0 ? 'WHERE ' + conditions.join(' AND ') : '';

    const countResult = await query(
      `SELECT COUNT(*)::int AS total FROM pii_configuration_audit ${whereClause}`,
      params
    );
    const total = countResult.rows[0]?.total || 0;

    const dataParams = [...params, limit, offset];
    const dataResult = await query(
      `SELECT id, policy_version, field_key, action, old_configuration,
              new_configuration, changed_by, changed_at
       FROM pii_configuration_audit
       ${whereClause}
       ORDER BY changed_at DESC
       LIMIT $${dataParams.length - 1} OFFSET $${dataParams.length}`,
      dataParams
    );

    const entries = dataResult.rows.map((row: any) => ({
      id: row.id,
      policyVersion: row.policy_version,
      fieldKey: row.field_key,
      action: row.action,
      oldConfiguration: row.old_configuration,
      newConfiguration: row.new_configuration,
      changedBy: row.changed_by,
      changedAt: row.changed_at,
    }));

    res.json({
      success: true,
      entries,
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    });
  } catch (err: any) {
    console.error('[PII Admin] GET audit error:', err.message);
    res.status(500).json({ success: false, code: 'INTERNAL_ERROR', message: 'Failed to retrieve audit history.' });
  }
}

// ─── GET /api/admin/pii/health ───────────────────────────────────────────────

export async function handleGetHealth(_req: Request, res: Response): Promise<void> {
  const health = piiPolicyService.getHealthStatus();
  res.json({ success: true, ...health });
}
