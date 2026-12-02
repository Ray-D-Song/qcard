import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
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
  LogOut,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
  ShieldCheck,
} from 'lucide-react-native';
import { BrandLogoMark } from '~/components/BrandLogo';
import { Text } from '~/components/ui/text';
import { useAuth } from '~/hooks/useAuth';
import { useColorScheme } from '~/hooks/useColorScheme';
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
  const { user, logout } = useAuth();
  const [collapsed, setCollapsed] = useState<boolean>(readStoredSidebarCollapsed);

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
      ...(user?.role === 'admin'
        ? [
            {
              key: 'Admin' as const,
              label: '系统管理',
              icon: ShieldCheck,
              active: currentRoute === 'Admin',
            },
          ]
        : []),
      {
        key: 'Settings' as const,
        label: '设置',
        icon: Settings,
        active: currentRoute === 'Settings',
      },
    ],
    [currentRoute, dueCount, user?.role]
  );

  const handleNavigate = (screen: keyof MainTabParamList) => {
    if (!navigationRef.isReady()) return;
    navigationRef.navigate('MainTabs', { screen });
  };

  return (
    <View
      className={cn(
        'border-r border-border bg-card flex-col justify-between shrink-0',
        collapsed ? 'w-16' : 'w-64'
      )}
    >
      <View>
        <View
          className={cn(
            'flex-row items-center h-16 border-b border-border',
            collapsed ? 'justify-center px-2' : 'justify-between px-4'
          )}
        >
          {!collapsed && (
            <Pressable
              onPress={() => handleNavigate('Projects')}
              className="flex-row items-center gap-2.5 min-w-0"
            >
              <BrandLogoMark size="md" />
              <View className="min-w-0">
                <Text className="font-bold text-base text-foreground tracking-tight">QCard</Text>
                <Text className="text-[11px] text-muted-foreground">AI 知识库 · Anki</Text>
              </View>
            </Pressable>
          )}
          <Pressable
            onPress={toggleCollapsed}
            accessibilityLabel={collapsed ? '展开侧边栏' : '收起侧边栏'}
            className="p-2 rounded-lg active:bg-accent"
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
                  collapsed ? 'justify-center p-2.5' : 'justify-between px-3.5 py-2.5',
                  item.active ? 'bg-primary' : 'active:bg-accent'
                )}
              >
                <View className="flex-row items-center min-w-0">
                  <Icon size={17} color={item.active ? '#ffffff' : '#64748b'} />
                  {!collapsed && (
                    <Text
                      className={cn(
                        'ml-2.5 text-sm font-medium',
                        item.active ? 'text-primary-foreground' : 'text-muted-foreground'
                      )}
                    >
                      {item.label}
                    </Text>
                  )}
                </View>
                {typeof item.badge === 'number' &&
                  item.badge > 0 &&
                  (collapsed ? (
                    <View className="absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-primary" />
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

      <View
        className={cn(
          'border-t border-border flex-row items-center',
          collapsed ? 'p-2 justify-center' : 'p-4 justify-between gap-2'
        )}
      >
        {!collapsed && (
          <View className="flex-1 min-w-0">
            <Text className="text-sm font-medium text-foreground" numberOfLines={1}>
              {user?.name}
            </Text>
            <Text className="text-xs text-muted-foreground" numberOfLines={1}>
              {user?.role === 'admin' ? '管理员' : '成员'} · {user?.email}
            </Text>
          </View>
        )}
        <Pressable
          onPress={() => void logout()}
          accessibilityLabel="退出登录"
          className="p-2 rounded-lg active:bg-accent shrink-0"
        >
          <LogOut size={17} color="#64748b" />
        </Pressable>
      </View>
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
  const { user } = useAuth();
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
      {user?.role === 'admin' && (
        <Tab.Screen
          name="Admin"
          component={AdminPage}
          options={{
            title: '系统管理',
            tabBarIcon: ({ color, size }) => <ShieldCheck size={size ?? 20} color={color} />,
          }}
        />
      )}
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
              contentStyle: { flex: 1 },
            }}
          >
            <Stack.Screen name="MainTabs">
              {() => <MainTabsNavigator isDesktopWeb={isDesktopWeb} dueCount={dueCount} />}
            </Stack.Screen>
            <Stack.Screen name="ProjectDetail" component={ProjectDetailPage} />
            <Stack.Screen name="QuizRunner" component={QuizRunnerPage} />
          </Stack.Navigator>
        </View>
      </View>
    </NavigationContainer>
  );
}

export default function RootLayout() {
  const { isDarkColorScheme } = useColorScheme();
  const { isLoading, isAuthenticated } = useAuth();

  useEffect(() => {
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      document.documentElement.classList.toggle('dark', isDarkColorScheme);
    }
  }, [isDarkColorScheme]);

  return (
    <ThemeProvider value={isDarkColorScheme ? DARK_THEME : LIGHT_THEME}>
      {isLoading ? (
        <View className="flex-1 items-center justify-center bg-background gap-3">
          <BrandLogoMark size="lg" />
          <ActivityIndicator size="small" color="#0284c7" />
          <Text className="text-sm text-muted-foreground">正在加载学习空间...</Text>
        </View>
      ) : !isAuthenticated ? (
        <AuthPage />
      ) : (
        <AuthenticatedNavigator />
      )}
    </ThemeProvider>
  );
}
