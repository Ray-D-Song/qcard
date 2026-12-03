import { X } from 'lucide-react-native';
import * as React from 'react';
import {
  Animated,
  Easing,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  View,
} from 'react-native';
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
  const [mounted, setMounted] = React.useState(open);
  const mountedRef = React.useRef(open);
  const anim = React.useRef(new Animated.Value(open ? 1 : 0)).current;
  const lastChildrenRef = React.useRef(children);
  if (open) {
    lastChildrenRef.current = children;
  }

  React.useEffect(() => {
    if (open) {
      mountedRef.current = true;
      setMounted(true);
      const timing = Animated.timing(anim, {
        toValue: 1,
        duration: 200,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: false,
      });
      timing.start();
      return () => timing.stop();
    }
    if (!mountedRef.current) return;
    const timing = Animated.timing(anim, {
      toValue: 0,
      duration: 160,
      easing: Easing.in(Easing.cubic),
      useNativeDriver: false,
    });
    timing.start(({ finished }) => {
      if (finished) {
        mountedRef.current = false;
        setMounted(false);
      }
    });
    return () => timing.stop();
  }, [open, anim]);

  if (!mounted) return null;

  const scale = anim.interpolate({
    inputRange: [0, 1],
    outputRange: [0.96, 1],
  });

  return (
    <Modal
      visible={mounted}
      transparent
      animationType="none"
      statusBarTranslucent
      onRequestClose={() => onOpenChange(false)}
    >
      <KeyboardAvoidingView
        behavior={Platform.OS === 'web' ? undefined : 'padding'}
        className="flex-1 justify-center items-center p-4"
      >
        <Animated.View
          style={{
            position: 'absolute',
            top: 0,
            right: 0,
            bottom: 0,
            left: 0,
            opacity: anim,
          }}
        >
          <Pressable
            className="flex-1 bg-black/50"
            onPress={() => onOpenChange(false)}
            accessibilityLabel="关闭弹窗"
          />
        </Animated.View>
        <Animated.View
          style={{
            width: '100%',
            maxWidth: 512,
            maxHeight: '88%',
            opacity: anim,
            transform: [{ scale }],
          }}
        >
          <View
            className={cn(
              'w-full max-h-full rounded-2xl border border-border bg-card p-5 shadow-xl',
              className
            )}
          >
            <Pressable
              onPress={() => onOpenChange(false)}
              className="absolute right-3.5 top-3.5 z-10 p-1.5 rounded-lg web:hover:bg-secondary"
              accessibilityLabel="关闭"
            >
              <X size={18} color="#64748b" />
            </Pressable>
            <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
              <View className="gap-4 pr-1">{open ? children : lastChildrenRef.current}</View>
            </ScrollView>
          </View>
        </Animated.View>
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
