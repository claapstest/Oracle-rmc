/**
 * Animated donut chart (framer-motion), adapted for this app:
 *  - no Tailwind: layout uses inline styles / .ui-donut2* classes in index.css
 *  - the background ring uses a literal colour (no shadcn theme variables here)
 *  - onSegmentHover is called from the event handlers (not an effect) so an inline
 *    callback can't cause a render loop
 *  - optional additions: onSegmentClick and activeLabel, used by the Dashboard to keep
 *    its existing click-to-filter / selected-slice behaviour
 */
import * as React from 'react';
import { motion, AnimatePresence } from 'framer-motion';

import { cn } from '../../lib/utils';

export interface DonutChartSegment {
  value: number;
  color: string; // Any valid CSS colour
  label: string;
  [key: string]: any; // Allow other data
}

interface DonutChartProps extends React.HTMLAttributes<HTMLDivElement> {
  data: DonutChartSegment[];
  totalValue?: number;
  size?: number;
  strokeWidth?: number;
  animationDuration?: number;
  animationDelayPerSegment?: number;
  highlightOnHover?: boolean;
  centerContent?: React.ReactNode;
  /** Called when a segment is hovered, and with null when the pointer leaves the chart. */
  onSegmentHover?: (segment: DonutChartSegment | null) => void;
  /** App addition: called when a segment is clicked. */
  onSegmentClick?: (segment: DonutChartSegment) => void;
  /** App addition: label of a segment to keep highlighted (e.g. the active filter). */
  activeLabel?: string | null;
  /** Colour of the empty track behind the segments. */
  trackColor?: string;
}

const DonutChart = React.forwardRef<HTMLDivElement, DonutChartProps>(
  (
    {
      data,
      totalValue: propTotalValue,
      size = 200,
      strokeWidth = 20,
      animationDuration = 1,
      animationDelayPerSegment = 0.05,
      highlightOnHover = true,
      centerContent,
      onSegmentHover,
      onSegmentClick,
      activeLabel = null,
      trackColor = '#EEF2F8',
      className,
      style,
      ...props
    },
    ref,
  ) => {
    const [hoveredSegment, setHoveredSegment] = React.useState<DonutChartSegment | null>(null);

    const internalTotalValue = React.useMemo(
      () => propTotalValue || data.reduce((sum, segment) => sum + segment.value, 0),
      [data, propTotalValue],
    );

    const radius = size / 2 - strokeWidth / 2;
    const circumference = 2 * Math.PI * radius;
    let cumulativePercentage = 0;

    const hover = (segment: DonutChartSegment | null) => {
      setHoveredSegment(segment);
      onSegmentHover?.(segment);
    };

    const focusLabel = hoveredSegment?.label ?? activeLabel;

    return (
      <div
        ref={ref}
        className={cn('ui-donut2', className)}
        style={{ width: size, height: size, ...style }}
        onMouseLeave={() => hover(null)}
        {...props}
      >
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="ui-donut2-svg">
          {/* Base background ring */}
          <circle cx={size / 2} cy={size / 2} r={radius} fill="transparent" stroke={trackColor} strokeWidth={strokeWidth} />

          {/* Data Segments */}
          <AnimatePresence>
            {data.map((segment, index) => {
              if (segment.value === 0) return null;

              const percentage = internalTotalValue === 0 ? 0 : (segment.value / internalTotalValue) * 100;
              const strokeDasharray = `${(percentage / 100) * circumference} ${circumference}`;
              const strokeDashoffset = (cumulativePercentage / 100) * circumference;
              const isActive = focusLabel === segment.label;
              const isDimmed = focusLabel != null && !isActive;

              cumulativePercentage += percentage;

              return (
                <motion.circle
                  key={segment.label || index}
                  cx={size / 2}
                  cy={size / 2}
                  r={radius}
                  fill="transparent"
                  stroke={segment.color}
                  strokeWidth={strokeWidth}
                  strokeDasharray={strokeDasharray}
                  strokeDashoffset={-strokeDashoffset}
                  strokeLinecap="round"
                  initial={{ opacity: 0, strokeDashoffset: circumference }}
                  animate={{ opacity: isDimmed ? 0.4 : 1, strokeDashoffset: -strokeDashoffset }}
                  transition={{
                    opacity: { duration: 0.3, delay: hoveredSegment ? 0 : index * animationDelayPerSegment },
                    strokeDashoffset: {
                      duration: animationDuration,
                      delay: index * animationDelayPerSegment,
                      ease: 'easeOut',
                    },
                  }}
                  style={{
                    cursor: highlightOnHover || onSegmentClick ? 'pointer' : undefined,
                    transformOrigin: 'center',
                    filter: isActive ? `drop-shadow(0px 0px 6px ${segment.color}) brightness(1.1)` : 'none',
                    transform: isActive ? 'scale(1.03)' : 'scale(1)',
                    transition: 'filter 0.2s ease-out, transform 0.2s ease-out',
                  }}
                  onMouseEnter={highlightOnHover ? () => hover(segment) : undefined}
                  onClick={onSegmentClick ? () => onSegmentClick(segment) : undefined}
                />
              );
            })}
          </AnimatePresence>
        </svg>

        {/* Center Content */}
        {centerContent && (
          <div
            className="ui-donut2-center"
            style={{ width: size - strokeWidth * 2.5, height: size - strokeWidth * 2.5 }}
          >
            {centerContent}
          </div>
        )}
      </div>
    );
  },
);

DonutChart.displayName = 'DonutChart';

/** Animated centre label in the style of the component's demo. */
function DonutCenter({ value, label, sub }: { value: React.ReactNode; label: React.ReactNode; sub?: React.ReactNode }) {
  const key = `${String(label)}|${String(value)}`;
  return (
    <AnimatePresence mode="wait">
      <motion.div
        key={key}
        initial={{ opacity: 0, scale: 0.9 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0, scale: 0.9 }}
        transition={{ duration: 0.2, ease: 'circOut' }}
        className="ui-donut2-center-inner"
      >
        <span className="ui-donut2-center-label">{label}</span>
        <span className="ui-donut2-center-value">{value}</span>
        {sub ? <span className="ui-donut2-center-sub">{sub}</span> : null}
      </motion.div>
    </AnimatePresence>
  );
}

export { DonutChart, DonutCenter };
