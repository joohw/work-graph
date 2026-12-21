import { useEffect, useRef, useState } from 'react';

export interface MenuItem {
  label: string;
  hint?: string;
  disabled?: boolean;
  onSelect: () => void;
  // Items shown in a submenu to the right. When set, the item opens the submenu instead of running onSelect.
  children?: MenuItem[];
}

// Small popup menu at a screen point. Closes on an outside press, Escape, or after an item is chosen.
export function ContextMenu({
  x,
  y,
  items,
  onClose,
}: {
  x: number;
  y: number;
  items: MenuItem[];
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // Label of the item whose submenu is open.
  const [open, setOpen] = useState<string | null>(null);

  const renderItem = (item: MenuItem) => (
    <button
      key={item.label}
      type="button"
      role="menuitem"
      disabled={item.disabled}
      onClick={() => {
        item.onSelect();
        onClose();
      }}
    >
      <span>{item.label}</span>
      {item.hint && <kbd>{item.hint}</kbd>}
    </button>
  );

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  return (
    <div ref={ref} className="context-menu" role="menu" style={{ left: x, top: y }}>
      {items.map((item) =>
        item.children ? (
          <div
            key={item.label}
            className="context-submenu"
            onMouseEnter={() => setOpen(item.label)}
            onMouseLeave={() => setOpen(null)}
          >
            <button
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={open === item.label}
              onClick={() => setOpen(open === item.label ? null : item.label)}
            >
              <span>{item.label}</span>
              <span aria-hidden="true">›</span>
            </button>
            {open === item.label && (
              <div className="context-menu submenu" role="menu">
                {item.children.map(renderItem)}
              </div>
            )}
          </div>
        ) : (
          renderItem(item)
        ),
      )}
    </div>
  );
}
