/**
 * Migration: Create oracle_role_privilege_summary table for bulk BI Publisher
 * Privilege Count Check ingestion and zero-latency PostgreSQL reads.
 */

exports.up = (pgm) => {
  pgm.sql(`
    CREATE TABLE IF NOT EXISTS oracle_role_privilege_summary (
      id SERIAL PRIMARY KEY,
      environment_host VARCHAR(255) NOT NULL,
      role_code VARCHAR(255) NOT NULL,
      role_name VARCHAR(500),
      direct_count INTEGER NOT NULL DEFAULT 0,
      indirect_count INTEGER NOT NULL DEFAULT 0,
      total_count INTEGER NOT NULL DEFAULT 0,
      details JSONB NOT NULL DEFAULT '[]'::jsonb,
      last_synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT uq_role_priv_summary_host_code UNIQUE (environment_host, role_code)
    );

    CREATE INDEX IF NOT EXISTS idx_role_priv_summary_host_name
      ON oracle_role_privilege_summary (environment_host, LOWER(role_name));
  `);
};

exports.down = (pgm) => {
  pgm.sql(`
    DROP TABLE IF EXISTS oracle_role_privilege_summary;
  `);
};
