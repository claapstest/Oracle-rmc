import React, { useCallback, useEffect, useRef, useState } from 'react';
import { X, Zap, Shield } from 'lucide-react';

interface AskVeyraWidgetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onQuickPrompt?: (question: string) => void;
  children: React.ReactNode;
}

interface LauncherPos {
  x: number;
  y: number;
}

const LAUNCHER_POS_KEY = 'veyra_launcher_pos_v1';
const VIEWPORT_MARGIN = 12;

const QUICK_PROMPTS = [
  { label: 'Top high-risk roles', question: 'Show top high-risk roles', icon: 'zap' as const },
  { label: 'Summarize incidents', question: 'Summarize open incidents', icon: 'shield' as const }
];

function clampLauncherPosition(x: number, y: number, width: number, height: number): LauncherPos {
  const maxX = Math.max(VIEWPORT_MARGIN, window.innerWidth - width - VIEWPORT_MARGIN);
  const maxY = Math.max(VIEWPORT_MARGIN, window.innerHeight - height - VIEWPORT_MARGIN);
  return {
    x: Math.min(Math.max(VIEWPORT_MARGIN, x), maxX),
    y: Math.min(Math.max(VIEWPORT_MARGIN, y), maxY)
  };
}

function loadSavedLauncherPosition(): LauncherPos | null {
  try {
    const raw = window.localStorage.getItem(LAUNCHER_POS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (typeof parsed?.x === 'number' && typeof parsed?.y === 'number' && Number.isFinite(parsed.x) && Number.isFinite(parsed.y)) {
      return { x: parsed.x, y: parsed.y };
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

/**
 * Ask VEYRA launcher: a draggable floating button pinned by default to the bottom-right
 * of every page. Opening it shows the full Ask VEYRA page over the content area (sidebar
 * and top bar stay visible). The page is mounted on first open and then stays mounted,
 * so the conversation survives page changes and reopening.
 */
export default function AskVeyraWidget({ open, onOpenChange, onQuickPrompt, children }: AskVeyraWidgetProps) {
  const [hasOpened, setHasOpened] = useState(open);
  if (open && !hasOpened) setHasOpened(true);

  const dockRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<LauncherPos | null>(() => loadSavedLauncherPosition());
  const [isDragging, setIsDragging] = useState(false);
  const didDragRef = useRef(false);
  const positionRef = useRef<LauncherPos | null>(position);
  positionRef.current = position;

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

  // Keep a user-dragged dock inside the viewport on resize or open/close width changes.
  useEffect(() => {
    if (!positionRef.current || !dockRef.current) return;
    const rect = dockRef.current.getBoundingClientRect();
    const clamped = clampLauncherPosition(positionRef.current.x, positionRef.current.y, rect.width, rect.height);
    if (clamped.x !== positionRef.current.x || clamped.y !== positionRef.current.y) {
      setPosition(clamped);
    }
  }, [open]);

  useEffect(() => {
    const onResize = () => {
      if (!positionRef.current || !dockRef.current) return;
      const rect = dockRef.current.getBoundingClientRect();
      const clamped = clampLauncherPosition(positionRef.current.x, positionRef.current.y, rect.width, rect.height);
      setPosition(clamped);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const handleLauncherPointerDown = useCallback((e: React.PointerEvent<HTMLButtonElement>) => {
    // The close control stays fixed while Ask VEYRA is open.
    if (open) return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    const dock = dockRef.current;
    if (!dock) return;

    const rect = dock.getBoundingClientRect();
    const startMouseX = e.clientX;
    const startMouseY = e.clientY;
    const startDockX = rect.left;
    const startDockY = rect.top;
    let dragging = false;
    didDragRef.current = false;

    const onPointerMove = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - startMouseX;
      const dy = moveEvent.clientY - startMouseY;
      if (!dragging && Math.hypot(dx, dy) > 5) {
        dragging = true;
        didDragRef.current = true;
        setIsDragging(true);
      }
      if (!dragging) return;

      const currentRect = dock.getBoundingClientRect();
      const next = clampLauncherPosition(startDockX + dx, startDockY + dy, currentRect.width, currentRect.height);
      setPosition(next);
      positionRef.current = next;
    };

    const onPointerUp = () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      if (dragging) {
        setIsDragging(false);
        if (positionRef.current) {
          try {
            window.localStorage.setItem(LAUNCHER_POS_KEY, JSON.stringify(positionRef.current));
          } catch {
            // ignore storage errors
          }
        }
      }
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
  }, [open]);

  const handleLauncherClick = () => {
    if (didDragRef.current) {
      didDragRef.current = false;
      return;
    }
    onOpenChange(!open);
  };

  const isNearTop = Boolean(position && position.y < 140);
  const isLeftSide = Boolean(position && typeof window !== 'undefined' && position.x < window.innerWidth / 2);
  const dockStyle: React.CSSProperties | undefined = position && !open
    ? { left: `${position.x}px`, top: `${position.y}px`, right: 'auto', bottom: 'auto' }
    : undefined;

  return (
    <>
      <section
        className={`veyra-assistant-overlay${open ? ' is-open' : ''}`}
        aria-label="Ask VEYRA"
        aria-hidden={!open}
      >
        {hasOpened ? (open ? children : frozenChildren.current) : null}
      </section>

      <div
        ref={dockRef}
        className={`veyra-launcher-dock${open ? ' is-open' : ''}${isDragging ? ' is-dragging' : ''}${isNearTop ? ' is-near-top' : ''}${isLeftSide ? ' is-left-side' : ''}`}
        style={dockStyle}
      >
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
          onPointerDown={handleLauncherPointerDown}
          onClick={handleLauncherClick}
          title={open ? 'Close Ask VEYRA' : 'Click to open Ask VEYRA, or drag to move'}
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
