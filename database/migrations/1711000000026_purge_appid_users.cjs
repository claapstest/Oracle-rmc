/**
 * Migration: Purge APPID service accounts from oracle_raw_user_access and oracle_raw_users
 * and recompute oracle_user_access_summary per environment_host.
 */

exports.up = (pgm) => {
  pgm.sql(`
    DELETE FROM oracle_raw_user_access
    WHERE UPPER(username) LIKE '%APPID'
       OR UPPER(COALESCE(user_category, '')) = 'APPID';

    DELETE FROM oracle_raw_users
    WHERE UPPER(username) LIKE '%APPID'
       OR UPPER(COALESCE(user_category, '')) = 'APPID';

    INSERT INTO oracle_user_access_summary (
      environment_host,
      total_users,
      users_with_roles,
      users_without_roles,
      total_role_assignments,
      active_users,
      inactive_users,
      calculated_at,
      last_synced_at
    )
    SELECT
      environment_host,
      COUNT(*)::int AS total_users,
      COUNT(*) FILTER (WHERE role_count > 0)::int AS users_with_roles,
      COUNT(*) FILTER (WHERE role_count = 0)::int AS users_without_roles,
      COALESCE(SUM(role_count), 0)::int AS total_role_assignments,
      COUNT(*) FILTER (WHERE is_active)::int AS active_users,
      COUNT(*) FILTER (WHERE NOT is_active)::int AS inactive_users,
      NOW(),
      NOW()
    FROM (
      SELECT
        environment_host,
        username,
        BOOL_OR(active) AS is_active,
        COUNT(*) FILTER (WHERE role_code IS NOT NULL OR role_name IS NOT NULL) AS role_count
      FROM oracle_raw_user_access
      GROUP BY environment_host, username
    ) user_stats
    GROUP BY environment_host
    ON CONFLICT (environment_host) DO UPDATE SET
      total_users = EXCLUDED.total_users,
      users_with_roles = EXCLUDED.users_with_roles,
      users_without_roles = EXCLUDED.users_without_roles,
      total_role_assignments = EXCLUDED.total_role_assignments,
      active_users = EXCLUDED.active_users,
      inactive_users = EXCLUDED.inactive_users,
      calculated_at = NOW(),
      last_synced_at = NOW();
  `);
};

exports.down = () => {
  // Data purge migration: re-sync from Oracle Fusion to repopulate if needed.
};
