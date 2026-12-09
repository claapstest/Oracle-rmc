import React, { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';

interface AskVeyraWidgetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: React.ReactNode;
}

/**
 * Ask VEYRA launcher: a floating icon pinned to the bottom-right of every page.
 * Opening it shows the full Ask VEYRA page over the content area (sidebar and top
 * bar stay visible). The page is mounted on first open and then stays mounted,
 * so the conversation survives page changes and reopening. While closed it is
 * display:none (no layout or paint) and its last rendered element is reused, so
 * React skips re-rendering it when the app re-renders (sidebar hover, page
 * changes): a long chat with big tables costs nothing on other pages.
 */
export default function AskVeyraWidget({ open, onOpenChange, children }: AskVeyraWidgetProps) {
  const [hasOpened, setHasOpened] = useState(open);
  if (open && !hasOpened) setHasOpened(true);

  // Same element object while closed => React bails out of re-rendering the page.
  const frozenChildren = useRef<React.ReactNode>(children);
  if (open) frozenChildren.current = children;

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
        {hasOpened ? (open ? children : frozenChildren.current) : null}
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
