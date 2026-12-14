/**
 * "skeleton-10" stat-card skeleton grid, adapted for this app:
 *  - no Tailwind: classes map to .ui-sk10* rules in index.css
 *  - `count` / `columns` props (defaults match the original: 4 cards, 2 columns);
 *    columns="auto" follows the Reports KPI row (auto-fit, min 220px)
 */
import type { CSSProperties } from 'react';

import { Skeleton } from './skeleton';

export interface Skeleton10Props {
  count?: number;
  columns?: number | 'auto';
  className?: string;
  style?: CSSProperties;
}

export function Skeleton10({ count = 4, columns = 2, className, style }: Skeleton10Props) {
  const gridTemplateColumns = columns === 'auto' ? 'repeat(auto-fit, minmax(min(220px, 100%), 1fr))' : `repeat(${columns}, minmax(0, 1fr))`;
  return (
    <div className={['ui-sk10', className].filter(Boolean).join(' ')} style={{ gridTemplateColumns, ...style }} role="status" aria-label="Loading">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="ui-sk10-card">
          <div className="ui-sk10-row">
            <Skeleton className="ui-sk10-label" />
            <Skeleton className="ui-sk10-icon" />
          </div>
          <Skeleton className="ui-sk10-value" />
          <Skeleton className="ui-sk10-note" />
        </div>
      ))}
    </div>
  );
}

export default Skeleton10;
