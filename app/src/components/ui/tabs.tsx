import * as React from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { Text, TextClassContext } from '~/components/ui/text';
import { cn } from '~/lib/utils';

interface TabsContextValue {
  value: string;
  onValueChange: (val: string) => void;
}

const TabsContext = React.createContext<TabsContextValue>({
  value: '',
  onValueChange: () => {},
});

function Tabs({
  value,
  onValueChange,
  className,
  children,
}: {
  value: string;
  onValueChange: (val: string) => void;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <TabsContext.Provider value={{ value, onValueChange }}>
      <View className={cn('gap-4', className)}>{children}</View>
    </TabsContext.Provider>
  );
}

function TabsList({ className, children }: { className?: string; children: React.ReactNode }) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} className="flex-grow-0">
      <View
        className={cn(
          'flex-row items-center rounded-xl border border-border bg-secondary/70 p-1 gap-1',
          className
        )}
      >
        {children}
      </View>
    </ScrollView>
  );
}

function TabsTrigger({
  value,
  className,
  children,
}: {
  value: string;
  className?: string;
  children: React.ReactNode;
}) {
  const ctx = React.useContext(TabsContext);
  const active = ctx.value === value;
  const content =
    typeof children === 'string' || typeof children === 'number' ? <Text>{children}</Text> : children;

  return (
    <TextClassContext.Provider
      value={cn(
        'text-xs sm:text-sm font-medium',
        active ? 'text-foreground' : 'text-muted-foreground'
      )}
    >
      <Pressable
        onPress={() => ctx.onValueChange(value)}
        className={cn(
          'px-3 py-1.5 rounded-lg flex-row items-center justify-center gap-1.5',
          active ? 'bg-card shadow-sm' : 'web:hover:bg-background/50',
          className
        )}
      >
        {content}
      </Pressable>
    </TextClassContext.Provider>
  );
}

function TabsContent({
  value,
  className,
  children,
}: {
  value: string;
  className?: string;
  children: React.ReactNode;
}) {
  const ctx = React.useContext(TabsContext);
  if (ctx.value !== value) return null;
  return <View className={cn('gap-4', className)}>{children}</View>;
}

export { Tabs, TabsContent, TabsList, TabsTrigger };
