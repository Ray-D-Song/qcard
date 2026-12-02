import {
  CF_KNOWN_TEXT_ONLY_MODELS,
  CF_KNOWN_VISION_MODELS,
  detectCloudflareAiVision,
} from '@qcard/shared';
import React, { useEffect, useState } from 'react';
import { View } from 'react-native';
import { Eye, Sparkles } from 'lucide-react-native';
import { Badge } from '~/components/ui/badge';
import { Switch } from '~/components/ui/switch';
import { Text } from '~/components/ui/text';
import { api } from '~/lib/api';
import { cn } from '~/lib/utils';

export function useCfModelVision(model: string, active: boolean) {
  const normalized = model.trim().toLowerCase();
  const isKnownStatic =
    CF_KNOWN_VISION_MODELS.has(normalized) || CF_KNOWN_TEXT_ONLY_MODELS.has(normalized);

  const [state, setState] = useState<{
    supportsVision: boolean;
    source: 'catalog' | 'heuristic';
    checking: boolean;
  }>(() => ({
    supportsVision: detectCloudflareAiVision(model),
    source: isKnownStatic ? 'catalog' : 'heuristic',
    checking: false,
  }));

  useEffect(() => {
    const instant = detectCloudflareAiVision(model);
    if (!active || !normalized || isKnownStatic) {
      setState({
        supportsVision: instant,
        source: isKnownStatic ? 'catalog' : 'heuristic',
        checking: false,
      });
      return;
    }

    setState({ supportsVision: instant, source: 'heuristic', checking: true });
    const controller = new AbortController();
    const timer = setTimeout(() => {
      api
        .cfModelVision(model.trim(), controller.signal)
        .then((res) => {
          setState({ supportsVision: res.supportsVision, source: res.source, checking: false });
        })
        .catch((err) => {
          if ((err as { name?: string })?.name === 'AbortError') return;
          setState({ supportsVision: instant, source: 'heuristic', checking: false });
        });
    }, 250);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [model, normalized, active, isKnownStatic]);

  return state;
}

interface VisionCapabilityRowProps {
  mode: 'cloudflare_ai' | 'openai_compatible';
  cfModel?: string;
  checked?: boolean;
  onCheckedChange?: (next: boolean) => void;
}

export function VisionCapabilityRow({
  mode,
  cfModel = '',
  checked = false,
  onCheckedChange,
}: VisionCapabilityRowProps) {
  const cfState = useCfModelVision(cfModel, mode === 'cloudflare_ai');
  const isCf = mode === 'cloudflare_ai';
  const effectiveChecked = isCf ? cfState.supportsVision : checked;

  return (
    <View
      className={cn(
        'rounded-xl border p-3.5 flex-row items-center justify-between gap-3',
        effectiveChecked ? 'border-emerald-200 bg-emerald-50/40' : 'border-border bg-background'
      )}
    >
      <View className="gap-1 flex-1 min-w-0">
        <View className="flex-row flex-wrap items-center gap-1.5">
          <Eye size={16} color={effectiveChecked ? '#059669' : '#64748b'} />
          <Text className="text-sm font-medium text-foreground">
            图片多模态支持（手写答题 / 对话传图）
          </Text>
          {isCf && (
            <Badge variant="secondary">
              <View className="flex-row items-center gap-1">
                <Sparkles size={11} color="#0284c7" />
                <Text className="text-[11px] text-secondary-foreground">CF AI 自动识别</Text>
              </View>
            </Badge>
          )}
          <Badge variant={effectiveChecked ? 'success' : 'outline'}>
            {isCf && cfState.checking ? '识别中...' : effectiveChecked ? '支持图片输入' : '仅文本'}
          </Badge>
        </View>
        <Text className="text-xs text-muted-foreground leading-relaxed">
          {isCf
            ? `已根据 Cloudflare Workers AI 模型规格自动识别（${cfState.source === 'catalog' ? '目录能力匹配' : '模型名智能推断'}）。支持图片时，答题与追问对话将开放图片上传。`
            : '开启后，做题作答、Anki 评估与追问对话将开放拍照、相册选图与剪贴板图片上传。'}
        </Text>
      </View>

      {!isCf && (
        <Switch checked={checked} onCheckedChange={(next) => onCheckedChange?.(next)} />
      )}
    </View>
  );
}
