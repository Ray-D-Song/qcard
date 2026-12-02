import { X } from 'lucide-react-native';
import * as React from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, View } from 'react-native';
import { Text } from '~/components/ui/text';
import { cn } from '~/lib/utils';

interface DialogContextValue {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const DialogContext = React.createContext<DialogContextValue>({
  open: false,
  onOpenChange: () => {},
});

function Dialog({
  open,
  onOpenChange,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: React.ReactNode;
}) {
  return <DialogContext.Provider value={{ open, onOpenChange }}>{children}</DialogContext.Provider>;
}

function DialogContent({
  className,
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  const { open, onOpenChange } = React.useContext(DialogContext);
  if (!open) return null;

  return (
    <Modal
      visible={open}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={() => onOpenChange(false)}
    >
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        className="flex-1 justify-center items-center bg-black/50 p-4"
      >
        <Pressable
          className="absolute inset-0"
          onPress={() => onOpenChange(false)}
          accessibilityLabel="关闭弹窗"
        />
        <View
          className={cn(
            'w-full max-w-lg max-h-[88%] rounded-2xl border border-border bg-card p-5 shadow-xl',
            className
          )}
        >
          <Pressable
            onPress={() => onOpenChange(false)}
            className="absolute right-3.5 top-3.5 z-10 p-1.5 rounded-lg web:hover:bg-secondary"
            accessibilityLabel="关闭"
          >
            <X size={18} className="text-muted-foreground" />
          </Pressable>
          <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
            <View className="gap-4 pr-1">{children}</View>
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function DialogHeader({ className, ...props }: React.ComponentProps<typeof View>) {
  return <View className={cn('gap-1.5 pr-6', className)} {...props} />;
}

function DialogTitle({ className, children, ...props }: React.ComponentProps<typeof Text>) {
  return (
    <Text className={cn('text-lg font-semibold text-foreground', className)} {...props}>
      {children}
    </Text>
  );
}

function DialogDescription({ className, children, ...props }: React.ComponentProps<typeof Text>) {
  return (
    <Text className={cn('text-sm text-muted-foreground', className)} {...props}>
      {children}
    </Text>
  );
}

function DialogFooter({ className, ...props }: React.ComponentProps<typeof View>) {
  return <View className={cn('flex-row justify-end gap-2 pt-2', className)} {...props} />;
}

export { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle };
