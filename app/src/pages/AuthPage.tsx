import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChevronDown, ChevronUp, Globe, Lock, UserPlus } from 'lucide-react-native';
import { BrandLogoMark } from '~/components/BrandLogo';
import { Badge } from '~/components/ui/badge';
import { Button } from '~/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '~/components/ui/card';
import { Input } from '~/components/ui/input';
import { Text } from '~/components/ui/text';
import { useAuth } from '~/hooks/useAuth';
import { api } from '~/lib/api';
import { DEFAULT_NATIVE_SERVER_URL } from '~/lib/server-config';

export function AuthPage() {
  const { completeAuth, serverUrl, updateServerUrl } = useAuth();
  const insets = useSafeAreaInsets();

  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [status, setStatus] = useState<{
    hasUsers: boolean;
    registrationEnabled: boolean;
    supportsCloudflareAi: boolean;
  } | null>(null);
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [showServerPanel, setShowServerPanel] = useState(Platform.OS !== 'web');
  const [serverDraft, setServerDraft] = useState(serverUrl || DEFAULT_NATIVE_SERVER_URL);
  const [serverSavedMsg, setServerSavedMsg] = useState('');

  useEffect(() => {
    setServerDraft(
      serverUrl || (Platform.OS === 'web' ? '' : DEFAULT_NATIVE_SERVER_URL)
    );
  }, [serverUrl]);

  const checkServerStatus = useCallback(async () => {
    try {
      const res = await api.authStatus();
      setStatus(res);
      if (!res.hasUsers) {
        setMode('register');
      }
      setError('');
    } catch {
      // Allow manual retry or URL change
    }
  }, []);

  useEffect(() => {
    void checkServerStatus();
  }, [checkServerStatus]);

  const handleSaveServerUrl = async () => {
    setServerSavedMsg('');
    setError('');
    const saved = await updateServerUrl(serverDraft);
    setServerDraft(saved);
    setServerSavedMsg(saved ? `已切换服务端：${saved}` : '已恢复使用同源服务 (/api)');
    await checkServerStatus();
  };

  const handleResetServerUrl = async () => {
    const target = Platform.OS === 'web' ? '' : DEFAULT_NATIVE_SERVER_URL;
    const saved = await updateServerUrl(target);
    setServerDraft(saved);
    setServerSavedMsg(
      saved ? `已恢复默认地址：${saved}` : '已恢复同源服务 (/api)'
    );
    await checkServerStatus();
  };

  const handleSubmit = async () => {
    if (!email.trim() || !password) {
      setError('请填写邮箱和密码');
      return;
    }
    if (mode === 'register' && !name.trim()) {
      setError('请填写昵称');
      return;
    }
    setError('');
    setSubmitting(true);
    try {
      const res =
        mode === 'register'
          ? await api.register({ email: email.trim(), name: name.trim(), password })
          : await api.login({ email: email.trim(), password });
      await completeAuth(res.user, res.token);
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败');
    } finally {
      setSubmitting(false);
    }
  };

  const registrationClosed = Boolean(status && status.hasUsers && !status.registrationEnabled);

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'web' ? undefined : 'padding'}
      className="flex-1 bg-background"
    >
      <ScrollView
        contentContainerStyle={{
          flexGrow: 1,
          justifyContent: 'center',
          paddingHorizontal: 16,
          paddingTop: Math.max(insets.top + 16, 24),
          paddingBottom: Math.max(insets.bottom + 24, 32),
        }}
        keyboardShouldPersistTaps="handled"
      >
        <View className="w-full max-w-md self-center gap-6">
          <View className="items-center gap-2.5">
            <BrandLogoMark size="lg" />
            <Text className="text-2xl font-bold text-foreground tracking-tight">QCard</Text>
            <Text className="text-sm text-muted-foreground text-center">
              智能学习与记忆卡片
            </Text>
          </View>

          <Card>
            <CardHeader>
              <View className="flex-row items-center justify-between gap-2">
                <CardTitle>{mode === 'login' ? '登录账号' : '注册账号'}</CardTitle>
                {status && !status.hasUsers && (
                  <Badge variant="success">
                    <View className="flex-row items-center gap-1">
                      <UserPlus size={12} color="#047857" />
                      <Text className="text-xs font-medium text-emerald-700 dark:text-emerald-300">管理员初始化</Text>
                    </View>
                  </Badge>
                )}
              </View>
              {mode === 'register' && !status?.hasUsers && (
                <CardDescription>首次创建的账号将自动设为管理员。</CardDescription>
              )}
            </CardHeader>

            <CardContent className="gap-4">
              {registrationClosed && mode === 'register' ? (
                <View className="rounded-xl bg-amber-50 border border-amber-200 dark:bg-amber-950/40 dark:border-amber-800/70 p-4 gap-2.5">
                  <View className="flex-row items-center gap-1.5">
                    <Lock size={15} color="#d97706" />
                    <Text className="text-sm font-semibold text-amber-900 dark:text-amber-200">当前已关闭新用户注册</Text>
                  </View>
                  <Text className="text-sm text-amber-900 dark:text-amber-200">
                    管理员已关闭公开注册功能，请使用已有账号登录。
                  </Text>
                  <Button variant="outline" size="sm" onPress={() => setMode('login')}>
                    返回登录
                  </Button>
                </View>
              ) : (
                <View className="gap-3.5">
                  {mode === 'register' && (
                    <View className="gap-1.5">
                      <Text className="text-sm font-medium text-foreground">昵称</Text>
                      <Input
                        placeholder="你的名字"
                        value={name}
                        onChangeText={setName}
                        autoCapitalize="words"
                      />
                    </View>
                  )}

                  <View className="gap-1.5">
                    <Text className="text-sm font-medium text-foreground">邮箱</Text>
                    <Input
                      keyboardType="email-address"
                      autoCapitalize="none"
                      autoCorrect={false}
                      placeholder="name@example.com"
                      value={email}
                      onChangeText={setEmail}
                    />
                  </View>

                  <View className="gap-1.5">
                    <Text className="text-sm font-medium text-foreground">密码</Text>
                    <Input
                      secureTextEntry
                      placeholder="至少 6 位"
                      value={password}
                      onChangeText={setPassword}
                      onSubmitEditing={() => void handleSubmit()}
                    />
                  </View>

                  {Boolean(error) && (
                    <View className="rounded-lg bg-red-50 border border-red-200 dark:bg-red-950/40 dark:border-red-800/70 px-3 py-2">
                      <Text className="text-xs text-red-700 dark:text-red-300">{error}</Text>
                    </View>
                  )}

                  <Button disabled={submitting} onPress={() => void handleSubmit()}>
                    <View className="flex-row items-center gap-2">
                      {submitting && <ActivityIndicator size="small" color="#ffffff" />}
                      <Text className="text-sm font-semibold text-primary-foreground">
                        {submitting
                          ? '提交中...'
                          : mode === 'login'
                            ? '立即登录'
                            : '创建账号'}
                      </Text>
                    </View>
                  </Button>
                </View>
              )}

              <View className="items-center pt-1">
                {mode === 'login' ? (
                  !registrationClosed && (
                    <Pressable
                      onPress={() => {
                        setError('');
                        setMode('register');
                      }}
                    >
                      <Text className="text-sm text-primary">还没有账号？注册新用户</Text>
                    </Pressable>
                  )
                ) : (
                  <Pressable
                    onPress={() => {
                      setError('');
                      setMode('login');
                    }}
                  >
                    <Text className="text-sm text-primary">已有账号？返回登录</Text>
                  </Pressable>
                )}
              </View>

              {/* Server URL section */}
              <View className="border-t border-border pt-3 gap-2">
                <Pressable
                  onPress={() => setShowServerPanel((v) => !v)}
                  className="flex-row items-center justify-between"
                >
                  <View className="flex-row items-center gap-1.5 flex-1 min-w-0">
                    <Globe size={14} color="#64748b" />
                    <Text className="text-xs text-muted-foreground" numberOfLines={1}>
                      服务器地址：{serverUrl || '同源站点 (/api)'}
                    </Text>
                  </View>
                  {showServerPanel ? (
                    <ChevronUp size={15} color="#64748b" />
                  ) : (
                    <ChevronDown size={15} color="#64748b" />
                  )}
                </Pressable>

                {showServerPanel && (
                  <View className="rounded-xl bg-secondary/50 p-3 gap-2.5">
                    <Text className="text-xs text-muted-foreground">
                      自定义 QCard 后端地址（原生客户端默认 {DEFAULT_NATIVE_SERVER_URL}）
                    </Text>
                    <Input
                      autoCapitalize="none"
                      autoCorrect={false}
                      placeholder={DEFAULT_NATIVE_SERVER_URL}
                      value={serverDraft}
                      onChangeText={setServerDraft}
                    />
                    <View className="flex-row gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        className="flex-1"
                        onPress={() => void handleResetServerUrl()}
                      >
                        恢复默认
                      </Button>
                      <Button
                        size="sm"
                        className="flex-1"
                        onPress={() => void handleSaveServerUrl()}
                      >
                        保存地址
                      </Button>
                    </View>
                    {Boolean(serverSavedMsg) && (
                      <Text className="text-xs text-emerald-700 dark:text-emerald-400">{serverSavedMsg}</Text>
                    )}
                  </View>
                )}
              </View>
            </CardContent>
          </Card>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
