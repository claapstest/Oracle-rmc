import React, { useState, useMemo } from 'react';
import { ArrowRight, Eye, Key, Search, Shield } from 'lucide-react';
import { TableExportControl } from './TableExportControl';

export interface TableColumnSchema {
  key: string;
  header: string;
  width: string;
  align?: 'left' | 'center' | 'right';
  render?: (row: any, index: number, helpers: {
    onInvestigate: (type: 'role' | 'user', id: string, name: string, initialTab?: string) => void;
    onInspectRole: (roleName: string) => void;
    onNavigatePage?: (pageId: string, filter?: string) => void;
    onAskQuestion?: (question: string) => void;
  }) => React.ReactNode;
}

export const StatusBadge = React.memo(function StatusBadge({ active }: { active?: boolean }) {
  const isActive = active !== false;
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        padding: '0.15rem 0.5rem',
        borderRadius: '9999px',
        fontSize: '0.72rem',
        fontWeight: 600,
        backgroundColor: isActive ? '#ECFDF5' : '#F1F5F9',
        color: isActive ? '#059669' : '#64748B',
        border: `1px solid ${isActive ? '#A7F3D0' : '#CBD5E1'}`,
        lineHeight: 1.3
      }}
    >
      {isActive ? 'Active' : 'Inactive'}
    </span>
  );
});

export const RiskBadge = React.memo(function RiskBadge({ level }: { level?: string }) {
  const norm = (level || 'LOW').toUpperCase();
  let bg = '#ECFDF5';
  let color = '#059669';
  let border = '#A7F3D0';

  if (norm === 'CRITICAL') {
    bg = '#7F1D1D';
    color = '#FFFFFF';
    border = '#991B1B';
  } else if (norm === 'HIGH') {
    bg = '#FEF2F2';
    color = '#DC2626';
    border = '#FECACA';
  } else if (norm === 'MEDIUM') {
    bg = '#FFFBEB';
    color = '#D97706';
    border = '#FDE68A';
  }

  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        padding: '0.15rem 0.5rem',
        borderRadius: '9999px',
        fontSize: '0.7rem',
        fontWeight: 700,
        backgroundColor: bg,
        color: color,
        border: `1px solid ${border}`,
        letterSpacing: '0.04em',
        lineHeight: 1.3
      }}
    >
      {norm}
    </span>
  );
});

// Table payloads reach the UI from several producers: ai/responseComposer emits
// plain strings, while services/groundedAnswerService emits { key, label } objects.
// Normalize both (and anything malformed) to a { key, header } pair so rendering
// never assumes a string. Returns null for entries carrying no usable name.
type RawTableColumn =
  | string
  | { key?: unknown; label?: unknown; header?: unknown; name?: unknown; title?: unknown }
  | null
  | undefined;

function canonicalizeColumnName(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function normalizeRawColumn(col: RawTableColumn): { key: string; header: string } | null {
  if (col === null || col === undefined) return null;

  if (typeof col === 'object') {
    const pick = (v: unknown) => (v === null || v === undefined ? '' : String(v).trim());
    const bag = col as Record<string, unknown>;
    const key = pick(bag.key) || pick(bag.name) || pick(bag.label) || pick(bag.header) || pick(bag.title);
    const header = pick(bag.label) || pick(bag.header) || pick(bag.title) || pick(bag.name) || pick(bag.key);
    if (!key && !header) return null;
    return { key: key || header, header: (header || key).replace(/_/g, ' ').toUpperCase() };
  }

  const text = String(col).trim();
  if (!text) return null;
  return { key: text, header: text.replace(/_/g, ' ').toUpperCase() };
}

function getTableColumns(
  tableType: string,
  rawColumns: RawTableColumn[] = [],
  rows: any[] = []
): TableColumnSchema[] {
  if (tableType === 'users') {
    return [
      {
        key: 'displayName',
        header: 'DISPLAY NAME',
        width: '24%',
        align: 'left',
        render: (row) => (
          <span style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
            {row.displayName || row.name || '—'}
          </span>
        )
      },
      {
        key: 'riskLevel',
        header: 'RISK LEVEL',
        width: '12%',
        align: 'center',
        render: (row) => <RiskBadge level={row.riskLevel} />
      },
      {
        key: 'userName',
        header: 'USERNAME',
        width: '20%',
        align: 'left',
        render: (row) => (
          <code style={{ 
            fontSize: '0.78rem', 
            backgroundColor: '#F1F5F9', 
            color: '#0F172A',
            padding: '0.15rem 0.4rem', 
            borderRadius: '4px',
            border: '1px solid #E2E8F0'
          }}>
            {row.userName || row.username || '—'}
          </code>
        )
      },
      {
        key: 'status',
        header: 'STATUS',
        width: '12%',
        align: 'center',
        render: (row) => <StatusBadge active={row.active} />
      },
      // HR profile columns from the User Access report, shown when the rows carry them.
      ...([
        ['businessUnit', 'BUSINESS UNIT'],
        ['department', 'DEPARTMENT'],
        ['job', 'JOB'],
        ['location', 'LOCATION'],
        ['manager', 'MANAGER'],
      ] as const)
        .filter(([key]) => rows.some((r) => r && r[key] && r[key] !== '—'))
        .map(([key, header]) => ({
          key,
          header,
          width: '12%',
          align: 'left' as const,
          render: (row: any) => (
            <span style={{ fontSize: '0.8rem', color: row[key] ? 'var(--text-primary)' : 'var(--text-secondary)', wordBreak: 'break-word' as const }}>
              {row[key] || '—'}
            </span>
          )
        })),
      {
        key: 'assignedRoles',
        header: 'ASSIGNED ROLES',
        width: '14%',
        align: 'center',
        render: (row) => (
          <span style={{ fontWeight: 700, color: 'var(--text-primary)', fontSize: '0.85rem' }}>
            {row.roleCount !== undefined ? row.roleCount : (Array.isArray(row.roles) ? row.roles.length : (row.assignedRoles ? row.assignedRoles.length : 0))}
          </span>
        )
      },
      {
        key: 'actions',
        header: 'ACTIONS',
        width: '18%',
        align: 'left',
        render: (row, _idx, { onInvestigate, onNavigatePage }) => (
          <div style={{ display: 'flex', gap: '0.35rem', alignItems: 'center' }}>
            <button 
              onClick={() => onInvestigate('user', row.userName || row.id, row.displayName || row.userName)}
              className="btn btn-secondary" 
              style={{ 
                padding: '0.2rem 0.55rem', 
                fontSize: '0.72rem',
                fontWeight: 600,
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.25rem',
                color: 'var(--accent-blue)',
                borderColor: 'rgba(53, 99, 233, 0.3)',
                backgroundColor: 'rgba(53, 99, 233, 0.05)',
                borderRadius: '4px',
                whiteSpace: 'nowrap'
              }}
              title={`Inspect ${row.displayName || row.userName}`}
            >
              <span>Inspect</span>
              <ArrowRight size={11} />
            </button>
            <button
              onClick={() => {
                if (onNavigatePage) {
                  onNavigatePage('users', row.userName || row.displayName);
                } else {
                  onInvestigate('user', row.userName || row.id, row.displayName || row.userName);
                }
              }}
              className="btn btn-secondary"
              style={{ 
                padding: '0.2rem 0.55rem', 
                fontSize: '0.72rem',
                fontWeight: 500,
                borderRadius: '4px',
                whiteSpace: 'nowrap'
              }}
              title="Explore in Users Catalog"
            >
              Explore
            </button>
          </div>
        )
      }
    ];
  }

  if (tableType === 'roles') {
    const hasRiskLevel = rows.some((r) => r && r.riskLevel);
    const hasUsersCount = rows.some((r) => r && r.users !== undefined);
    return [
      {
        key: 'displayName',
        header: 'ROLE NAME',
        width: hasRiskLevel ? '22%' : '28%',
        align: 'left',
        render: (row) => (
          <span style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
            {row.displayName || row.roleName || '—'}
          </span>
        )
      },
      {
        key: 'roleCode',
        header: 'ROLE CODE',
        width: hasRiskLevel ? '22%' : '26%',
        align: 'left',
        render: (row) => (
          <code style={{ 
            fontSize: '0.78rem', 
            backgroundColor: '#F1F5F9', 
            color: '#0F172A',
            padding: '0.15rem 0.4rem', 
            borderRadius: '4px',
            border: '1px solid #E2E8F0'
          }}>
            {row.roleCode || row.code || '—'}
          </code>
        )
      },
      {
        key: 'module',
        header: 'MODULE',
        width: '10%',
        align: 'center',
        render: (row) => (
          <span style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
            {row.module || '—'}
          </span>
        )
      },
      {
        key: 'category',
        header: 'CATEGORY',
        width: '10%',
        align: 'center',
        render: (row) => {
          let badgeClass = 'badge-blue';
          if (row.category === 'Duty') badgeClass = 'badge-gold';
          else if (row.category === 'Data') badgeClass = 'badge-active';
          else if (row.category === 'Abstract') badgeClass = 'badge-inactive';
          return (
            <span className={`badge ${badgeClass}`} style={{ fontSize: '0.7rem' }}>
              {row.category || 'Role'}
            </span>
          );
        }
      },
      ...(hasRiskLevel ? [{
        key: 'riskLevel',
        header: 'RISK LEVEL',
        width: '11%',
        align: 'center' as const,
        render: (row: any) => {
          const lvl = String(row.riskLevel || '').trim();
          const isCritical = lvl.toLowerCase() === 'critical';
          const isHigh = lvl.toLowerCase() === 'high';
          const bg = isCritical ? '#FEF2F2' : isHigh ? '#FFF7ED' : '#F1F5F9';
          const color = isCritical ? '#DC2626' : isHigh ? '#EA580C' : '#475569';
          const border = isCritical ? '#FECACA' : isHigh ? '#FED7AA' : '#CBD5E1';
          return (
            <span
              style={{
                display: 'inline-block',
                padding: '0.18rem 0.55rem',
                borderRadius: '9999px',
                fontSize: '0.72rem',
                fontWeight: 700,
                backgroundColor: bg,
                color,
                border: `1px solid ${border}`,
                whiteSpace: 'nowrap'
              }}
            >
              {lvl || '—'}
            </span>
          );
        }
      }] : []),
      ...(hasUsersCount ? [{
        key: 'users',
        header: 'USERS',
        width: '8%',
        align: 'center' as const,
        render: (row: any) => (
          <span style={{ fontWeight: 700, color: 'var(--text-primary)', fontSize: '0.82rem' }}>
            {row.users ?? 0}
          </span>
        )
      }] : []),
      {
        key: 'actions',
        header: 'ACTIONS',
        width: hasRiskLevel ? '17%' : '24%',
        align: 'left',
        render: (row, _idx, { onInvestigate, onInspectRole }) => (
          <div style={{ display: 'flex', gap: '0.35rem', alignItems: 'center' }}>
            <button 
              onClick={() => onInvestigate('role', row.roleCode || row.id, row.displayName || row.roleCode)}
              className="btn btn-secondary" 
              style={{ 
                padding: '0.2rem 0.55rem', 
                fontSize: '0.72rem',
                fontWeight: 600,
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.25rem',
                color: 'var(--accent-blue)',
                borderColor: 'rgba(53, 99, 233, 0.3)',
                backgroundColor: 'rgba(53, 99, 233, 0.05)',
                borderRadius: '4px',
                whiteSpace: 'nowrap'
              }}
            >
              <span>Inspect</span>
              <ArrowRight size={11} />
            </button>
            <button 
              onClick={() => onInspectRole(row.displayName || row.roleCode)}
              className="btn btn-secondary" 
              style={{ 
                padding: '0.2rem 0.5rem', 
                fontSize: '0.72rem',
                fontWeight: 500,
                borderRadius: '4px',
                whiteSpace: 'nowrap'
              }}
              title="Brief privileges for this role"
            >
              Privileges
            </button>
          </div>
        )
      }
    ];
  }

  if (tableType === 'roles_by_privilege') {
    return [
      {
        key: 'displayName',
        header: 'ROLE NAME',
        width: '32%',
        align: 'left',
        render: (row) => (
          <span style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
            {row.displayName || row.roleName || '—'}
          </span>
        )
      },
      {
        key: 'roleType',
        header: 'ROLE TYPE',
        width: '20%',
        align: 'center',
        render: (row) => {
          const typeStr = (row.roleType || row.category || 'Job').toUpperCase();
          let badgeClass = 'badge-blue';
          let label = `${row.roleType || row.category || 'Job'} Role`;
          if (typeStr.includes('DUTY')) {
            badgeClass = 'badge-gold';
            label = 'Duty Role';
          } else if (typeStr.includes('DATA')) {
            badgeClass = 'badge-active';
            label = 'Data Role';
          } else if (typeStr.includes('ABSTRACT')) {
            badgeClass = 'badge-inactive';
            label = 'Abstract Role';
          } else if (typeStr.includes('GRC')) {
            badgeClass = 'badge-red';
            label = 'GRC Role';
          } else if (typeStr.includes('JOB')) {
            badgeClass = 'badge-blue';
            label = 'Job Role';
          }
          return (
            <span className={`badge ${badgeClass}`} style={{ fontSize: '0.72rem', fontWeight: 600 }}>
              {label}
            </span>
          );
        }
      },
      {
        key: 'roleCode',
        header: 'ROLE CODE',
        width: '28%',
        align: 'left',
        render: (row) => (
          <code style={{ 
            fontSize: '0.78rem', 
            backgroundColor: '#F1F5F9', 
            color: '#0F172A',
            padding: '0.15rem 0.4rem', 
            borderRadius: '4px',
            border: '1px solid #E2E8F0'
          }}>
            {row.roleCode || row.code || '—'}
          </code>
        )
      },
      {
        key: 'investigation',
        header: 'INVESTIGATION',
        width: '20%',
        align: 'left',
        render: (row, _idx, { onInvestigate }) => (
          <button 
            onClick={() => onInvestigate('role', row.roleCode || row.id, row.displayName || row.roleName || row.roleCode)}
            className="btn btn-secondary" 
            style={{ 
              padding: '0.2rem 0.65rem', 
              fontSize: '0.74rem',
              fontWeight: 600,
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.3rem',
              color: 'var(--accent-blue)',
              borderColor: 'rgba(53, 99, 233, 0.3)',
              backgroundColor: 'rgba(53, 99, 233, 0.05)',
              borderRadius: '4px',
              whiteSpace: 'nowrap',
              cursor: 'pointer'
            }}
          >
            <span>Inspect</span>
            <ArrowRight size={12} />
          </button>
        )
      }
    ];
  }

  if (tableType === 'privileges') {
    return [
      {
        key: 'name',
        header: 'PRIVILEGE NAME',
        width: '45%',
        align: 'left',
        render: (row) => (
          <span style={{ fontWeight: 600, color: 'var(--text-primary)', fontSize: '0.82rem' }}>
            {row.name || row.privilegeName || row.displayName || '—'}
          </span>
        )
      },
      {
        key: 'code',
        header: 'PRIVILEGE CODE',
        width: '30%',
        align: 'left',
        render: (row) => (
          <code style={{ 
            fontSize: '0.76rem', 
            backgroundColor: '#F1F5F9', 
            color: '#0F172A',
            padding: '0.15rem 0.4rem', 
            borderRadius: '4px',
            border: '1px solid #E2E8F0',
            wordBreak: 'break-all'
          }}>
            {row.code || row.privilegeCode || row.id || '—'}
          </code>
        )
      },
      {
        key: 'inheritedFrom',
        header: 'INHERITED FROM',
        width: '25%',
        align: 'left',
        render: (row) => (
          <span style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
            {row.inheritedFrom || 'Direct Assignment'}
          </span>
        )
      }
    ];
  }

  if (tableType === 'privileges_by_user') {
    return [
      {
        key: 'privilegeName',
        header: 'PRIVILEGE NAME',
        width: '28%',
        align: 'left',
        render: (row) => (
          <span style={{ fontWeight: 600, color: 'var(--text-primary)', fontSize: '0.82rem', wordBreak: 'break-word', overflowWrap: 'anywhere' }}>
            {row.privilegeName || row.name || '—'}
          </span>
        )
      },
      {
        key: 'privilegeCode',
        header: 'PRIVILEGE CODE',
        width: '28%',
        align: 'left',
        render: (row) => (
          <code style={{ 
            fontSize: '0.74rem', 
            backgroundColor: '#F1F5F9', 
            color: '#0F172A',
            padding: '0.15rem 0.4rem', 
            borderRadius: '4px',
            border: '1px solid #E2E8F0',
            wordBreak: 'break-all',
            overflowWrap: 'anywhere',
            display: 'inline-block',
            maxWidth: '100%'
          }}>
            {row.privilegeCode || row.code || '—'}
          </code>
        )
      },
      {
        key: 'description',
        header: 'DESCRIPTION',
        width: '24%',
        align: 'left',
        render: (row) => (
          <span style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', wordBreak: 'break-word', overflowWrap: 'anywhere' }}>
            {row.description || '—'}
          </span>
        )
      },
      {
        key: 'grantedViaRole',
        header: 'GRANTED VIA ROLE',
        width: '20%',
        align: 'left',
        render: (row, _idx, { onInvestigate }) => {
          const role = row.grantedViaRole || row.grantedViaRoleName || '—';
          return (
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', flexWrap: 'wrap' }}>
              <span style={{ fontSize: '0.78rem', fontWeight: 500, color: 'var(--text-primary)', wordBreak: 'break-word', overflowWrap: 'anywhere' }}>
                {role}
              </span>
              {role !== '—' && (
                <button
                  onClick={() => onInvestigate('role', row.grantedViaRoleCode || role, role)}
                  className="btn btn-secondary"
                  style={{
                    padding: '0.15rem 0.4rem',
                    fontSize: '0.68rem',
                    fontWeight: 600,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.2rem',
                    color: 'var(--accent-blue)',
                    borderColor: 'rgba(53, 99, 233, 0.3)',
                    backgroundColor: 'rgba(53, 99, 233, 0.05)',
                    borderRadius: '4px',
                    whiteSpace: 'nowrap',
                    cursor: 'pointer'
                  }}
                  title={`Inspect role ${role}`}
                >
                  <span>Role</span>
                  <ArrowRight size={10} />
                </button>
              )}
            </div>
          );
        }
      }
    ];
  }

  if (tableType === 'users_by_privilege') {
    return [
      {
        key: 'userName',
        header: 'USERNAME',
        width: '20%',
        align: 'left',
        render: (row) => (
          <code style={{ 
            fontSize: '0.76rem', 
            backgroundColor: '#F1F5F9', 
            color: '#0F172A',
            padding: '0.15rem 0.4rem', 
            borderRadius: '4px',
            border: '1px solid #E2E8F0',
            wordBreak: 'break-all',
            overflowWrap: 'anywhere',
            display: 'inline-block'
          }}>
            {row.userName || row.username || '—'}
          </code>
        )
      },
      {
        key: 'displayName',
        header: 'DISPLAY NAME',
        width: '22%',
        align: 'left',
        render: (row) => (
          <span style={{ fontWeight: 600, color: 'var(--text-primary)', fontSize: '0.82rem', wordBreak: 'break-word', overflowWrap: 'anywhere' }}>
            {row.displayName || row.userName || '—'}
          </span>
        )
      },
      {
        key: 'email',
        header: 'EMAIL',
        width: '22%',
        align: 'left',
        render: (row) => (
          <span style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', wordBreak: 'break-all', overflowWrap: 'anywhere' }}>
            {row.email || '—'}
          </span>
        )
      },
      {
        key: 'status',
        header: 'STATUS',
        width: '12%',
        align: 'center',
        render: (row) => <StatusBadge active={row.active === 'Active' || row.active === true || row.status === 'Active'} />
      },
      {
        key: 'grantedViaRole',
        header: 'GRANTED VIA ROLE',
        width: '24%',
        align: 'left',
        render: (row, _idx, { onInvestigate }) => {
          const role = row.grantedViaRole || row.grantedViaRoleName || '—';
          return (
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', flexWrap: 'wrap' }}>
              <span style={{ fontSize: '0.78rem', fontWeight: 500, color: 'var(--text-primary)', wordBreak: 'break-word', overflowWrap: 'anywhere' }}>
                {role}
              </span>
              {role !== '—' && (
                <button
                  onClick={() => onInvestigate('role', row.grantedViaRoleCode || role, role)}
                  className="btn btn-secondary"
                  style={{
                    padding: '0.15rem 0.4rem',
                    fontSize: '0.68rem',
                    fontWeight: 600,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.2rem',
                    color: 'var(--accent-blue)',
                    borderColor: 'rgba(53, 99, 233, 0.3)',
                    backgroundColor: 'rgba(53, 99, 233, 0.05)',
                    borderRadius: '4px',
                    whiteSpace: 'nowrap',
                    cursor: 'pointer'
                  }}
                  title={`Inspect role ${role}`}
                >
                  <span>Role</span>
                  <ArrowRight size={10} />
                </button>
              )}
            </div>
          );
        }
      }
    ];
  }

  if (tableType === 'role_distribution') {
    return [
      {
        key: 'roleCategory',
        header: 'ROLE CATEGORY',
        width: '24%',
        align: 'left',
        render: (row) => {
          const cat = row.category || row.roleCategory || 'Job';
          let badgeClass = 'badge-blue';
          if (cat.includes('Duty')) badgeClass = 'badge-gold';
          else if (cat.includes('Data')) badgeClass = 'badge-active';
          else if (cat.includes('Abstract')) badgeClass = 'badge-inactive';
          else if (cat.includes('GRC')) badgeClass = 'badge-red';
          return (
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
              <span className={`badge ${badgeClass}`} style={{ fontSize: '0.74rem', fontWeight: 700 }}>
                {row.roleCategory || cat}
              </span>
            </div>
          );
        }
      },
      {
        key: 'roleCount',
        header: 'TOTAL COUNT',
        width: '18%',
        align: 'center',
        render: (row) => (
          <span style={{ fontWeight: 700, color: 'var(--text-primary)', fontSize: '0.92rem' }}>
            {row.roleCount || 0}
          </span>
        )
      },
      {
        key: 'percentage',
        header: 'CATALOG SHARE (%)',
        width: '18%',
        align: 'center',
        render: (row) => (
          <span style={{ 
            display: 'inline-block',
            padding: '0.15rem 0.5rem',
            backgroundColor: '#F1F5F9',
            borderRadius: '9999px',
            fontSize: '0.78rem',
            fontWeight: 700,
            color: '#1E293B',
            border: '1px solid #E2E8F0'
          }}>
            {row.percentage || '0%'}
          </span>
        )
      },
      {
        key: 'classificationNature',
        header: 'CLASSIFICATION & ARCHITECTURE',
        width: '40%',
        align: 'left',
        render: (row, _idx, { onNavigatePage }) => (
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
            <span style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', wordBreak: 'break-word', overflowWrap: 'anywhere' }}>
              {row.nature || row.classificationNature || '—'}
            </span>
            <button
              onClick={() => onNavigatePage ? onNavigatePage('roles') : null}
              className="btn btn-secondary"
              style={{
                padding: '0.15rem 0.45rem',
                fontSize: '0.68rem',
                fontWeight: 600,
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.2rem',
                color: 'var(--accent-blue)',
                borderColor: 'rgba(53, 99, 233, 0.3)',
                backgroundColor: 'rgba(53, 99, 233, 0.05)',
                borderRadius: '4px',
                whiteSpace: 'nowrap',
                cursor: 'pointer'
              }}
              title="Explore in Roles Catalog"
            >
              <span>Explore</span>
              <ArrowRight size={10} />
            </button>
          </div>
        )
      }
    ];
  }

  if (tableType === 'user_distribution') {
    return [
      {
        key: 'category',
        header: 'USER POPULATION CATEGORY',
        width: '28%',
        align: 'left',
        render: (row) => (
          <span style={{ fontWeight: 600, color: 'var(--text-primary)', fontSize: '0.82rem' }}>
            {row.category || '—'}
          </span>
        )
      },
      {
        key: 'count',
        header: 'ACCOUNT COUNT',
        width: '18%',
        align: 'center',
        render: (row) => (
          <span style={{ fontWeight: 700, color: 'var(--text-primary)', fontSize: '0.92rem' }}>
            {row.count || 0}
          </span>
        )
      },
      {
        key: 'percentage',
        header: 'SHARE (%)',
        width: '16%',
        align: 'center',
        render: (row) => (
          <span style={{ 
            display: 'inline-block',
            padding: '0.15rem 0.5rem',
            backgroundColor: '#F1F5F9',
            borderRadius: '9999px',
            fontSize: '0.78rem',
            fontWeight: 700,
            color: '#1E293B',
            border: '1px solid #E2E8F0'
          }}>
            {row.percentage || row.share || '0%'}
          </span>
        )
      },
      {
        key: 'governanceStatus',
        header: 'GOVERNANCE STATUS',
        width: '38%',
        align: 'left',
        render: (row, _idx, { onNavigatePage }) => (
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
            <span style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', wordBreak: 'break-word', overflowWrap: 'anywhere' }}>
              {row.status || row.description || '—'}
            </span>
            <button
              onClick={() => onNavigatePage ? onNavigatePage('users') : null}
              className="btn btn-secondary"
              style={{
                padding: '0.15rem 0.45rem',
                fontSize: '0.68rem',
                fontWeight: 600,
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.2rem',
                color: 'var(--accent-blue)',
                borderColor: 'rgba(53, 99, 233, 0.3)',
                backgroundColor: 'rgba(53, 99, 233, 0.05)',
                borderRadius: '4px',
                whiteSpace: 'nowrap',
                cursor: 'pointer'
              }}
              title="Explore in Users Catalog"
            >
              <span>Explore</span>
              <ArrowRight size={10} />
            </button>
          </div>
        )
      }
    ];
  }

  if (tableType === 'role_comparison') {
    return [
      {
        key: 'roleCategory',
        header: 'ROLE CLASSIFICATION',
        width: '18%',
        align: 'left',
        render: (row) => {
          const cat = (row.roleCategory || row.category || '').toUpperCase();
          let bg = '#F1F5F9';
          let color = '#334155';
          let border = '#CBD5E1';
          if (cat.includes('DUTY')) { bg = '#FEF3C7'; color = '#B45309'; border = '#FDE68A'; }
          else if (cat.includes('JOB')) { bg = '#DBEAFE'; color = '#1D4ED8'; border = '#BFDBFE'; }
          else if (cat.includes('DATA')) { bg = '#D1FAE5'; color = '#047857'; border = '#A7F3D0'; }
          else if (cat.includes('ABSTRACT')) { bg = '#F3E8FF'; color = '#6D28D9'; border = '#DDD6FE'; }
          else if (cat.includes('GRC')) { bg = '#FFE4E6'; color = '#BE123C'; border = '#FECDD3'; }
          return (
            <span style={{
              display: 'inline-flex',
              alignItems: 'center',
              padding: '0.2rem 0.6rem',
              borderRadius: '9999px',
              fontSize: '0.74rem',
              fontWeight: 700,
              backgroundColor: bg,
              color: color,
              border: `1px solid ${border}`
            }}>
              {row.roleCategory || row.category}
            </span>
          );
        }
      },
      {
        key: 'count',
        header: 'CATALOG COUNT',
        width: '14%',
        align: 'center',
        render: (row) => (
          <span style={{ fontWeight: 700, fontSize: '0.85rem', color: 'var(--text-primary)' }}>
            {row.count}
          </span>
        )
      },
      {
        key: 'share',
        header: 'SHARE %',
        width: '12%',
        align: 'center',
        render: (row) => (
          <span style={{ 
            display: 'inline-block',
            padding: '0.15rem 0.5rem',
            backgroundColor: '#F1F5F9',
            borderRadius: '9999px',
            fontSize: '0.78rem',
            fontWeight: 700,
            color: '#1E293B',
            border: '1px solid #E2E8F0'
          }}>
            {row.share || row.percentage || '—'}
          </span>
        )
      },
      {
        key: 'purpose',
        header: 'ENTERPRISE PURPOSE',
        width: '32%',
        align: 'left',
        render: (row) => (
          <span style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', wordBreak: 'break-word', overflowWrap: 'anywhere' }}>
            {row.purpose}
          </span>
        )
      },
      {
        key: 'directAssignment',
        header: 'USER ASSIGNMENT',
        width: '24%',
        align: 'left',
        render: (row) => (
          <span style={{ 
            fontSize: '0.74rem', 
            fontWeight: 600, 
            color: (row.directAssignment || '').startsWith('Yes') ? '#047857' : '#475569' 
          }}>
            {row.directAssignment}
          </span>
        )
      }
    ];
  }

  if (tableType === 'platform_modules') {
    return [
      {
        key: 'module',
        header: 'GOVERNANCE MODULE',
        width: '24%',
        align: 'left',
        render: (row) => (
          <span style={{ fontWeight: 700, color: 'var(--accent-blue)', fontSize: '0.82rem' }}>
            {row.module}
          </span>
        )
      },
      {
        key: 'purpose',
        header: 'ENTERPRISE PURPOSE',
        width: '28%',
        align: 'left',
        render: (row) => (
          <span style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', wordBreak: 'break-word' }}>
            {row.purpose}
          </span>
        )
      },
      {
        key: 'scope',
        header: 'CATALOG SCOPE',
        width: '20%',
        align: 'left',
        render: (row) => (
          <span style={{ fontWeight: 600, fontSize: '0.78rem', color: 'var(--text-primary)' }}>
            {row.scope || row.monitored || '—'}
          </span>
        )
      },
      {
        key: 'capabilities',
        header: 'KEY CAPABILITIES',
        width: '28%',
        align: 'left',
        render: (row, _idx, { onNavigatePage }) => (
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
            <span style={{ fontSize: '0.76rem', color: 'var(--text-secondary)', wordBreak: 'break-word' }}>
              {row.capabilities || row.events || row.benefit || '—'}
            </span>
            {row.route && (
              <button
                onClick={() => onNavigatePage ? onNavigatePage(row.route) : null}
                className="btn btn-secondary"
                style={{
                  padding: '0.15rem 0.45rem',
                  fontSize: '0.68rem',
                  fontWeight: 600,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.2rem',
                  color: 'var(--accent-blue)',
                  borderColor: 'rgba(53, 99, 233, 0.3)',
                  backgroundColor: 'rgba(53, 99, 233, 0.05)',
                  borderRadius: '4px',
                  whiteSpace: 'nowrap',
                  cursor: 'pointer'
                }}
                title={`Open ${row.module}`}
              >
                <span>Open</span>
                <ArrowRight size={10} />
              </button>
            )}
          </div>
        )
      }
    ];
  }

  if (tableType === 'sod_architecture') {
    return [
      {
        key: 'controlId',
        header: 'CONTROL ID',
        width: '14%',
        align: 'left',
        render: (row) => (
          <code style={{
            fontSize: '0.76rem',
            backgroundColor: '#F1F5F9',
            color: '#0F172A',
            padding: '0.15rem 0.4rem',
            borderRadius: '4px',
            border: '1px solid #E2E8F0'
          }}>
            {row.controlId || row.id}
          </code>
        )
      },
      {
        key: 'ruleName',
        header: 'RULE NAME',
        width: '26%',
        align: 'left',
        render: (row) => (
          <span style={{ fontWeight: 600, color: 'var(--text-primary)', fontSize: '0.8rem' }}>
            {row.ruleName || row.name}
          </span>
        )
      },
      {
        key: 'controlType',
        header: 'TYPE',
        width: '14%',
        align: 'center',
        render: (row) => (
          <span className={`badge ${String(row.controlType).includes('Access') ? 'badge-blue' : 'badge-green'}`} style={{ fontSize: '0.7rem', fontWeight: 600 }}>
            {row.controlType}
          </span>
        )
      },
      {
        key: 'conflictNature',
        header: 'CONFLICT NATURE & RISK',
        width: '30%',
        align: 'left',
        render: (row) => (
          <span style={{ fontSize: '0.76rem', color: 'var(--text-secondary)', wordBreak: 'break-word' }}>
            {row.conflictNature}
          </span>
        )
      },
      {
        key: 'governanceStatus',
        header: 'STATUS',
        width: '16%',
        align: 'center',
        render: (row, _idx, { onNavigatePage }) => (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.2rem' }}>
            <span style={{ fontSize: '0.7rem', fontWeight: 600, color: '#047857' }}>
              {row.governanceStatus || 'Active'}
            </span>
            <button
              onClick={() => onNavigatePage ? onNavigatePage('risk-controls') : null}
              className="btn btn-secondary"
              style={{
                padding: '0.15rem 0.4rem',
                fontSize: '0.65rem',
                fontWeight: 600,
                color: 'var(--accent-blue)',
                borderRadius: '4px',
                cursor: 'pointer'
              }}
            >
              Inspect
            </button>
          </div>
        )
      }
    ];
  }

  if (tableType === 'certification_workflow') {
    return [
      {
        key: 'phase',
        header: 'CAMPAIGN PHASE',
        width: '22%',
        align: 'left',
        render: (row) => (
          <span style={{ fontWeight: 700, color: 'var(--text-primary)', fontSize: '0.82rem' }}>
            {row.phase}
          </span>
        )
      },
      {
        key: 'scope',
        header: 'SCOPE & OBJECTIVE',
        width: '26%',
        align: 'left',
        render: (row) => (
          <span style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
            {row.scope}
          </span>
        )
      },
      {
        key: 'actor',
        header: 'RESPONSIBLE ACTOR',
        width: '22%',
        align: 'left',
        render: (row) => (
          <span style={{ fontWeight: 600, fontSize: '0.78rem', color: '#1E293B' }}>
            {row.actor}
          </span>
        )
      },
      {
        key: 'outcome',
        header: 'ACTION & OUTCOME',
        width: '30%',
        align: 'left',
        render: (row) => (
          <span style={{ fontSize: '0.76rem', color: 'var(--text-secondary)' }}>
            {row.outcome}
          </span>
        )
      }
    ];
  }

  if (tableType === 'audit') {
    return [
      {
        key: 'timestamp',
        header: 'TIMESTAMP',
        width: '18%',
        align: 'left',
        render: (row) => <code style={{ fontSize: '0.75rem' }}>{row.timestamp}</code>
      },
      {
        key: 'username',
        header: 'USERNAME',
        width: '16%',
        align: 'left',
        render: (row) => <span style={{ fontWeight: 600 }}>{row.username}</span>
      },
      {
        key: 'businessObject',
        header: 'BUSINESS OBJECT',
        width: '22%',
        align: 'left',
        render: (row) => <code>{row.businessObject}</code>
      },
      {
        key: 'action',
        header: 'ACTION',
        width: '14%',
        align: 'center',
        render: (row) => <span className="badge badge-blue">{row.action}</span>
      },
      {
        key: 'details',
        header: 'DETAILS',
        width: '30%',
        align: 'left',
        render: (row) => <span style={{ color: 'var(--text-secondary)', fontSize: '0.75rem' }}>{row.details}</span>
      }
    ];
  }

  if (tableType === 'privileges') {
    return [
      {
        key: 'name',
        header: 'PRIVILEGE NAME',
        width: '35%',
        align: 'left',
        render: (row) => <span style={{ fontWeight: 600 }}>{row.name}</span>
      },
      {
        key: 'code',
        header: 'PRIVILEGE CODE',
        width: '35%',
        align: 'left',
        render: (row) => <code>{row.code}</code>
      },
      {
        key: 'inheritedFrom',
        header: 'INHERITED FROM',
        width: '30%',
        align: 'left',
        render: (row) => <span style={{ color: 'var(--text-secondary)' }}>{row.inheritedFrom || 'Direct'}</span>
      }
    ];
  }

  if (tableType === 'risk') {
    return [
      {
        key: 'ruleName',
        header: 'RISK RULE',
        width: '30%',
        align: 'left',
        render: (row) => <span style={{ fontWeight: 600 }}>{row.ruleName || row.name || 'Risk Rule'}</span>
      },
      {
        key: 'entity',
        header: 'TARGET ENTITY',
        width: '24%',
        align: 'left',
        render: (row) => <code>{row.entity || row.userName || row.roleCode}</code>
      },
      {
        key: 'severity',
        header: 'SEVERITY',
        width: '16%',
        align: 'center',
        render: (row) => <RiskBadge level={row.severity || row.riskLevel} />
      },
      {
        key: 'status',
        header: 'STATUS',
        width: '12%',
        align: 'center',
        render: (row) => <StatusBadge active={row.active !== false} />
      },
      {
        key: 'actions',
        header: 'ACTIONS',
        width: '18%',
        align: 'left',
        render: (row, _idx, { onInvestigate }) => (
          <button 
            onClick={() => onInvestigate('user', row.userName || row.entity, row.entity)}
            className="btn btn-secondary" 
            style={{ 
              padding: '0.2rem 0.55rem', 
              fontSize: '0.72rem',
              fontWeight: 600,
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.25rem',
              color: 'var(--accent-blue)',
              borderColor: 'rgba(53, 99, 233, 0.3)',
              backgroundColor: 'rgba(53, 99, 233, 0.05)',
              borderRadius: '4px'
            }}
          >
            <span>Inspect</span>
            <ArrowRight size={11} />
          </button>
        )
      }
    ];
  }

  if (tableType === 'access_certifications' || tableType === 'certifications') {
    return [
      {
        key: 'certificationId',
        header: 'ID',
        width: '10%',
        align: 'center',
        render: (row) => (
          <code style={{ 
            fontSize: '0.78rem', 
            backgroundColor: '#EFF6FF', 
            color: '#2563EB',
            padding: '0.15rem 0.45rem', 
            borderRadius: '4px',
            border: '1px solid #BFDBFE',
            fontWeight: 700
          }}>
            {row.certificationId || row.certificate || row.id || '—'}
          </code>
        )
      },
      {
        key: 'certificationName',
        header: 'CERTIFICATION NAME',
        width: '30%',
        align: 'left',
        render: (row, _idx, { onAskQuestion, onNavigatePage }: any) => {
          const certId = String(row.certificationId || row.certificate || row.id || '');
          const certName = row.certificationName || row.name || certId;
          return (
            <div style={{ display: 'flex', flexDirection: 'column' }}>
              <span 
                onClick={() => {
                  if (onAskQuestion && certId) {
                    onAskQuestion(`Show certifier worksheet for certification ${certId}`);
                  } else if (onNavigatePage && certId) {
                    onNavigatePage('risk-certificates', certId);
                  }
                }}
                style={{ 
                  fontWeight: 600, 
                  color: 'var(--accent-blue)', 
                  fontSize: '0.84rem', 
                  cursor: 'pointer',
                  textDecoration: 'underline',
                  textUnderlineOffset: '2px'
                }}
                title={`Click to view worksheet for ${certName}`}
              >
                {certName || '—'}
              </span>
              {(row.certifierName || row.owner) && (
                <span style={{ fontSize: '0.73rem', color: 'var(--text-secondary)', marginTop: '0.1rem' }}>
                  Owner: {row.certifierName || row.owner}
                </span>
              )}
            </div>
          );
        }
      },
      {
        key: 'type',
        header: 'TYPE',
        width: '12%',
        align: 'center',
        render: (row) => (
          <span style={{ fontSize: '0.76rem', color: 'var(--text-secondary)', fontWeight: 500 }}>
            {row.type || 'Standard'}
          </span>
        )
      },
      {
        key: 'status',
        header: 'STATUS',
        width: '11%',
        align: 'center',
        render: (row) => {
          const isActive = String(row.status || '').toLowerCase() === 'active';
          return (
            <span
              style={{
                display: 'inline-block',
                padding: '0.15rem 0.5rem',
                borderRadius: '9999px',
                fontSize: '0.72rem',
                fontWeight: 600,
                backgroundColor: isActive ? 'rgba(34, 197, 94, 0.12)' : 'rgba(100, 116, 139, 0.12)',
                color: isActive ? '#15803D' : '#475569',
                border: isActive ? '1px solid rgba(34, 197, 94, 0.3)' : '1px solid rgba(100, 116, 139, 0.25)'
              }}
            >
              {row.status || 'Active'}
            </span>
          );
        }
      },
      {
        key: 'percentComplete',
        header: '% COMPLETE',
        width: '11%',
        align: 'center',
        render: (row) => {
          const comp = row.percentComplete !== undefined ? row.percentComplete : (row.complete !== undefined && row.complete !== '—' ? row.complete : '0');
          const str = String(comp).replace('%', '');
          return (
            <span style={{ fontWeight: 700, fontSize: '0.8rem', color: 'var(--text-primary)' }}>
              {str}%
            </span>
          );
        }
      },
      {
        key: 'dueDate',
        header: 'DUE DATE',
        width: '11%',
        align: 'center',
        render: (row) => (
          <span style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
            {row.dueDate || row.due || '—'}
          </span>
        )
      },
      {
        key: 'actions',
        header: 'ACTIONS',
        width: '15%',
        align: 'center',
        render: (row, _idx, { onNavigatePage, onAskQuestion }: any) => {
          const certId = String(row.certificationId || row.certificate || row.id || '');
          return (
            <div style={{ display: 'flex', gap: '0.35rem', justifyContent: 'center' }}>
              {onAskQuestion && (
                <button 
                  onClick={() => onAskQuestion(`Show certifier worksheet for certification ${certId}`)}
                  className="btn btn-secondary" 
                  style={{ 
                    padding: '0.2rem 0.5rem', 
                    fontSize: '0.72rem',
                    fontWeight: 600,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.25rem',
                    color: 'var(--accent-blue)',
                    borderColor: 'rgba(53, 99, 233, 0.3)',
                    backgroundColor: 'rgba(53, 99, 233, 0.05)',
                    borderRadius: '4px',
                    whiteSpace: 'nowrap'
                  }}
                  title="View worksheet directly in chat"
                >
                  <span>Worksheet</span>
                  <ArrowRight size={11} />
                </button>
              )}
              <button 
                onClick={() => {
                  if (onNavigatePage) {
                    onNavigatePage('risk-certificates', certId);
                  }
                }}
                className="btn btn-secondary" 
                style={{ 
                  padding: '0.2rem 0.5rem', 
                  fontSize: '0.72rem',
                  fontWeight: 500,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.2rem',
                  color: 'var(--text-secondary)',
                  borderRadius: '4px',
                  whiteSpace: 'nowrap'
                }}
                title="Open in Access Certification Screen"
              >
                <span>Open</span>
              </button>
            </div>
          );
        }
      }
    ];
  }

  if (tableType === 'certifier_worksheet') {
    return [
      {
        key: 'userName',
        header: 'USER NAME',
        width: '18%',
        align: 'left',
        render: (row, _idx, { onInvestigate }) => {
          const u = row.userName && row.userName !== '—' ? row.userName : row.user && row.user !== '—' ? row.user : '';
          return (
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
              <span style={{ fontWeight: 600, color: 'var(--text-primary)', fontSize: '0.82rem' }}>
                {u || '—'}
              </span>
              {u && (
                <button
                  onClick={() => onInvestigate && onInvestigate('user', u, u)}
                  style={{
                    background: 'none',
                    border: 'none',
                    color: 'var(--accent-blue)',
                    cursor: 'pointer',
                    padding: 0,
                    display: 'inline-flex'
                  }}
                  title={`Inspect user ${u}`}
                >
                  <ArrowRight size={11} />
                </button>
              )}
            </div>
          );
        }
      },
      {
        key: 'roleName',
        header: 'ROLE NAME',
        width: '24%',
        align: 'left',
        render: (row) => (
          <span style={{ fontWeight: 500, color: 'var(--text-primary)', fontSize: '0.8rem' }}>
            {row.roleName && row.roleName !== '—' ? row.roleName : row.role || '—'}
          </span>
        )
      },
      {
        key: 'roleCode',
        header: 'ROLE CODE',
        width: '20%',
        align: 'left',
        render: (row) => {
          const rc = row.roleCode && row.roleCode !== '—' ? row.roleCode : row.code || '';
          return rc ? (
            <code style={{ 
              fontSize: '0.74rem', 
              backgroundColor: '#F1F5F9', 
              color: '#0F172A',
              padding: '0.12rem 0.35rem', 
              borderRadius: '4px',
              border: '1px solid #E2E8F0',
              wordBreak: 'break-all'
            }}>
              {rc}
            </code>
          ) : <span>—</span>;
        }
      },
      {
        key: 'directManager',
        header: 'DIRECT MANAGER',
        width: '14%',
        align: 'left',
        render: (row) => (
          <span style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
            {row.directManager && row.directManager !== '—' ? row.directManager : row.manager || '—'}
          </span>
        )
      },
      {
        key: 'businessUnit',
        header: 'BUSINESS UNIT',
        width: '12%',
        align: 'left',
        render: (row) => (
          <span style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
            {row.businessUnit && row.businessUnit !== '—' ? row.businessUnit : row.unit || '—'}
          </span>
        )
      },
      {
        key: 'action',
        header: 'ACTION',
        width: '12%',
        align: 'center',
        render: (row) => {
          const act = String(row.action || 'Pending').toLowerCase();
          const isPending = act.includes('pending');
          const isApproved = act.includes('approv') || act.includes('keep') || act.includes('certif');
          const isRevoked = act.includes('revok') || act.includes('remove');
          return (
            <span
              style={{
                display: 'inline-block',
                padding: '0.15rem 0.5rem',
                borderRadius: '9999px',
                fontSize: '0.7rem',
                fontWeight: 600,
                backgroundColor: isPending ? '#FEF3C7' : isApproved ? '#DCFCE7' : isRevoked ? '#FEE2E2' : '#F1F5F9',
                color: isPending ? '#D97706' : isApproved ? '#15803D' : isRevoked ? '#B91C1C' : '#475569',
                border: isPending ? '1px solid #FCD34D' : isApproved ? '1px solid #86EFAC' : isRevoked ? '1px solid #FCA5A5' : '1px solid #CBD5E1'
              }}
            >
              {row.action || 'Pending'}
            </span>
          );
        }
      }
    ];
  }

  if (tableType === 'transaction_control_incidents') {
    const fmtDate = (val: any) => {
      if (!val || val === '—') return '—';
      const d = new Date(String(val));
      if (isNaN(d.getTime())) return String(val);
      return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
    };
    const txCell = (key: string, header: string, width: string, formatter?: (v: any) => React.ReactNode): TableColumnSchema => ({
      key,
      header,
      width,
      align: 'left',
      render: (row) => {
        const v = row[key];
        if (formatter) return formatter(v);
        return (
          <span style={{ fontSize: '0.78rem', color: v && v !== '—' ? 'var(--text-primary)' : 'var(--text-secondary)', wordBreak: 'break-word', overflowWrap: 'anywhere' }}>
            {v ?? '—'}
          </span>
        );
      }
    });
    return [
      txCell('resultId', 'RESULT ID', '130px', (v) => (
        <span style={{ fontWeight: 700, color: '#D97706', fontSize: '0.8rem', whiteSpace: 'nowrap' }}>{v || '—'}</span>
      )),
      txCell('controlId', 'CONTROL ID', '130px', (v) => (
        <span style={{ fontWeight: 600, color: 'var(--text-primary)', fontSize: '0.8rem', whiteSpace: 'nowrap' }}>{v || '—'}</span>
      )),
      txCell('controlType', 'CONTROL TYPE', '150px', (v) => (
        <span style={{
          display: 'inline-block', padding: '0.18rem 0.55rem', borderRadius: '9999px', fontSize: '0.72rem', fontWeight: 600,
          backgroundColor: '#ECFDF5', color: '#047857', border: '1px solid #A7F3D0', whiteSpace: 'nowrap'
        }}>
          {v || 'Transaction Control'}
        </span>
      )),
      txCell('status', 'STATUS', '125px', (v) => {
        const s = String(v || '').toLowerCase();
        const isAccepted = s.includes('accept');
        const isRemediate = s.includes('remediat');
        const isResolved = s.includes('resolv') || s.includes('clos');
        const bg = isAccepted ? '#F3E8FF' : isRemediate ? '#FEF3C7' : isResolved ? '#DCFCE7' : '#DBEAFE';
        const color = isAccepted ? '#7E22CE' : isRemediate ? '#B45309' : isResolved ? '#15803D' : '#1D4ED8';
        const border = isAccepted ? '#D8B4FE' : isRemediate ? '#FCD34D' : isResolved ? '#86EFAC' : '#93C5FD';
        return (
          <span style={{
            display: 'inline-block', padding: '0.18rem 0.55rem', borderRadius: '9999px', fontSize: '0.72rem', fontWeight: 600,
            backgroundColor: bg, color, border: `1px solid ${border}`, whiteSpace: 'nowrap'
          }}>
            {v || '—'}
          </span>
        );
      }),
      txCell('groupingValue', 'GROUPING VALUE', '260px', (v) => (
        v && v !== '—' ? (
          <code style={{
            fontSize: '0.72rem', backgroundColor: '#F8FAFC', color: '#0F172A', padding: '0.2rem 0.45rem',
            borderRadius: '4px', border: '1px solid #E2E8F0', wordBreak: 'break-word', display: 'inline-block', maxWidth: '100%'
          }}>
            {String(v)}
          </code>
        ) : <span style={{ color: 'var(--text-secondary)' }}>—</span>
      )),
      txCell('creationDate', 'CREATION DATE', '130px', (v) => <span style={{ fontSize: '0.78rem', whiteSpace: 'nowrap' }}>{fmtDate(v)}</span>),
      txCell('closedDate', 'CLOSED DATE', '130px', (v) => <span style={{ fontSize: '0.78rem', whiteSpace: 'nowrap' }}>{fmtDate(v)}</span>),
      txCell('lastRunDate', 'LAST RUN DATE', '130px', (v) => <span style={{ fontSize: '0.78rem', whiteSpace: 'nowrap' }}>{fmtDate(v)}</span>),
      txCell('state', 'STATE', '130px'),
      txCell('createdBy', 'CREATED BY', '140px'),
      txCell('lastUpdatedDate', 'LAST UPDATED DATE', '145px', (v) => <span style={{ fontSize: '0.78rem', whiteSpace: 'nowrap' }}>{fmtDate(v)}</span>),
      txCell('incidentInformation', 'INCIDENT INFORMATION', '220px'),
      txCell('lastUpdatedBy', 'LAST UPDATED BY', '145px'),
      txCell('dataSource', 'DATA SOURCE', '130px'),
      txCell('investigator', 'INVESTIGATOR', '150px'),
      txCell('group', 'GROUP', '200px'),
      txCell('attachments', 'ATTACHMENTS', '115px'),
      txCell('comments', 'COMMENTS', '150px'),
      txCell('numberOfOccurrences', 'NUMBER OF OCCURRENCES', '165px'),
      {
        key: 'actions',
        header: 'Action',
        width: '105px',
        align: 'center',
        render: (row, _idx, { onAskQuestion }) => (
          <button
            onClick={() => onAskQuestion?.(`Give me complete details of incident ${row.resultId || row.id}`)}
            className="btn btn-secondary"
            style={{
              padding: '0.22rem 0.55rem',
              fontSize: '0.74rem',
              fontWeight: 600,
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.3rem',
              color: '#0F172A',
              backgroundColor: '#FFFFFF',
              border: '1px solid #CBD5E1',
              borderRadius: '6px',
              whiteSpace: 'nowrap',
              cursor: 'pointer'
            }}
            title={`View incident ${row.resultId || row.id}`}
          >
            <Eye size={13} />
            <span>View</span>
          </button>
        )
      }
    ];
  }

  const declaredCols = (Array.isArray(rawColumns) ? rawColumns : [])
    .map(normalizeRawColumn)
    .filter((c): c is { key: string; header: string } => c !== null);

  const inferredCols = rows.length > 0
    ? Object.keys(rows[0])
        .filter(k => k !== 'id' && !k.startsWith('_'))
        .map(normalizeRawColumn)
        .filter((c): c is { key: string; header: string } => c !== null)
    : [];

  // Fall back to inferred row keys, then to a bare Attribute/Value pair, so an
  // empty or fully malformed column list cannot divide by zero below.
  let cols = declaredCols.length > 0 ? declaredCols : inferredCols;
  if (cols.length === 0) {
    cols = [
      { key: 'Attribute', header: 'ATTRIBUTE' },
      { key: 'Value', header: 'VALUE' }
    ];
  }

  const pct = Math.floor(100 / cols.length) + '%';
  return cols.map(({ key: colKey, header }) => ({
    key: colKey,
    header,
    width: pct,
    align: 'left',
    render: (row) => {
      // Match ignoring case, spaces and underscores so a 'Role Name' column
      // still resolves against a role_name row field.
      const target = canonicalizeColumnName(colKey);
      const foundKey = Object.keys(row).find(k => canonicalizeColumnName(k) === target);
      const val = foundKey !== undefined ? row[foundKey] : row[colKey];
      if (typeof val === 'boolean') {
        return <StatusBadge active={val} />;
      }
      return (
        <span style={{ wordBreak: 'break-word', overflowWrap: 'anywhere', display: 'inline-block', maxWidth: '100%' }}>
          {String(val ?? '—')}
        </span>
      );
    }
  }));
}

export const PaginatedTable = React.memo(function PaginatedTable({
  table,
  metadata,
  onNavigatePage,
  onInvestigate,
  onInspectRole,
  onAskQuestion,
  initialPage = 1,
  initialPageSize = 10,
  initialFilterText = '',
  onStateChange
}: {
  table: { type: string; columns: RawTableColumn[]; rows: any[] };
  metadata?: any;
  onNavigatePage?: (pageId: string, filter?: string) => void;
  onInvestigate: (type: 'role' | 'user', id: string, name: string, initialTab?: string) => void;
  onInspectRole: (roleName: string) => void;
  onAskQuestion?: (question: string) => void;
  initialPage?: number;
  initialPageSize?: number;
  initialFilterText?: string;
  onStateChange?: (state: { currentPage: number; pageSize: number; filterText: string }) => void;
}) {
  const [currentPage, setCurrentPage] = useState(initialPage);
  const [pageSize, setPageSize] = useState(initialPageSize);
  const [filterText, setFilterText] = useState(initialFilterText);

  React.useEffect(() => {
    if (initialPage !== undefined && initialPage !== currentPage) {
      setCurrentPage(initialPage);
    }
  }, [initialPage]);

  React.useEffect(() => {
    if (initialPageSize !== undefined && initialPageSize !== pageSize) {
      setPageSize(initialPageSize);
    }
  }, [initialPageSize]);

  React.useEffect(() => {
    if (initialFilterText !== undefined && initialFilterText !== filterText) {
      setFilterText(initialFilterText);
    }
  }, [initialFilterText]);

  const handlePageChange = (newPage: number | ((prev: number) => number)) => {
    setCurrentPage(prev => {
      const next = typeof newPage === 'function' ? newPage(prev) : newPage;
      onStateChange?.({ currentPage: next, pageSize, filterText });
      return next;
    });
  };

  const handlePageSizeChange = (newSize: number) => {
    setPageSize(newSize);
    setCurrentPage(1);
    onStateChange?.({ currentPage: 1, pageSize: newSize, filterText });
  };

  const handleFilterTextChange = (newFilter: string) => {
    setFilterText(newFilter);
    setCurrentPage(1);
    onStateChange?.({ currentPage: 1, pageSize, filterText: newFilter });
  };

  const rows = table?.rows || [];
  const filteredRows = rows.filter((row: any) => {
    if (!filterText.trim()) return true;
    const term = filterText.toLowerCase();
    return Object.values(row).some(val => 
      String(val).toLowerCase().includes(term)
    );
  });

  const totalMatching = metadata?.matchingCount !== undefined ? Math.max(metadata.matchingCount, filteredRows.length) : filteredRows.length;
  const totalPages = Math.max(1, Math.ceil(filteredRows.length / pageSize));
  const validCurrentPage = Math.min(Math.max(1, currentPage), totalPages);
  const startIndex = (validCurrentPage - 1) * pageSize;
  const endIndex = Math.min(startIndex + pageSize, filteredRows.length);
  const pageRows = filteredRows.slice(startIndex, endIndex);

  const columns = useMemo(() => {
    return getTableColumns(table.type, table.columns, rows);
  }, [table.type, table.columns, rows]);

  const exportColumns = useMemo(() => {
    return columns
      .filter(c => c.key !== 'actions')
      .map(c => ({
        key: c.key,
        label: c.header,
        getValue: (row: any) => {
          const target = canonicalizeColumnName(c.key);
          const foundKey = Object.keys(row).find(k => canonicalizeColumnName(k) === target);
          return foundKey !== undefined ? row[foundKey] : row[c.key];
        }
      }));
  }, [columns]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem', margin: '0.35rem 0', width: '100%' }}>
      <div style={{ 
        display: 'flex', 
        justifyContent: 'space-between', 
        alignItems: 'flex-start', 
        flexWrap: 'wrap', 
        gap: '0.75rem', 
        padding: '0.2rem 0 0.4rem 0'
      }}>
        <div>
          <div style={{ fontSize: '0.88rem', fontWeight: 700, color: 'var(--text-primary)', lineHeight: 1.3 }}>
            {totalMatching} {
              table.type === 'role_distribution'
                ? 'role classifications in enterprise catalog'
                : table.type === 'user_distribution'
                  ? 'user identity metrics in enterprise population'
                  : table.type === 'role_comparison'
                    ? 'architectural role classifications compared'
                    : table.type === 'platform_modules'
                      ? 'enterprise governance capabilities & modules'
                      : table.type === 'sod_architecture'
                        ? 'automated Segregation of Duties controls'
                        : table.type === 'certification_workflow'
                          ? 'access review campaign lifecycle phases'
                          : table.type === 'users' || table.type === 'users_by_privilege'
                            ? 'users match this query'
                            : table.type === 'privileges' || table.type === 'privileges_by_user'
                              ? 'privileges match this query'
                              : table.type === 'roles' || table.type === 'roles_by_privilege'
                                ? 'roles match this query'
                                : `${(table.type || 'records').replace(/_/g, ' ')} match this query`
            }
          </div>
          <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginTop: '0.15rem' }}>
            Showing {filteredRows.length > 0 ? startIndex + 1 : 0}–{endIndex} of {filteredRows.length} · Page {validCurrentPage} of {totalPages}
          </div>
        </div>
        
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
          {rows.length > 5 && (
            <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
              <Search size={13} style={{ position: 'absolute', left: '0.6rem', color: 'var(--text-muted)', pointerEvents: 'none' }} />
              <input
                type="text"
                className="form-input"
                style={{ 
                  padding: '0.25rem 0.5rem 0.25rem 1.8rem', 
                  fontSize: '0.75rem', 
                  width: '150px', 
                  height: '30px', 
                  borderRadius: '6px' 
                }}
                placeholder="Search rows..."
                value={filterText}
                onChange={(e) => handleFilterTextChange(e.target.value)}
              />
            </div>
          )}

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
            <span>Per page:</span>
            <select
              className="form-select"
              style={{ 
                padding: '0.15rem 0.4rem', 
                fontSize: '0.75rem', 
                height: '30px', 
                borderRadius: '6px',
                borderColor: 'var(--border-color)',
                backgroundColor: '#FFFFFF'
              }}
              value={pageSize}
              onChange={(e) => handlePageSizeChange(Number(e.target.value))}
            >
              <option value={10}>10</option>
              <option value={25}>25</option>
              <option value={50}>50</option>
              <option value={100}>100</option>
            </select>
          </div>

          <TableExportControl
            filename={table.type || 'investigation_records'}
            data={filteredRows}
            totalCount={filteredRows.length}
            columns={exportColumns}
          />
        </div>
      </div>

      <div 
        className="table-container" 
        style={{ 
          margin: 0, 
          width: '100%', 
          overflowX: 'auto',
          border: '1px solid var(--border-color)',
          borderRadius: '8px',
          boxShadow: '0 1px 3px rgba(0,0,0,0.02)'
        }}
      >
        <table 
          className="enterprise-table" 
          style={{ 
            width: '100%', 
            minWidth: columns.length >= 4 ? `${Math.max(880, columns.length * 180)}px` : '100%',
            tableLayout: 'fixed',
            borderCollapse: 'collapse',
            fontSize: '0.85rem' 
          }}
        >
          <colgroup>
            {columns.map((col, idx) => (
              <col key={col.key || idx} style={{ width: col.width }} />
            ))}
          </colgroup>
          <thead>
            <tr style={{ backgroundColor: '#F1F5FB' }}>
              {columns.map((col, idx) => (
                <th 
                  key={col.key || idx} 
                  style={{ 
                    width: col.width,
                    textAlign: col.align || 'left',
                    backgroundColor: '#F1F5FB',
                    color: '#0F172A',
                    fontWeight: 700,
                    fontSize: '0.72rem',
                    letterSpacing: '0.06em',
                    textTransform: 'uppercase',
                    padding: '0.75rem 1rem',
                    borderBottom: '1px solid #E2E8F0',
                    whiteSpace: 'nowrap'
                  }}
                >
                  {col.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {pageRows.length === 0 ? (
              <tr>
                <td colSpan={columns.length} style={{ textAlign: 'center', padding: '2rem 1rem', color: 'var(--text-muted)' }}>
                  No records match your filter.
                </td>
              </tr>
            ) : (
              pageRows.map((row: any, rIdx: number) => (
                <tr key={row.id || row.userName || row.roleCode || rIdx}>
                  {columns.map((col, cIdx) => (
                    <td 
                      key={col.key || cIdx} 
                      style={{ 
                        width: col.width,
                        textAlign: col.align || 'left',
                        padding: '0.75rem 1rem',
                        borderBottom: '1px solid var(--border-color)',
                        verticalAlign: 'middle',
                        wordBreak: 'break-word',
                        overflowWrap: 'anywhere',
                        whiteSpace: 'normal'
                      }}
                    >
                      {col.render 
                        ? col.render(row, rIdx, { onInvestigate, onInspectRole, onNavigatePage, onAskQuestion }) 
                        : (row[col.key] !== undefined ? String(row[col.key]) : '—')}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {totalPages > 1 && (
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '0.5rem', fontSize: '0.75rem', flexWrap: 'wrap', gap: '0.5rem' }}>
          <div style={{ color: 'var(--text-secondary)' }}>
            Showing {filteredRows.length > 0 ? startIndex + 1 : 0}–{endIndex} of {filteredRows.length} (Page {validCurrentPage} of {totalPages})
          </div>
          <div style={{ display: 'flex', gap: '0.25rem', alignItems: 'center' }}>
            <button
              onClick={() => handlePageChange(1)}
              disabled={validCurrentPage === 1}
              className="btn btn-secondary"
              style={{ padding: '0.2rem 0.5rem', fontSize: '0.75rem', opacity: validCurrentPage === 1 ? 0.4 : 1, cursor: validCurrentPage === 1 ? 'not-allowed' : 'pointer' }}
              title="First Page"
            >
              First
            </button>
            <button
              onClick={() => handlePageChange(prev => Math.max(1, prev - 1))}
              disabled={validCurrentPage === 1}
              className="btn btn-secondary"
              style={{ padding: '0.2rem 0.5rem', fontSize: '0.75rem', opacity: validCurrentPage === 1 ? 0.4 : 1, cursor: validCurrentPage === 1 ? 'not-allowed' : 'pointer' }}
              title="Previous Page"
            >
              Prev
            </button>
            
            {Array.from({ length: Math.min(5, totalPages) }, (_, i) => {
              let pageNum = validCurrentPage;
              if (totalPages <= 5) {
                pageNum = i + 1;
              } else if (validCurrentPage <= 3) {
                pageNum = i + 1;
              } else if (validCurrentPage >= totalPages - 2) {
                pageNum = totalPages - 4 + i;
              } else {
                pageNum = validCurrentPage - 2 + i;
              }
              if (pageNum < 1 || pageNum > totalPages) return null;
              return (
                <button
                  key={pageNum}
                  onClick={() => handlePageChange(pageNum)}
                  className={`btn ${validCurrentPage === pageNum ? 'btn-primary' : 'btn-secondary'}`}
                  style={{ 
                    padding: '0.2rem 0.5rem', 
                    fontSize: '0.75rem',
                    minWidth: '28px',
                    backgroundColor: validCurrentPage === pageNum ? 'var(--accent-blue)' : '',
                    color: validCurrentPage === pageNum ? '#ffffff' : '',
                    fontWeight: validCurrentPage === pageNum ? 700 : 500
                  }}
                >
                  {pageNum}
                </button>
              );
            })}

            <button
              onClick={() => handlePageChange(prev => Math.min(totalPages, prev + 1))}
              disabled={validCurrentPage === totalPages}
              className="btn btn-secondary"
              style={{ padding: '0.2rem 0.5rem', fontSize: '0.75rem', opacity: validCurrentPage === totalPages ? 0.4 : 1, cursor: validCurrentPage === totalPages ? 'not-allowed' : 'pointer' }}
              title="Next Page"
            >
              Next
            </button>
            <button
              onClick={() => handlePageChange(totalPages)}
              disabled={validCurrentPage === totalPages}
              className="btn btn-secondary"
              style={{ padding: '0.2rem 0.45rem', fontSize: '0.75rem', opacity: validCurrentPage === totalPages ? 0.4 : 1, cursor: validCurrentPage === totalPages ? 'not-allowed' : 'pointer' }}
              title="Last Page"
            >
              Last
            </button>
          </div>
        </div>
      )}
    </div>
  );
});

export const AssignedRolesList = React.memo(function AssignedRolesList({ 
  roles, 
  onInspectRole,
  onInvestigate,
  initialPage = 1,
  onPageChange
}: { 
  roles: any[]; 
  onInspectRole?: (roleName: string) => void;
  onInvestigate?: (type: 'role' | 'user', id: string, name: string) => void;
  initialPage?: number;
  onPageChange?: (page: number) => void;
}) {
  const [currentPage, setCurrentPage] = useState(initialPage);
  const pageSize = 10;
  const totalPages = Math.max(1, Math.ceil(roles.length / pageSize));
  const validCurrentPage = Math.min(Math.max(1, currentPage), totalPages);
  const startIndex = (validCurrentPage - 1) * pageSize;
  const pageRoles = roles.slice(startIndex, startIndex + pageSize);

  React.useEffect(() => {
    if (initialPage !== undefined && initialPage !== currentPage) {
      setCurrentPage(initialPage);
    }
  }, [initialPage]);

  const handlePageChange = (newPage: number | ((prev: number) => number)) => {
    setCurrentPage(prev => {
      const next = typeof newPage === 'function' ? newPage(prev) : newPage;
      onPageChange?.(next);
      return next;
    });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem', width: '100%' }}>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: '0.75rem', width: '100%' }}>
        {pageRoles.map((role: any, idx: number) => {
          const rName = role.roleName || (typeof role === 'string' ? role : 'Unknown Role');
          const rCode = role.roleCode || (typeof role === 'string' ? role : '');
          const isCustom = role.isCustom || (typeof role === 'string' && (role.startsWith('CLAAPS_') || role.startsWith('CUSTOM_')));

          const isHighPriv = rName.toLowerCase().includes('security') || 
                             rName.toLowerCase().includes('administrator') || 
                             rName.toLowerCase().includes('manager') ||
                             rName.toLowerCase().includes('analyst') ||
                             rCode.toLowerCase().includes('it_security_manager') ||
                             rCode.toLowerCase().includes('security_administrator') ||
                             rCode.toLowerCase().includes('admin');

          return (
            <div key={idx} className="glass-panel animate-fade-in" style={{
              padding: '0.85rem 1rem',
              fontSize: '0.85rem',
              display: 'flex',
              flexDirection: 'column',
              gap: '0.35rem',
              borderLeft: `4px solid ${isHighPriv ? 'var(--accent-red)' : 'var(--accent-gold)'}`,
              borderRadius: 'var(--radius-md)'
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{rName}</span>
                <div style={{ display: 'flex', gap: '0.35rem' }}>
                  {role.category && (
                    <span className="badge badge-blue" style={{ fontSize: '0.65rem' }}>
                      {role.category}
                    </span>
                  )}
                  {isHighPriv && (
                    <span className="badge badge-inactive" style={{ fontSize: '0.65rem' }}>
                      High Privilege
                    </span>
                  )}
                </div>
              </div>
              
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <code style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>{rCode}</code>
                <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>
                  {isCustom ? 'Custom Role' : 'Oracle Predefined'}
                </span>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '0.35rem', borderTop: '1px solid var(--border-color)', paddingTop: '0.35rem' }}>
                <button
                  onClick={() => {
                    if (onInvestigate) {
                      onInvestigate('role', rCode || rName, rName);
                    } else if (onInspectRole) {
                      onInspectRole(rCode || rName);
                    }
                  }}
                  className="btn btn-secondary"
                  style={{ 
                    padding: '0.25rem 0.6rem', 
                    fontSize: '0.75rem', 
                    display: 'flex', 
                    alignItems: 'center', 
                    gap: '0.25rem',
                    color: 'var(--accent-blue)',
                    borderColor: 'rgba(53, 99, 233, 0.25)',
                    background: 'transparent',
                    cursor: 'pointer',
                    fontWeight: 600
                  }}
                >
                  <span>Inspect Role</span>
                  <ArrowRight size={12} />
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {totalPages > 1 && (
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '0.5rem', fontSize: '0.75rem' }}>
          <span style={{ color: 'var(--text-muted)' }}>
            Showing {startIndex + 1}–{Math.min(startIndex + pageSize, roles.length)} of {roles.length} roles (Page {validCurrentPage} of {totalPages})
          </span>
          <div style={{ display: 'flex', gap: '0.25rem' }}>
            <button
              onClick={() => handlePageChange(p => Math.max(1, p - 1))}
              disabled={validCurrentPage === 1}
              className="btn btn-secondary"
              style={{ padding: '0.2rem 0.5rem', fontSize: '0.75rem', opacity: validCurrentPage === 1 ? 0.4 : 1, cursor: validCurrentPage === 1 ? 'not-allowed' : 'pointer' }}
            >
              Previous
            </button>
            <button
              onClick={() => handlePageChange(p => Math.min(totalPages, p + 1))}
              disabled={validCurrentPage === totalPages}
              className="btn btn-secondary"
              style={{ padding: '0.2rem 0.5rem', fontSize: '0.75rem', opacity: validCurrentPage === totalPages ? 0.4 : 1, cursor: validCurrentPage === totalPages ? 'not-allowed' : 'pointer' }}
            >
              Next
            </button>
          </div>
        </div>
      )}
    </div>
  );
});

export interface RoleHierarchyExplorerData {
  roleName: string;
  roleCode: string;
  category?: string;
  direction?: string;
  totalInherited: number;
  directCount?: number;
  nestedCount?: number;
  privilegeSummary?: {
    directPrivileges: number;
    indirectPrivileges: number;
    totalPrivileges: number;
  } | null;
  related: Array<{
    roleCode: string;
    roleName: string;
    category?: string | null;
    module?: string | null;
    relationship?: string;
    privilegeCount?: number;
    directPrivilegeCount?: number;
  }>;
}

export const RoleHierarchyExplorerCard = React.memo(function RoleHierarchyExplorerCard({
  explorer,
  onInvestigate,
}: {
  explorer: RoleHierarchyExplorerData;
  onInvestigate?: (type: 'role' | 'user', id: string, name: string, initialTab?: string) => void;
}) {
  const [search, setSearch] = useState('');
  const related = Array.isArray(explorer?.related) ? explorer.related : [];
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return related;
    return related.filter(
      (r) =>
        String(r.roleName || '').toLowerCase().includes(q) ||
        String(r.roleCode || '').toLowerCase().includes(q) ||
        String(r.category || '').toLowerCase().includes(q)
    );
  }, [related, search]);

  const directPrivs = explorer.privilegeSummary?.directPrivileges ?? 0;
  const totalPrivs = explorer.privilegeSummary?.totalPrivileges ?? 0;
  const rootCat = String(explorer.category || 'Job').toUpperCase();

  return (
    <div
      style={{
        border: '1px solid #E2E8F0',
        borderRadius: '12px',
        backgroundColor: '#FFFFFF',
        overflow: 'hidden',
        boxShadow: '0 1px 3px rgba(15, 23, 42, 0.04)',
      }}
    >
      {/* Header matching Role Hierarchy Explorer */}
      <div
        style={{
          padding: '0.85rem 1.1rem',
          borderBottom: '1px solid #E2E8F0',
          backgroundColor: '#F8FAFC',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '0.75rem',
        }}
      >
        <div>
          <div style={{ fontSize: '0.95rem', fontWeight: 700, color: '#0F172A' }}>
            Role Hierarchy Explorer
          </div>
          <div style={{ fontSize: '0.75rem', color: '#64748B' }}>
            Job Role &rarr; Duty Role &rarr; Granted Privileges Tree
          </div>
        </div>
        <button
          type="button"
          onClick={() => onInvestigate?.('role', explorer.roleCode, explorer.roleName, 'HIERARCHY')}
          className="btn btn-secondary"
          style={{ padding: '0.28rem 0.65rem', fontSize: '0.74rem', fontWeight: 600 }}
        >
          Open Full Explorer &rarr;
        </button>
      </div>

      {/* Role Summary & Search */}
      <div style={{ padding: '1rem 1.1rem', borderBottom: '1px solid #F1F5F9' }}>
        <div style={{ fontSize: '1.05rem', fontWeight: 700, color: '#0F172A' }}>{explorer.roleName}</div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap', marginTop: '0.25rem' }}>
          <code style={{ fontSize: '0.75rem', color: '#475569' }}>{explorer.roleCode}</code>
          <span style={{ fontSize: '0.76rem', fontWeight: 600, color: '#334155' }}>{explorer.category || 'Job'}</span>
        </div>
        <div style={{ fontSize: '0.78rem', color: '#475569', marginTop: '0.35rem' }}>
          Total Inherited Roles: <strong>{explorer.totalInherited}</strong>
          {explorer.privilegeSummary && (
            <>
              {' '}• Direct Privileges: <strong>{directPrivs}</strong>
              {' '}• Total Privileges: <strong>{totalPrivs}</strong>
            </>
          )}
        </div>

        <div style={{ position: 'relative', marginTop: '0.75rem', maxWidth: '340px' }}>
          <Search
            size={14}
            style={{ position: 'absolute', left: '0.65rem', top: '50%', transform: 'translateY(-50%)', color: '#94A3B8' }}
          />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search roles..."
            style={{
              width: '100%',
              padding: '0.42rem 0.65rem 0.42rem 2rem',
              fontSize: '0.78rem',
              borderRadius: '8px',
              border: '1px solid #CBD5E1',
              outline: 'none',
            }}
          />
        </div>
      </div>

      {/* Tree Body */}
      <div style={{ padding: '1rem 1.1rem', backgroundColor: '#FAFBFD' }}>
        <div style={{ fontSize: '0.72rem', fontWeight: 700, color: '#D97706', letterSpacing: '0.04em', marginBottom: '0.65rem' }}>
          INHERITANCE TREE: JOB ROLE &rarr; DUTY ROLE &rarr; PRIVILEGES
        </div>

        {/* Root Focus Role */}
        <div
          style={{
            padding: '0.85rem 1rem',
            borderRadius: '10px',
            backgroundColor: '#EEF2FF',
            border: '1px solid #C7D2FE',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '0.75rem',
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', minWidth: 0 }}>
            <div
              style={{
                width: '32px',
                height: '32px',
                borderRadius: '8px',
                backgroundColor: '#1D4ED8',
                color: '#FFFFFF',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              <Shield size={16} />
            </div>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 700, fontSize: '0.88rem', color: '#0F172A' }}>{explorer.roleName}</div>
              <div style={{ fontSize: '0.72rem', color: '#64748B', wordBreak: 'break-all' }}>{explorer.roleCode}</div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginTop: '0.25rem' }}>
                <span style={{ fontSize: '0.66rem', fontWeight: 700, color: '#1E293B' }}>{rootCat}</span>
                <span style={{ fontSize: '0.68rem', color: '#475569' }}>Root Focus Role</span>
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onInvestigate?.('role', explorer.roleCode, explorer.roleName, 'PRIVILEGES')}
            className="btn btn-secondary"
            style={{
              padding: '0.28rem 0.65rem',
              fontSize: '0.74rem',
              fontWeight: 600,
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.3rem',
              borderRadius: '9999px',
              backgroundColor: '#FFFFFF',
              border: '1px solid #CBD5E1',
            }}
          >
            <Key size={12} />
            <span>{directPrivs} Privileges &rsaquo;</span>
          </button>
        </div>

        {/* Inherited Roles */}
        <div
          style={{
            marginLeft: '1.1rem',
            paddingLeft: '0.9rem',
            borderLeft: '2px solid #E2E8F0',
            marginTop: '0.65rem',
            display: 'flex',
            flexDirection: 'column',
            gap: '0.55rem',
            maxHeight: '360px',
            overflowY: 'auto',
          }}
        >
          {filtered.length === 0 ? (
            <div style={{ padding: '0.75rem', fontSize: '0.8rem', color: '#64748B' }}>
              {related.length === 0 ? 'No inherited roles found in hierarchy.' : 'No inherited roles match your search.'}
            </div>
          ) : (
            filtered.map((r, i) => {
              const cat = String(r.category || 'Duty').toUpperCase();
              const isDuty = cat === 'DUTY';
              const isAbstract = cat === 'ABSTRACT';
              const badgeBg = isDuty ? '#FEF3C7' : isAbstract ? '#F1F5F9' : '#EFF6FF';
              const badgeColor = isDuty ? '#B45309' : isAbstract ? '#475569' : '#1D4ED8';
              const privCnt = r.privilegeCount ?? 0;
              return (
                <div
                  key={`${r.roleCode}-${i}`}
                  style={{
                    padding: '0.75rem 0.9rem',
                    borderRadius: '10px',
                    backgroundColor: '#FFFFFF',
                    border: '1px solid #E2E8F0',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '0.75rem',
                    flexWrap: 'wrap',
                  }}
                >
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontWeight: 700, fontSize: '0.84rem', color: '#0F172A' }}>{r.roleName}</div>
                    <div style={{ fontSize: '0.72rem', color: '#64748B', wordBreak: 'break-all', marginTop: '0.1rem' }}>
                      {r.roleCode}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', marginTop: '0.3rem', flexWrap: 'wrap' }}>
                      <span
                        style={{
                          padding: '0.1rem 0.45rem',
                          borderRadius: '6px',
                          fontSize: '0.66rem',
                          fontWeight: 700,
                          backgroundColor: badgeBg,
                          color: badgeColor,
                        }}
                      >
                        {cat}
                      </span>
                      <span style={{ fontSize: '0.7rem', color: '#475569', fontWeight: 600 }}>
                        {r.relationship === 'Direct' ? `${cat} granted to ${rootCat}` : 'Nested (through another role)'}
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onInvestigate?.('role', r.roleCode, r.roleName, 'PRIVILEGES')}
                    className="btn btn-secondary"
                    style={{
                      padding: '0.24rem 0.6rem',
                      fontSize: '0.72rem',
                      fontWeight: 600,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.25rem',
                      borderRadius: '9999px',
                      backgroundColor: '#F8FAFC',
                      border: '1px solid #E2E8F0',
                      color: privCnt > 0 ? '#0F172A' : '#94A3B8',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    <Key size={11} />
                    <span>{privCnt} Privileges{privCnt > 0 ? ' ›' : ''}</span>
                  </button>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
});
