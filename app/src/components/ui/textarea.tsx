import * as React from 'react';
import { TextInput } from 'react-native';
import { cn } from '~/lib/utils';

function Textarea({
  className,
  placeholderClassName,
  numberOfLines = 3,
  ...props
}: React.ComponentProps<typeof TextInput>) {
  return (
    <TextInput
      multiline
      numberOfLines={numberOfLines}
      textAlignVertical="top"
      className={cn(
        'web:flex min-h-[88px] web:w-full rounded-lg border border-input bg-background px-3 py-2.5 text-base lg:text-sm text-foreground placeholder:text-muted-foreground web:ring-offset-background web:focus-visible:outline-none web:focus-visible:ring-2 web:focus-visible:ring-ring',
        props.editable === false && 'opacity-50 web:cursor-not-allowed',
        className
      )}
      placeholderClassName={cn('text-muted-foreground', placeholderClassName)}
      {...props}
    />
  );
}

export { Textarea };
