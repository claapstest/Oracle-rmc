/**
 * Split auth layout (21st.dev "auth-page"), adapted for this app:
 *  - Vite, no Tailwind: classes map to .auth-page* rules in index.css
 *  - the demo's sign-in content (social buttons, email form, Home link) is replaced by
 *    slots, so the app keeps its own sign-in form and behaviour
 *  - FloatingPaths keeps the original curves; the motion is a CSS streak flowing along each line
 *    (smoother than animating pathLength/pathOffset), tinted for the dark brand panel
 */
import React, { useMemo } from 'react';

import { cn } from '../../lib/utils';

export interface AuthPageProps {
  /** Logo / product name, shown top-left of the brand panel and above the form on small screens. */
  logo: React.ReactNode;
  /** Content pinned to the bottom of the brand panel (headline, features, quote). */
  brandContent?: React.ReactNode;
  /** The sign-in form. */
  children: React.ReactNode;
  className?: string;
}

export function AuthPage({ logo, brandContent, children, className }: AuthPageProps) {
  return (
    <main className={cn('auth-page', className)}>
      <div className="auth-page-brand">
        <div className="auth-page-brand-fade" />
        <div className="auth-page-brand-logo">{logo}</div>
        {brandContent && <div className="auth-page-brand-content">{brandContent}</div>}
        <div className="auth-page-paths">
          <FloatingPaths position={1} />
          <FloatingPaths position={-1} />
        </div>
      </div>

      <div className="auth-page-main">
        <div className="auth-page-content">
          <div className="auth-page-mobile-logo">{logo}</div>
          {children}
        </div>
      </div>
    </main>
  );
}

/**
 * Flowing background lines. Each curve is drawn twice: a faint static line, and a light streak
 * that travels along it (CSS stroke-dashoffset animation, smooth and infinite).
 */
function FloatingPaths({ position }: { position: number }) {
  const paths = useMemo(
    () =>
      Array.from({ length: 36 }, (_, i) => ({
        id: i,
        d: `M-${380 - i * 5 * position} -${189 + i * 6}C-${380 - i * 5 * position} -${189 + i * 6} -${
          312 - i * 5 * position
        } ${216 - i * 6} ${152 - i * 5 * position} ${343 - i * 6}C${616 - i * 5 * position} ${470 - i * 6} ${
          684 - i * 5 * position
        } ${875 - i * 6} ${684 - i * 5 * position} ${875 - i * 6}l120 720`,
        // ^ the extra segment carries each curve on, in the direction it is heading, past the
        //   bottom-right corner so no line ends inside the panel (it already starts above the top-left)
        width: 0.5 + i * 0.03,
        opacity: 0.1 + i * 0.02,
        // Deterministic spread of speeds/offsets so the streaks never move in lockstep
        duration: 16 + ((i * 7 + (position > 0 ? 0 : 3)) % 11),
        delay: -((i * 37 + (position > 0 ? 0 : 19)) % 23),
      })),
    [position]
  );

  return (
    <div className="auth-page-paths-layer">
      <svg className="auth-page-paths-svg" viewBox="-360 -160 1040 1040" fill="none" preserveAspectRatio="xMidYMid slice">
        <title>Background Paths</title>
        {paths.map((path) => (
          <g key={path.id}>
            <path d={path.d} stroke="currentColor" strokeWidth={path.width} strokeOpacity={path.opacity * 0.45} />
            <path
              className="auth-page-path-flow"
              d={path.d}
              pathLength={1000}
              stroke="currentColor"
              strokeWidth={path.width + 0.4}
              strokeOpacity={Math.min(1, path.opacity + 0.25)}
              strokeLinecap="round"
              style={{ animationDuration: `${path.duration}s`, animationDelay: `${path.delay}s` }}
            />
          </g>
        ))}
      </svg>
    </div>
  );
}

export default AuthPage;
