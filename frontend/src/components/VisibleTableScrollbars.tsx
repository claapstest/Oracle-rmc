import { useEffect } from 'react';

// Mirror a table's horizontal scrollbar when its bottom is outside the visible area.
export function VisibleTableScrollbars() {
  useEffect(() => {
    const root = document.getElementById('root');
    if (!root) return;

    const bars = new Map<HTMLElement, { bar: HTMLDivElement; track: HTMLDivElement }>();
    let frame = 0;
    const refresh = () => {
      frame = 0;
      const containers = new Set<HTMLElement>(Array.from(root.querySelectorAll<HTMLElement>('.table-container, .table-responsive, .sm-table-wrap, .horizontal-table-scroll')));
      root.querySelectorAll('table').forEach((table) => {
        let parent = table.parentElement;
        while (parent && parent !== root) {
          if (/(auto|scroll)/.test(getComputedStyle(parent).overflowX)) {
            containers.add(parent);
            break;
          }
          parent = parent.parentElement;
        }
      });
      const tables = Array.from(containers);
      for (const [table, entry] of bars) {
        if (!tables.includes(table)) {
          entry.bar.remove();
          bars.delete(table);
        }
      }
      for (const table of tables) {
        const rect = table.getBoundingClientRect();
        let top = 0;
        let bottom = window.innerHeight;
        let left = 0;
        let right = window.innerWidth;
        for (let parent = table.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
          const style = getComputedStyle(parent);
          const parentRect = parent.getBoundingClientRect();
          if (/(auto|scroll|hidden|clip)/.test(style.overflowY)) {
            top = Math.max(top, parentRect.top);
            bottom = Math.min(bottom, parentRect.bottom);
          }
          if (/(auto|scroll|hidden|clip)/.test(style.overflowX)) {
            left = Math.max(left, parentRect.left);
            right = Math.min(right, parentRect.right);
          }
        }
        const visibleLeft = Math.max(left, rect.left);
        const visibleRight = Math.min(right, rect.right);
        const visible = table.scrollWidth > table.clientWidth + 1 && rect.top < bottom && rect.bottom > top && visibleRight - visibleLeft > 30 && rect.bottom > bottom + 1;
        let entry = bars.get(table);
        if (!visible) {
          if (entry) entry.bar.hidden = true;
          continue;
        }
        if (!entry) {
          const bar = document.createElement('div');
          const track = document.createElement('div');
          bar.className = 'visible-table-scrollbar';
          bar.setAttribute('role', 'region');
          bar.setAttribute('aria-label', 'Scroll table horizontally');
          bar.tabIndex = 0;
          bar.appendChild(track);
          document.body.appendChild(bar);
          bar.addEventListener('scroll', () => { table.scrollLeft = bar.scrollLeft; });
          entry = { bar, track };
          bars.set(table, entry);
        }
        entry.bar.hidden = false;
        entry.bar.style.left = `${visibleLeft}px`;
        entry.bar.style.top = `${bottom - 14}px`;
        entry.bar.style.width = `${visibleRight - visibleLeft}px`;
        entry.track.style.width = `${table.scrollWidth - table.clientWidth + entry.bar.clientWidth}px`;
        entry.bar.scrollLeft = table.scrollLeft;
      }
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(refresh);
    };
    const mutations = new MutationObserver(schedule);
    mutations.observe(root, { childList: true, subtree: true, attributes: true });
    const resize = new ResizeObserver(schedule);
    resize.observe(root);
    window.addEventListener('resize', schedule);
    document.addEventListener('scroll', schedule, true);
    schedule();
    return () => {
      mutations.disconnect();
      resize.disconnect();
      window.removeEventListener('resize', schedule);
      document.removeEventListener('scroll', schedule, true);
      cancelAnimationFrame(frame);
      bars.forEach(({ bar }) => bar.remove());
    };
  }, []);
  return null;
}
