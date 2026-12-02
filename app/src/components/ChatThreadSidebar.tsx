import React from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { HelpCircle, MessageSquare, MessageSquarePlus, Trash2 } from 'lucide-react-native';
import { Badge } from '~/components/ui/badge';
import { Button } from '~/components/ui/button';
import { Text } from '~/components/ui/text';
import type { ChatThreadItem, ProjectChatHistoryItem } from '~/lib/api';
import { cn } from '~/lib/utils';

export function ChatThreadSidebar({
  threads,
  activeThreadId,
  questionHistories,
  activeQuestionId,
  onSelectThread,
  onSelectQuestionHistory,
  onCreateNew,
  onDeleteThread,
}: {
  threads: ChatThreadItem[];
  activeThreadId: string | null;
  questionHistories: ProjectChatHistoryItem[];
  activeQuestionId: string | null;
  onSelectThread: (thread: ChatThreadItem) => void;
  onSelectQuestionHistory: (item: ProjectChatHistoryItem) => void;
  onCreateNew: () => void;
  onDeleteThread: (threadId: string) => void;
}) {
  return (
    <View className="flex-1 flex-col">
      <View className="h-16 px-4 border-b border-border flex-row items-center justify-between gap-2">
        <Text className="text-sm font-semibold text-foreground">对话记录</Text>
        <Button size="sm" onPress={onCreateNew}>
          <View className="flex-row items-center gap-1">
            <MessageSquarePlus size={14} color="#ffffff" />
            <Text className="text-xs font-semibold text-primary-foreground">新对话</Text>
          </View>
        </Button>
      </View>

      <ScrollView className="flex-1" contentContainerStyle={{ padding: 10, gap: 14 }}>
        {/* Section 1: 聊天内容 */}
        <View className="gap-2">
          <View className="px-1 flex-row items-center justify-between">
            <View className="flex-row items-center gap-1.5">
              <MessageSquare size={12} color="#0284c7" />
              <Text className="text-[11px] font-semibold text-muted-foreground">聊天内容</Text>
            </View>
            <Text className="text-[11px] text-muted-foreground">{threads.length}</Text>
          </View>

          {threads.length === 0 ? (
            <View className="rounded-xl border border-dashed border-border py-5 items-center">
              <Text className="text-xs text-muted-foreground">暂无聊天对话</Text>
            </View>
          ) : (
            <View className="gap-1.5">
              {threads.map((item) => {
                const active = !activeQuestionId && item.id === activeThreadId;
                return (
                  <View
                    key={item.id}
                    className={cn(
                      'rounded-xl border px-3 py-2.5 flex-row items-center justify-between gap-2',
                      active
                        ? 'border-primary/40 bg-primary/10'
                        : 'border-border bg-card'
                    )}
                  >
                    <Pressable
                      onPress={() => onSelectThread(item)}
                      className="flex-1 min-w-0 gap-1"
                    >
                      <Text
                        className={cn(
                          'text-xs font-semibold',
                          active ? 'text-primary' : 'text-foreground'
                        )}
                        numberOfLines={1}
                      >
                        {item.title}
                      </Text>
                      <View className="flex-row items-center gap-1.5">
                        <Badge variant="outline" className="px-1.5 py-0">
                          <Text className="text-[10px] text-muted-foreground">
                            {item.projectTitle || '全局知识库'}
                          </Text>
                        </Badge>
                        {Boolean(item.lastMessagePreview) && (
                          <Text className="text-[11px] text-muted-foreground flex-1" numberOfLines={1}>
                            {item.lastMessagePreview}
                          </Text>
                        )}
                      </View>
                    </Pressable>

                    <Pressable
                      onPress={() => onDeleteThread(item.id)}
                      accessibilityLabel="删除对话"
                      className="p-1.5 rounded-lg active:bg-red-50 dark:active:bg-red-950/40 shrink-0"
                    >
                      <Trash2 size={14} color="#94a3b8" />
                    </Pressable>
                  </View>
                );
              })}
            </View>
          )}
        </View>

        {/* Section 2: 做题追问 */}
        <View className="gap-2 pt-2 border-t border-border/70">
          <View className="px-1 flex-row items-center justify-between">
            <View className="flex-row items-center gap-1.5">
              <HelpCircle size={12} color="#059669" />
              <Text className="text-[11px] font-semibold text-muted-foreground">做题追问</Text>
            </View>
            <Text className="text-[11px] text-muted-foreground">{questionHistories.length}</Text>
          </View>

          {questionHistories.length === 0 ? (
            <View className="rounded-xl border border-dashed border-border py-5 px-3 items-center">
              <Text className="text-xs text-muted-foreground text-center">暂无做题追问记录</Text>
            </View>
          ) : (
            <View className="gap-1.5">
              {questionHistories.map((item) => {
                const active = item.questionId === activeQuestionId;
                const preview =
                  item.lastAssistantPreview ||
                  item.lastUserPreview ||
                  item.question.prompt.replace(/\s+/g, ' ');
                return (
                  <Pressable
                    key={item.questionId}
                    onPress={() => onSelectQuestionHistory(item)}
                    className={cn(
                      'rounded-xl border px-3 py-2.5 gap-1.5 active:opacity-85',
                      active
                        ? 'border-emerald-500/50 bg-emerald-500/10'
                        : 'border-border bg-card'
                    )}
                  >
                    <View className="flex-row items-center justify-between gap-1.5">
                      <View className="flex-row items-center gap-1 flex-1 min-w-0">
                        <Badge variant="outline" className="px-1.5 py-0">
                          <Text className="text-[10px] text-muted-foreground" numberOfLines={1}>
                            {item.projectTitle}
                          </Text>
                        </Badge>
                        <Text
                          className={cn(
                            'text-xs font-semibold flex-1',
                            active ? 'text-emerald-700 dark:text-emerald-300' : 'text-foreground'
                          )}
                          numberOfLines={1}
                        >
                          {item.question.conceptName}
                        </Text>
                      </View>
                      <Text className="text-[10px] text-muted-foreground shrink-0">
                        {item.messageCount} 条
                      </Text>
                    </View>
                    <Text className="text-[11px] text-foreground/85" numberOfLines={1}>
                      {item.question.prompt.replace(/\s+/g, ' ')}
                    </Text>
                    {Boolean(preview) && (
                      <Text className="text-[11px] text-muted-foreground" numberOfLines={1}>
                        {preview}
                      </Text>
                    )}
                  </Pressable>
                );
              })}
            </View>
          )}
        </View>
      </ScrollView>
    </View>
  );
}
