import * as React from 'react';
import { Switch as RNSwitch } from 'react-native';

interface SwitchProps {
  checked: boolean;
  onCheckedChange: (next: boolean) => void;
  disabled?: boolean;
}

function Switch({ checked, onCheckedChange, disabled }: SwitchProps) {
  return (
    <RNSwitch
      value={checked}
      onValueChange={onCheckedChange}
      disabled={disabled}
      trackColor={{ false: '#cbd5e1', true: '#0284c7' }}
      thumbColor="#ffffff"
    />
  );
}

export { Switch };
