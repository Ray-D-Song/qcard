import React from 'react';
import { ActivityIndicator, Pressable, View } from 'react-native';
import { RefreshCw } from 'lucide-react-native';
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
  className,
}: DiagnosticCoverageBarProps) {
  const clamped = Math.max(0, Math.min(100, Math.round(coverage || 0)));

  return (
    <View className={cn('gap-1', className)}>
      <View className="flex-row items-center justify-between gap-2">
        <Text className="text-xs text-muted-foreground">摸底进度</Text>

        <View className="flex-row items-center gap-2 shrink-0">
          {onReevaluate && (
            <Pressable
              disabled={evaluating}
              onPress={onReevaluate}
              className="flex-row items-center gap-1 px-1.5 py-0.5 rounded-md active:bg-primary/10"
            >
              {evaluating ? (
                <ActivityIndicator size="small" color="#0284c7" />
              ) : (
                <RefreshCw size={11} color="#0284c7" />
              )}
              <Text className="text-[11px] font-medium text-primary">
                {evaluating ? '评估中...' : '重新评估'}
              </Text>
            </Pressable>
          )}
          <Text className="text-xs font-semibold text-primary">{clamped}%</Text>
        </View>
      </View>

      <Progress value={clamped} />

      {Boolean(note) && (
        <Text className="text-[11px] text-muted-foreground leading-relaxed">{note}</Text>
      )}
    </View>
  );
}
