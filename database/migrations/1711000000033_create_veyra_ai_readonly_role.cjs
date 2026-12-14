/* eslint-disable camelcase */

/**
 * VEYRA-503: Provision least-privilege PostgreSQL read-only role `veyra_ai_readonly`
 * for AI / Text-to-SQL dynamic query execution paths.
 *
 * Grants SELECT strictly on allowlisted security-analytics snapshot tables and
 * revokes all write/DDL privileges and access to auth/credential/key tables.
 */

const ALLOWLISTED_AI_READ_TABLES = [
  'oracle_raw_users',
  'oracle_raw_roles',
  'oracle_raw_role_hierarchy',
  'oracle_raw_controls',
  'oracle_control_incidents',
  'oracle_raw_access_certifications',
  'oracle_raw_certifier_worksheets',
  'oracle_raw_audit_records',
  'oracle_raw_user_access',
  'oracle_incident_rows',
  'oracle_role_privilege_summary'
];

exports.shorthands = undefined;

exports.up = async (pgm) => {
  pgm.sql(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'veyra_ai_readonly') THEN
        CREATE ROLE veyra_ai_readonly NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
      END IF;
    END
    $$;
  `);

  pgm.sql(`REVOKE ALL ON SCHEMA public FROM veyra_ai_readonly;`);
  pgm.sql(`GRANT USAGE ON SCHEMA public TO veyra_ai_readonly;`);
  pgm.sql(`REVOKE ALL ON ALL TABLES IN SCHEMA public FROM veyra_ai_readonly;`);

  for (const tbl of ALLOWLISTED_AI_READ_TABLES) {
    pgm.sql(`
      DO $$
      BEGIN
        IF to_regclass('public.${tbl}') IS NOT NULL THEN
          EXECUTE 'GRANT SELECT ON TABLE public.${tbl} TO veyra_ai_readonly';
        END IF;
      END
      $$;
    `);
  }
};

exports.down = async (pgm) => {
  pgm.sql(`
    DO $$
    BEGIN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'veyra_ai_readonly') THEN
        REVOKE ALL ON ALL TABLES IN SCHEMA public FROM veyra_ai_readonly;
        REVOKE USAGE ON SCHEMA public FROM veyra_ai_readonly;
      END IF;
    END
    $$;
  `);
};
