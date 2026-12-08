/**
 * Animated hover-expand sidebar (Aceternity "sidebar"), adapted for this app:
 *  - Vite, not Next.js: `next/link` is replaced by a plain <a> that calls `link.onClick`
 *  - no Tailwind: classes map to .ui-sb* rules in index.css
 *  - DesktopSidebar takes openWidth / closedWidth and exposes data-open for CSS
 *  - `SidebarLabel` is the animated label used by SidebarLink, exported so the app's
 *    own nav markup can reuse it
 */
import React, { createContext, useContext, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Menu, X } from 'lucide-react';

import { cn } from '../../lib/utils';

export interface SidebarLinkItem {
  label: string;
  href: string;
  icon: React.ReactNode;
  onClick?: () => void;
}

interface SidebarContextProps {
  open: boolean;
  setOpen: React.Dispatch<React.SetStateAction<boolean>>;
  animate: boolean;
}

const SidebarContext = createContext<SidebarContextProps | undefined>(undefined);

export const useSidebar = () => {
  const context = useContext(SidebarContext);
  if (!context) {
    throw new Error('useSidebar must be used within a SidebarProvider');
  }
  return context;
};

export const SidebarProvider = ({
  children,
  open: openProp,
  setOpen: setOpenProp,
  animate = true,
}: {
  children: React.ReactNode;
  open?: boolean;
  setOpen?: React.Dispatch<React.SetStateAction<boolean>>;
  animate?: boolean;
}) => {
  const [openState, setOpenState] = useState(false);

  const open = openProp !== undefined ? openProp : openState;
  const setOpen = setOpenProp !== undefined ? setOpenProp : setOpenState;

  return <SidebarContext.Provider value={{ open, setOpen, animate }}>{children}</SidebarContext.Provider>;
};

export const Sidebar = ({
  children,
  open,
  setOpen,
  animate,
}: {
  children: React.ReactNode;
  open?: boolean;
  setOpen?: React.Dispatch<React.SetStateAction<boolean>>;
  animate?: boolean;
}) => (
  <SidebarProvider open={open} setOpen={setOpen} animate={animate}>
    {children}
  </SidebarProvider>
);

export const SidebarBody = (props: React.ComponentProps<typeof motion.div>) => (
  <>
    <DesktopSidebar {...props} />
    {/* motion.div props (onDrag etc.) differ from plain div props, so go through unknown */}
    <MobileSidebar {...(props as unknown as React.ComponentProps<'div'>)} />
  </>
);

type DesktopSidebarProps = React.ComponentProps<typeof motion.div> & {
  openWidth?: number;
  closedWidth?: number;
};

export const DesktopSidebar = ({ className, children, openWidth = 300, closedWidth = 60, ...props }: DesktopSidebarProps) => {
  const { open, setOpen, animate } = useSidebar();
  return (
    <motion.div
      className={cn('ui-sb-desktop', className)}
      data-open={animate ? open : true}
      initial={false}
      animate={{ width: animate ? (open ? openWidth : closedWidth) : openWidth }}
      transition={{ duration: 0.22, ease: 'easeOut' }}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      {...props}
    >
      {children}
    </motion.div>
  );
};

export const MobileSidebar = ({ className, children, ...props }: React.ComponentProps<'div'>) => {
  const { open, setOpen } = useSidebar();
  return (
    <div className="ui-sb-mobile-bar" {...props}>
      <div className="ui-sb-mobile-toggle">
        <Menu className="ui-sb-mobile-icon" onClick={() => setOpen(!open)} />
      </div>
      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ x: '-100%', opacity: 0 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: '-100%', opacity: 0 }}
            transition={{ duration: 0.3, ease: 'easeInOut' }}
            className={cn('ui-sb-mobile-panel', className)}
          >
            <div className="ui-sb-mobile-close" onClick={() => setOpen(!open)}>
              <X />
            </div>
            {children}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};

/** Label that fades out / collapses when the sidebar is closed. */
export const SidebarLabel = ({ children, className }: { children: React.ReactNode; className?: string }) => {
  const { open, animate } = useSidebar();
  return (
    <motion.span
      initial={false}
      animate={{
        display: animate ? (open ? 'inline-block' : 'none') : 'inline-block',
        opacity: animate ? (open ? 1 : 0) : 1,
      }}
      className={cn('ui-sb-label', className)}
    >
      {children}
    </motion.span>
  );
};

export const SidebarLink = ({ link, className, ...props }: { link: SidebarLinkItem; className?: string } & React.ComponentProps<'a'>) => (
  <a
    href={link.href}
    className={cn('ui-sb-link', className)}
    onClick={
      link.onClick
        ? (e) => {
            e.preventDefault();
            link.onClick?.();
          }
        : undefined
    }
    {...props}
  >
    {link.icon}
    <SidebarLabel>{link.label}</SidebarLabel>
  </a>
);
