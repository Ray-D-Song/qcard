import type { OpenAiConfigTestResult, OpenAiTestInput, OpenAiTestProbeResult } from '@qcard/shared';
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { CheckCircle2, Eye, KeyRound, PlugZap, XCircle } from 'lucide-react-native';
import { VisionCapabilityRow } from '~/components/VisionCapabilityRow';
import { Badge } from '~/components/ui/badge';
import { Button } from '~/components/ui/button';
import { Input } from '~/components/ui/input';
import { Text } from '~/components/ui/text';
import { useColorScheme } from '~/hooks/useColorScheme';
import { cn } from '~/lib/utils';

interface OpenAiCompatibleFieldsProps {
  baseUrl: string;
  onBaseUrlChange: (value: string) => void;
  apiKey: string;
  onApiKeyChange: (value: string) => void;
  model: string;
  onModelChange: (value: string) => void;
  auxModel: string;
  onAuxModelChange: (value: string) => void;
  supportsVision: boolean;
  onSupportsVisionChange: (next: boolean) => void;
  onTestConfig: (input: OpenAiTestInput) => Promise<OpenAiConfigTestResult>;
  modelPlaceholder?: string;
  auxModelPlaceholder?: string;
}

function ProbeResultRow({
  label,
  probe,
  extraBadge,
}: {
  label: string;
  probe: OpenAiTestProbeResult;
  extraBadge?: string;
}) {
  return (
    <View
      className={cn(
        'rounded-lg border px-3 py-2 gap-1',
        probe.ok
          ? 'border-emerald-200 bg-emerald-50/70 dark:border-emerald-800/70 dark:bg-emerald-950/30'
          : 'border-red-200 bg-red-50/70 dark:border-red-800/70 dark:bg-red-950/30'
      )}
    >
      <View className="flex-row flex-wrap items-center justify-between gap-2">
        <View className="flex-row items-center gap-1.5 flex-1 min-w-0">
          {probe.ok ? (
            <CheckCircle2 size={14} color="#059669" />
          ) : (
            <XCircle size={14} color="#dc2626" />
          )}
          <Text className="text-xs font-medium text-foreground">{label}</Text>
          <Text className="text-[11px] text-muted-foreground" numberOfLines={1}>
            ({probe.model})
          </Text>
        </View>
        <View className="flex-row items-center gap-1.5">
          {Boolean(extraBadge) && (
            <Badge variant={probe.ok ? 'success' : 'outline'}>
              {extraBadge}
            </Badge>
          )}
          <Text className="text-[11px] text-muted-foreground">{probe.latencyMs} ms</Text>
        </View>
      </View>
      {Boolean(probe.replyPreview) && (
        <Text className="text-[11px] text-muted-foreground" numberOfLines={1}>
          模型回复：{probe.replyPreview}
        </Text>
      )}
      {Boolean(probe.error) && (
        <Text className="text-[11px] text-red-700 dark:text-red-300">{probe.error}</Text>
      )}
    </View>
  );
}

export function OpenAiCompatibleFields({
  baseUrl,
  onBaseUrlChange,
  apiKey,
  onApiKeyChange,
  model,
  onModelChange,
  auxModel,
  onAuxModelChange,
  supportsVision,
  onSupportsVisionChange,
  onTestConfig,
  modelPlaceholder = 'gpt-4o / deepseek-chat / gemini-2.5-flash',
  auxModelPlaceholder = 'gpt-4o-mini / qwen-turbo（留空则回退主模型）',
}: OpenAiCompatibleFieldsProps) {
  const { isDarkColorScheme } = useColorScheme();
  const iconFg = isDarkColorScheme ? '#f8fafc' : '#0f172a';
  const [testingMode, setTestingMode] = useState<'connection' | 'vision' | null>(null);
  const [testResult, setTestResult] = useState<OpenAiConfigTestResult | null>(null);
  const [testError, setTestError] = useState('');

  useEffect(() => {
    setTestResult(null);
    setTestError('');
  }, [baseUrl, apiKey, model, auxModel]);

  const handleTest = async (testVision: boolean) => {
    const trimmedUrl = baseUrl.trim();
    const trimmedModel = model.trim();
    if (!trimmedUrl) {
      setTestError('请先填写 API Base URL');
      setTestResult(null);
      return;
    }
    if (!trimmedModel) {
      setTestError('请先填写主模型名称');
      setTestResult(null);
      return;
    }
    if (!apiKey.trim()) {
      setTestError('请先填写 API Key');
      setTestResult(null);
      return;
    }

    setTestingMode(testVision ? 'vision' : 'connection');
    setTestError('');
    setTestResult(null);

    try {
      const res = await onTestConfig({
        baseUrl: trimmedUrl,
        apiKey,
        model: trimmedModel,
        auxModel: auxModel.trim(),
        testVision,
      });
      setTestResult(res);
      if (res.vision) {
        onSupportsVisionChange(res.vision.ok);
      }
    } catch (err) {
      setTestError(err instanceof Error ? err.message : '测试请求失败');
    } finally {
      setTestingMode(null);
    }
  };

  return (
    <View className="gap-3">
      <View className="gap-1.5">
        <Text className="text-sm font-medium text-foreground">API Base URL</Text>
        <Input
          placeholder="https://api.openai.com/v1"
          autoCapitalize="none"
          autoCorrect={false}
          value={baseUrl}
          onChangeText={onBaseUrlChange}
        />
      </View>

      <View className="gap-1.5">
        <View className="flex-row items-center gap-1.5">
          <KeyRound size={14} color="#64748b" />
          <Text className="text-sm font-medium text-foreground">API Key</Text>
        </View>
        <Input
          secureTextEntry
          placeholder="sk-..."
          autoCapitalize="none"
          autoCorrect={false}
          value={apiKey}
          onChangeText={onApiKeyChange}
        />
      </View>

      <View className="gap-1.5">
        <Text className="text-sm font-medium text-foreground">主模型名称（出题 / 批改 / 追问）</Text>
        <Input
          placeholder={modelPlaceholder}
          autoCapitalize="none"
          autoCorrect={false}
          value={model}
          onChangeText={onModelChange}
        />
      </View>

      <View className="gap-1.5">
        <Text className="text-sm font-medium text-foreground">辅助模型名称（快速提问选项等，选填）</Text>
        <Input
          placeholder={auxModelPlaceholder}
          autoCapitalize="none"
          autoCorrect={false}
          value={auxModel}
          onChangeText={onAuxModelChange}
        />
      </View>

      <VisionCapabilityRow
        mode="openai_compatible"
        checked={supportsVision}
        onCheckedChange={onSupportsVisionChange}
      />

      <View className="rounded-xl border border-border bg-card p-3 gap-2.5">
        <View className="flex-row flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={testingMode !== null}
            onPress={() => void handleTest(false)}
          >
            <View className="flex-row items-center gap-1.5">
              {testingMode === 'connection' ? (
                <ActivityIndicator size="small" color="#0284c7" />
              ) : (
                <PlugZap size={14} color={iconFg} />
              )}
              <Text className="text-xs font-medium text-foreground">
                {testingMode === 'connection' ? '测试中...' : '测试连接'}
              </Text>
            </View>
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={testingMode !== null}
            onPress={() => void handleTest(true)}
          >
            <View className="flex-row items-center gap-1.5">
              {testingMode === 'vision' ? (
                <ActivityIndicator size="small" color="#0284c7" />
              ) : (
                <Eye size={14} color={iconFg} />
              )}
              <Text className="text-xs font-medium text-secondary-foreground">
                {testingMode === 'vision' ? '测试中...' : '测试连接与识图'}
              </Text>
            </View>
          </Button>
        </View>

        {Boolean(testError) && (
          <View className="rounded-lg border border-red-200 bg-red-50 dark:border-red-800/70 dark:bg-red-950/40 px-3 py-2 flex-row items-center gap-1.5">
            <XCircle size={14} color="#dc2626" />
            <Text className="text-xs text-red-700 dark:text-red-300 flex-1">{testError}</Text>
          </View>
        )}

        {testResult && (
          <View className="gap-1.5">
            <ProbeResultRow label="主模型连接" probe={testResult.connection} />
            {testResult.auxConnection && (
              <ProbeResultRow label="辅助模型连接" probe={testResult.auxConnection} />
            )}
            {testResult.vision && (
              <ProbeResultRow
                label="图片多模态识图"
                probe={testResult.vision}
                extraBadge={testResult.vision.ok ? '已自动开启识图开关' : '已自动关闭识图开关'}
              />
            )}
          </View>
        )}
      </View>
    </View>
  );
}
