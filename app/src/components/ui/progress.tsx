import * as React from 'react';
import { View } from 'react-native';
import { cn } from '~/lib/utils';

interface ProgressProps extends React.ComponentProps<typeof View> {
  value?: number;
  indicatorClassName?: string;
}

function Progress({ value = 0, className, indicatorClassName, ...props }: ProgressProps) {
  const clamped = Math.max(0, Math.min(100, Number.isFinite(value) ? value : 0));
  return (
    <View
      className={cn('h-2.5 w-full overflow-hidden rounded-full bg-secondary', className)}
      {...props}
    >
      <View
        className={cn('h-full rounded-full bg-primary web:transition-all web:duration-300', indicatorClassName)}
        style={{ width: `${clamped}%` }}
      />
    </View>
  );
}

export { Progress };
