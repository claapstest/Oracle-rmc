/**
 * v0 AI chat input (21st.dev "v0-ai-chat"), adapted for this app:
 *  - no Tailwind: classes map to .v0-chat* rules in index.css
 *  - controlled: the parent owns the value and what "send" does, so the
 *    component is UI only and the caller keeps its own chat behaviour
 *  - the textarea ref can be supplied by the parent (for focus / selection)
 *  - the demo's attach / project buttons and action chips become slots
 */
import React, { useCallback, useEffect, useRef } from 'react';
import { ArrowUpIcon } from 'lucide-react';

import { Textarea } from './textarea';
import { cn } from '../../lib/utils';

interface UseAutoResizeTextareaProps {
  minHeight: number;
  maxHeight?: number;
  textareaRef?: React.RefObject<HTMLTextAreaElement>;
}

export function useAutoResizeTextarea({ minHeight, maxHeight, textareaRef: externalRef }: UseAutoResizeTextareaProps) {
  const internalRef = useRef<HTMLTextAreaElement>(null);
  const textareaRef = externalRef ?? internalRef;

  const adjustHeight = useCallback(
    (reset?: boolean) => {
      const textarea = textareaRef.current;
      if (!textarea) return;

      if (reset) {
        textarea.style.height = `${minHeight}px`;
        return;
      }

      // Temporarily shrink to get the right scrollHeight
      textarea.style.height = `${minHeight}px`;

      const newHeight = Math.max(minHeight, Math.min(textarea.scrollHeight, maxHeight ?? Number.POSITIVE_INFINITY));
      textarea.style.height = `${newHeight}px`;
    },
    [minHeight, maxHeight, textareaRef]
  );

  useEffect(() => {
    const textarea = textareaRef.current;
    if (textarea) textarea.style.height = `${minHeight}px`;
  }, [minHeight, textareaRef]);

  useEffect(() => {
    const handleResize = () => adjustHeight();
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [adjustHeight]);

  return { textareaRef, adjustHeight };
}

export interface V0ChatAction {
  icon: React.ReactNode;
  label: string;
  onClick?: () => void;
  active?: boolean;
}

export interface VercelV0ChatProps {
  value: string;
  onValueChange: (value: string) => void;
  /** Called on Enter (without Shift) and on the send button. */
  onSubmit: (value: string) => void;
  /** Optional custom key handler; replaces the default Enter-to-submit. */
  onKeyDown?: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  textareaRef?: React.RefObject<HTMLTextAreaElement>;
  placeholder?: string;
  disabled?: boolean;
  /** Disables only the send button (e.g. while a request is in flight). */
  sendDisabled?: boolean;
  title?: React.ReactNode;
  /** Controls in the bottom-left of the box (where v0 has "Attach"). */
  leftSlot?: React.ReactNode;
  /** Controls in the bottom-right of the box, before the send button. */
  rightSlot?: React.ReactNode;
  /** Pill buttons shown under the box. */
  actions?: V0ChatAction[];
  minHeight?: number;
  maxHeight?: number;
  /** 'hero' = full v0 layout (centred, title + actions); 'inline' = just the box. */
  variant?: 'hero' | 'inline';
  className?: string;
}

export function VercelV0Chat({
  value,
  onValueChange,
  onSubmit,
  onKeyDown,
  textareaRef: externalRef,
  placeholder = 'Ask a question...',
  disabled = false,
  sendDisabled = false,
  title,
  leftSlot,
  rightSlot,
  actions,
  minHeight = 60,
  maxHeight = 200,
  variant = 'hero',
  className,
}: VercelV0ChatProps) {
  const { textareaRef, adjustHeight } = useAutoResizeTextarea({ minHeight, maxHeight, textareaRef: externalRef });

  // Re-fit when the value changes from outside (templates, history, clear after send)
  useEffect(() => {
    adjustHeight(!value);
  }, [value, adjustHeight]);

  const canSend = !!value.trim() && !disabled && !sendDisabled;

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (onKeyDown) {
      onKeyDown(e);
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (canSend) onSubmit(value);
    }
  };

  return (
    <div className={cn('v0-chat', variant === 'inline' && 'v0-chat--inline', className)}>
      {title && variant === 'hero' && <h1 className="v0-chat-title">{title}</h1>}

      <div className="v0-chat-inner">
        <div className="v0-chat-box">
          <div className="v0-chat-scroll">
            <Textarea
              ref={textareaRef}
              value={value}
              onChange={(e) => {
                onValueChange(e.target.value);
                adjustHeight();
              }}
              onKeyDown={handleKeyDown}
              placeholder={placeholder}
              disabled={disabled}
              rows={1}
              className="v0-chat-textarea"
              style={{ overflow: 'hidden', minHeight }}
            />
          </div>

          <div className="v0-chat-toolbar">
            <div className="v0-chat-toolbar-group">{leftSlot}</div>
            <div className="v0-chat-toolbar-group">
              {rightSlot}
              <button
                type="button"
                className={cn('v0-chat-send', canSend && 'is-ready')}
                onClick={() => canSend && onSubmit(value)}
                disabled={!canSend}
                title="Send"
              >
                <ArrowUpIcon size={16} />
                <span className="sr-only">Send</span>
              </button>
            </div>
          </div>
        </div>

        {actions && actions.length > 0 && variant === 'hero' && (
          <div className="v0-chat-actions">
            {actions.map((a) => (
              <ActionButton key={a.label} {...a} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function ActionButton({ icon, label, onClick, active }: V0ChatAction) {
  return (
    <button type="button" className={cn('v0-chat-action', active && 'is-active')} onClick={onClick}>
      {icon}
      <span>{label}</span>
    </button>
  );
}

/** Small icon button styled for the v0 box toolbar (v0's "Attach" button). */
export const V0ToolbarButton = React.forwardRef<
  HTMLButtonElement,
  React.ButtonHTMLAttributes<HTMLButtonElement> & { icon: React.ReactNode; label?: React.ReactNode }
>(({ icon, label, className, ...props }, ref) => (
  <button ref={ref} type="button" className={cn('v0-chat-tool', className)} {...props}>
    {icon}
    {label !== undefined && <span className="v0-chat-tool-label">{label}</span>}
  </button>
));
V0ToolbarButton.displayName = 'V0ToolbarButton';
