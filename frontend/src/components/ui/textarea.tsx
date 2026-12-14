/**
 * shadcn "textarea", adapted for this app: no Tailwind, so the shadcn utility
 * classes map to the .ui-textarea rule in index.css.
 */
import * as React from 'react';

import { cn } from '../../lib/utils';

export interface TextareaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {}

const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(({ className, ...props }, ref) => {
  return <textarea className={cn('ui-textarea', className)} ref={ref} {...props} />;
});
Textarea.displayName = 'Textarea';

export { Textarea };
