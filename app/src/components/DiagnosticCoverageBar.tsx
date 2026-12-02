import React from 'react';
import { ActivityIndicator, Pressable, View } from 'react-native';
import { Compass, RefreshCw, Sparkles } from 'lucide-react-native';
import { Badge } from '~/components/ui/badge';
import { Progress } from '~/components/ui/progress';
import { Text } from '~/components/ui/text';
import { cn } from '~/lib/utils';

interface DiagnosticCoverageBarProps {
  coverage: number;
  note?: string;
  evaluating?: boolean;
  onReevaluate?: () => void;
  compact?: boolean;
  className?: string;
}

export function DiagnosticCoverageBar({
  coverage,
  note,
  evaluating = false,
  onReevaluate,
  compact = false,
  className,
}: DiagnosticCoverageBarProps) {
  const clamped = Math.max(0, Math.min(100, Math.round(coverage || 0)));

  return (
    <View
      className={cn(
        'rounded-xl border border-indigo-200/80 bg-indigo-50/60 p-3 gap-2',
        compact && 'p-2.5 gap-1.5',
        className
      )}
    >
      <View className="flex-row items-center justify-between gap-2">
        <View className="flex-row items-center gap-1.5 min-w-0 flex-1">
          <Compass size={14} color="#4f46e5" />
          <Text className="text-xs font-medium text-foreground">摸底进度</Text>
          <Badge variant="secondary" className="bg-white/80">
            <View className="flex-row items-center gap-1">
              <Sparkles size={10} color="#4f46e5" />
              <Text className="text-[10px] text-secondary-foreground">Agent 评估</Text>
            </View>
          </Badge>
        </View>

        <View className="flex-row items-center gap-2 shrink-0">
          <Text className="text-xs font-semibold text-indigo-700">{clamped}%</Text>
          {onReevaluate && (
            <Pressable
              disabled={evaluating}
              onPress={onReevaluate}
              className="flex-row items-center gap-1 px-2 py-1 rounded-md active:bg-indigo-100"
            >
              {evaluating ? (
                <ActivityIndicator size="small" color="#4338ca" />
              ) : (
                <RefreshCw size={12} color="#4338ca" />
              )}
              <Text className="text-[11px] font-medium text-indigo-700">
                {evaluating ? '评估中...' : '重新评估'}
              </Text>
            </Pressable>
          )}
        </View>
      </View>

      <Progress value={clamped} className="bg-indigo-100" indicatorClassName="bg-indigo-600" />

      {Boolean(note) && (
        <Text className="text-[11px] text-muted-foreground leading-relaxed">{note}</Text>
      )}
    </View>
  );
}
