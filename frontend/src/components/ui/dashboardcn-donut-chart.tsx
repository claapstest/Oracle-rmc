/**
 * dashboardcn DonutChart, adapted for this app (no Tailwind: classes map to .ui-donut* in index.css).
 * Additions over the original, all optional: onSliceClick / onSliceHover / activeIndex / dimmedKey,
 * so the Dashboard keeps its existing click-to-filter and hover behaviour.
 */
import * as React from 'react';
import { Cell, Label, Pie, PieChart } from 'recharts';

import { cn } from '../../lib/utils';
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from './chart';

// --- format (dashboardcn, registry/dashboardcn/lib/format.ts) ---
export type NumberFormat = 'number' | 'compact' | 'currency' | 'percent';

export interface FormatNumberOptions {
  format?: NumberFormat;
  /** ISO 4217 code, used when format is "currency". Defaults to USD. */
  currency?: string;
  locale?: string;
  maximumFractionDigits?: number;
  /** Abbreviate large values, e.g. "$158K" instead of "$158,143". */
  compact?: boolean;
}

const formatterCache = new Map<string, Intl.NumberFormat>();

function getFormatter(locale: string, options: Intl.NumberFormatOptions) {
  const key = locale + JSON.stringify(options);
  let formatter = formatterCache.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, options);
    formatterCache.set(key, formatter);
  }
  return formatter;
}

export function formatNumber(
  value: number,
  { format = 'number', currency = 'USD', locale = 'en-US', maximumFractionDigits, compact = false }: FormatNumberOptions = {},
): string {
  if (!Number.isFinite(value)) return '—';

  const compactOptions: Intl.NumberFormatOptions = compact
    ? maximumFractionDigits === undefined
      ? { notation: 'compact', maximumSignificantDigits: 3 }
      : { notation: 'compact', maximumFractionDigits }
    : {};
  switch (format) {
    case 'compact':
      return getFormatter(locale, { notation: 'compact', maximumFractionDigits: maximumFractionDigits ?? 1 }).format(value);
    case 'currency':
      return getFormatter(locale, {
        style: 'currency',
        currency,
        maximumFractionDigits: maximumFractionDigits ?? 2,
        ...compactOptions,
      }).format(value);
    case 'percent':
      return getFormatter(locale, { style: 'percent', maximumFractionDigits: maximumFractionDigits ?? 1 }).format(value);
    default:
      return getFormatter(locale, { maximumFractionDigits: maximumFractionDigits ?? 0, ...compactOptions }).format(value);
  }
}

export function formatDelta(delta: number, locale = 'en-US'): string {
  if (!Number.isFinite(delta)) return '—';
  return getFormatter(locale, {
    style: 'percent',
    signDisplay: 'exceptZero',
    maximumFractionDigits: 1,
    minimumFractionDigits: 1,
  }).format(delta);
}

export function computeDelta(current: number, previous: number): number {
  if (!previous) return 0;
  return (current - previous) / Math.abs(previous);
}

// --- donut-chart (dashboardcn, registry/dashboardcn/ui/donut-chart.tsx) ---
export interface DonutSlice {
  name: string;
  value: number;
  /** Any CSS color. Defaults to chart-1 through chart-5 in order. */
  color?: string;
}

export interface DonutChartProps extends Omit<React.ComponentProps<typeof ChartContainer>, 'config' | 'children'> {
  data: DonutSlice[];
  /** Inner radius as a fraction of the outer radius. 0 draws a pie. */
  innerRadius?: number;
  /** Label shown in the middle, under the value. */
  centerLabel?: React.ReactNode;
  /** Value shown in the middle. Defaults to the total. */
  centerValue?: React.ReactNode;
  valueFormatter?: (value: number) => string;
  showLegend?: boolean;
  showTooltip?: boolean;
  /** Angle where the first slice starts, in degrees. */
  startAngle?: number;
  /** Total sweep in degrees. 180 draws a half donut. */
  sweep?: number;
  paddingAngle?: number;
  /** Animate slices after hydration and when data changes. Respects reduced motion. */
  animate?: boolean;
  animationDuration?: number;
  /** App addition: called with the slice index when a slice is clicked. */
  onSliceClick?: (index: number) => void;
  /** App addition: called with the hovered slice index, or null when the pointer leaves. */
  onSliceHover?: (index: number | null) => void;
  /** App addition: index of the slice to emphasise (others are faded). */
  activeIndex?: number | null;
}

const reducedMotionQuery = '(prefers-reduced-motion: reduce)';

function subscribeToReducedMotion(onChange: () => void) {
  const query = window.matchMedia(reducedMotionQuery);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}

function getReducedMotionSnapshot() {
  return window.matchMedia(reducedMotionQuery).matches;
}

function getReducedMotionServerSnapshot() {
  return true;
}

function DonutChart({
  data,
  innerRadius = 0.7,
  centerLabel,
  centerValue,
  valueFormatter = (value) => formatNumber(value, { format: 'compact' }),
  showLegend = false,
  showTooltip = true,
  startAngle = 90,
  sweep = 360,
  paddingAngle = 2,
  animate = true,
  animationDuration = 500,
  onSliceClick,
  onSliceHover,
  activeIndex = null,
  className,
  ...props
}: DonutChartProps) {
  const reducedMotion = React.useSyncExternalStore(
    subscribeToReducedMotion,
    getReducedMotionSnapshot,
    getReducedMotionServerSnapshot,
  );
  const total = data.reduce((sum, slice) => sum + slice.value, 0);
  const slices = data.map((slice, index) => ({
    ...slice,
    key: slice.name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
    fill: slice.color ?? `var(--chart-${(index % 5) + 1})`,
  }));
  const config = Object.fromEntries(
    slices.map((slice) => [slice.key, { label: slice.name, color: slice.fill }]),
  ) satisfies ChartConfig;
  const center = centerValue ?? valueFormatter(total);
  // Recharts keeps a pie tooltip up until the pointer leaves the whole chart (hole and padding
  // included), so it looks stuck. Drive it from our own slice hover instead.
  const [hoverSlice, setHoverSlice] = React.useState<number | null>(null);

  const clearHover = React.useCallback(() => {
    setHoverSlice(null);
    onSliceHover?.(null);
  }, [onSliceHover]);

  return (
    <ChartContainer
      data-slot="donut-chart"
      config={config}
      className={cn('ui-donut', className)}
      {...props}
      onMouseLeave={(e) => {
        clearHover();
        props.onMouseLeave?.(e);
      }}
    >
      <PieChart onMouseLeave={clearHover}>
        {showTooltip ? (
          <ChartTooltip
            cursor={false}
            active={hoverSlice !== null}
            wrapperStyle={{
              pointerEvents: 'none',
              visibility: hoverSlice === null ? 'hidden' : 'visible',
            }}
            content={(tipProps: any) =>
              hoverSlice === null ? null : (
                <ChartTooltipContent
                  {...tipProps}
                  hideLabel
                  nameKey="key"
                  formatter={(value, _name, item) => (
                    <div className="ui-donut-tip">
                      <span className="ui-donut-tip-name">{item.payload.name}</span>
                      <span className="ui-donut-tip-value">{valueFormatter(Number(value))}</span>
                    </div>
                  )}
                />
              )
            }
          />
        ) : null}
        <Pie
          data={slices}
          dataKey="value"
          nameKey="key"
          innerRadius={`${innerRadius * 100}%`}
          outerRadius="100%"
          startAngle={startAngle}
          endAngle={startAngle - sweep}
          paddingAngle={paddingAngle}
          strokeWidth={0}
          cornerRadius={2}
          isAnimationActive={animate && !reducedMotion}
          animationDuration={animationDuration}
          animationEasing="ease-out"
          onClick={onSliceClick ? (_: unknown, index: number) => onSliceClick(index) : undefined}
          onMouseEnter={(_: unknown, index: number) => {
            setHoverSlice(index);
            onSliceHover?.(index);
          }}
          onMouseLeave={() => {
            setHoverSlice(null);
            onSliceHover?.(null);
          }}
          style={onSliceClick ? { cursor: 'pointer' } : undefined}
        >
          {slices.map((slice, index) => (
            <Cell
              key={slice.key}
              fill={slice.fill}
              opacity={activeIndex === null || activeIndex === index ? 1 : 0.35}
              style={{ transition: 'opacity .2s ease' }}
            />
          ))}
          {innerRadius > 0 && (center || centerLabel) ? (
            <Label
              content={({ viewBox }) => {
                if (!viewBox || !('cx' in viewBox) || !('cy' in viewBox)) return null;
                const cx = Number(viewBox.cx);
                const cy = Number(viewBox.cy) + (sweep < 360 ? 12 : 0);
                return (
                  <text x={cx} y={cy} textAnchor="middle" dominantBaseline="middle" style={{ pointerEvents: 'none' }}>
                    <tspan x={cx} y={cy - 4} className="ui-donut-center-value">
                      {center}
                    </tspan>
                    {centerLabel ? (
                      <tspan x={cx} y={cy + 20} className="ui-donut-center-label">
                        {centerLabel}
                      </tspan>
                    ) : null}
                  </text>
                );
              }}
            />
          ) : null}
        </Pie>
        {showLegend ? <ChartLegend content={<ChartLegendContent nameKey="key" />} /> : null}
      </PieChart>
    </ChartContainer>
  );
}

export { DonutChart };

export default DonutChart;
