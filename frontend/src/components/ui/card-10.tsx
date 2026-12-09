import React, { useEffect, useState } from 'react';
import { animate, motion, useReducedMotion } from 'framer-motion';
import { cn } from '../../lib/utils';

/**
 * Plain-CSS port of the 21st.dev "card-10" StatCard: a large count-up figure,
 * the title under it, and a footer row with a tinted icon circle and a short
 * description. Numbers count up from 0; any other value (text, "...", a
 * spinner) renders exactly as given.
 */
export interface StatCardProps {
  className?: string;
  style?: React.CSSProperties;
  onClick?: React.MouseEventHandler<HTMLDivElement>;
  'aria-label'?: string;
  title: React.ReactNode;
  value: React.ReactNode;
  icon?: React.ReactNode;
  description?: React.ReactNode;
  /** Colour for the icon circle (any CSS colour). */
  accent?: string;
  /** Colour for the figure; defaults to the primary text colour. */
  valueColor?: string;
  /** Colour for the description text; defaults to muted. */
  descriptionColor?: string;
  /** Formats each count-up frame and the final number. */
  formatValue?: (n: number) => string;
  suffix?: string;
  /** Small tinted pill after the figure, e.g. a share like "91%". */
  pill?: React.ReactNode;
  /** Native hover tooltip (the title prop is the card heading). */
  tooltip?: string;
}

const defaultFormat = (n: number) => String(n);

function CountUp({ to, format }: { to: number; format: (n: number) => string }) {
  const reduce = useReducedMotion();
  const isInt = Number.isInteger(to);
  const [shown, setShown] = useState(reduce || !isInt ? to : 0);

  useEffect(() => {
    if (reduce || !isInt) { setShown(to); return; }
    const controls = animate(0, to, {
      duration: Math.min(1.4, 0.6 + Math.log10(Math.abs(to) + 1) * 0.25),
      ease: [0.16, 1, 0.3, 1],
      onUpdate: (v) => setShown(Math.round(v)),
    });
    return () => controls.stop();
  }, [to, reduce, isInt]);

  return <>{format(shown)}</>;
}

export function StatCard({
  title,
  value,
  icon,
  description,
  accent = 'var(--accent-blue)',
  valueColor,
  descriptionColor,
  formatValue = defaultFormat,
  suffix,
  pill,
  tooltip,
  className,
  style,
  onClick,
  'aria-label': ariaLabelProp,
}: StatCardProps) {
  const ariaLabel = ariaLabelProp ?? (typeof title === 'string' ? title : undefined);
  return (
    <motion.div
      role="region"
      aria-label={ariaLabel}
      title={tooltip}
      className={cn('ui-stat-card', onClick ? 'is-clickable' : undefined, className)}
      style={{ ['--stat-accent' as string]: accent, ...style }}
      whileHover={{ y: -4 }}
      transition={{ type: 'spring', stiffness: 320, damping: 24 }}
      onClick={onClick}
    >
      <div className="ui-stat-card-value" style={valueColor ? { color: valueColor } : undefined}>
        {typeof value === 'number' ? <CountUp to={value} format={formatValue} /> : value}
        {suffix && <span className="ui-stat-card-suffix">{suffix}</span>}
        {pill != null && <span className="ui-stat-card-pill">{pill}</span>}
      </div>
      <div className="ui-stat-card-title">{title}</div>
      {(icon || description) && (
        <div className="ui-stat-card-foot">
          {icon && <span className="ui-stat-card-icon" aria-hidden="true">{icon}</span>}
          {description && (
            <span className="ui-stat-card-desc" style={descriptionColor ? { color: descriptionColor } : undefined}>
              {description}
            </span>
          )}
        </div>
      )}
    </motion.div>
  );
}

export default StatCard;
