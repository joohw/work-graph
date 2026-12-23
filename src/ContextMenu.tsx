import * as DropdownMenu from '@radix-ui/react-dropdown-menu';

export interface MenuItem {
  label: string;
  hint?: string;
  // For choices in a group (for example the languages): the chosen item shows a check mark.
  checked?: boolean;
  disabled?: boolean;
  onSelect: () => void;
  // Items shown in a submenu to the right. When set, the item opens the submenu instead of running onSelect.
  children?: MenuItem[];
}

// Small popup menu at a screen point, built on Radix DropdownMenu. Closes on an outside press, Escape, or after an item is chosen.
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
  const renderItem = (item: MenuItem) => (
    <DropdownMenu.Item
      key={item.label}
      className="context-menu-item"
      disabled={item.disabled}
      {...(item.checked !== undefined ? { role: 'menuitemradio', 'aria-checked': item.checked } : {})}
      onSelect={() => item.onSelect()}
    >
      <span>{item.label}</span>
      {item.checked ? (
        <span className="context-menu-check" aria-hidden="true">
          ✓
        </span>
      ) : (
        item.hint && <kbd>{item.hint}</kbd>
      )}
    </DropdownMenu.Item>
  );

  return (
    <DropdownMenu.Root
      open
      modal={false}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DropdownMenu.Trigger asChild>
        <span className="context-menu-anchor" style={{ left: x, top: y }} />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="context-menu" side="bottom" align="start">
          {items.map((item) =>
            item.children ? (
              <DropdownMenu.Sub key={item.label}>
                <DropdownMenu.SubTrigger className="context-menu-item">
                  <span>{item.label}</span>
                  <span aria-hidden="true">›</span>
                </DropdownMenu.SubTrigger>
                <DropdownMenu.Portal>
                  {/* Parent has a 1px border and 4px padding: sit 2px outside it, first item level with the trigger. */}
                  <DropdownMenu.SubContent
                    className="context-menu"
                    align="start"
                    sideOffset={7}
                    alignOffset={-5}
                  >
                    {item.children.map(renderItem)}
                  </DropdownMenu.SubContent>
                </DropdownMenu.Portal>
              </DropdownMenu.Sub>
            ) : (
              renderItem(item)
            ),
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
