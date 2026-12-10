import React, { useState } from 'react';
import { PieChart, UserCheck, CheckCircle, Wrench, ShieldCheck, X } from 'lucide-react';

export type LifecycleStatusKey = 'ALL' | 'ASSIGNED' | 'ACCEPTED' | 'REMEDIATE' | 'RESOLVED';

export interface DomainIncidentStats {
  total: number;
  assigned: number;
  accepted: number;
  remediate: number;
  resolved: number;
}

export interface DomainIncidentStatusCardProps {
  domain: 'ACCESS' | 'TRANSACTION';
  stats: DomainIncidentStats;
  activeFilter: LifecycleStatusKey;
  onFilterChange: (next: LifecycleStatusKey) => void;
  isActiveDomain?: boolean;
  onSelectDomain?: () => void;
}

export const DomainIncidentStatusCard: React.FC<DomainIncidentStatusCardProps> = ({
  domain,
  stats,
  activeFilter,
  onFilterChange,
  isActiveDomain,
  onSelectDomain,
}) => {
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const isAccess = domain === 'ACCESS';
  const accentColor = isAccess ? '#3B82F6' : '#10B981';
  const accentBg = isAccess ? 'rgba(59, 130, 246, 0.1)' : 'rgba(16, 185, 129, 0.1)';
  const accentBorder = isAccess ? 'rgba(59, 130, 246, 0.25)' : 'rgba(16, 185, 129, 0.25)';

  const total = stats.total || 0;
  const items: Array<{
    key: Exclude<LifecycleStatusKey, 'ALL'>;
    label: string;
    subtitle: string;
    count: number;
    pct: number;
    color: string;
    bg: string;
    icon: any;
  }> = [
    {
      key: 'ASSIGNED',
      label: 'Assigned',
      subtitle: 'Pending review',
      count: stats.assigned || 0,
      pct: total > 0 ? ((stats.assigned || 0) / total) * 100 : 0,
      color: '#3B82F6',
      bg: 'rgba(59, 130, 246, 0.1)',
      icon: UserCheck,
    },
    {
      key: 'ACCEPTED',
      label: 'Accepted',
      subtitle: 'Risk accepted',
      count: stats.accepted || 0,
      pct: total > 0 ? ((stats.accepted || 0) / total) * 100 : 0,
      color: '#8B5CF6',
      bg: 'rgba(139, 92, 246, 0.1)',
      icon: CheckCircle,
    },
    {
      key: 'REMEDIATE',
      label: 'Remediate',
      subtitle: 'Fix in progress',
      count: stats.remediate || 0,
      pct: total > 0 ? ((stats.remediate || 0) / total) * 100 : 0,
      color: '#F59E0B',
      bg: 'rgba(245, 158, 11, 0.1)',
      icon: Wrench,
    },
    {
      key: 'RESOLVED',
      label: 'Resolved',
      subtitle: 'Closed / mitigated',
      count: stats.resolved || 0,
      pct: total > 0 ? ((stats.resolved || 0) / total) * 100 : 0,
      color: '#10B981',
      bg: 'rgba(16, 185, 129, 0.1)',
      icon: ShieldCheck,
    },
  ];

  const openActionableCount = (stats.assigned || 0) + (stats.remediate || 0);
  const openActionablePct = total > 0 ? (openActionableCount / total) * 100 : 0;
  const resolvedPct = total > 0 ? ((stats.resolved || 0) / total) * 100 : 0;

  const radius = 60;
  const circumference = 2 * Math.PI * radius;
  let accOffset = 0;
  const activeHoveredItem = hoveredKey ? items.find(i => i.key === hoveredKey) : null;

  const handleStatusClick = (key: Exclude<LifecycleStatusKey, 'ALL'>) => {
    if (onSelectDomain && isActiveDomain === false) {
      onSelectDomain();
    }
    onFilterChange(activeFilter === key && isActiveDomain !== false ? 'ALL' : key);
  };

  return (
    <div
      className="glass-panel"
      onClick={onSelectDomain}
      style={{
        padding: '1.25rem 1.35rem',
        width: '100%',
        maxWidth: '100%',
        minWidth: 0,
        boxSizing: 'border-box',
        border: isActiveDomain
          ? `1px solid ${accentBorder}`
          : '1px solid var(--border-color)',
        backgroundColor: 'var(--bg-secondary)',
        borderRadius: '12px',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        cursor: onSelectDomain ? 'pointer' : 'default',
        transition: 'all 0.2s ease',
      }}
    >
      {/* Top Header Row */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem', marginBottom: '1.15rem', minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', minWidth: 0 }}>
          <div style={{
            width: '34px',
            height: '34px',
            borderRadius: '9px',
            backgroundColor: accentBg,
            border: `1px solid ${accentBorder}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
          }}>
            <PieChart size={18} style={{ color: accentColor }} />
          </div>
          <div style={{ minWidth: 0 }}>
            <h4 style={{ margin: 0, fontSize: '1rem', fontWeight: 700, color: 'var(--text-primary)', fontFamily: 'var(--font-header)' }}>
              {isAccess ? 'Access' : 'Transaction'} Controls Incident Status
            </h4>
            <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)', marginTop: '0.1rem' }}>
              Click any chart segment or status card to filter incidents below
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
          <span style={{
            fontSize: '0.74rem',
            fontWeight: 600,
            padding: '0.25rem 0.65rem',
            borderRadius: '9999px',
            backgroundColor: 'rgba(59, 130, 246, 0.08)',
            color: '#3B82F6',
            border: '1px solid rgba(59, 130, 246, 0.2)',
          }}>
            Actionable: {openActionablePct.toFixed(1)}%
          </span>
          <span style={{
            fontSize: '0.74rem',
            fontWeight: 600,
            padding: '0.25rem 0.65rem',
            borderRadius: '9999px',
            backgroundColor: 'rgba(16, 185, 129, 0.08)',
            color: '#10B981',
            border: '1px solid rgba(16, 185, 129, 0.2)',
          }}>
            Resolved: {resolvedPct.toFixed(1)}%
          </span>

          {activeFilter !== 'ALL' && (isActiveDomain === undefined || isActiveDomain) && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onFilterChange('ALL');
              }}
              className="btn btn-secondary"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.35rem',
                fontSize: '0.74rem',
                padding: '0.25rem 0.6rem',
                color: 'var(--accent-gold)',
                borderColor: 'var(--accent-gold)',
              }}
              title="Clear incident status filter"
            >
              <X size={12} /> Clear Filter ({activeFilter})
            </button>
          )}
        </div>
      </div>

      {/* Prominent Donut Chart + 4 Responsive Lifecycle Status Cards */}
      <div style={{ display: 'flex', alignItems: 'stretch', flexWrap: 'wrap', gap: '1.25rem', width: '100%', minWidth: 0, boxSizing: 'border-box' }}>
        {/* Left: SVG Donut Chart Panel */}
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '0.85rem',
            padding: '1.1rem 1.5rem',
            borderRadius: '10px',
            backgroundColor: 'var(--bg-primary)',
            border: '1px solid var(--border-color)',
            flex: '0 0 auto',
            minWidth: '230px',
          }}
        >
          <div style={{ position: 'relative', width: '168px', height: '168px', flexShrink: 0 }}>
            <svg viewBox="0 0 160 160" style={{ transform: 'rotate(-90deg)', width: '100%', height: '100%', overflow: 'visible' }}>
              <circle cx="80" cy="80" r={radius} fill="none" stroke="var(--border-color)" strokeWidth={18} opacity={0.45} />

              {items.map(seg => {
                if (seg.pct <= 0) return null;
                const dash = (seg.pct / 100) * circumference;
                const offset = -accOffset;
                accOffset += dash;
                const isHovered = hoveredKey === seg.key;
                const isFiltered = (isActiveDomain === undefined || isActiveDomain) && activeFilter === seg.key;

                return (
                  <circle
                    key={seg.key}
                    cx="80"
                    cy="80"
                    r={radius}
                    fill="none"
                    stroke={seg.color}
                    strokeWidth={isHovered ? 22 : 18}
                    strokeDasharray={`${dash} ${circumference - dash}`}
                    strokeDashoffset={offset}
                    style={{
                      transition: 'all 0.25s cubic-bezier(0.4, 0, 0.2, 1)',
                      cursor: 'pointer',
                      filter: isHovered
                        ? `drop-shadow(0 0 8px ${seg.color}80)`
                        : isFiltered ? `drop-shadow(0 0 5px ${seg.color}66)` : 'none',
                      opacity: hoveredKey !== null
                        ? (isHovered ? 1 : 0.35)
                        : ((isActiveDomain === undefined || isActiveDomain) && activeFilter !== 'ALL' ? (isFiltered ? 1 : 0.4) : 1),
                    }}
                    onMouseEnter={() => setHoveredKey(seg.key)}
                    onMouseLeave={() => setHoveredKey(null)}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleStatusClick(seg.key);
                    }}
                  />
                );
              })}
            </svg>

            <div
              style={{
                position: 'absolute',
                inset: 0,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                pointerEvents: 'none',
                textAlign: 'center',
                padding: '0 18px',
              }}
            >
              <span style={{ fontSize: '1.35rem', fontWeight: 800, color: activeHoveredItem ? activeHoveredItem.color : 'var(--text-primary)', lineHeight: 1.1, transition: 'color 0.2s ease' }}>
                {activeHoveredItem ? activeHoveredItem.count.toLocaleString() : total.toLocaleString()}
              </span>
              <span style={{ fontSize: '0.66rem', fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em', marginTop: '0.2rem', transition: 'color 0.2s ease' }}>
                {activeHoveredItem ? activeHoveredItem.label : 'Incidents'}
              </span>
              {activeHoveredItem && (
                <span style={{ fontSize: '0.68rem', fontWeight: 700, color: activeHoveredItem.color, marginTop: '0.15rem' }}>
                  {activeHoveredItem.pct.toFixed(1)}%
                </span>
              )}
            </div>
          </div>

          {/* Compact Legend */}
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: '0.55rem 0.85rem' }}>
            {items.map(seg => (
              <span
                key={seg.key}
                onMouseEnter={() => setHoveredKey(seg.key)}
                onMouseLeave={() => setHoveredKey(null)}
                onClick={(e) => {
                  e.stopPropagation();
                  handleStatusClick(seg.key);
                }}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.3rem',
                  fontSize: '0.7rem',
                  fontWeight: 600,
                  color: hoveredKey === seg.key ? 'var(--text-primary)' : 'var(--text-secondary)',
                  cursor: 'pointer',
                }}
              >
                <span style={{ width: '8px', height: '8px', borderRadius: '50%', backgroundColor: seg.color, flexShrink: 0 }} />
                <span>{seg.label}</span>
              </span>
            ))}
          </div>
        </div>

        {/* Right: 4 Responsive Lifecycle Status Cards */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
            gap: '0.85rem',
            flex: '1 1 360px',
            minWidth: 0,
            boxSizing: 'border-box',
          }}
        >
          {items.map(st => {
            const isSelected = (isActiveDomain === undefined || isActiveDomain) && activeFilter === st.key;
            const isHovered = hoveredKey === st.key;
            const IconComponent = st.icon;

            return (
              <div
                key={st.key}
                onClick={(e) => {
                  e.stopPropagation();
                  handleStatusClick(st.key);
                }}
                onMouseEnter={() => setHoveredKey(st.key)}
                onMouseLeave={() => setHoveredKey(null)}
                style={{
                  padding: '0.9rem 1.05rem',
                  minWidth: 0,
                  boxSizing: 'border-box',
                  backgroundColor: isSelected ? st.bg : (isHovered ? st.bg : 'var(--bg-primary)'),
                  border: isSelected ? `2px solid ${st.color}` : (isHovered ? `1px solid ${st.color}` : '1px solid var(--border-color)'),
                  borderRadius: '10px',
                  cursor: 'pointer',
                  transition: 'all 0.2s ease',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  gap: '0.55rem',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.4rem', minWidth: 0 }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5rem', minWidth: 0 }}>
                    <span style={{
                      width: '28px',
                      height: '28px',
                      borderRadius: '7px',
                      backgroundColor: st.bg,
                      border: `1px solid ${st.color}33`,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                    }}>
                      <IconComponent size={14} style={{ color: st.color }} />
                    </span>
                    <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                      <span style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--text-primary)', whiteSpace: 'nowrap' }}>
                        {st.label}
                      </span>
                      <span style={{ fontSize: '0.68rem', color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
                        {st.subtitle}
                      </span>
                    </span>
                  </span>
                  <span
                    className="badge"
                    style={{
                      fontSize: '0.72rem',
                      fontWeight: 700,
                      backgroundColor: st.bg,
                      color: st.color,
                      border: `1px solid ${st.color}40`,
                      padding: '0.15rem 0.48rem',
                      flexShrink: 0,
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {st.pct.toFixed(1)}%
                  </span>
                </div>

                <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '0.5rem' }}>
                  <div style={{ fontSize: '1.45rem', fontWeight: 800, color: 'var(--text-primary)', lineHeight: 1.1 }}>
                    {st.count.toLocaleString()}
                  </div>
                  <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
                    of {total.toLocaleString()}
                  </span>
                </div>

                <div style={{ width: '100%', height: '6px', backgroundColor: 'var(--border-color)', borderRadius: '9999px', overflow: 'hidden' }}>
                  <div
                    style={{
                      width: `${Math.min(100, Math.max(st.pct, st.count > 0 ? 4 : 0))}%`,
                      height: '100%',
                      backgroundColor: st.color,
                      borderRadius: '9999px',
                      transition: 'width 0.4s ease',
                    }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};

