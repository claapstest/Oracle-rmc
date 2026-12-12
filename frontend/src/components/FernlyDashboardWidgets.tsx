/**
 * Fernly-style dashboard widgets, re-tinted to the VEYRA blue palette.
 * Layout and look are adapted from the Fernly project dashboard; every figure is
 * live VEYRA data and every click goes to a page/filter the dashboard already used.
 */
import { useEffect, useRef, useState } from 'react';
import { DonutChart } from './ui/dashboardcn-donut-chart';
import { ArrowUpRight, ShieldCheck, ArrowRight, UserMinus, Users, UserX, ShieldAlert, Lock, Activity, Layers, X } from 'lucide-react';
import { api } from '../services/api.js';

type Nav = (pageId: string, filter?: any) => void;

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** Counts up from 0 on first render (Fernly CountUp), respecting reduced motion. */
export function useCountUp(to: number, duration = 1200) {
  const [v, setV] = useState(0);
  const from = useRef(0);
  useEffect(() => {
    const reduce = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduce) {
      setV(to);
      from.current = to;
      return;
    }
    const start = performance.now();
    const a = from.current;
    let raf = 0;
    const tick = (t: number) => {
      const p = Math.min(1, (t - start) / duration);
      const e = 1 - Math.pow(1 - p, 4);
      setV(a + (to - a) * e);
      if (p < 1) raf = requestAnimationFrame(tick);
      else from.current = to;
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [to, duration]);
  return v;
}

function CountUp({ value }: { value: number }) {
  const v = useCountUp(value);
  return <>{Math.round(v).toLocaleString()}</>;
}

/* ------------------------------------------------------------------ head */

export function FyHead({ title, sub, actions }: { title: string; sub: string; actions?: React.ReactNode }) {
  let n = 0;
  return (
    <div className="fy-head">
      <div>
        <h1 className="fy-title" aria-label={title}>
          {title.split(' ').map((w, wi) => (
            <span key={wi}>
              {wi > 0 ? ' ' : null}
              <span className="fy-word" aria-hidden="true">
                {[...w].map((c, ci) => (
                  <span key={ci} className="fy-char" style={{ animationDelay: `${0.05 + n++ * 0.022}s` }}>
                    {c}
                  </span>
                ))}
              </span>
            </span>
          ))}
        </h1>
        <p className="fy-sub fy-rise" style={{ animationDelay: '0.25s' }}>{sub}</p>
      </div>
      {actions ? <div className="fy-actions fy-rise" style={{ animationDelay: '0.3s' }}>{actions}</div> : null}
    </div>
  );
}

/* ------------------------------------------------------------- stat card */

export function FyStat({
  title,
  value,
  note,
  hero,
  delay = 0,
  onOpen,
}: {
  title: string;
  value: unknown;
  note: string;
  hero?: boolean;
  delay?: number;
  onOpen?: () => void;
}) {
  const known = typeof value === 'number';
  return (
    <article
      className={`fy-card fy-stat fy-rise${hero ? ' fy-hero' : ''}${onOpen ? ' fy-lift' : ''}`}
      style={{ animationDelay: `${delay}s` }}
      onClick={onOpen}
      role={onOpen ? 'button' : undefined}
      tabIndex={onOpen ? 0 : undefined}
      onKeyDown={
        onOpen
          ? (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onOpen();
              }
            }
          : undefined
      }
    >
      <div className="fy-stat-top">
        <h2 className="fy-stat-title">{title}</h2>
        {onOpen ? (
          <span className="fy-arrow" aria-hidden="true">
            <ArrowUpRight size={18} />
          </span>
        ) : null}
      </div>
      <div className="fy-stat-value">{known ? <CountUp value={value as number} /> : 'â€”'}</div>
      <div className="fy-stat-note">{note}</div>
    </article>
  );
}

/* ------------------------------------------------- bars (role mix) card */

export function FyRoleBars({ stats, onNavigatePage, canRoles }: { stats: any; onNavigatePage?: Nav; canRoles: boolean }) {
  const bars = [
    { d: 'Job', full: 'Job Roles', v: num(stats.jobRolesCount), cat: 'JOB', kind: 'mid' },
    { d: 'Duty', full: 'Duty Roles', v: num(stats.dutyRolesCount), cat: 'DUTY', kind: 'dark' },
    { d: 'Data', full: 'Data Roles', v: num(stats.dataRolesCount), cat: 'DATA', kind: 'light' },
    { d: 'Abstract', full: 'Abstract Roles', v: num(stats.abstractRolesCount), cat: 'ABSTRACT', kind: 'plan' },
  ];
  const max = Math.max(1, ...bars.map((b) => b.v));
  const [sel, setSel] = useState(() => bars.reduce((bi, b, i) => (b.v > bars[bi].v ? i : bi), 0));
  const b = bars[sel];
  return (
    <section className="fy-card fy-rise fy-bars-card" style={{ animationDelay: '0.3s' }} aria-label="Role mix">
      <div className="fy-card-head">
        <h2 className="fy-card-title">Role Mix</h2>
        <span className="fy-chip-static">
          {b.full}: <b>{b.v.toLocaleString()}</b>
        </span>
      </div>
      <ol className="fy-bars">
        {bars.map((bar, i) => {
          const total = bars.reduce((a, x) => a + x.v, 0) || 1;
          const h = bar.v > 0 ? Math.max(6, Math.round((bar.v / max) * 100)) : 0;
          return (
            <li key={bar.cat}>
              <button
                type="button"
                className={`fy-bar-col${sel === i ? ' is-on' : ''}`}
                aria-label={`${bar.full}: ${bar.v.toLocaleString()}${canRoles ? ', open in Roles Catalog' : ''}`}
                onPointerEnter={() => setSel(i)}
                onFocus={() => setSel(i)}
                onClick={() => {
                  setSel(i);
                  if (canRoles) onNavigatePage?.('roles', bar.cat);
                }}
              >
                <span className="fy-bar-track">
                  <span className={`fy-bar fy-bar-${bar.kind}`} style={{ height: `${h}%`, animationDelay: `${0.5 + i * 0.08}s` }}>
                    <span className="fy-bar-val">{bar.v.toLocaleString()}</span>
                  </span>
                </span>
              </button>
              <span className={`fy-bar-label${sel === i ? ' is-on' : ''}`}>
                {bar.d}
                <small>{((bar.v / total) * 100).toFixed(1)}%</small>
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/* --------------------------------------------------- gauge (access) card */

export function FyAccessGauge({ stats }: { stats: any }) {
  const single = num(stats.singleRoleUsersCount ?? stats.userAccountHealth?.singleRoleUsers);
  const multi = num(stats.multipleRoleUsersCount ?? stats.userAccountHealth?.multipleRoleUsers);
  const none = num(stats.usersWithoutRolesCount ?? stats.userAccountHealth?.usersWithoutRoles);
  const total = single + multi + none;
  const share = (n: number) => (total ? (n / total) * 100 : 0);
  const covered = Math.round(share(single + multi));
  const pct = useCountUp(covered, 1300);
  const segs = [
    { k: 'single', len: share(single), cls: 'fy-g-single' },
    { k: 'multi', len: share(multi), cls: 'fy-g-multi' },
    { k: 'none', len: share(none), cls: 'fy-g-none' },
  ];
  let at = 0;
  const D = 'M32 120a98 98 0 0 1 196 0';
  return (
    <section className="fy-card fy-rise fy-gauge-card" style={{ animationDelay: '0.38s' }} aria-label="Role coverage">
      <h2 className="fy-card-title">Role Coverage</h2>
      <div className="fy-gauge">
        <svg viewBox="0 0 260 142" aria-hidden="true">
          <defs>
            <pattern id="fy-hatch-pat" patternUnits="userSpaceOnUse" width="8" height="8">
              <rect width="8" height="8" fill="#ffffff" />
              <path d="M-2 2l4-4M0 8l8-8M6 10l4-4" stroke="#94A3B8" strokeWidth="2" />
            </pattern>
          </defs>
          <path d={D} pathLength={100} fill="none" strokeWidth={40} strokeLinecap="round" stroke="#EEF2F8" />
          {segs.map((s) => {
            const off = -at;
            at += s.len;
            if (s.len < 0.5) return null;
            return (
              <path
                key={s.k}
                className={`fy-g-seg ${s.cls}`}
                d={D}
                pathLength={100}
                fill="none"
                strokeWidth={40}
                strokeLinecap="butt"
                style={{ strokeDasharray: `${s.len} 100`, strokeDashoffset: off }}
              />
            );
          })}
        </svg>
        <p className="fy-gauge-num">
          <span>{Math.round(pct)}%</span>
          <small>Users with a role</small>
        </p>
      </div>
      <ul className="fy-legend">
        <li><i className="fy-dot fy-g-single-bg" />Single role</li>
        <li><i className="fy-dot fy-g-multi-bg" />Multiple roles</li>
        <li><i className="fy-dot fy-hatch-dot" />No role</li>
      </ul>
    </section>
  );
}

/* ----------------------------------------------------- swirl (CTA) card */

export function FySwirlCta({ canAudit, onNavigatePage }: { canAudit: boolean; onNavigatePage?: Nav }) {
  return (
    <section className="fy-swirl fy-rise fy-cta-card" style={{ animationDelay: '0.46s' }} aria-label="Audit trail">
      <span className="fy-swirl-icon">
        <ShieldCheck size={16} />
      </span>
      <div className="fy-swirl-title">Turn data into a safer tomorrow.</div>
      <div className="fy-swirl-sub">Identify risks, monitor access and stay compliant, all in one place.</div>
      {canAudit ? (
        <button type="button" className="fy-swirl-btn" onClick={() => onNavigatePage?.('audit')}>
          Review Audit Trail <ArrowRight size={15} />
        </button>
      ) : null}
    </section>
  );
}

/* ------------------------------------------- shared donut (Fernly ring) */

interface Seg {
  key: string;
  label: string;
  count: number;
  /** Legend swatch class. */
  cls: string;
  /** Slice colour for the donut. */
  color: string;
}

/** Dashboard ring chart, drawn with the dashboardcn DonutChart (recharts). */
function FyDonut({
  segs,
  total,
  centerLabel,
  hovered,
  onHover,
  onSelect,
  active,
}: {
  segs: Seg[];
  total: number;
  centerLabel: string;
  hovered: number | null;
  onHover: (i: number | null) => void;
  onSelect: (key: string) => void;
  active: string | null;
}) {
  const shown = hovered !== null ? segs[hovered] : null;
  const activeIdx = hovered !== null ? hovered : active !== null ? segs.findIndex((s) => s.key === active) : null;
  return (
    <div className="fy-donut">
      <DonutChart
        data={segs.map((s) => ({ name: s.label, value: s.count, color: s.color }))}
        innerRadius={0.68}
        paddingAngle={segs.filter((s) => s.count > 0).length > 1 ? 2 : 0}
        centerValue={(shown ? shown.count : total).toLocaleString()}
        centerLabel={(shown ? shown.label : centerLabel).toUpperCase()}
        valueFormatter={(v) => v.toLocaleString()}
        activeIndex={activeIdx !== null && activeIdx >= 0 ? activeIdx : null}
        onSliceHover={onHover}
        onSliceClick={(i) => onSelect(segs[i].key)}
        animationDuration={900}
      />
    </div>
  );
}

function FyLegendRow({
  seg,
  total,
  on,
  onHover,
  onSelect,
  delay,
}: {
  seg: Seg;
  total: number;
  on: boolean;
  onHover: (h: boolean) => void;
  onSelect: () => void;
  delay: number;
}) {
  const pct = total > 0 ? ((seg.count / total) * 100).toFixed(1) : '0.0';
  return (
    <li className="fy-row-in" style={{ animationDelay: `${delay}s` }}>
      <button
        type="button"
        className={`fy-legend-row${on ? ' is-on' : ''}`}
        aria-pressed={on}
        onMouseEnter={() => onHover(true)}
        onMouseLeave={() => onHover(false)}
        onFocus={() => onHover(true)}
        onBlur={() => onHover(false)}
        onClick={onSelect}
      >
        <i className="fy-swatch" style={{ background: seg.color }} aria-hidden="true" />
        <span className="fy-legend-label">{seg.label}</span>
        <b>{seg.count.toLocaleString()}</b>
        <span className="fy-legend-pct">{pct}%</span>
      </button>
    </li>
  );
}

function FyPanelHead({
  title,
  sub,
  filtered,
  onClear,
  onDetails,
}: {
  title: string;
  sub: string;
  filtered: boolean;
  onClear: () => void;
  onDetails?: () => void;
}) {
  return (
    <div className="fy-panel-head">
      <div>
        <h2 className="fy-card-title">{title}</h2>
        <p className="fy-panel-sub">{sub}</p>
      </div>
      <div className="fy-panel-actions">
        {filtered ? (
          <button type="button" className="fy-chip" onClick={onClear}>
            Clear filter
          </button>
        ) : null}
        {onDetails ? (
          <button type="button" className="fy-chip" onClick={onDetails}>
            View details <ArrowUpRight size={15} />
          </button>
        ) : null}
      </div>
    </div>
  );
}

/* ------------------------------------------------ Role Distribution */

export function FyRoleDistribution({ stats, onNavigatePage }: { stats: any; onNavigatePage?: Nav }) {
  const [hovered, setHovered] = useState<number | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const segs: Seg[] = [
    { key: 'JOB', label: 'Job Roles', count: num(stats.jobRolesCount), cls: 'fy-c1', color: '#2563EB' },
    { key: 'DUTY', label: 'Duty Roles', count: num(stats.dutyRolesCount), cls: 'fy-c2', color: '#EC4899' },
    { key: 'DATA', label: 'Data Roles', count: num(stats.dataRolesCount), cls: 'fy-c3', color: '#F59E0B' },
    { key: 'ABSTRACT', label: 'Abstract Roles', count: num(stats.abstractRolesCount), cls: 'fy-c4', color: '#8B5CF6' },
  ];
  const total = num(stats.totalRoles) || segs.reduce((a, s) => a + s.count, 0);
  // Same toggle behaviour as the original widget: second click clears the filter.
  const select = (key: string) => {
    if (active === key) {
      setActive(null);
      onNavigatePage?.('roles');
    } else {
      setActive(key);
      onNavigatePage?.('roles', key);
    }
  };
  return (
    <section className="fy-card fy-panel" aria-label="Role distribution">
      <FyPanelHead
        title="Role Distribution"
        sub="Visual composition across role classifications"
        filtered={active !== null}
        onClear={() => {
          setActive(null);
          onNavigatePage?.('roles');
        }}
        onDetails={() => onNavigatePage?.('roles')}
      />
      <div className="fy-panel-body">
        <FyDonut segs={segs} total={total} centerLabel="Total roles" hovered={hovered} onHover={setHovered} onSelect={select} active={active} />
        <ul className="fy-legend-list">
          {segs.map((s, i) => (
            <FyLegendRow
              key={s.key}
              seg={s}
              total={total}
              on={active === s.key || hovered === i}
              onHover={(h) => setHovered(h ? i : null)}
              onSelect={() => select(s.key)}
              delay={0.45 + i * 0.05}
            />
          ))}
        </ul>
      </div>
    </section>
  );
}

/* ------------------------------------------------ User Account Health */

export function FyAccountHealth({ stats, onNavigatePage }: { stats: any; onNavigatePage?: Nav }) {
  const [hovered, setHovered] = useState<number | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const h = stats.userAccountHealth ?? {};
  const total = num(stats.totalUsers);
  const inactive = num(stats.inactiveUsers ?? h.inactiveUsers);
  const usersNoRoles = num(stats.usersWithoutRolesCount ?? h.usersWithoutRoles);
  const multipleRoles = num(stats.multipleRoleUsersCount ?? h.multipleRoleUsers);
  const singleRole = num(stats.singleRoleUsersCount ?? h.singleRoleUsers);
  const securityAdmins = num(stats.securityAdminsCount ?? h.securityAdmins);
  const rolesWithoutPrivileges = num(stats.rolesWithoutPrivilegesCount);

  const segs: Seg[] = [
    { key: 'SINGLE_ROLE', label: 'Single Role Users', count: singleRole, cls: 'fy-g-single-bg-sw', color: '#10B981' },
    { key: 'MULTIPLE_ROLES', label: 'Multiple Role Users', count: multipleRoles, cls: 'fy-g-multi-bg-sw', color: '#2563EB' },
    { key: 'NO_ROLES', label: 'Users Without Roles', count: usersNoRoles, cls: 'fy-c-risk', color: '#EF4444' },
  ];
  const insights = [
    { label: 'Users Without Roles', count: usersNoRoles, desc: 'Identities holding no assigned security roles', page: 'users', filter: 'NO_ROLES', tone: 'risk', Icon: UserMinus },
    { label: 'Multiple Role Users', count: multipleRoles, desc: 'Accounts holding >1 active security role', page: 'users', filter: 'MULTIPLE_ROLES', tone: 'info', Icon: Users },
    { label: 'Inactive Users', count: inactive, desc: 'Dormant or de-provisioned accounts', page: 'users', filter: 'INACTIVE', tone: 'risk', Icon: UserX },
    { label: 'Security Administrators', count: securityAdmins, desc: 'Privileged accounts with security management access', page: 'users', filter: 'ADMIN_ROLES', tone: 'ok', Icon: ShieldAlert },
    { label: 'Roles Without Privileges', count: rolesWithoutPrivileges, desc: 'Catalog roles with zero assigned privileges', page: 'roles', filter: 'WITHOUT_PRIVILEGES', tone: 'warn', Icon: Lock },
  ];
  const select = (key: string) => {
    if (active === key) {
      setActive(null);
      onNavigatePage?.('users');
    } else {
      setActive(key);
      onNavigatePage?.('users', key);
    }
  };
  return (
    <section className="fy-card fy-panel" aria-label="User account health">
      <FyPanelHead
        title="User Account Health"
        sub="Account health, access quality, and privileged access posture"
        filtered={active !== null}
        onClear={() => {
          setActive(null);
          onNavigatePage?.('users');
        }}
        onDetails={() => onNavigatePage?.('users')}
      />
      <div className="fy-panel-body fy-health-body">
        <div className="fy-health-left">
          <FyDonut segs={segs} total={total} centerLabel="Total users" hovered={hovered} onHover={setHovered} onSelect={select} active={active} />
          <ul className="fy-legend-list">
            {segs.map((s, i) => (
              <FyLegendRow
                key={s.key}
                seg={s}
                total={total}
                on={active === s.key || hovered === i}
                onHover={(on) => setHovered(on ? i : null)}
                onSelect={() => select(s.key)}
                delay={0.45 + i * 0.05}
              />
            ))}
          </ul>
        </div>
        <ul className="fy-insights">
          {insights.map((it, i) => (
            <li key={it.label} className="fy-row-in" style={{ animationDelay: `${0.55 + i * 0.05}s` }}>
              <button type="button" className="fy-insight" onClick={() => onNavigatePage?.(it.page, it.filter)}>
                <span className={`fy-insight-icon fy-tone-${it.tone}`} aria-hidden="true">
                  <it.Icon size={18} />
                </span>
                <span className="fy-insight-text">
                  <b>{it.label}</b>
                </span>
                <span className={`fy-pill fy-tone-${it.tone}`}>{it.count.toLocaleString()}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

/* ------------------------------------------------ Audit Activity (Yesterday) */

interface YesterdayAnalyticsData {
  targetDate: string;
  items: Array<{
    productId: string;
    productName: string;
    businessObjectId: string;
    businessObjectName: string;
    recordCount: number;
    syncedAt: string;
  }>;
  totalBusinessObjects: number;
  totalRecords: number;
  lastSyncedAt: string | null;
  syncStatus: {
    isSyncing: boolean;
    targetDate: string;
    completedProducts: number;
    totalProducts: number;
    completedBusinessObjects: number;
    totalBusinessObjects: number;
    currentProduct: string | null;
    lastSyncCompletedAt: string | null;
    error: string | null;
  };
  analytics?: {
    eventTypeBreakdown: {
      inserts: number;
      updates: number;
      deletes: number;
      securityAccess: number;
      other: number;
    };
    topProducts: Array<{
      productId: string;
      productName: string;
      recordCount: number;
      sharePct: number;
    }>;
    securityEventsCount: number;
    coverage: {
      activeBusinessObjects: number;
      silentBusinessObjects: number;
      totalBusinessObjects: number;
    };
  };
}

function getYesterdayIsoLocal(): string {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export function FyAuditActivity(_props: { onNavigatePage?: Nav }) {
  const yesterdayStr = getYesterdayIsoLocal();
  const [hovered, setHovered] = useState<number | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const [showCoverageModal, setShowCoverageModal] = useState(false);
  const [data, setData] = useState<YesterdayAnalyticsData>({
    targetDate: yesterdayStr,
    items: [],
    totalBusinessObjects: 0,
    totalRecords: 0,
    lastSyncedAt: null,
    syncStatus: {
      isSyncing: false,
      targetDate: yesterdayStr,
      completedProducts: 0,
      totalProducts: 0,
      completedBusinessObjects: 0,
      totalBusinessObjects: 0,
      currentProduct: null,
      lastSyncCompletedAt: null,
      error: null,
    },
  });

  const loadData = async () => {
    try {
      const res = await api.getProductActivity();
      if (res?.success && res?.data) {
        setData(res.data);
      }
    } catch (err) {
      console.error('[FyAuditActivity] Failed to load yesterday audit analytics:', err);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const targetDate = data.targetDate || yesterdayStr;
  const breakdown = data.analytics?.eventTypeBreakdown ?? {
    inserts: 0,
    updates: 0,
    deletes: 0,
    securityAccess: 0,
    other: data.totalRecords,
  };

  const segs: Seg[] = [
    { key: 'INSERTS', label: 'Inserts (Object Data Insert)', count: breakdown.inserts, cls: 'fy-c1', color: '#2563EB' },
    { key: 'UPDATES', label: 'Updates (Object Data Update)', count: breakdown.updates, cls: 'fy-g-single-bg-sw', color: '#10B981' },
    { key: 'DELETES', label: 'Deletes (Object Data Delete)', count: breakdown.deletes, cls: 'fy-c-risk', color: '#EF4444' },
    { key: 'SECURITY', label: 'Security / Access', count: breakdown.securityAccess, cls: 'fy-c4', color: '#8B5CF6' },
    { key: 'OTHER', label: 'Other / Unmapped', count: breakdown.other, cls: 'fy-c3', color: '#F59E0B' },
  ];

  const total = data.totalRecords || segs.reduce((a, s) => a + s.count, 0);
  const topProducts = data.analytics?.topProducts ?? [];
  const securityEventsCount = data.analytics?.securityEventsCount ?? breakdown.securityAccess;
  const activeBOs = data.analytics?.coverage?.activeBusinessObjects ?? data.items.filter((i) => i.recordCount > 0).length;
  const silentBOs = data.analytics?.coverage?.silentBusinessObjects ?? Math.max(0, data.totalBusinessObjects - activeBOs);

  const selectSeg = (key: string) => {
    setActive((prev) => (prev === key ? null : key));
  };

  return (
    <>
      <section className="fy-card fy-controls-one fy-rise" style={{ animationDelay: '0.54s' }} aria-label="Audit activity yesterday">
        <div className="fy-controls-banner">
          <div className="fy-controls-banner-left">
            <div className="fy-controls-banner-icon" aria-hidden="true">
              <Activity size={20} />
            </div>
            <div className="fy-controls-banner-text">
              <h2 className="fy-controls-banner-title">Audit Activity (Yesterday &middot; {targetDate})</h2>
              <p className="fy-controls-banner-sub">
                Event-type breakdown and top active products from yesterday&apos;s non-confidential counts
              </p>
            </div>
          </div>
        </div>

        <div className="fy-controls-body">
          <div className="fy-panel-body fy-health-body">
          <div className="fy-health-left">
            <FyDonut
              segs={segs}
              total={total}
              centerLabel="Yesterday events"
              hovered={hovered}
              onHover={setHovered}
              onSelect={selectSeg}
              active={active}
            />
            <ul className="fy-legend-list">
              {segs.map((s, i) => (
                <FyLegendRow
                  key={s.key}
                  seg={s}
                  total={total}
                  on={active === s.key || hovered === i}
                  onHover={(on) => setHovered(on ? i : null)}
                  onSelect={() => selectSeg(s.key)}
                  delay={0.45 + i * 0.05}
                />
              ))}
            </ul>
          </div>

          <ul className="fy-insights">
            {topProducts.length === 0 ? (
              <li className="fy-row-in" style={{ fontSize: '0.82rem', color: 'var(--text-muted)', padding: '0.75rem 0' }}>
                No yesterday audit counts synced yet. An administrator can run <strong>Sync Audit</strong> in Oracle Integration, or wait for the 12:00 AM daily sync.
              </li>
            ) : (
              topProducts.map((p, i) => (
                <li key={p.productId} className="fy-row-in" style={{ animationDelay: `${0.55 + i * 0.05}s` }}>
                  <div className="fy-insight" style={{ cursor: 'default' }}>
                    <span className="fy-insight-icon fy-tone-info" aria-hidden="true">
                      <Activity size={17} />
                    </span>
                    <span className="fy-insight-text">
                      <b>{p.productName}</b>
                    </span>
                    <span className="fy-pill fy-tone-info">
                      {p.recordCount.toLocaleString()} ({p.sharePct}%)
                    </span>
                  </div>
                </li>
              ))
            )}

            <li className="fy-row-in" style={{ animationDelay: '0.8s' }}>
              <div className="fy-insight" style={{ cursor: 'default' }}>
                <span className="fy-insight-icon fy-tone-warn" aria-hidden="true">
                  <ShieldAlert size={17} />
                </span>
                <span className="fy-insight-text">
                  <b>Security-Sensitive Events</b>
                </span>
                <span className="fy-pill fy-tone-warn">{securityEventsCount.toLocaleString()}</span>
              </div>
            </li>

            <li className="fy-row-in" style={{ animationDelay: '0.85s' }}>
              <button type="button" className="fy-insight" onClick={() => setShowCoverageModal(true)}>
                <span className="fy-insight-icon fy-tone-ok" aria-hidden="true">
                  <Layers size={17} />
                </span>
                <span className="fy-insight-text">
                  <b>Policy Coverage (Active / Silent)</b>
                </span>
                <span className="fy-pill fy-tone-ok">
                  {activeBOs} / {silentBOs}
                </span>
              </button>
            </li>
          </ul>
          </div>
        </div>
      </section>

      {showCoverageModal && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(15, 23, 42, 0.45)',
            zIndex: 1000,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '1rem',
          }}
          onClick={() => setShowCoverageModal(false)}
        >
          <div
            className="fy-card"
            style={{ width: 'min(760px, 100%)', maxHeight: '80vh', display: 'flex', flexDirection: 'column', padding: '1.25rem' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
              <div>
                <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 700 }}>
                  Yesterday Policy Coverage ({targetDate})
                </h3>
                <p style={{ margin: '0.2rem 0 0 0', fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                  {activeBOs} active and {silentBOs} silent business objects · Showing objects with records only
                </p>
              </div>
              <button type="button" className="fy-chip" onClick={() => setShowCoverageModal(false)}>
                <X size={15} /> Close
              </button>
            </div>
            <div style={{ overflowY: 'auto', flex: 1 }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.8rem' }}>
                <thead>
                  <tr style={{ textAlign: 'left', borderBottom: '1px solid var(--border-color)', color: 'var(--text-muted)' }}>
                    <th style={{ padding: '0.5rem' }}>Product</th>
                    <th style={{ padding: '0.5rem' }}>Business Object</th>
                    <th style={{ padding: '0.5rem', textAlign: 'right' }}>Yesterday Count</th>
                  </tr>
                </thead>
                <tbody>
                  {(() => {
                    const activeItems = data.items.filter((item) => item.recordCount > 0);
                    if (activeItems.length === 0) {
                      return (
                        <tr>
                          <td colSpan={3} style={{ padding: '1.25rem 0.5rem', textAlign: 'center', color: 'var(--text-muted)' }}>
                            No business objects recorded events for {targetDate}.
                          </td>
                        </tr>
                      );
                    }
                    return activeItems.map((item) => (
                      <tr
                        key={`${item.productId}::${item.businessObjectId}`}
                        style={{ borderBottom: '1px solid var(--border-color)' }}
                      >
                        <td style={{ padding: '0.45rem 0.5rem', fontWeight: 600 }}>{item.productName}</td>
                        <td style={{ padding: '0.45rem 0.5rem' }}>{item.businessObjectName}</td>
                        <td style={{ padding: '0.45rem 0.5rem', textAlign: 'right', fontWeight: 700, color: '#2563EB' }}>
                          {item.recordCount.toLocaleString()}
                        </td>
                      </tr>
                    ));
                  })()}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
