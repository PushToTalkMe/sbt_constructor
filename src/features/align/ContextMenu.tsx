import { useEffect, useRef } from 'react';
import { Icon, type IconName } from '@shared/ui';
import s from './AlignScreen.module.css';

export interface MenuItem {
  icon: IconName;
  label: string;
  hint?: string;
  danger?: boolean;
  onClick: () => void;
}

/** Right-click menu; closes on outside click, Escape or scroll. */
export function ContextMenu({ x, y, items, onClose }: { x: number; y: number; items: Array<MenuItem | 'sep'>; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = (e: Event) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', key);
    window.addEventListener('wheel', onClose, { passive: true });
    ref.current?.querySelector('button')?.focus();
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', key);
      window.removeEventListener('wheel', onClose);
    };
  }, [onClose]);
  // Keep the menu inside the window.
  const left = Math.min(x, window.innerWidth - 330), top = Math.min(y, window.innerHeight - items.length * 36 - 20);
  return (
    <div ref={ref} className={s.menu} style={{ left, top }} role="menu">
      {items.map((it, i) => it === 'sep'
        ? <hr key={i} />
        : (
          <button key={i} type="button" role="menuitem" className={it.danger ? s.menuDanger : undefined} onClick={() => { onClose(); it.onClick(); }}>
            <Icon name={it.icon} />{it.label}{it.hint && <small>{it.hint}</small>}
          </button>
        ))}
    </div>
  );
}
