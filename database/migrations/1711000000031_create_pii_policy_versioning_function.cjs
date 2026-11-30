/**
 * Migration: PII Policy Versioning and Transactional Updates
 * Story: DB-PII-004
 *
 * SQL function that atomically:
 *   1. Locks the global policy row (FOR UPDATE)
 *   2. Updates the masking rule
 *   3. Increments policy_version
 *   4. Writes an audit record
 * All in one transaction — a failure anywhere rolls back everything.
 */

exports.up = (pgm) => {
  pgm.sql(`
    CREATE OR REPLACE FUNCTION pii_update_rule_with_version(
      p_field_key      VARCHAR,
      p_masking_type   VARCHAR,
      p_mask_character VARCHAR,
      p_visible_prefix INTEGER,
      p_visible_suffix INTEGER,
      p_changed_by     VARCHAR
    )
    RETURNS TABLE(new_policy_version INTEGER, updated_field_key VARCHAR) AS $$
    DECLARE
      v_policy_id      UUID;
      v_old_version    INTEGER;
      v_new_version    INTEGER;
      v_registry_id    UUID;
      v_old_rule       JSONB;
      v_new_rule       JSONB;
    BEGIN
      -- Lock the global policy row
      SELECT id, policy_version INTO v_policy_id, v_old_version
      FROM pii_global_policy
      WHERE policy_name = 'VEYRA_GLOBAL_PII_POLICY'
      FOR UPDATE;

      IF v_policy_id IS NULL THEN
        RAISE EXCEPTION 'Global PII policy not found';
      END IF;

      -- Resolve the field
      SELECT id INTO v_registry_id
      FROM pii_field_registry
      WHERE field_key = p_field_key;

      IF v_registry_id IS NULL THEN
        RAISE EXCEPTION 'PII field not found: %', p_field_key;
      END IF;

      -- Capture old rule
      SELECT jsonb_build_object(
        'masking_type', r.masking_type,
        'mask_character', r.mask_character,
        'visible_prefix', r.visible_prefix,
        'visible_suffix', r.visible_suffix
      ) INTO v_old_rule
      FROM pii_field_rules r
      WHERE r.registry_id = v_registry_id;

      -- Update the rule
      UPDATE pii_field_rules SET
        masking_type   = p_masking_type,
        mask_character = p_mask_character,
        visible_prefix = p_visible_prefix,
        visible_suffix = p_visible_suffix,
        updated_at     = now()
      WHERE registry_id = v_registry_id;

      -- Build new rule snapshot
      v_new_rule := jsonb_build_object(
        'masking_type', p_masking_type,
        'mask_character', p_mask_character,
        'visible_prefix', p_visible_prefix,
        'visible_suffix', p_visible_suffix
      );

      -- Increment policy version
      v_new_version := v_old_version + 1;
      UPDATE pii_global_policy SET
        policy_version = v_new_version,
        updated_at     = now()
      WHERE id = v_policy_id;

      -- Write audit record
      INSERT INTO pii_configuration_audit
        (policy_version, field_key, action, old_configuration, new_configuration, changed_by)
      VALUES
        (v_new_version, p_field_key, 'UPDATE_RULE', v_old_rule, v_new_rule, p_changed_by);

      RETURN QUERY SELECT v_new_version, p_field_key;
    END;
    $$ LANGUAGE plpgsql;
  `);
};

exports.down = (pgm) => {
  pgm.sql(`
    DROP FUNCTION IF EXISTS pii_update_rule_with_version(VARCHAR, VARCHAR, VARCHAR, INTEGER, INTEGER, VARCHAR);
  `);
};
