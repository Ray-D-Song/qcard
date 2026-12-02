import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  Easing,
  Platform,
  Pressable,
  StatusBar,
  useWindowDimensions,
  View,
} from 'react-native';
import {
  createNavigationContainerRef,
  DarkTheme,
  DefaultTheme,
  NavigationContainer,
  ThemeProvider,
  type Theme,
} from '@react-navigation/native';
import {
  createBottomTabNavigator,
  type BottomTabBarProps,
} from '@react-navigation/bottom-tabs';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import {
  BookOpen,
  Layers,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
} from 'lucide-react-native';
import { BrandLogoMark } from '~/components/BrandLogo';
import { Text } from '~/components/ui/text';
import { useAuth } from '~/hooks/useAuth';
import { useColorScheme, useHydrateColorScheme } from '~/hooks/useColorScheme';
import { useDueCount } from '~/hooks/useDueCount';
import { NAV_THEME } from '~/lib/constants';
import {
  WEB_LINKING,
  type MainTabParamList,
  type RootStackParamList,
} from '~/lib/navigation';
import { cn } from '~/lib/utils';
import { AdminPage } from '~/pages/AdminPage';
import { AuthPage } from '~/pages/AuthPage';
import { ChatPage } from '~/pages/ChatPage';
import { ProjectDetailPage } from '~/pages/ProjectDetailPage';
import { ProjectsPage } from '~/pages/ProjectsPage';
import { QuizRunnerPage } from '~/pages/QuizRunnerPage';
import { ReviewPage } from '~/pages/ReviewPage';
import { SettingsPage } from '~/pages/SettingsPage';

const LIGHT_THEME: Theme = {
  ...DefaultTheme,
  colors: NAV_THEME.light,
};

const DARK_THEME: Theme = {
  ...DarkTheme,
  colors: NAV_THEME.dark,
};

const Tab = createBottomTabNavigator<MainTabParamList>();
const Stack = createNativeStackNavigator<RootStackParamList>();
export const navigationRef = createNavigationContainerRef<RootStackParamList>();

const SIDEBAR_STORAGE_KEY = 'qcard_sidebar_collapsed';

function readStoredSidebarCollapsed(): boolean {
  if (Platform.OS !== 'web') return false;
  try {
    return (globalThis as { localStorage?: Storage }).localStorage?.getItem(SIDEBAR_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function DesktopSidebar({
  currentRoute,
  dueCount,
}: {
  currentRoute: string;
  dueCount: number;
}) {
  const [collapsed, setCollapsed] = useState<boolean>(readStoredSidebarCollapsed);
  const widthAnim = useRef(new Animated.Value(collapsed ? 64 : 256)).current;
  const labelOpacity = widthAnim.interpolate({
    inputRange: [120, 220],
    outputRange: [0, 1],
    extrapolate: 'clamp',
  });
  const isFirstRender = useRef(true);

  useEffect(() => {
    if (isFirstRender.current) {
      isFirstRender.current = false;
      return;
    }
    const anim = Animated.timing(widthAnim, {
      toValue: collapsed ? 64 : 256,
      duration: 220,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false,
    });
    anim.start();
    return () => anim.stop();
  }, [collapsed, widthAnim]);

  const toggleCollapsed = useCallback(() => {
    setCollapsed((prev) => {
      const next = !prev;
      if (Platform.OS === 'web') {
        try {
          (globalThis as { localStorage?: Storage }).localStorage?.setItem(
            SIDEBAR_STORAGE_KEY,
            next ? '1' : '0'
          );
        } catch {
          // ignore
        }
      }
      return next;
    });
  }, []);

  const navItems = useMemo(
    () => [
      {
        key: 'Projects' as const,
        label: '项目库',
        icon: BookOpen,
        active:
          currentRoute === 'Projects' ||
          currentRoute === 'ProjectDetail' ||
          currentRoute === 'QuizRunner',
      },
      {
        key: 'Review' as const,
        label: '今日复习',
        icon: Layers,
        active: currentRoute === 'Review',
        badge: dueCount,
      },
      {
        key: 'Chat' as const,
        label: 'Chat',
        icon: MessageSquare,
        active: currentRoute === 'Chat',
      },
      {
        key: 'Settings' as const,
        label: '设置',
        icon: Settings,
        active: currentRoute === 'Settings' || currentRoute === 'Admin',
      },
    ],
    [currentRoute, dueCount]
  );

  const handleNavigate = (screen: keyof MainTabParamList) => {
    if (!navigationRef.isReady()) return;
    navigationRef.navigate('MainTabs', { screen });
  };

  return (
    <View className="border-r border-border bg-card h-full shrink-0">
      <Animated.View
        style={{ width: widthAnim, height: '100%', overflow: 'hidden' }}
      >
        <View
          style={{ width: '100%', height: '100%' }}
          className="flex-1 flex-col justify-between"
        >
        <View>
          <View
            className={cn(
              'flex-row items-center h-16 border-b border-border',
              collapsed ? 'justify-center px-2' : 'justify-between px-4'
            )}
          >
            {!collapsed && (
              <Animated.View style={{ opacity: labelOpacity, minWidth: 0 }}>
                <Pressable
                  onPress={() => handleNavigate('Projects')}
                  className="flex-row items-center gap-2.5 min-w-0"
                >
                  <BrandLogoMark size="md" />
                  <Text
                    className="font-bold text-base text-foreground tracking-tight"
                    numberOfLines={1}
                  >
                    QCard
                  </Text>
                </Pressable>
              </Animated.View>
            )}
            <Pressable
              onPress={toggleCollapsed}
              accessibilityLabel={collapsed ? '展开侧边栏' : '收起侧边栏'}
              className="p-2 rounded-lg active:bg-accent shrink-0"
            >
              {collapsed ? (
                <PanelLeftOpen size={18} color="#64748b" />
              ) : (
                <PanelLeftClose size={18} color="#64748b" />
              )}
            </Pressable>
          </View>

          <View className={cn('gap-1', collapsed ? 'p-2' : 'p-3')}>
            {navItems.map((item) => {
              const Icon = item.icon;
              return (
                <Pressable
                  key={item.key}
                  onPress={() => handleNavigate(item.key)}
                  className={cn(
                    'relative flex-row items-center rounded-lg',
                    collapsed ? 'justify-center py-2.5 px-2' : 'justify-between px-3.5 py-2.5',
                    item.active ? 'bg-primary' : 'active:bg-accent'
                  )}
                >
                  <View
                    className={cn(
                      'flex-row items-center',
                      collapsed ? 'justify-center' : 'min-w-0 flex-1'
                    )}
                  >
                    <Icon size={17} color={item.active ? '#ffffff' : '#64748b'} />
                    {!collapsed && (
                      <Animated.View
                        style={{ opacity: labelOpacity, marginLeft: 10, minWidth: 0 }}
                      >
                        <Text
                          numberOfLines={1}
                          className={cn(
                            'text-sm font-medium',
                            item.active ? 'text-primary-foreground' : 'text-muted-foreground'
                          )}
                        >
                          {item.label}
                        </Text>
                      </Animated.View>
                    )}
                  </View>
                  {typeof item.badge === 'number' &&
                    item.badge > 0 &&
                    (collapsed ? (
                      <View
                        className={cn(
                          'absolute top-1 right-1 min-w-[16px] h-4 px-1 rounded-full items-center justify-center',
                          item.active ? 'bg-white' : 'bg-primary'
                        )}
                      >
                        <Text
                          className={cn(
                            'text-[9px] font-bold leading-none',
                            item.active ? 'text-primary' : 'text-primary-foreground'
                          )}
                        >
                          {item.badge > 99 ? '99+' : item.badge}
                        </Text>
                      </View>
                    ) : (
                      <View
                        className={cn(
                          'px-2 py-0.5 rounded-full',
                          item.active ? 'bg-white/20' : 'bg-primary/10'
                        )}
                      >
                        <Text
                          className={cn(
                            'text-xs font-semibold',
                            item.active ? 'text-primary-foreground' : 'text-primary'
                          )}
                        >
                          {item.badge > 99 ? '99+' : item.badge}
                        </Text>
                      </View>
                    ))}
                </Pressable>
              );
            })}
          </View>
        </View>
        </View>
      </Animated.View>
    </View>
  );
}

function MobileBottomTabBar({
  state,
  descriptors,
  navigation,
  insets,
  isDesktopWeb,
  isDarkColorScheme,
}: BottomTabBarProps & {
  isDesktopWeb: boolean;
  isDarkColorScheme: boolean;
}) {
  if (isDesktopWeb) return null;

  const activeColor = isDarkColorScheme ? '#38bdf8' : '#0284c7';
  const inactiveColor = isDarkColorScheme ? '#94a3b8' : '#64748b';
  const bgColor = isDarkColorScheme ? 'hsl(240 6% 10%)' : 'hsl(0 0% 100%)';
  const borderColor = isDarkColorScheme ? 'hsl(240 3.7% 20%)' : 'hsl(240 5.9% 90%)';

  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        backgroundColor: bgColor,
        borderTopWidth: 1,
        borderTopColor: borderColor,
        paddingTop: 8,
        paddingBottom: Math.max(insets.bottom, 8),
        paddingHorizontal: 8,
        flexShrink: 0,
      }}
    >
      {state.routes.map((route, index) => {
        const focused = state.index === index;
        const { options } = descriptors[route.key]!;
        const label =
          typeof options.tabBarLabel === 'string'
            ? options.tabBarLabel
            : options.title ?? route.name;
        const color = focused ? activeColor : inactiveColor;
        const badge = options.tabBarBadge;

        const onPress = () => {
          const event = navigation.emit({
            type: 'tabPress',
            target: route.key,
            canPreventDefault: true,
          });
          if (!focused && !event.defaultPrevented) {
            navigation.navigate(route.name, route.params);
          }
        };

        return (
          <Pressable
            key={route.key}
            onPress={onPress}
            accessibilityRole="button"
            accessibilityState={{ selected: focused }}
            style={{
              flex: 1,
              alignItems: 'center',
              justifyContent: 'center',
              paddingVertical: 2,
              gap: 3,
            }}
          >
            <View style={{ position: 'relative' }}>
              {options.tabBarIcon?.({ focused, color, size: 20 })}
              {badge !== undefined && badge !== null && (
                <View
                  style={{
                    position: 'absolute',
                    top: -5,
                    right: -12,
                    minWidth: 18,
                    height: 18,
                    paddingHorizontal: 4,
                    borderRadius: 9,
                    backgroundColor: '#0284c7',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <Text style={{ color: '#ffffff', fontSize: 10, fontWeight: '700', lineHeight: 12 }}>
                    {badge}
                  </Text>
                </View>
              )}
            </View>
            <Text
              numberOfLines={1}
              style={{
                fontSize: 11,
                lineHeight: 15,
                fontWeight: focused ? '600' : '500',
                color,
              }}
            >
              {label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function MainTabsNavigator({
  isDesktopWeb,
  dueCount,
}: {
  isDesktopWeb: boolean;
  dueCount: number;
}) {
  const { isDarkColorScheme } = useColorScheme();

  const renderTabBar = useCallback(
    (props: BottomTabBarProps) => (
      <MobileBottomTabBar
        {...props}
        isDesktopWeb={isDesktopWeb}
        isDarkColorScheme={isDarkColorScheme}
      />
    ),
    [isDesktopWeb, isDarkColorScheme]
  );

  return (
    <Tab.Navigator
      tabBar={renderTabBar}
      screenOptions={{
        headerShown: false,
        sceneStyle: {
          flex: 1,
          backgroundColor: isDarkColorScheme ? NAV_THEME.dark.background : NAV_THEME.light.background,
        },
      }}
    >
      <Tab.Screen
        name="Projects"
        component={ProjectsPage}
        options={{
          title: '项目库',
          tabBarIcon: ({ color, size }) => <BookOpen size={size ?? 20} color={color} />,
        }}
      />
      <Tab.Screen
        name="Review"
        component={ReviewPage}
        options={{
          title: '今日复习',
          tabBarBadge: dueCount > 0 ? (dueCount > 99 ? '99+' : dueCount) : undefined,
          tabBarIcon: ({ color, size }) => <Layers size={size ?? 20} color={color} />,
        }}
      />
      <Tab.Screen
        name="Chat"
        component={ChatPage}
        options={{
          title: 'Chat',
          tabBarIcon: ({ color, size }) => <MessageSquare size={size ?? 20} color={color} />,
        }}
      />
      <Tab.Screen
        name="Settings"
        component={SettingsPage}
        options={{
          title: '设置',
          tabBarIcon: ({ color, size }) => <Settings size={size ?? 20} color={color} />,
        }}
      />
    </Tab.Navigator>
  );
}

function AuthenticatedNavigator() {
  const { width } = useWindowDimensions();
  const isDesktopWeb = Platform.OS === 'web' && width >= 768;
  const { isDarkColorScheme } = useColorScheme();
  const { dueCount } = useDueCount();
  const [currentRoute, setCurrentRoute] = useState<string>('Projects');

  const syncRouteName = useCallback(() => {
    if (!navigationRef.isReady()) return;
    const route = navigationRef.getCurrentRoute();
    if (route?.name) {
      setCurrentRoute(route.name);
    }
  }, []);

  return (
    <NavigationContainer
      ref={navigationRef}
      linking={Platform.OS === 'web' ? WEB_LINKING : undefined}
      onReady={syncRouteName}
      onStateChange={syncRouteName}
    >
      <View
        className="bg-background"
        style={{
          flex: 1,
          minHeight: 0,
          flexDirection: isDesktopWeb ? 'row' : 'column',
        }}
      >
        {isDesktopWeb && (
          <DesktopSidebar currentRoute={currentRoute} dueCount={dueCount} />
        )}
        <View style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
          <Stack.Navigator
            screenOptions={{
              headerShown: false,
              contentStyle: {
                flex: 1,
                backgroundColor: isDarkColorScheme
                  ? NAV_THEME.dark.background
                  : NAV_THEME.light.background,
              },
            }}
          >
            <Stack.Screen name="MainTabs">
              {() => <MainTabsNavigator isDesktopWeb={isDesktopWeb} dueCount={dueCount} />}
            </Stack.Screen>
            <Stack.Screen name="Admin" component={AdminPage} />
            <Stack.Screen name="ProjectDetail" component={ProjectDetailPage} />
            <Stack.Screen name="QuizRunner" component={QuizRunnerPage} />
          </Stack.Navigator>
        </View>
      </View>
    </NavigationContainer>
  );
}

export default function RootLayout() {
  useHydrateColorScheme();
  const { isDarkColorScheme } = useColorScheme();
  const { isLoading, isAuthenticated } = useAuth();

  useEffect(() => {
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      document.documentElement.classList.toggle('dark', isDarkColorScheme);
    }
  }, [isDarkColorScheme]);

  return (
    <ThemeProvider value={isDarkColorScheme ? DARK_THEME : LIGHT_THEME}>
      {Platform.OS !== 'web' && (
        <StatusBar barStyle={isDarkColorScheme ? 'light-content' : 'dark-content'} />
      )}
      {isLoading ? (
        <View className="flex-1 items-center justify-center bg-background gap-3">
          <BrandLogoMark size="lg" />
          <ActivityIndicator size="small" color="#0284c7" />
          <Text className="text-sm text-muted-foreground">加载中...</Text>
        </View>
      ) : !isAuthenticated ? (
        <AuthPage />
      ) : (
        <AuthenticatedNavigator />
      )}
    </ThemeProvider>
  );
}
