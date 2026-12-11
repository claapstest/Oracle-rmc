/* eslint-disable camelcase */

/**
 * Extend the least-privilege `veyra_ai_readonly` role (VEYRA-503) with SELECT on the
 * report persistence tables, so Ask VEYRA can answer questions about the Reports page.
 *
 * Both tables hold report *metadata* only (name, type, category, status, format, size,
 * timings, requester). No credentials, tokens or keys. `download_url` / `file_location`
 * are internal paths and are excluded at the application allowlist layer
 * (AI_SQL_FALLBACK_COLUMNS in backend/src/services/sqlValidatorService.ts), not here,
 * because PostgreSQL column-level grants would break the existing table-level model.
 */

const AI_READ_REPORT_TABLES = [
  'veyra_report',
  'veyra_report_execution'
];

exports.shorthands = undefined;

exports.up = async (pgm) => {
  // The role is created by 1711000000033; guard anyway so this migration is
  // safe to run against a database where that one was rolled back.
  pgm.sql(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'veyra_ai_readonly') THEN
        CREATE ROLE veyra_ai_readonly NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
        GRANT USAGE ON SCHEMA public TO veyra_ai_readonly;
      END IF;
    END
    $$;
  `);

  for (const tbl of AI_READ_REPORT_TABLES) {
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
  for (const tbl of AI_READ_REPORT_TABLES) {
    pgm.sql(`
      DO $$
      BEGIN
        IF to_regclass('public.${tbl}') IS NOT NULL
           AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'veyra_ai_readonly') THEN
          EXECUTE 'REVOKE SELECT ON TABLE public.${tbl} FROM veyra_ai_readonly';
        END IF;
      END
      $$;
    `);
  }
};
