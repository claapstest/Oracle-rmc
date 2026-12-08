/** shadcn/ui Skeleton, adapted: same API, Tailwind classes replaced by the .ui-skeleton rule in index.css. */
import * as React from 'react';

import { cn } from '../../lib/utils';

function Skeleton({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('ui-skeleton', className)} {...props} />;
}

export { Skeleton };
