import { cva, type VariantProps } from 'class-variance-authority';
import * as React from 'react';
import { View } from 'react-native';
import { Text, TextClassContext } from '~/components/ui/text';
import { cn } from '~/lib/utils';

const badgeVariants = cva(
  'inline-flex flex-row items-center rounded-full border px-2.5 py-0.5 web:transition-colors',
  {
    variants: {
      variant: {
        default: 'border-transparent bg-primary',
        secondary: 'border-transparent bg-secondary',
        destructive: 'border-transparent bg-destructive',
        outline: 'border-border bg-transparent',
        success: 'border-emerald-200 bg-emerald-50 dark:border-emerald-800 dark:bg-emerald-950/60',
        warning: 'border-amber-200 bg-amber-50 dark:border-amber-800 dark:bg-amber-950/60',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  }
);

const badgeTextVariants = cva('text-xs font-medium', {
  variants: {
    variant: {
      default: 'text-primary-foreground',
      secondary: 'text-secondary-foreground',
      destructive: 'text-destructive-foreground',
      outline: 'text-foreground',
      success: 'text-emerald-700 dark:text-emerald-300',
      warning: 'text-amber-800 dark:text-amber-300',
    },
  },
  defaultVariants: {
    variant: 'default',
  },
});

export type BadgeVariant = VariantProps<typeof badgeVariants>['variant'];

type BadgeProps = React.ComponentProps<typeof View> &
  VariantProps<typeof badgeVariants> & {
    textClassName?: string;
  };

function Badge({ className, variant, textClassName, children, ...props }: BadgeProps) {
  const content =
    typeof children === 'string' || typeof children === 'number' ? <Text>{children}</Text> : children;

  return (
    <TextClassContext.Provider value={cn(badgeTextVariants({ variant }), textClassName)}>
      <View className={cn(badgeVariants({ variant }), className)} {...props}>
        {content}
      </View>
    </TextClassContext.Provider>
  );
}

export { Badge, badgeTextVariants, badgeVariants };
export type { BadgeProps };
