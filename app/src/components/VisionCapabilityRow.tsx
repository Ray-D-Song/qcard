import {
  CF_KNOWN_TEXT_ONLY_MODELS,
  CF_KNOWN_VISION_MODELS,
  detectCloudflareAiVision,
} from '@qcard/shared';
import React, { useEffect, useState } from 'react';
import { View } from 'react-native';
import { Eye } from 'lucide-react-native';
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
        effectiveChecked
          ? 'border-emerald-200 bg-emerald-50/40 dark:border-emerald-800/70 dark:bg-emerald-950/30'
          : 'border-border bg-background'
      )}
    >
      <View className="gap-1 flex-1 min-w-0">
        <View className="flex-row flex-wrap items-center gap-1.5">
          <Eye size={16} color={effectiveChecked ? '#059669' : '#64748b'} />
          <Text className="text-sm font-medium text-foreground">图片识图支持</Text>
          <Badge variant={effectiveChecked ? 'success' : 'outline'}>
            {isCf && cfState.checking ? '识别中...' : effectiveChecked ? '支持图片' : '仅文本'}
          </Badge>
        </View>
        <Text className="text-xs text-muted-foreground leading-relaxed">
          开启后可在答题和追问时上传图片。
        </Text>
      </View>

      {!isCf && (
        <Switch checked={checked} onCheckedChange={(next) => onCheckedChange?.(next)} />
      )}
    </View>
  );
}
