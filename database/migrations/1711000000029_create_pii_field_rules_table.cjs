/**
 * Migration: Create PII Masking Rules Table
 * Story: DB-PII-003
 *
 * One active masking rule per registered PII field.
 * Supports FULL, PARTIAL and EMAIL strategies.
 */

exports.up = (pgm) => {
  pgm.sql(`
    CREATE TABLE IF NOT EXISTS pii_field_rules (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      registry_id UUID NOT NULL,
      masking_type VARCHAR(20) NOT NULL,
      mask_character VARCHAR(1) NOT NULL DEFAULT '*',
      visible_prefix INTEGER NOT NULL DEFAULT 0,
      visible_suffix INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),

      CONSTRAINT uq_pii_field_rules_registry UNIQUE (registry_id),
      CONSTRAINT fk_pii_field_rules_registry FOREIGN KEY (registry_id)
        REFERENCES pii_field_registry(id) ON DELETE CASCADE,
      CONSTRAINT ck_pii_masking_type CHECK (masking_type IN ('FULL', 'PARTIAL', 'EMAIL')),
      CONSTRAINT ck_pii_visible_prefix CHECK (visible_prefix >= 0),
      CONSTRAINT ck_pii_visible_suffix CHECK (visible_suffix >= 0)
    );

    CREATE INDEX IF NOT EXISTS ix_pii_field_rules_masking_type ON pii_field_rules(masking_type);

    -- Seed default rules for all 11 mandatory fields
    INSERT INTO pii_field_rules (registry_id, masking_type, mask_character, visible_prefix, visible_suffix)
    SELECT r.id, v.masking_type, v.mask_character, v.visible_prefix, v.visible_suffix
    FROM (VALUES
      ('SSN',         'PARTIAL', '*', 0, 4),
      ('PAN',         'PARTIAL', '*', 0, 4),
      ('AADHAAR',     'PARTIAL', '*', 0, 4),
      ('PASSPORT',    'PARTIAL', '*', 0, 3),
      ('EMAIL',       'EMAIL',   '*', 0, 0),
      ('PHONE',       'PARTIAL', '*', 0, 4),
      ('ADDRESS',     'FULL',    '*', 0, 0),
      ('BANK_ACCOUNT','PARTIAL', '*', 0, 4),
      ('CREDIT_CARD', 'PARTIAL', '*', 0, 4),
      ('EMPLOYEE_ID', 'PARTIAL', '*', 0, 3),
      ('TAX_ID',      'PARTIAL', '*', 0, 4)
    ) AS v(field_key, masking_type, mask_character, visible_prefix, visible_suffix)
    JOIN pii_field_registry r ON r.field_key = v.field_key
    ON CONFLICT (registry_id) DO NOTHING;
  `);
};

exports.down = (pgm) => {
  pgm.sql(`
    DROP INDEX IF EXISTS ix_pii_field_rules_masking_type;
    DROP TABLE IF EXISTS pii_field_rules CASCADE;
  `);
};
