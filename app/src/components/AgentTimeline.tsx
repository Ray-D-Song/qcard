import type { AgentStepLog } from '@qcard/shared';
import React from 'react';
import { ActivityIndicator, View } from 'react-native';
import { CheckCircle2, Circle, XCircle } from 'lucide-react-native';
import { Badge } from '~/components/ui/badge';
import { Text } from '~/components/ui/text';
import { cn } from '~/lib/utils';

export function AgentTimeline({ logs }: { logs: AgentStepLog[] }) {
  return (
    <View className="gap-3">
      {logs.map((step) => (
        <View
          key={step.step}
          className={cn(
            'rounded-xl border p-3.5 bg-card',
            step.status === 'running' && 'border-primary/60',
            step.status === 'error' && 'border-red-300 bg-red-50/50 dark:border-red-800/70 dark:bg-red-950/30',
            step.status !== 'running' && step.status !== 'error' && 'border-border'
          )}
        >
          <View className="flex-row items-start gap-2.5">
            <View className="mt-0.5 shrink-0">
              {step.status === 'done' ? (
                <CheckCircle2 size={16} color="#059669" />
              ) : step.status === 'running' ? (
                <ActivityIndicator size="small" color="#0284c7" />
              ) : step.status === 'error' ? (
                <XCircle size={16} color="#dc2626" />
              ) : (
                <Circle size={16} color="#cbd5e1" />
              )}
            </View>
            <View className="min-w-0 flex-1 gap-1.5">
              <View className="flex-row items-center justify-between gap-2">
                <Text className="font-medium text-sm text-foreground flex-1">{step.title}</Text>
                <Text className="text-[11px] text-muted-foreground shrink-0">
                  {step.status === 'done'
                    ? '完成'
                    : step.status === 'running'
                      ? '执行中'
                      : step.status === 'error'
                        ? '失败'
                        : '等待中'}
                </Text>
              </View>
              <Text className="text-xs text-muted-foreground leading-relaxed">{step.detail}</Text>
              {step.items && step.items.length > 0 && (
                <View className="flex-row flex-wrap gap-1.5 pt-1">
                  {step.items.map((item, idx) => (
                    <Badge key={idx} variant="secondary" className="rounded-lg py-1">
                      {item}
                    </Badge>
                  ))}
                </View>
              )}
            </View>
          </View>
        </View>
      ))}
    </View>
  );
}
