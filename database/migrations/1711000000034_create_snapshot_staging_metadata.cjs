/**
 * Migration (VEYRA-402 / ADR-001 VEYRA-401):
 * Create isolated candidate snapshot metadata, active pointer, and candidate staging tables.
 * Adds nullable snapshot_id columns to Oracle-ingested & derived tables for atomic VEYRA-404 publication.
 * VEYRA-owned auth/session/privilege/audit and PII governance tables remain strictly outside Oracle snapshots.
 */

exports.up = (pgm) => {
  pgm.sql(`
    CREATE TABLE IF NOT EXISTS veyra_sync_snapshots (
      snapshot_id VARCHAR(64) PRIMARY KEY,
      environment_host VARCHAR(255) NOT NULL,
      mode VARCHAR(32) NOT NULL DEFAULT 'ORACLE_FUSION',
      status VARCHAR(24) NOT NULL DEFAULT 'STAGING',
      triggered_by VARCHAR(255) NOT NULL,
      worker_holder_id VARCHAR(128),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      validated_at TIMESTAMPTZ,
      published_at TIMESTAMPTZ,
      rolled_back_at TIMESTAMPTZ,
      entity_status JSONB NOT NULL DEFAULT '{}'::jsonb,
      validation_report JSONB,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS ix_veyra_sync_snapshots_env_status
      ON veyra_sync_snapshots (environment_host, status, created_at DESC);

    CREATE TABLE IF NOT EXISTS veyra_active_snapshot (
      environment_host VARCHAR(255) PRIMARY KEY,
      active_snapshot_id VARCHAR(64) REFERENCES veyra_sync_snapshots(snapshot_id),
      previous_snapshot_id VARCHAR(64) REFERENCES veyra_sync_snapshots(snapshot_id),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_by VARCHAR(255)
    );

    CREATE TABLE IF NOT EXISTS veyra_snapshot_candidate_records (
      id BIGSERIAL PRIMARY KEY,
      snapshot_id VARCHAR(64) NOT NULL REFERENCES veyra_sync_snapshots(snapshot_id) ON DELETE CASCADE,
      environment_host VARCHAR(255) NOT NULL,
      entity_type VARCHAR(64) NOT NULL,
      source_key VARCHAR(512) NOT NULL,
      payload JSONB NOT NULL DEFAULT '{}'::jsonb,
      encryption_status VARCHAR(32) NOT NULL DEFAULT 'PLAINTEXT',
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT uq_veyra_candidate_record UNIQUE (snapshot_id, entity_type, source_key)
    );

    CREATE INDEX IF NOT EXISTS ix_veyra_candidate_snapshot_entity
      ON veyra_snapshot_candidate_records (snapshot_id, entity_type);

    CREATE INDEX IF NOT EXISTS ix_veyra_candidate_env_snapshot
      ON veyra_snapshot_candidate_records (environment_host, snapshot_id);

    DO $$
    DECLARE
      tbl TEXT;
      oracle_tables TEXT[] := ARRAY[
        'oracle_raw_users',
        'oracle_raw_roles',
        'oracle_raw_role_hierarchy',
        'oracle_raw_user_access',
        'oracle_user_access_summary',
        'oracle_role_privilege_summary',
        'oracle_raw_controls',
        'oracle_control_incidents',
        'oracle_incident_rows',
        'oracle_incident_rows_sync',
        'oracle_raw_access_certifications',
        'oracle_raw_certifier_worksheets',
        'certificate_knowledge_vector'
      ];
    BEGIN
      FOREACH tbl IN ARRAY oracle_tables LOOP
        IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = tbl) THEN
          EXECUTE format('ALTER TABLE %I ADD COLUMN IF NOT EXISTS snapshot_id VARCHAR(64)', tbl);
        END IF;
      END LOOP;
    END $$;
  `);
};

exports.down = (pgm) => {
  pgm.sql(`
    DROP TABLE IF EXISTS veyra_snapshot_candidate_records;
    DROP TABLE IF EXISTS veyra_active_snapshot;
    DROP TABLE IF EXISTS veyra_sync_snapshots;
  `);
};
