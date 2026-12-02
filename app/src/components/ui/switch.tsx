import * as React from 'react';
import { Switch as RNSwitch } from 'react-native';
import { useColorScheme } from '~/hooks/useColorScheme';

interface SwitchProps {
  checked: boolean;
  onCheckedChange: (next: boolean) => void;
  disabled?: boolean;
}

function Switch({ checked, onCheckedChange, disabled }: SwitchProps) {
  const { isDarkColorScheme } = useColorScheme();
  return (
    <RNSwitch
      value={checked}
      onValueChange={onCheckedChange}
      disabled={disabled}
      trackColor={{ false: isDarkColorScheme ? '#475569' : '#cbd5e1', true: '#0284c7' }}
      thumbColor="#ffffff"
    />
  );
}

export { Switch };
