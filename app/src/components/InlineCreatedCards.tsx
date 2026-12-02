import type { ChatCreatedCardSummary } from '@qcard/shared';
import React, { useState } from 'react';
import { ActivityIndicator, Pressable, View } from 'react-native';
import { Check, ChevronRight, Layers, Play, Plus } from 'lucide-react-native';
import { RichContent } from '~/components/RichContent';
import { Badge } from '~/components/ui/badge';
import { Text } from '~/components/ui/text';

export function InlineCreatedCards({
  cards,
  defaultRevealed = false,
  hideProjectLink = false,
  onOpenProjectCards,
  onStartReview,
  onConfirmCard,
}: {
  cards: ChatCreatedCardSummary[];
  defaultRevealed?: boolean;
  hideProjectLink?: boolean;
  onOpenProjectCards?: (projectId: string) => void;
  onStartReview?: (projectId: string) => void;
  onConfirmCard?: (card: ChatCreatedCardSummary) => Promise<void> | void;
}) {
  const [revealedOverrides, setRevealedOverrides] = useState<Record<string, boolean>>({});
  const [confirmingIds, setConfirmingIds] = useState<Record<string, boolean>>({});
  if (cards.length === 0) return null;

  const pendingCount = cards.filter((c) => c.status === 'pending').length;
  const addedCards = cards.filter((c) => c.status !== 'pending');
  const updatedCount = addedCards.filter((c) => c.action === 'updated').length;
  const addedCount = addedCards.length - updatedCount;
  const summaryLabel =
    pendingCount === cards.length
      ? `已制作 ${pendingCount} 张待确认卡片`
      : pendingCount > 0
        ? `${pendingCount} 张待确认 · ${addedCards.length} 张已加入卡片库`
        : addedCount > 0 && updatedCount > 0
          ? `已添加 ${addedCount} 张 · 更新 ${updatedCount} 张 Anki 记忆卡`
          : updatedCount > 0
            ? `已更新 ${updatedCount} 张 Anki 记忆卡`
            : `已添加 ${addedCount} 张 Anki 记忆卡`;

  const handleConfirm = async (card: ChatCreatedCardSummary) => {
    if (!onConfirmCard || confirmingIds[card.id]) return;
    setConfirmingIds((prev) => ({ ...prev, [card.id]: true }));
    try {
      await onConfirmCard(card);
    } finally {
      setConfirmingIds((prev) => ({ ...prev, [card.id]: false }));
    }
  };

  return (
    <View className="mt-1 rounded-xl border border-emerald-200 bg-emerald-50/50 dark:border-emerald-800/70 dark:bg-emerald-950/30 p-3 gap-2.5">
      <View className="flex-row items-center justify-between gap-2">
        <View className="flex-row items-center gap-1.5">
          <Layers size={14} color="#059669" />
          <Text className="text-xs font-semibold text-emerald-700 dark:text-emerald-300">
            {summaryLabel}
          </Text>
        </View>
      </View>

      <View className="gap-2">
        {cards.map((card) => {
          const revealed = revealedOverrides[card.id] ?? defaultRevealed;
          const isPending = card.status === 'pending';
          const isConfirming = Boolean(confirmingIds[card.id]);
          return (
            <View
              key={card.id}
              className="rounded-lg border border-border bg-card p-2.5 gap-2"
            >
              <View className="flex-row flex-wrap items-center justify-between gap-1.5">
                <View className="flex-row flex-wrap items-center gap-1.5 flex-1 min-w-0">
                  <Badge variant="secondary">
                    {card.cardType === 'cloze' ? 'Cloze 填空' : '问答卡'}
                  </Badge>
                  {card.action === 'updated' && (
                    <Badge variant="outline">已修改</Badge>
                  )}
                  <Text className="text-xs font-semibold text-foreground" numberOfLines={1}>
                    {card.conceptName}
                  </Text>
                </View>
                {!hideProjectLink && onOpenProjectCards && (
                  <Pressable
                    onPress={() => onOpenProjectCards(card.projectId)}
                    className="flex-row items-center gap-0.5 rounded-md bg-secondary/70 px-2 py-0.5 active:opacity-80"
                  >
                    <Text className="text-[11px] text-primary font-medium">{card.projectTitle}</Text>
                    <ChevronRight size={11} color="#0284c7" />
                  </Pressable>
                )}
              </View>

              <View className="gap-0.5">
                {defaultRevealed && (
                  <Text className="text-[11px] font-medium text-muted-foreground">正面</Text>
                )}
                <RichContent
                  text={card.front}
                  clozeMode={card.cardType === 'cloze' ? (revealed ? 'revealed' : 'hidden') : 'none'}
                />
              </View>

              {revealed && card.back ? (
                <View className="rounded-md bg-secondary/45 px-2.5 py-2 gap-0.5">
                  <Text className="text-[11px] font-medium text-muted-foreground">参考答案 / 背面</Text>
                  <RichContent text={card.back} />
                </View>
              ) : null}

              <View className="flex-row items-center justify-between gap-2 pt-1.5 border-t border-border/60">
                <Pressable
                  onPress={() =>
                    setRevealedOverrides((prev) => ({
                      ...prev,
                      [card.id]: !(prev[card.id] ?? defaultRevealed),
                    }))
                  }
                  className="py-0.5"
                >
                  <Text className="text-[11px] font-medium text-primary">
                    {revealed ? '收起背面' : '查看背面答案'}
                  </Text>
                </Pressable>
                <View className="flex-row items-center gap-1.5">
                  {isPending ? (
                    onConfirmCard && (
                      <Pressable
                        disabled={isConfirming}
                        onPress={() => void handleConfirm(card)}
                        className="flex-row items-center gap-1 rounded-md bg-primary px-2.5 py-1 active:opacity-85"
                      >
                        {isConfirming ? (
                          <ActivityIndicator size="small" color="#ffffff" />
                        ) : (
                          <Plus size={12} color="#ffffff" />
                        )}
                        <Text className="text-[11px] font-semibold text-primary-foreground">
                          {isConfirming ? '添加中...' : '确认添加'}
                        </Text>
                      </Pressable>
                    )
                  ) : (
                    <>
                      <View className="flex-row items-center gap-1 rounded-md bg-emerald-500/10 px-2 py-1">
                        <Check size={11} color="#059669" />
                        <Text className="text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                          已添加
                        </Text>
                      </View>
                      {hideProjectLink && onOpenProjectCards && (
                        <Pressable
                          onPress={() => onOpenProjectCards(card.projectId)}
                          className="rounded-md border border-border px-2 py-1 active:bg-accent"
                        >
                          <Text className="text-[11px] font-medium text-foreground">查看卡组</Text>
                        </Pressable>
                      )}
                      {onStartReview && (
                        <Pressable
                          onPress={() => onStartReview(card.projectId)}
                          className="flex-row items-center gap-1 rounded-md bg-primary/10 px-2 py-1 active:opacity-80"
                        >
                          <Play size={11} color="#0284c7" />
                          <Text className="text-[11px] font-medium text-primary">去复习</Text>
                        </Pressable>
                      )}
                    </>
                  )}
                </View>
              </View>
            </View>
          );
        })}
      </View>
    </View>
  );
}
