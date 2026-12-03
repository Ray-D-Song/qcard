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
import { useColorScheme } from '~/hooks/useColorScheme';
import { SlideSheetContext } from '~/components/ui/keyboard-avoiding';
import { NAV_THEME } from '~/lib/constants';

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
      style={{
        width: panelWidth,
        opacity: anim,
        overflow: 'hidden',
        height: '100%',
        flexShrink: 0,
      }}
    >
      <Animated.View
        style={{ width, height: '100%', transform: [{ translateX }] }}
      >
        <View className="flex-1 border-l border-border bg-card">
          {open ? children : lastChildrenRef.current}
        </View>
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
  const { isDarkColorScheme } = useColorScheme();
  const sheetBg = isDarkColorScheme ? NAV_THEME.dark.background : NAV_THEME.light.background;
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
        <SlideSheetContext.Provider value>
          <View className="flex-1 bg-background" style={contentStyle}>
            {children}
          </View>
        </SlideSheetContext.Provider>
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
      <View
        style={{ width: '100%', height: '100%', position: 'relative' }}
        className="flex-1"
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
            className="flex-1 bg-black/45"
            onPress={onRequestClose}
            accessibilityLabel="关闭抽屉"
          />
        </Animated.View>
        <Animated.View
          style={{
            width: '100%',
            height: '100%',
            opacity: anim,
            transform: [{ translateY }],
          }}
        >
          <View
            className="flex-1 bg-background"
            style={[
              { width: '100%', height: '100%', backgroundColor: sheetBg, overflow: 'hidden' },
              contentStyle,
            ]}
          >
            {visible ? children : lastChildrenRef.current}
          </View>
        </Animated.View>
      </View>
    </Modal>
  );
}
