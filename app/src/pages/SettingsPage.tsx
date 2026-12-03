import {
  CLOUDFLARE_AI_PRESETS,
  CLOUDFLARE_AUX_AI_PRESETS,
  DEFAULT_CF_AI_MODEL,
  DEFAULT_CF_AUX_MODEL,
} from '@qcard/shared';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import React, { useEffect, useState } from 'react';
import { Platform, Pressable, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  CheckCircle2,
  ChevronRight,
  Cpu,
  Eye,
  Globe,
  LogOut,
  Moon,
  ShieldCheck,
  Sun,
  User,
} from 'lucide-react-native';
import { OpenAiCompatibleFields } from '~/components/OpenAiCompatibleFields';
import { OtaUpdateSettingsCard } from '~/components/OtaUpdatePrompt';
import { VisionCapabilityRow, useCfModelVision } from '~/components/VisionCapabilityRow';
import { KeyboardAvoidingContainer } from '~/components/ui/keyboard-avoiding';
import { Badge } from '~/components/ui/badge';
import { Button } from '~/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '~/components/ui/card';
import { Input } from '~/components/ui/input';
import { Switch } from '~/components/ui/switch';
import { Text } from '~/components/ui/text';
import { useAuth } from '~/hooks/useAuth';
import { useColorScheme } from '~/hooks/useColorScheme';
import { api } from '~/lib/api';
import type { RootStackParamList } from '~/lib/navigation';
import { DEFAULT_NATIVE_SERVER_URL } from '~/lib/server-config';
import { cn } from '~/lib/utils';

export function SettingsPage() {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const { user, capabilities, refresh, logout, serverUrl, updateServerUrl } = useAuth();
  const { isDarkColorScheme, toggleColorScheme } = useColorScheme();
  const insets = useSafeAreaInsets();

  const [loggingOut, setLoggingOut] = useState(false);
  const [serverDraft, setServerDraft] = useState(
    serverUrl || (Platform.OS === 'web' ? '' : DEFAULT_NATIVE_SERVER_URL)
  );
  const [serverMsg, setServerMsg] = useState('');

  const [mode, setMode] = useState<'system' | 'cloudflare_ai' | 'openai_compatible'>(
    user?.aiConfig?.mode ?? 'system'
  );
  const [baseUrl, setBaseUrl] = useState(user?.aiConfig?.baseUrl ?? '');
  const [apiKey, setApiKey] = useState(user?.aiConfig?.apiKey ?? '');
  const [model, setModel] = useState(user?.aiConfig?.model ?? DEFAULT_CF_AI_MODEL);
  const [auxModel, setAuxModel] = useState(user?.aiConfig?.auxModel ?? DEFAULT_CF_AUX_MODEL);
  const [supportsVision, setSupportsVision] = useState(Boolean(user?.aiConfig?.supportsVision));
  const [saving, setSaving] = useState(false);
  const [savingPref, setSavingPref] = useState(false);
  const [savedMsg, setSavedMsg] = useState('');
  const [error, setError] = useState('');

  const followUpPref = user?.aiConfig?.followUpSuggestions ?? 'system';

  const cfVisionState = useCfModelVision(model, mode === 'cloudflare_ai');

  useEffect(() => {
    setServerDraft(serverUrl || (Platform.OS === 'web' ? '' : DEFAULT_NATIVE_SERVER_URL));
  }, [serverUrl]);

  useEffect(() => {
    if (user?.aiConfig) {
      setMode(user.aiConfig.mode);
      setBaseUrl(user.aiConfig.baseUrl);
      setApiKey(user.aiConfig.apiKey);
      setModel(user.aiConfig.model || DEFAULT_CF_AI_MODEL);
      setAuxModel(user.aiConfig.auxModel || DEFAULT_CF_AUX_MODEL);
      setSupportsVision(Boolean(user.aiConfig.supportsVision));
    }
  }, [user]);

  const handleSaveServerUrl = async () => {
    const saved = await updateServerUrl(serverDraft);
    setServerDraft(saved);
    setServerMsg(saved ? `服务端地址已更新为 ${saved}` : '已切回同源服务端 (/api)');
    await refresh();
  };

  const handleChangeFollowUpPref = async (next: 'system' | 'enabled' | 'disabled') => {
    if (savingPref || followUpPref === next) return;
    setSavingPref(true);
    setError('');
    try {
      await api.updateMyPreferences({ followUpSuggestions: next });
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSavingPref(false);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    setError('');
    setSavedMsg('');
    try {
      await api.updateMyAiConfig({
        mode,
        baseUrl: mode === 'openai_compatible' ? baseUrl : '',
        apiKey: mode === 'openai_compatible' ? apiKey : '',
        model,
        auxModel,
        supportsVision:
          mode === 'cloudflare_ai'
            ? cfVisionState.supportsVision
            : mode === 'openai_compatible'
              ? supportsVision
              : false,
        followUpSuggestions: followUpPref,
      });
      await refresh();
      setSavedMsg('个人 AI 模型设置已保存');
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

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
      <View className="w-full max-w-2xl self-center gap-6">
        <Text className="text-2xl font-bold text-foreground tracking-tight">设置</Text>

        {/* Account Card */}
        <Card>
          <CardHeader className="pb-3">
            <View className="flex-row items-center gap-2">
              <User size={17} color="#0284c7" />
              <CardTitle className="text-base">账号信息</CardTitle>
            </View>
          </CardHeader>
          <CardContent className="gap-1">
            <View className="flex-row items-center gap-2">
              <Text className="font-semibold text-sm text-foreground" numberOfLines={1}>
                {user?.name}
              </Text>
              <Badge variant={user?.role === 'admin' ? 'default' : 'secondary'}>
                {user?.role === 'admin' ? '管理员' : '成员'}
              </Badge>
            </View>
            <Text className="text-xs text-muted-foreground" numberOfLines={1}>
              {user?.email}
            </Text>
          </CardContent>
        </Card>

        {user?.role === 'admin' && (
          <Pressable
            onPress={() => navigation.navigate('Admin')}
            className="active:opacity-90"
          >
            <Card>
              <CardContent className="p-5 pt-5 flex-row items-center justify-between gap-3">
                <View className="flex-row items-center gap-3 flex-1 min-w-0">
                  <View className="h-9 w-9 rounded-xl bg-sky-50 border border-sky-200 dark:bg-sky-950/50 dark:border-sky-800/70 items-center justify-center shrink-0">
                    <ShieldCheck size={18} color="#0284c7" />
                  </View>
                  <View className="flex-1 min-w-0 gap-0.5">
                    <Text className="text-sm font-semibold text-foreground">系统管理</Text>
                    <Text className="text-xs text-muted-foreground" numberOfLines={1}>
                      管理开放注册、默认模型与成员账号
                    </Text>
                  </View>
                </View>
                <ChevronRight size={18} color="#64748b" />
              </CardContent>
            </Card>
          </Pressable>
        )}

        {/* Theme & Server URL */}
        <Card>
          <CardHeader className="pb-3">
            <View className="flex-row items-center gap-2">
              <Globe size={17} color="#0284c7" />
              <CardTitle className="text-base">外观与服务器连接</CardTitle>
            </View>
          </CardHeader>
          <CardContent className="gap-4">
            <View className="flex-row items-center justify-between rounded-xl border border-border p-3.5">
              <View className="flex-row items-center gap-2.5 flex-1">
                {isDarkColorScheme ? (
                  <Moon size={16} color="#38bdf8" />
                ) : (
                  <Sun size={16} color="#0284c7" />
                )}
                <View>
                  <Text className="text-sm font-medium text-foreground">深色外观模式</Text>
                  <Text className="text-xs text-muted-foreground">
                    {isDarkColorScheme ? '当前为深色护眼主题' : '当前为晴空蓝浅色主题'}
                  </Text>
                </View>
              </View>
              <Switch checked={isDarkColorScheme} onCheckedChange={toggleColorScheme} />
            </View>

            <View className="rounded-xl border border-border p-3.5 gap-2.5">
              <View className="flex-row items-center justify-between gap-2">
                <Text className="text-sm font-medium text-foreground">对话推荐问题</Text>
                <Text className="text-xs text-muted-foreground">
                  {capabilities.followUpSuggestionsEnabled ? '已开启' : '已关闭'}
                </Text>
              </View>
              <View className="flex-row gap-2">
                {(
                  [
                    {
                      id: 'system',
                      label: `跟随全局（${capabilities.systemFollowUpSuggestionsEnabled ? '开' : '关'}）`,
                    },
                    { id: 'enabled', label: '开启' },
                    { id: 'disabled', label: '关闭' },
                  ] as const
                ).map((opt) => (
                  <Pressable
                    key={opt.id}
                    disabled={savingPref}
                    onPress={() => void handleChangeFollowUpPref(opt.id)}
                    className={cn(
                      'flex-1 rounded-lg border py-2 px-2.5',
                      followUpPref === opt.id ? 'border-primary bg-primary/5' : 'border-border'
                    )}
                  >
                    <Text
                      className={cn(
                        'text-xs font-medium text-center',
                        followUpPref === opt.id ? 'text-primary' : 'text-foreground'
                      )}
                    >
                      {opt.label}
                    </Text>
                  </Pressable>
                ))}
              </View>
            </View>

            <View className="gap-2">
              <Text className="text-sm font-medium text-foreground">后端服务器地址</Text>
              <Text className="text-xs text-muted-foreground">
                原生客户端默认 {DEFAULT_NATIVE_SERVER_URL}；Web 端留空即使用同源 /api
              </Text>
              <View className="flex-row items-center gap-2">
                <Input
                  className="flex-1 min-w-0 native:text-sm"
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="url"
                  placeholder={Platform.OS === 'web' ? '同源站点 (/api)' : DEFAULT_NATIVE_SERVER_URL}
                  value={serverDraft}
                  onChangeText={setServerDraft}
                />
                <Button variant="outline" onPress={() => void handleSaveServerUrl()}>
                  更新地址
                </Button>
              </View>
              {Boolean(serverMsg) && <Text className="text-xs text-emerald-700 dark:text-emerald-400">{serverMsg}</Text>}
            </View>
          </CardContent>
        </Card>

        {/* AI Model Settings Card */}
        <Card>
          <CardHeader>
            <View className="flex-row items-center gap-2">
              <Cpu size={17} color="#0284c7" />
              <CardTitle className="text-base">AI 模型设置</CardTitle>
            </View>
            <CardDescription>默认跟随系统配置，也可自选模型或自定义接口。</CardDescription>
          </CardHeader>

          <CardContent className="gap-5">
            <View className="gap-2.5">
              {[
                {
                  id: 'system' as const,
                  title: '跟随系统默认（推荐）',
                  desc: '使用管理员配置的默认模型',
                },
                {
                  id: 'cloudflare_ai' as const,
                  title: 'Cloudflare AI 模型',
                  desc: '切换预设的 Llama / Qwen / DeepSeek 模型',
                },
                {
                  id: 'openai_compatible' as const,
                  title: '自定义 OpenAI 兼容接口',
                  desc: '填写自己的 API 地址与 Key',
                },
              ].map((opt) => (
                <Pressable
                  key={opt.id}
                  onPress={() => setMode(opt.id)}
                  className={cn(
                    'rounded-xl border p-4',
                    mode === opt.id ? 'border-primary bg-primary/5' : 'border-border bg-card'
                  )}
                >
                  <View className="flex-row items-center justify-between gap-2">
                    <Text className="font-medium text-sm text-foreground flex-1">{opt.title}</Text>
                    {mode === opt.id && <Badge>已选中</Badge>}
                  </View>
                  <Text className="text-xs text-muted-foreground mt-1">{opt.desc}</Text>
                </Pressable>
              ))}
            </View>

            {mode === 'system' && (
              <View className="rounded-xl border border-border bg-secondary/40 p-3.5 flex-row items-center justify-between gap-3">
                <View className="flex-row items-center gap-1.5 flex-1">
                  <Eye size={15} color="#0284c7" />
                  <Text className="text-sm font-medium text-foreground">图片识图能力</Text>
                </View>
                <Badge variant={capabilities.systemSupportsVision ? 'success' : 'outline'}>
                  {capabilities.systemSupportsVision ? '支持图片' : '仅文本'}
                </Badge>
              </View>
            )}

            {mode === 'cloudflare_ai' && (
              <View className="gap-4 rounded-xl bg-secondary/45 p-4">
                <View className="gap-2">
                  <Text className="text-sm font-medium text-foreground">主模型</Text>
                  <View className="gap-2">
                    {CLOUDFLARE_AI_PRESETS.map((preset) => (
                      <Pressable
                        key={preset.id}
                        onPress={() => setModel(preset.id)}
                        className={cn(
                          'rounded-lg border bg-card p-3',
                          model === preset.id ? 'border-primary' : 'border-border'
                        )}
                      >
                        <View className="flex-row items-center justify-between gap-2">
                          <Text className="font-medium text-sm text-foreground flex-1">
                            {preset.label}
                          </Text>
                          <Badge variant={preset.supportsVision ? 'success' : 'outline'}>
                            {preset.supportsVision ? '支持图片多模态' : '仅文本'}
                          </Badge>
                        </View>
                        <Text className="text-xs text-muted-foreground mt-0.5">
                          {preset.description}
                        </Text>
                        <Text className="text-[11px] text-muted-foreground mt-1">{preset.id}</Text>
                      </Pressable>
                    ))}
                  </View>
                  <Text className="text-xs text-muted-foreground pt-1">或手动输入其它主模型 ID</Text>
                  <Input value={model} onChangeText={setModel} autoCapitalize="none" />
                </View>

                <VisionCapabilityRow mode="cloudflare_ai" cfModel={model} />

                <View className="gap-2 pt-3 border-t border-border">
                  <Text className="text-sm font-medium text-foreground">辅助模型（轻量快模型）</Text>
                  <Text className="text-xs text-muted-foreground">
                    用于生成快速提问选项等轻量低延迟任务
                  </Text>
                  <View className="gap-2">
                    {CLOUDFLARE_AUX_AI_PRESETS.map((preset) => (
                      <Pressable
                        key={preset.id}
                        onPress={() => setAuxModel(preset.id)}
                        className={cn(
                          'rounded-lg border bg-card p-3',
                          auxModel === preset.id ? 'border-primary' : 'border-border'
                        )}
                      >
                        <Text className="font-medium text-sm text-foreground">{preset.label}</Text>
                        <Text className="text-xs text-muted-foreground mt-0.5">
                          {preset.description}
                        </Text>
                        <Text className="text-[11px] text-muted-foreground mt-1">{preset.id}</Text>
                      </Pressable>
                    ))}
                  </View>
                  <Input value={auxModel} onChangeText={setAuxModel} autoCapitalize="none" />
                </View>
              </View>
            )}

            {mode === 'openai_compatible' && (
              <View className="rounded-xl bg-secondary/45 p-4">
                <OpenAiCompatibleFields
                  baseUrl={baseUrl}
                  onBaseUrlChange={setBaseUrl}
                  apiKey={apiKey}
                  onApiKeyChange={setApiKey}
                  model={model}
                  onModelChange={setModel}
                  auxModel={auxModel}
                  onAuxModelChange={setAuxModel}
                  supportsVision={supportsVision}
                  onSupportsVisionChange={setSupportsVision}
                  onTestConfig={(input) => api.testMyAiConfig(input)}
                />
              </View>
            )}

            {Boolean(error) && <Text className="text-sm text-destructive">{error}</Text>}
            {Boolean(savedMsg) && (
              <View className="flex-row items-center gap-1.5">
                <CheckCircle2 size={16} color="#059669" />
                <Text className="text-sm text-emerald-700 dark:text-emerald-400">{savedMsg}</Text>
              </View>
            )}

            <Button disabled={saving} onPress={() => void handleSave()}>
              {saving ? '保存中...' : '保存个人设置'}
            </Button>
          </CardContent>
        </Card>

        <OtaUpdateSettingsCard />

        <Button
          variant="outline"
          disabled={loggingOut}
          onPress={() => {
            setLoggingOut(true);
            void logout().finally(() => setLoggingOut(false));
          }}
          className="border-red-200 bg-red-50/70 active:bg-red-100/80 dark:border-red-800/60 dark:bg-red-950/40 dark:active:bg-red-950/70"
        >
          <View className="flex-row items-center gap-2">
            <LogOut size={16} color={isDarkColorScheme ? '#f87171' : '#dc2626'} />
            <Text className="text-sm font-medium text-red-600 dark:text-red-400">
              {loggingOut ? '正在退出...' : '退出登录'}
            </Text>
          </View>
        </Button>
      </View>
    </ScrollView>
    </KeyboardAvoidingContainer>
  );
}
