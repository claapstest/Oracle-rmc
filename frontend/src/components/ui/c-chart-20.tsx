/**
 * "c-chart-20" status donut (recharts + shadcn chart helpers), adapted for this app:
 *  - `StatusDonut` takes real data and keeps the app's hover / click-to-filter behaviour
 *  - `Pattern` is the original demo (kept for reference)
 * No Tailwind: classes map to .ui-c20* / .ui-chart* rules in index.css.
 */
import { useState, type CSSProperties } from 'react';
import { Cell, Label, Pie, PieChart } from 'recharts';

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './card';
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from './chart';

const cssKey = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-');

/* ------------------------------------------------------------- app donut */

export interface StatusDonutItem {
  key: string;
  label: string;
  count: number;
  color: string;
}

export interface StatusDonutProps {
  items: StatusDonutItem[];
  /** Chart height in px (legend included). */
  height?: number;
  /** Index to emphasise (others fade). */
  activeIndex?: number | null;
  /** Index whose share is shown in the centre; defaults to the first slice. */
  centerIndex?: number;
  onSliceHover?: (index: number | null) => void;
  onSliceClick?: (index: number) => void;
}

export function StatusDonut({ items, height = 250, activeIndex = null, onSliceHover, onSliceClick }: StatusDonutProps) {
  const total = items.reduce((sum, d) => sum + d.count, 0);
  // Tiny shares (e.g. 0.1%) vanish behind the slice gaps, so every non-zero slice is drawn
  // at least MIN_SHARE of the ring. Only the drawing changes: tooltip, legend and centre use real counts.
  const MIN_SHARE = 0.045;
  const data = items.map((i) => ({
    status: cssKey(i.key),
    count: i.count > 0 ? Math.max(i.count, total * MIN_SHARE) : 0,
    real: i.count,
    fill: `var(--color-${cssKey(i.key)})`,
  }));
  const config = {
    count: { label: 'Count' },
    ...Object.fromEntries(items.map((i) => [cssKey(i.key), { label: `${i.label} (${i.count.toLocaleString()})`, color: i.color }])),
  } satisfies ChartConfig;
  const labelByKey = Object.fromEntries(items.map((i) => [cssKey(i.key), i.label]));
  const centerCount = total.toLocaleString();
  // Show the tooltip only while a slice is hovered (Recharts otherwise leaves it stuck open).
  const [hoverSlice, setHoverSlice] = useState<number | null>(null);

  return (
    <ChartContainer config={config} className="ui-c20" style={{ height }}>
      <PieChart accessibilityLayer>
        <ChartTooltip
          active={hoverSlice !== null}
          content={
            <ChartTooltipContent
              className="ui-c20-tip"
              hideLabel
              formatter={(_value, name, item) => (
                <div className="ui-c20-tip-row">
                  <div className="ui-c20-tip-name">
                    <div className="ui-c20-tip-swatch" style={{ '--color-bg': `var(--color-${name})` } as CSSProperties} />
                    <span>{labelByKey[String(name)] || (config as ChartConfig)[String(name)]?.label || name}</span>
                  </div>
                  <span className="ui-c20-tip-value">
                    {Number(item.payload.real).toLocaleString()}
                    <small>{total > 0 ? ` · ${((Number(item.payload.real) / total) * 100).toFixed(1)}%` : ''}</small>
                  </span>
                </div>
              )}
            />
          }
        />
        <ChartLegend content={<ChartLegendContent nameKey="status" />} className="ui-c20-legend" />
        <Pie
          data={data}
          dataKey="count"
          nameKey="status"
          innerRadius="62%"
          outerRadius="92%"
          cornerRadius={5}
          paddingAngle={items.filter((i) => i.count > 0).length > 1 ? 3 : 0}
          stroke="#ffffff"
          strokeWidth={3}
          isAnimationActive
          animationDuration={800}
          onMouseEnter={(_: unknown, index: number) => {
            setHoverSlice(index);
            onSliceHover?.(index);
          }}
          onMouseLeave={() => {
            setHoverSlice(null);
            onSliceHover?.(null);
          }}
          onClick={onSliceClick ? (_: unknown, index: number) => onSliceClick(index) : undefined}
          style={onSliceClick ? { cursor: 'pointer' } : undefined}
        >
          {data.map((d, index) => (
            <Cell
              key={d.status}
              fill={d.fill}
              opacity={activeIndex === null || activeIndex === index ? 1 : 0.35}
              style={{ transition: 'opacity .2s ease' }}
            />
          ))}
          <Label
            content={({ viewBox }) => {
              if (viewBox && 'cx' in viewBox && 'cy' in viewBox) {
                return (
                  <text x={viewBox.cx} y={viewBox.cy} textAnchor="middle" dominantBaseline="middle">
                    <tspan x={viewBox.cx} y={(viewBox.cy || 0) - 4} className="ui-c20-center-value">
                      {centerCount}
                    </tspan>
                    <tspan x={viewBox.cx} y={(viewBox.cy || 0) + 18} className="ui-c20-center-label">
                      Total
                    </tspan>
                  </text>
                );
              }
              return null;
            }}
          />
        </Pie>
      </PieChart>
    </ChartContainer>
  );
}

/* ------------------------------------------------------------ original demo */

const chartData = [
  { status: 'completed', count: 186, fill: 'var(--color-completed)' },
  { status: 'inProgress', count: 94, fill: 'var(--color-inProgress)' },
  { status: 'pending', count: 62, fill: 'var(--color-pending)' },
  { status: 'cancelled', count: 28, fill: 'var(--color-cancelled)' },
];
const totalTasks = chartData.reduce((sum, d) => sum + d.count, 0);
const completionRate = Math.round((chartData[0].count / totalTasks) * 100);
const chartConfig = {
  count: { label: 'Tasks' },
  completed: { label: 'Completed', color: '#2563EB' },
  inProgress: { label: 'In Progress', color: '#60A5FA' },
  pending: { label: 'Pending', color: '#F59E0B' },
  cancelled: { label: 'Cancelled', color: '#94A3B8' },
} satisfies ChartConfig;

export function Pattern() {
  return (
    <Card style={{ width: '100%', maxWidth: 320 }}>
      <CardHeader style={{ alignItems: 'center', paddingBottom: 0 }}>
        <CardTitle>Task Status</CardTitle>
        <CardDescription>Current sprint task breakdown</CardDescription>
      </CardHeader>
      <CardContent style={{ paddingBottom: 0 }}>
        <ChartContainer config={chartConfig} className="ui-c20" style={{ height: 280 }}>
          <PieChart accessibilityLayer>
            <ChartTooltip content={<ChartTooltipContent className="ui-c20-tip" />} />
            <ChartLegend content={<ChartLegendContent nameKey="status" />} className="ui-c20-legend" />
            <Pie data={chartData} dataKey="count" nameKey="status" innerRadius={60} cornerRadius={5} paddingAngle={3} stroke="#ffffff" strokeWidth={3}>
              <Label
                content={({ viewBox }) =>
                  viewBox && 'cx' in viewBox && 'cy' in viewBox ? (
                    <text x={viewBox.cx} y={viewBox.cy} textAnchor="middle" dominantBaseline="middle">
                      <tspan x={viewBox.cx} y={viewBox.cy} className="ui-c20-center-value">{completionRate}%</tspan>
                      <tspan x={viewBox.cx} y={(viewBox.cy || 0) + 22} className="ui-c20-center-label">Completed</tspan>
                    </text>
                  ) : null
                }
              />
            </Pie>
          </PieChart>
        </ChartContainer>
      </CardContent>
    </Card>
  );
}

export default Pattern;
