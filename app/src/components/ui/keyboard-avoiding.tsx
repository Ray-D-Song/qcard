import * as React from 'react';
import { Keyboard, KeyboardAvoidingView, Platform, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

/**
 * Tracks whether children are rendered inside a native SlideSheetModal
 * (`presentationStyle="pageSheet"` on iOS), whose top edge sits below the status bar.
 */
export const SlideSheetContext = React.createContext(false);

interface KeyboardAvoidingContainerProps
  extends Omit<React.ComponentProps<typeof View>, 'ref'> {
  keyboardVerticalOffset?: number;
  enabled?: boolean;
}

/**
 * Cross-platform keyboard-avoiding wrapper that applies `padding` avoidance on
 * iOS and Android (including edge-to-edge) while remaining a plain View on Web.
 */
export function KeyboardAvoidingContainer({
  keyboardVerticalOffset,
  enabled = true,
  children,
  ...props
}: KeyboardAvoidingContainerProps) {
  const insets = useSafeAreaInsets();
  const insideSlideSheet = React.useContext(SlideSheetContext);

  if (Platform.OS === 'web') {
    return <View {...props}>{children}</View>;
  }

  const resolvedOffset =
    keyboardVerticalOffset ?? (insideSlideSheet && Platform.OS === 'ios' ? insets.top : 0);

  return (
    <KeyboardAvoidingView
      behavior="padding"
      enabled={enabled}
      keyboardVerticalOffset={resolvedOffset}
      {...props}
    >
      {children}
    </KeyboardAvoidingView>
  );
}

/**
 * Invokes `onShow` whenever the native software keyboard becomes visible.
 */
export function useKeyboardShow(onShow: () => void): void {
  const onShowRef = React.useRef(onShow);
  onShowRef.current = onShow;

  React.useEffect(() => {
    if (Platform.OS === 'web') return;
    const eventName = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const sub = Keyboard.addListener(eventName, () => {
      onShowRef.current();
    });
    return () => sub.remove();
  }, []);
}
