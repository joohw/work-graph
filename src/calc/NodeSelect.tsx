import * as Select from '@radix-ui/react-select';

export interface NodeSelectOption {
  value: string;
  label: string;
}

interface NodeSelectProps {
  label: string;
  value: string;
  options: NodeSelectOption[];
  onChange: (value: string) => void;
  // Shown while no option is selected, i.e. while value is ''.
  placeholder?: string;
  onOpenChange?: (open: boolean) => void;
  disabled?: boolean;
}

// A dropdown for a node's setting, built on Radix Select, which supplies the keyboard, typeahead, focus and placement.
// The list is portalled to the body, so the canvas zoom does not scale it. `nodrag` keeps a press from moving the node,
// and `nokey` keeps Delete and Backspace in the control from deleting the node.
export function NodeSelect({ label, value, options, onChange, placeholder, onOpenChange, disabled }: NodeSelectProps) {
  return (
    <Select.Root value={value} onValueChange={onChange} onOpenChange={onOpenChange} disabled={disabled}>
      <Select.Trigger className="nodrag nokey node-select" aria-label={label}>
        <Select.Value className="node-select-value" placeholder={placeholder} />
        <Select.Icon className="node-select-icon">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="m6 9 6 6 6-6" />
          </svg>
        </Select.Icon>
      </Select.Trigger>
      <Select.Portal>
        <Select.Content className="node-select-content nokey" position="popper" sideOffset={4}>
          <Select.Viewport>
            {options.map((option) => (
              <Select.Item key={option.value} value={option.value} className="node-select-item">
                <Select.ItemText>{option.label}</Select.ItemText>
                <Select.ItemIndicator className="node-select-check">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M20 6 9 17l-5-5" />
                  </svg>
                </Select.ItemIndicator>
              </Select.Item>
            ))}
          </Select.Viewport>
        </Select.Content>
      </Select.Portal>
    </Select.Root>
  );
}
