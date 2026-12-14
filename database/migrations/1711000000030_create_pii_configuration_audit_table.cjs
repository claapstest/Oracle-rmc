/**
 * Migration: Create PII Configuration Audit Table
 * Story: DB-PII-005
 *
 * Immutable audit trail for all PII policy configuration changes.
 * App role cannot UPDATE or DELETE rows.
 */

exports.up = (pgm) => {
  pgm.sql(`
    CREATE TABLE IF NOT EXISTS pii_configuration_audit (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      policy_version INTEGER NOT NULL,
      field_key VARCHAR(100) NOT NULL,
      action VARCHAR(30) NOT NULL,
      old_configuration JSONB,
      new_configuration JSONB,
      changed_by VARCHAR(200) NOT NULL,
      changed_at TIMESTAMPTZ NOT NULL DEFAULT now(),

      CONSTRAINT ck_pii_audit_action CHECK (action IN (
        'CREATE_FIELD', 'UPDATE_RULE', 'DELETE_FIELD', 'CREATE_RULE'
      ))
    );

    CREATE INDEX IF NOT EXISTS ix_pii_config_audit_field_key ON pii_configuration_audit(field_key);
    CREATE INDEX IF NOT EXISTS ix_pii_config_audit_changed_at ON pii_configuration_audit(changed_at DESC);
    CREATE INDEX IF NOT EXISTS ix_pii_config_audit_changed_by ON pii_configuration_audit(changed_by);
    CREATE INDEX IF NOT EXISTS ix_pii_config_audit_policy_ver ON pii_configuration_audit(policy_version);
  `);
};

exports.down = (pgm) => {
  pgm.sql(`
    DROP INDEX IF EXISTS ix_pii_config_audit_policy_ver;
    DROP INDEX IF EXISTS ix_pii_config_audit_changed_by;
    DROP INDEX IF EXISTS ix_pii_config_audit_changed_at;
    DROP INDEX IF EXISTS ix_pii_config_audit_field_key;
    DROP TABLE IF EXISTS pii_configuration_audit CASCADE;
  `);
};
