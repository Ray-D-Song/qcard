import {
  CLOUDFLARE_AI_PRESETS,
  CLOUDFLARE_AUX_AI_PRESETS,
  DEFAULT_CF_AI_MODEL,
  DEFAULT_CF_AUX_MODEL,
} from '@qcard/shared';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import React, { useCallback, useEffect, useState } from 'react';
import { Platform, Pressable, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, CheckCircle2, ShieldCheck, Users } from 'lucide-react-native';
import { OpenAiCompatibleFields } from '~/components/OpenAiCompatibleFields';
import { VisionCapabilityRow, useCfModelVision } from '~/components/VisionCapabilityRow';
import { KeyboardAvoidingContainer } from '~/components/ui/keyboard-avoiding';
import { Badge } from '~/components/ui/badge';
import { Button } from '~/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '~/components/ui/card';
import { Input } from '~/components/ui/input';
import { Skeleton } from '~/components/ui/skeleton';
import { Switch } from '~/components/ui/switch';
import { Text } from '~/components/ui/text';
import { useAuth } from '~/hooks/useAuth';
import { api } from '~/lib/api';
import { getCached, setCached } from '~/lib/cache';
import type { RootStackParamList } from '~/lib/navigation';
import { cn } from '~/lib/utils';

interface AdminDashboardCache {
  registrationEnabled: boolean;
  followUpSuggestionsEnabled: boolean;
  systemAi: {
    mode: 'system' | 'cloudflare_ai' | 'openai_compatible';
    baseUrl: string;
    apiKey: string;
    model: string;
    auxModel: string;
    supportsVision: boolean;
    hasCfBinding: boolean;
  };
  stats: { usersCount: number; projectsCount: number };
  users: Array<{ id: string; email: string; name: string; role: 'admin' | 'user'; createdAt: string }>;
}

export function AdminPage() {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const { user, refresh: refreshAuth } = useAuth();
  const insets = useSafeAreaInsets();
  const cached = getCached<AdminDashboardCache>('admin:dashboard');

  const [registrationEnabled, setRegistrationEnabled] = useState(
    cached?.registrationEnabled ?? true
  );
  const [followUpSuggestionsEnabled, setFollowUpSuggestionsEnabled] = useState(
    cached?.followUpSuggestionsEnabled ?? true
  );
  const [systemAiMode, setSystemAiMode] = useState<'system' | 'cloudflare_ai' | 'openai_compatible'>(
    cached?.systemAi.mode ?? 'cloudflare_ai'
  );
  const [systemAiBaseUrl, setSystemAiBaseUrl] = useState(cached?.systemAi.baseUrl ?? '');
  const [systemAiApiKey, setSystemAiApiKey] = useState(cached?.systemAi.apiKey ?? '');
  const [systemAiModel, setSystemAiModel] = useState(
    cached?.systemAi.model || DEFAULT_CF_AI_MODEL
  );
  const [systemAiAuxModel, setSystemAiAuxModel] = useState(
    cached?.systemAi.auxModel || DEFAULT_CF_AUX_MODEL
  );
  const [systemAiSupportsVision, setSystemAiSupportsVision] = useState(
    cached?.systemAi.supportsVision ?? false
  );
  const [stats, setStats] = useState(cached?.stats ?? { usersCount: 0, projectsCount: 0 });
  const [users, setUsers] = useState<AdminDashboardCache['users']>(cached?.users ?? []);
  const [loading, setLoading] = useState(!cached);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState('');

  const cfVisionState = useCfModelVision(systemAiModel, systemAiMode === 'cloudflare_ai');

  const load = useCallback(async () => {
    try {
      const [settingsRes, usersRes] = await Promise.all([api.adminSettings(), api.adminUsers()]);
      const next: AdminDashboardCache = {
        registrationEnabled: settingsRes.registrationEnabled,
        followUpSuggestionsEnabled: settingsRes.followUpSuggestionsEnabled,
        systemAi: {
          mode: settingsRes.systemAi.mode,
          baseUrl: settingsRes.systemAi.baseUrl,
          apiKey: settingsRes.systemAi.apiKey,
          model: settingsRes.systemAi.model || DEFAULT_CF_AI_MODEL,
          auxModel: settingsRes.systemAi.auxModel || DEFAULT_CF_AUX_MODEL,
          supportsVision: Boolean(settingsRes.systemAi.supportsVision),
          hasCfBinding: settingsRes.systemAi.hasCfBinding,
        },
        stats: settingsRes.stats,
        users: usersRes.users,
      };
      setRegistrationEnabled(next.registrationEnabled);
      setFollowUpSuggestionsEnabled(next.followUpSuggestionsEnabled);
      setSystemAiMode(next.systemAi.mode);
      setSystemAiBaseUrl(next.systemAi.baseUrl);
      setSystemAiApiKey(next.systemAi.apiKey);
      setSystemAiModel(next.systemAi.model);
      setSystemAiAuxModel(next.systemAi.auxModel);
      setSystemAiSupportsVision(next.systemAi.supportsVision);
      setStats(next.stats);
      setUsers(next.users);
      setCached('admin:dashboard', next);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleToggleRegistration = async (checked: boolean) => {
    setRegistrationEnabled(checked);
    await api.updateAdminSettings({ registrationEnabled: checked });
    void load();
    setMsg(checked ? '已开启新用户注册' : '已关闭新用户注册');
  };

  const handleToggleFollowUpSuggestions = async (checked: boolean) => {
    setFollowUpSuggestionsEnabled(checked);
    await api.updateAdminSettings({ followUpSuggestionsEnabled: checked });
    await Promise.all([load(), refreshAuth()]);
    setMsg(checked ? '已全局开启对话推荐问题' : '已全局关闭对话推荐问题');
  };

  const handleSaveSystemAi = async () => {
    setSaving(true);
    setMsg('');
    try {
      await api.updateAdminSettings({
        systemAiMode,
        systemAiBaseUrl: systemAiMode === 'openai_compatible' ? systemAiBaseUrl : '',
        systemAiApiKey: systemAiMode === 'openai_compatible' ? systemAiApiKey : '',
        systemAiModel,
        systemAiAuxModel,
        systemAiSupportsVision:
          systemAiMode === 'cloudflare_ai'
            ? cfVisionState.supportsVision
            : systemAiSupportsVision,
      });
      await Promise.all([load(), refreshAuth()]);
      setMsg('系统全局 AI 设置已保存');
    } finally {
      setSaving(false);
    }
  };

  const goBackToSettings = () => {
    if (navigation.canGoBack()) {
      navigation.goBack();
    } else {
      navigation.navigate('MainTabs', { screen: 'Settings' });
    }
  };

  if (user?.role !== 'admin') {
    return (
      <View className="flex-1 bg-background items-center justify-center p-6 gap-4">
        <Text className="text-base text-muted-foreground">仅管理员可访问系统管理</Text>
        <Button variant="outline" onPress={goBackToSettings}>
          返回设置
        </Button>
      </View>
    );
  }

  if (loading) {
    return (
      <View className="flex-1 bg-background">
        <View className="p-4 gap-4 max-w-3xl self-center w-full">
          <Skeleton className="h-8 w-44" />
          <Skeleton className="h-24 w-full rounded-xl" />
          <Skeleton className="h-56 w-full rounded-xl" />
        </View>
      </View>
    );
  }

  return (
    <KeyboardAvoidingContainer className="flex-1 bg-background">
      <ScrollView
        className="flex-1 bg-background"
        contentContainerStyle={{
          paddingTop: Platform.OS === 'web' ? 24 : Math.max(insets.top + 12, 20),
          paddingBottom: 36,
          paddingHorizontal: 16,
        }}
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
      >
      <View className="w-full max-w-3xl self-center gap-6">
        <View className="gap-2">
          <Pressable
            onPress={goBackToSettings}
            className="flex-row items-center gap-1 self-start py-1"
          >
            <ArrowLeft size={15} color="#64748b" />
            <Text className="text-xs text-muted-foreground">返回设置</Text>
          </Pressable>
          <View className="flex-row items-center gap-2">
            <ShieldCheck size={22} color="#0284c7" />
            <Text className="text-2xl font-bold text-foreground tracking-tight">系统管理</Text>
          </View>
        </View>

        <View className="flex-row gap-3">
          <Card className="flex-1">
            <CardHeader className="pb-2">
              <CardDescription>注册用户总数</CardDescription>
              <CardTitle className="text-2xl">{stats.usersCount}</CardTitle>
            </CardHeader>
          </Card>
          <Card className="flex-1">
            <CardHeader className="pb-2">
              <CardDescription>知识库项目总数</CardDescription>
              <CardTitle className="text-2xl">{stats.projectsCount}</CardTitle>
            </CardHeader>
          </Card>
        </View>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">系统设置</CardTitle>
          </CardHeader>
          <CardContent className="gap-4">
            <View className="flex-row items-center justify-between gap-3">
              <View className="flex-1">
                <Text className="font-medium text-sm text-foreground">允许新用户注册</Text>
                <Text className="text-xs text-muted-foreground">
                  {registrationEnabled ? '当前已开放' : '当前已关闭'}
                </Text>
              </View>
              <Switch
                checked={registrationEnabled}
                onCheckedChange={(checked) => void handleToggleRegistration(checked)}
              />
            </View>
            <View className="flex-row items-center justify-between gap-3 pt-3 border-t border-border">
              <View className="flex-1">
                <Text className="font-medium text-sm text-foreground">对话推荐问题</Text>
                <Text className="text-xs text-muted-foreground">
                  {followUpSuggestionsEnabled
                    ? '当前全局开启，成员可在个人设置中单独调整'
                    : '当前全局关闭，成员可在个人设置中单独调整'}
                </Text>
              </View>
              <Switch
                checked={followUpSuggestionsEnabled}
                onCheckedChange={(checked) => void handleToggleFollowUpSuggestions(checked)}
              />
            </View>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">全局默认 AI</CardTitle>
            <CardDescription>未单独配置模型的成员将默认使用此配置。</CardDescription>
          </CardHeader>
          <CardContent className="gap-4">
            <View className="flex-row gap-2">
              {[
                { id: 'cloudflare_ai' as const, label: 'Cloudflare AI' },
                { id: 'openai_compatible' as const, label: 'OpenAI 兼容接口' },
              ].map((opt) => (
                <Pressable
                  key={opt.id}
                  onPress={() => setSystemAiMode(opt.id)}
                  className={cn(
                    'flex-1 rounded-xl border p-3',
                    systemAiMode === opt.id ? 'border-primary bg-primary/5' : 'border-border'
                  )}
                >
                  <Text className="text-sm font-medium text-foreground text-center">
                    {opt.label}
                  </Text>
                </Pressable>
              ))}
            </View>

            {systemAiMode === 'cloudflare_ai' ? (
              <View className="gap-3 rounded-xl bg-secondary/45 p-4">
                <Text className="text-sm font-medium text-foreground">默认主模型</Text>
                <View className="flex-row flex-wrap gap-2">
                  {CLOUDFLARE_AI_PRESETS.map((p) => (
                    <Pressable
                      key={p.id}
                      onPress={() => setSystemAiModel(p.id)}
                      className={cn(
                        'px-3 py-1.5 rounded-lg border',
                        systemAiModel === p.id ? 'border-primary bg-primary/10' : 'border-border bg-card'
                      )}
                    >
                      <Text className="text-xs text-foreground">{p.label}</Text>
                    </Pressable>
                  ))}
                </View>
                <Input value={systemAiModel} onChangeText={setSystemAiModel} autoCapitalize="none" />

                <VisionCapabilityRow mode="cloudflare_ai" cfModel={systemAiModel} />

                <Text className="text-sm font-medium text-foreground pt-1">默认辅助模型</Text>
                <View className="flex-row flex-wrap gap-2">
                  {CLOUDFLARE_AUX_AI_PRESETS.map((p) => (
                    <Pressable
                      key={p.id}
                      onPress={() => setSystemAiAuxModel(p.id)}
                      className={cn(
                        'px-3 py-1.5 rounded-lg border',
                        systemAiAuxModel === p.id
                          ? 'border-primary bg-primary/10'
                          : 'border-border bg-card'
                      )}
                    >
                      <Text className="text-xs text-foreground">{p.label}</Text>
                    </Pressable>
                  ))}
                </View>
                <Input
                  value={systemAiAuxModel}
                  onChangeText={setSystemAiAuxModel}
                  autoCapitalize="none"
                />
              </View>
            ) : (
              <View className="rounded-xl bg-secondary/45 p-4">
                <OpenAiCompatibleFields
                  baseUrl={systemAiBaseUrl}
                  onBaseUrlChange={setSystemAiBaseUrl}
                  apiKey={systemAiApiKey}
                  onApiKeyChange={setSystemAiApiKey}
                  model={systemAiModel}
                  onModelChange={setSystemAiModel}
                  auxModel={systemAiAuxModel}
                  onAuxModelChange={setSystemAiAuxModel}
                  supportsVision={systemAiSupportsVision}
                  onSupportsVisionChange={setSystemAiSupportsVision}
                  onTestConfig={(input) => api.testAdminSystemAi(input)}
                />
              </View>
            )}

            {Boolean(msg) && (
              <View className="flex-row items-center gap-1.5">
                <CheckCircle2 size={16} color="#059669" />
                <Text className="text-sm text-emerald-700 dark:text-emerald-400">{msg}</Text>
              </View>
            )}

            <Button disabled={saving} onPress={() => void handleSaveSystemAi()}>
              {saving ? '保存中...' : '保存全局配置'}
            </Button>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <View className="flex-row items-center gap-2">
              <Users size={17} color="#0284c7" />
              <CardTitle className="text-base">成员列表 ({users.length})</CardTitle>
            </View>
          </CardHeader>
          <CardContent className="gap-2.5">
            {users.map((u) => (
              <View
                key={u.id}
                className="flex-row items-center justify-between gap-3 rounded-xl border border-border p-3"
              >
                <View className="flex-1 min-w-0">
                  <View className="flex-row items-center gap-2">
                    <Text className="font-medium text-sm text-foreground" numberOfLines={1}>
                      {u.name}
                    </Text>
                    <Badge variant={u.role === 'admin' ? 'default' : 'secondary'}>
                      {u.role === 'admin' ? 'Admin' : '成员'}
                    </Badge>
                  </View>
                  <Text className="text-xs text-muted-foreground" numberOfLines={1}>
                    {u.email}
                  </Text>
                </View>
              </View>
            ))}
          </CardContent>
        </Card>
      </View>
    </ScrollView>
    </KeyboardAvoidingContainer>
  );
}
