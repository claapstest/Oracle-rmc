/**
 * Shared tokens for streaming-message, adapted for this app (no Tailwind):
 * the class constants map to .sm-* rules in index.css, and the tone sets the
 * --bjork-* CSS variables those rules read.
 */
import { useEffect, useState, type CSSProperties } from 'react';

export type BjorkTone = 'light' | 'dark';

/** Inset "well" surface used for code blocks. */
export const AI_WELL = 'sm-well';
/** Keyboard focus ring. */
export const FOCUS_RING = 'sm-focus-ring';
/** Small press-down feedback on click. */
export const PRESS = 'sm-press';

const TONES: Record<BjorkTone, Record<string, string>> = {
  // Matches the app's light enterprise palette (slate text, blue accent)
  light: {
    '--bjork-text': '#0F172A',
    '--bjork-text-medium': '#334155',
    '--bjork-text-muted': '#475569',
    '--bjork-text-soft': '#64748B',
    '--bjork-text-faint': '#94A3B8',
    '--bjork-accent': '#2563EB',
    '--bjork-accent-ink': '#1D4ED8',
    '--bjork-accent-muted': '#BFDBFE',
    '--bjork-hair': '#E2E8F0',
    '--bjork-border': '#E2E8F0',
    '--bjork-border-strong': '#CBD5E1',
    '--bjork-field-inset': '#F1F5F9',
    '--bjork-surface-active': '#E2E8F0',
    '--bjork-raised': '#F1F5F9',
  },
  dark: {
    '--bjork-text': '#F8FAFC',
    '--bjork-text-medium': '#E2E8F0',
    '--bjork-text-muted': '#CBD5E1',
    '--bjork-text-soft': '#94A3B8',
    '--bjork-text-faint': '#64748B',
    '--bjork-accent': '#60A5FA',
    '--bjork-accent-ink': '#93C5FD',
    '--bjork-accent-muted': '#1E3A8A',
    '--bjork-hair': '#334155',
    '--bjork-border': '#334155',
    '--bjork-border-strong': '#475569',
    '--bjork-field-inset': '#0F172A',
    '--bjork-surface-active': '#1E293B',
    '--bjork-raised': '#1E293B',
  },
};

export function useAiTone(tone: BjorkTone = 'light'): { tone: BjorkTone; style: CSSProperties } {
  return { tone, style: TONES[tone] as CSSProperties };
}

/** True when the user asked the OS for reduced motion. */
export function useReduceMotion(): boolean {
  const query = '(prefers-reduced-motion: reduce)';
  const [reduce, setReduce] = useState(() => typeof window !== 'undefined' && window.matchMedia?.(query).matches);
  useEffect(() => {
    const mq = window.matchMedia?.(query);
    if (!mq) return;
    const onChange = () => setReduce(mq.matches);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);
  return !!reduce;
}
