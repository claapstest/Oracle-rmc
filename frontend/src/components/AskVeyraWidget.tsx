import React, { useEffect } from 'react';
import { X } from 'lucide-react';

interface AskVeyraWidgetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: React.ReactNode;
}

/**
 * Ask VEYRA launcher: a floating icon pinned to the bottom-right of every page.
 * Opening it shows the full Ask VEYRA page over the content area (sidebar and top
 * bar stay visible). The page stays mounted while closed, so the conversation
 * survives page changes and reopening.
 */
export default function AskVeyraWidget({ open, onOpenChange, children }: AskVeyraWidgetProps) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onOpenChange(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onOpenChange]);

  return (
    <>
      <section
        className={`veyra-assistant-overlay${open ? ' is-open' : ''}`}
        aria-label="Ask VEYRA"
        aria-hidden={!open}
      >
        {children}
      </section>

      <button
        type="button"
        className={`veyra-chat-launcher${open ? ' is-open' : ''}`}
        onClick={() => onOpenChange(!open)}
        title={open ? 'Close Ask VEYRA' : 'Ask VEYRA'}
        aria-label={open ? 'Close Ask VEYRA' : 'Open Ask VEYRA'}
        aria-expanded={open}
      >
        <span className="veyra-launcher-chip">
          <span className="veyra-launcher-logo" aria-hidden="true">
            <img className="veyra-launcher-logo-body" src="/logo-body.png" alt="" draggable={false} />
            <img className="veyra-launcher-logo-dot" src="/logo-dot.png" alt="" draggable={false} />
          </span>
          <X className="veyra-launcher-close" size={22} strokeWidth={2.4} aria-hidden="true" />
        </span>
        <span className="veyra-launcher-label">Ask VEYRA</span>
      </button>
    </>
  );
}
