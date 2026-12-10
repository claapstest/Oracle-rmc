import React, { useEffect, useRef, useState } from 'react';
import { X, Zap, Shield } from 'lucide-react';

interface AskVeyraWidgetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onQuickPrompt?: (question: string) => void;
  children: React.ReactNode;
}

const QUICK_PROMPTS = [
  { label: 'Top high-risk roles', question: 'Show top high-risk roles', icon: 'zap' as const },
  { label: 'Summarize incidents', question: 'Summarize open incidents', icon: 'shield' as const }
];

/**
 * Ask VEYRA launcher: a floating icon pinned to the bottom-right of every page.
 * Opening it shows the full Ask VEYRA page over the content area (sidebar and top
 * bar stay visible). The page is mounted on first open and then stays mounted,
 * so the conversation survives page changes and reopening. While closed it is
 * display:none (no layout or paint) and its last rendered element is reused, so
 * React skips re-rendering it when the app re-renders (sidebar hover, page
 * changes): a long chat with big tables costs nothing on other pages.
 */
export default function AskVeyraWidget({ open, onOpenChange, onQuickPrompt, children }: AskVeyraWidgetProps) {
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

      <div className={`veyra-launcher-dock${open ? ' is-open' : ''}`}>
        {!open && onQuickPrompt && (
          <div className="veyra-quick-chips" aria-label="Quick AI prompts">
            {QUICK_PROMPTS.map((item) => (
              <button
                key={item.label}
                type="button"
                className="veyra-quick-chip"
                onClick={() => onQuickPrompt(item.question)}
              >
                {item.icon === 'zap' ? (
                  <Zap size={13} className="veyra-chip-icon-zap" aria-hidden="true" />
                ) : (
                  <Shield size={13} className="veyra-chip-icon-shield" aria-hidden="true" />
                )}
                <span>{item.label}</span>
              </button>
            ))}
          </div>
        )}

        <button
          type="button"
          className={`veyra-chat-launcher${open ? ' is-open' : ''}`}
          onClick={() => onOpenChange(!open)}
          title={open ? 'Close Ask VEYRA' : undefined}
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
          <svg
            className="veyra-launcher-sparkles"
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="currentColor"
            aria-hidden="true"
          >
            <path d="M12 2L14.2 8.2L20.5 10.5L14.2 12.8L12 19L9.8 12.8L3.5 10.5L9.8 8.2L12 2Z" />
            <path d="M19 16L19.9 18.1L22 19L19.9 19.9L19 22L18.1 19.9L16 19L18.1 18.1L19 16Z" opacity="0.85" />
          </svg>
        </button>
      </div>
    </>
  );
}
