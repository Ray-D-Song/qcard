import React, { useEffect, useRef, useState } from 'react';
import {
  Animated,
  Easing,
  Modal,
  Platform,
  Pressable,
  type StyleProp,
  type ViewStyle,
  View,
} from 'react-native';

interface DockedSidePanelProps {
  open: boolean;
  width?: number;
  children: React.ReactNode;
}

/**
 * Smoothly slides and resizes a desktop right-hand docked drawer open and closed.
 */
export function DockedSidePanel({
  open,
  width = 380,
  children,
}: DockedSidePanelProps) {
  const [mounted, setMounted] = useState(open);
  const mountedRef = useRef(open);
  const anim = useRef(new Animated.Value(open ? 1 : 0)).current;
  const lastChildrenRef = useRef<React.ReactNode>(children);
  if (open) {
    lastChildrenRef.current = children;
  }

  useEffect(() => {
    if (open) {
      mountedRef.current = true;
      setMounted(true);
      const timing = Animated.timing(anim, {
        toValue: 1,
        duration: 240,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: false,
      });
      timing.start();
      return () => timing.stop();
    }
    if (!mountedRef.current) return;
    const timing = Animated.timing(anim, {
      toValue: 0,
      duration: 200,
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

  const panelWidth = anim.interpolate({
    inputRange: [0, 1],
    outputRange: [0, width],
  });
  const translateX = anim.interpolate({
    inputRange: [0, 1],
    outputRange: [28, 0],
  });

  return (
    <Animated.View
      style={{ width: panelWidth, opacity: anim, overflow: 'hidden' }}
      className="border-l border-border bg-card h-full shrink-0"
    >
      <Animated.View
        style={{ width, height: '100%', transform: [{ translateX }] }}
      >
        {open ? children : lastChildrenRef.current}
      </Animated.View>
    </Animated.View>
  );
}

interface SlideSheetModalProps {
  visible: boolean;
  onRequestClose: () => void;
  children: React.ReactNode;
  contentStyle?: StyleProp<ViewStyle>;
}

/**
 * Modal sheet that slides up smoothly on both Web (via Animated) and Native (pageSheet).
 */
export function SlideSheetModal({
  visible,
  onRequestClose,
  children,
  contentStyle,
}: SlideSheetModalProps) {
  const isWeb = Platform.OS === 'web';
  const [mounted, setMounted] = useState(visible);
  const mountedRef = useRef(visible);
  const anim = useRef(new Animated.Value(visible ? 1 : 0)).current;
  const lastChildrenRef = useRef<React.ReactNode>(children);
  if (visible) {
    lastChildrenRef.current = children;
  }

  useEffect(() => {
    if (!isWeb) return;
    if (visible) {
      mountedRef.current = true;
      setMounted(true);
      const timing = Animated.timing(anim, {
        toValue: 1,
        duration: 240,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: false,
      });
      timing.start();
      return () => timing.stop();
    }
    if (!mountedRef.current) return;
    const timing = Animated.timing(anim, {
      toValue: 0,
      duration: 180,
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
  }, [isWeb, visible, anim]);

  if (!isWeb) {
    return (
      <Modal
        visible={visible}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={onRequestClose}
      >
        <View className="flex-1 bg-background" style={contentStyle}>
          {children}
        </View>
      </Modal>
    );
  }

  if (!mounted) return null;

  const translateY = anim.interpolate({
    inputRange: [0, 1],
    outputRange: [48, 0],
  });

  return (
    <Modal
      visible={mounted}
      transparent
      animationType="none"
      onRequestClose={onRequestClose}
    >
      <View className="flex-1 justify-end">
        <Animated.View
          style={{ opacity: anim }}
          className="absolute inset-0 bg-black/45"
        >
          <Pressable
            className="flex-1"
            onPress={onRequestClose}
            accessibilityLabel="关闭抽屉"
          />
        </Animated.View>
        <Animated.View
          className="flex-1 bg-background"
          style={[
            contentStyle,
            {
              opacity: anim,
              transform: [{ translateY }],
            },
          ]}
        >
          {visible ? children : lastChildrenRef.current}
        </Animated.View>
      </View>
    </Modal>
  );
}
