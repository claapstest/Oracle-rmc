/**
 * TanStack Charts horizontal bar chart (from the "bar-mixed" example), adapted for this app:
 *  - `RankedBarChart` draws the Dashboard's Top-10 rankings with the existing colours and keeps
 *    the existing click-a-bar-to-view-incidents behaviour (UI change only).
 *  - `BarChartMixed` is the original demo, kept for reference.
 * No Tailwind here: classes map to .ui-* rules in index.css.
 */
import { type ChartPoint, barX, defineChart, text } from '@tanstack/charts';
import { motion } from '@tanstack/charts/motion';
import { tooltip } from '@tanstack/charts/tooltip';
import { Chart } from '@tanstack/react-charts/core';
import { useEffect, useMemo, useRef, useState } from 'react';

import { scaleBand, scaleLinear } from 'd3-scale';
import { MousePointerClick, TrendingUp } from 'lucide-react';

import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from './card';

const SPRING = { type: 'spring', stiffness: 170, damping: 18, mass: 1 } as const;

const motionRenderer = motion({ initial: 'always', transition: SPRING });

function titleCase(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

const compact = (v: number) =>
  v >= 1000 ? `${(v / 1000).toFixed(v >= 10000 ? 0 : 1)}K` : v.toLocaleString('en-US');

/** Mixes a #RRGGBB colour toward white (0 = unchanged, 1 = white). */
function lighten(hex: string, amount: number) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  const ch = (shift: number) => Math.round(((n >> shift) & 255) + (255 - ((n >> shift) & 255)) * amount);
  return `#${[16, 8, 0].map((sh) => ch(sh).toString(16).padStart(2, '0')).join('')}`;
}

const truncate = (s: string, n = 28) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Tracks an element's width so the chart can size its label column to the screen. */
function useElementWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

/* ---------------------------------------------------------------- ranked */

export interface RankedBarItem {
  label: string;
  value: number;
}

export interface RankedBarChartProps {
  /** Accessible name for the chart. */
  title: string;
  items: RankedBarItem[];
  /** Bar colour (the Dashboard passes the same colours the old chart used). */
  color: string;
  /** Called with the clicked row; makes bars clickable. */
  onSelect?: (item: RankedBarItem) => void;
  /** Highlights this row as selected. */
  selectedLabel?: string | null;
}

interface Row {
  label: string;
  short: string;
  value: number;
  valueText: string;
}

export function RankedBarChart({ title, items, color, onSelect, selectedLabel }: RankedBarChartProps) {
  // Responsive label column: ~36% of the chart width, between 84px (phones) and 180px (desktop).
  const [wrapRef, width] = useElementWidth<HTMLDivElement>();
  const labelWidth = width > 0 ? Math.round(Math.min(180, Math.max(84, width * 0.36))) : 180;
  const maxChars = Math.max(10, Math.floor(labelWidth / 6.4));
  const rows = useMemo<Row[]>(
    () => {
      // Truncated labels are the chart's band keys, so keep them unique (zero-width suffix on clashes).
      const seen = new Map<string, number>();
      return items.map((i) => {
        let short = truncate(i.label, maxChars);
        const n = seen.get(short) ?? 0;
        seen.set(short, n + 1);
        if (n > 0) short += '​'.repeat(n);
        return { label: i.label, short, value: i.value, valueText: compact(i.value) };
      });
    },
    [items, maxChars],
  );
  const height = Math.max(160, rows.length * 34 + 16);

  const definition = useMemo(
    () =>
      defineChart(
        {
          renderer: motionRenderer,
          motion: { transition: SPRING },
          marks: [
            barX(rows, {
              id: 'ranked-bars',
              x: 'value',
              y: 'short',
              fill: (d: Row) => (selectedLabel && d.label !== selectedLabel ? lighten(color, 0.55) : color),
              stroke: (d: Row) => (selectedLabel && d.label === selectedLabel ? '#0F172A' : 'none'),
              strokeWidth: 1.5,
              radius: 5,
            }),
            text(rows, {
              id: 'ranked-values',
              x: 'value',
              y: 'short',
              text: 'valueText',
              anchor: 'start',
              dx: 6,
              fill: color,
              fontSize: 11,
              fontWeight: 700,
            }),
          ],
          scales: {
            x: { scale: scaleLinear, axis: false },
            y: {
              scale: () => scaleBand<string>().paddingInner(0.28).paddingOuter(0.08),
              axis: { line: false, ticks: { size: 0, padding: 10 } },
            },
          },
          margin: { top: 4, right: width > 0 && width < 420 ? 40 : 48, bottom: 4, left: labelWidth },
          theme: { foreground: '#334155', grid: '#E2E8F0', background: 'transparent' },
        },
        {
          focus: 'nearest',
          tooltip: {
            use: tooltip,
            motion: { type: 'spring', stiffness: 170, damping: 18 },
            className: 'ui-chart-tip',
            anchor: 'group-center',
            placement: 'auto',
            content: (points: readonly ChartPoint<Row>[]) => {
              const d = points[0]?.datum;
              return {
                title: d?.label ?? '',
                rows: [{ label: onSelect ? 'Incidents · click to view' : 'Incidents', value: (d?.value ?? 0).toLocaleString('en-US'), color }],
              };
            },
          },
        },
      ),
    [rows, color, selectedLabel, onSelect, labelWidth, width],
  );

  return (
    <div className="ui-ranked" ref={wrapRef}>
      <div className={onSelect ? 'ui-ranked-chart is-clickable' : 'ui-ranked-chart'} style={{ height }}>
        <Chart
          definition={definition}
          renderer={motionRenderer}
          height={height}
          ariaLabel={title}
          onSelect={
            onSelect
              ? (point) => {
                  const d = point?.datum as Row | undefined;
                  if (d) onSelect({ label: d.label, value: d.value });
                }
              : undefined
          }
        />
      </div>
      {onSelect && rows.length > 0 ? (
        <div className="ui-ranked-hint">
          <MousePointerClick size={12} /> Click a bar to view its incidents
        </div>
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------ original demo */

interface BrowserDatum {
  browser: string;
  visitors: number;
}

function generateDemoData(): BrowserDatum[] {
  return [
    { browser: 'chrome', visitors: 275 },
    { browser: 'safari', visitors: 200 },
    { browser: 'firefox', visitors: 187 },
    { browser: 'edge', visitors: 173 },
    { browser: 'other', visitors: 90 },
  ];
}

export function BarChartMixed() {
  const data = useMemo(() => generateDemoData(), []);
  const browserNames = useMemo(() => data.map((row) => row.browser), [data]);
  const definition = useMemo(
    () =>
      defineChart(
        {
          renderer: motionRenderer,
          motion: { transition: SPRING },
          marks: [barX(data, { id: 'visitor-bars', x: 'visitors', y: 'browser', color: 'browser', radius: 5 })],
          scales: {
            x: { scale: scaleLinear, axis: false },
            y: {
              scale: () => scaleBand<string>().paddingInner(0.18).paddingOuter(0.08),
              axis: { line: false, ticks: { size: 0, padding: 10, format: titleCase } },
            },
          },
          color: { domain: browserNames, range: ['#93C5FD', '#3B82F6', '#2563EB', '#1D4ED8', '#1E40AF'] },
          margin: { top: 5, right: 5, bottom: 5, left: 60 },
          theme: { foreground: '#64748B', grid: '#E2E8F0', background: 'transparent' },
        },
        { focus: 'group-x', tooltip: { use: tooltip, className: 'ui-chart-tip', anchor: 'group-center', placement: 'auto' } },
      ),
    [data, browserNames],
  );
  return (
    <Card style={{ width: '100%', maxWidth: 576 }}>
      <CardHeader>
        <CardTitle>Marketing Channel Acquisition</CardTitle>
        <CardDescription>New customer signups by marketing channel</CardDescription>
      </CardHeader>
      <CardContent>
        <div style={{ height: 250, width: '100%' }}>
          <Chart definition={definition} renderer={motionRenderer} height={250} ariaLabel="Marketing Channel Acquisition Chart" />
        </div>
      </CardContent>
      <CardFooter>
        <div className="ui-card-footer-row">
          Organic acquisition channel up by 5.2% this month <TrendingUp size={16} color="#10B981" />
        </div>
      </CardFooter>
    </Card>
  );
}

export default BarChartMixed;
