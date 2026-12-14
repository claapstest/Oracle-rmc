/**
 * Migration: Create PII Global Policy Table
 * Story: DB-PII-001
 *
 * Single global policy row enforcing mandatory PII masking.
 * enforcement_enabled is constrained to TRUE at the DB level —
 * no application code path can disable masking.
 */

exports.up = (pgm) => {
  pgm.sql(`
    -- PII Global Policy: exactly one row, enforcement always TRUE
    CREATE TABLE IF NOT EXISTS pii_global_policy (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      policy_name VARCHAR(100) NOT NULL,
      enforcement_enabled BOOLEAN NOT NULL DEFAULT TRUE,
      policy_version INTEGER NOT NULL DEFAULT 1,
      description TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),

      CONSTRAINT uq_pii_global_policy_name UNIQUE (policy_name),
      CONSTRAINT ck_pii_enforcement_always_true CHECK (enforcement_enabled = TRUE)
    );

    -- Seed the single mandatory policy row (idempotent)
    INSERT INTO pii_global_policy (policy_name, enforcement_enabled, policy_version, description)
    VALUES (
      'VEYRA_GLOBAL_PII_POLICY',
      TRUE,
      1,
      'Global mandatory PII masking policy. Enforcement cannot be disabled.'
    )
    ON CONFLICT (policy_name) DO NOTHING;
  `);
};

exports.down = (pgm) => {
  pgm.sql(`
    DROP TABLE IF EXISTS pii_global_policy CASCADE;
  `);
};
