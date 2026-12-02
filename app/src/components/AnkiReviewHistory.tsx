import type { ReviewHistoryLogItem, ReviewHistorySummary, ReviewRating } from '@qcard/shared';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, View } from 'react-native';
import { ChevronDown, ChevronUp, Clock, Eye, History, RotateCcw, Search, Sparkles } from 'lucide-react-native';
import { RichContent } from '~/components/RichContent';
import { Badge, type BadgeVariant } from '~/components/ui/badge';
import { Button } from '~/components/ui/button';
import { Card, CardContent } from '~/components/ui/card';
import { Input } from '~/components/ui/input';
import { Skeleton } from '~/components/ui/skeleton';
import { Text } from '~/components/ui/text';
import { useColorScheme } from '~/hooks/useColorScheme';
import { api } from '~/lib/api';
import { getCached, setCached } from '~/lib/cache';
import { cn } from '~/lib/utils';

const RATING_META: Record<
  ReviewRating,
  { label: string; badgeVariant: BadgeVariant }
> = {
  1: { label: '重来', badgeVariant: 'destructive' },
  2: { label: '困难', badgeVariant: 'warning' },
  3: { label: '良好', badgeVariant: 'secondary' },
  4: { label: '简单', badgeVariant: 'success' },
};

const FSRS_STATE_LABELS: Record<number, string> = {
  0: '新卡',
  1: '学习中',
  2: '复习巩固',
  3: '重学中',
};

function formatDuration(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 60) return `${sec} 秒`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return rem > 0 ? `${min} 分 ${rem} 秒` : `${min} 分钟`;
}

function formatDateTime(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatNextDue(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const diffHours = Math.round((ms - Date.now()) / (3600 * 1000));
  if (diffHours <= 0) return '已到期';
  if (diffHours < 24) return `${diffHours} 小时后`;
  return `${Math.round(diffHours / 24)} 天后`;
}

interface ReviewHistoryCachePayload {
  logs: ReviewHistoryLogItem[];
  summary: ReviewHistorySummary;
}

export function AnkiReviewHistory({
  projectId,
  refreshSignal,
  onNavigateProject,
}: {
  projectId?: string | null;
  refreshSignal?: number;
  onNavigateProject?: (pid: string) => void;
}) {
  const { isDarkColorScheme } = useColorScheme();
  const iconFg = isDarkColorScheme ? '#f8fafc' : '#0f172a';
  const cacheKey = `reviewHistory:${projectId ?? 'all'}`;
  const cached = getCached<ReviewHistoryCachePayload>(cacheKey);

  const [logs, setLogs] = useState<ReviewHistoryLogItem[]>(() => cached?.logs ?? []);
  const [summary, setSummary] = useState<ReviewHistorySummary>(
    () =>
      cached?.summary ?? {
        totalReviews: 0,
        todayReviews: 0,
        passRate: 0,
        avgDurationMs: 0,
        ratingCounts: { 1: 0, 2: 0, 3: 0, 4: 0 },
      }
  );
  const [loading, setLoading] = useState(() => !cached);
  const [ratingFilter, setRatingFilter] = useState<ReviewRating | 'all'>('all');
  const [search, setSearch] = useState('');
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  const loadHistory = useCallback(async () => {
    try {
      const res = await api.listCardReviewHistory({
        ...(projectId ? { projectId } : {}),
        limit: 150,
      });
      setLogs(res.logs);
      setSummary(res.summary);
      setCached(cacheKey, res);
    } finally {
      setLoading(false);
    }
  }, [projectId, cacheKey]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory, refreshSignal]);

  const localTodayCount = useMemo(() => {
    const todayStr = new Date().toDateString();
    return logs.filter((l) => {
      const dt = new Date(l.reviewedAt);
      return !Number.isNaN(dt.getTime()) && dt.toDateString() === todayStr;
    }).length;
  }, [logs]);

  const filteredLogs = useMemo(() => {
    const kw = search.trim().toLowerCase();
    return logs.filter((item) => {
      if (ratingFilter !== 'all' && item.rating !== ratingFilter) return false;
      if (!kw) return true;
      return (
        item.conceptName.toLowerCase().includes(kw) ||
        item.projectTitle.toLowerCase().includes(kw) ||
        item.front.toLowerCase().includes(kw) ||
        item.back.toLowerCase().includes(kw) ||
        item.userAnswer.toLowerCase().includes(kw)
      );
    });
  }, [logs, ratingFilter, search]);

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  if (loading) {
    return (
      <View className="gap-3">
        <View className="flex-row flex-wrap gap-2.5">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-20 flex-1 min-w-[140px] rounded-xl" />
          ))}
        </View>
        <Skeleton className="h-28 rounded-xl" />
      </View>
    );
  }

  return (
    <View className="gap-4">
      <View className="flex-row flex-wrap gap-2.5">
        <Card className="flex-1 min-w-[140px]">
          <CardContent className="p-3.5 gap-1">
            <Text className="text-[11px] text-muted-foreground">累计复习次数</Text>
            <Text className="text-xl font-bold text-foreground">{summary.totalReviews} 次</Text>
          </CardContent>
        </Card>
        <Card className="flex-1 min-w-[140px]">
          <CardContent className="p-3.5 gap-1">
            <Text className="text-[11px] text-muted-foreground">今日已复习</Text>
            <Text className="text-xl font-bold text-primary">
              {Math.max(localTodayCount, summary.todayReviews)} 次
            </Text>
          </CardContent>
        </Card>
        <Card className="flex-1 min-w-[140px]">
          <CardContent className="p-3.5 gap-1">
            <Text className="text-[11px] text-muted-foreground">通过率</Text>
            <Text className="text-xl font-bold text-emerald-600 dark:text-emerald-400">{summary.passRate}%</Text>
          </CardContent>
        </Card>
        <Card className="flex-1 min-w-[140px]">
          <CardContent className="p-3.5 gap-1">
            <Text className="text-[11px] text-muted-foreground">平均单卡用时</Text>
            <Text className="text-xl font-bold text-foreground">
              {formatDuration(summary.avgDurationMs)}
            </Text>
          </CardContent>
        </Card>
      </View>

      <View className="gap-2.5">
        <View className="flex-row flex-wrap items-center gap-1.5">
          <Pressable
            onPress={() => setRatingFilter('all')}
            className={cn(
              'px-3 py-1 rounded-full border',
              ratingFilter === 'all' ? 'bg-primary border-primary' : 'bg-card border-border'
            )}
          >
            <Text
              className={cn(
                'text-xs font-medium',
                ratingFilter === 'all' ? 'text-primary-foreground' : 'text-muted-foreground'
              )}
            >
              全部 ({summary.totalReviews})
            </Text>
          </Pressable>
          {([1, 2, 3, 4] as ReviewRating[]).map((r) => {
            const meta = RATING_META[r];
            const active = ratingFilter === r;
            return (
              <Pressable
                key={r}
                onPress={() => setRatingFilter(r)}
                className={cn(
                  'px-3 py-1 rounded-full border',
                  active ? 'bg-primary/10 border-primary' : 'bg-card border-border'
                )}
              >
                <Text
                  className={cn(
                    'text-xs font-medium',
                    active ? 'text-primary' : 'text-muted-foreground'
                  )}
                >
                  {meta.label} ({summary.ratingCounts[r]})
                </Text>
              </Pressable>
            );
          })}
        </View>

        <View className="flex-row items-center gap-2">
          <View className="flex-1 relative justify-center">
            <View className="absolute left-3 z-10">
              <Search size={14} color="#64748b" />
            </View>
            <Input
              value={search}
              onChangeText={setSearch}
              placeholder="搜索知识点或卡片内容..."
              className="pl-8 h-9 text-xs"
            />
          </View>
          <Button size="sm" variant="outline" onPress={() => void loadHistory()}>
            <RotateCcw size={14} color={iconFg} />
          </Button>
        </View>
      </View>

      {filteredLogs.length === 0 ? (
        <Card className="border-dashed">
          <CardContent className="py-10 items-center gap-2">
            <History size={28} color="#94a3b8" />
            <Text className="text-sm font-medium text-foreground">
              {summary.totalReviews === 0 ? '暂无复习记录' : '没有符合筛选条件的记录'}
            </Text>
            <Text className="text-xs text-muted-foreground text-center">
              {summary.totalReviews === 0
                ? '完成卡片复习后，记录会显示在这里。'
                : '可以切换上方筛选条件或清空关键词查看全部记录。'}
            </Text>
          </CardContent>
        </Card>
      ) : (
        <View className="gap-2.5">
          {filteredLogs.map((log) => {
            const meta = RATING_META[log.rating];
            const expanded = Boolean(expandedIds[log.id]);
            const nextDue = formatNextDue(log.dueAt);
            return (
              <Card key={log.id}>
                <CardContent className="p-4 gap-2.5">
                  <View className="flex-row flex-wrap items-center justify-between gap-2">
                    <View className="flex-row flex-wrap items-center gap-1.5 flex-1">
                      <Badge variant={meta.badgeVariant}>{meta.label}</Badge>
                      <Badge variant="outline">{log.conceptName}</Badge>
                      <Badge variant="secondary">
                        <View className="flex-row items-center gap-1">
                          {log.reviewMode === 'ai_eval' ? (
                            <>
                              <Sparkles size={11} color="#0284c7" />
                              <Text className="text-[11px] text-secondary-foreground">
                                AI 评估
                                {log.aiAccuracyScore !== null ? ` · ${log.aiAccuracyScore}%` : ''}
                              </Text>
                            </>
                          ) : (
                            <>
                              <Eye size={11} color="#64748b" />
                              <Text className="text-[11px] text-secondary-foreground">直接背诵</Text>
                            </>
                          )}
                        </View>
                      </Badge>
                      {!projectId && Boolean(log.projectTitle) && (
                        <Pressable onPress={() => onNavigateProject?.(log.projectId)}>
                          <Text className="text-[11px] text-primary" numberOfLines={1}>
                            {log.projectTitle}
                          </Text>
                        </Pressable>
                      )}
                    </View>

                    <View className="flex-row flex-wrap items-center gap-2">
                      <View className="flex-row items-center gap-1">
                        <Clock size={11} color="#64748b" />
                        <Text className="text-[11px] text-muted-foreground">
                          {formatDuration(log.durationMs)}
                        </Text>
                      </View>
                      <Text className="text-[11px] text-muted-foreground">
                        {FSRS_STATE_LABELS[log.state] ?? '复习'}
                      </Text>
                      {Boolean(nextDue) && (
                        <Text className="text-[11px] text-muted-foreground">下次 {nextDue}</Text>
                      )}
                      <Text className="text-[11px] text-muted-foreground">
                        {formatDateTime(log.reviewedAt)}
                      </Text>
                    </View>
                  </View>

                  <View className="flex-row items-start justify-between gap-2">
                    <View className="flex-1 min-w-0">
                      <RichContent
                        text={log.front}
                        clozeMode={log.cardType === 'cloze' ? 'revealed' : 'none'}
                      />
                    </View>
                    <Pressable
                      onPress={() => toggleExpand(log.id)}
                      className="flex-row items-center gap-1 pt-0.5 shrink-0"
                    >
                      <Text className="text-xs text-primary">
                        {expanded ? '收起' : '答案与记录'}
                      </Text>
                      {expanded ? (
                        <ChevronUp size={14} color="#0284c7" />
                      ) : (
                        <ChevronDown size={14} color="#0284c7" />
                      )}
                    </Pressable>
                  </View>

                  {expanded && (
                    <View className="border-t border-border pt-2.5 gap-2">
                      <View className="rounded-lg bg-secondary/50 px-3 py-2 gap-1">
                        <Text className="text-[11px] font-medium text-muted-foreground">
                          卡片背面 / 参考答案
                        </Text>
                        <RichContent text={log.back} />
                      </View>

                      {log.reviewMode === 'ai_eval' &&
                        Boolean(log.userAnswer || log.aiFeedback) && (
                          <View className="rounded-lg border border-primary/20 bg-primary/5 px-3 py-2 gap-1.5">
                            {Boolean(log.userAnswer) && (
                              <Text className="text-xs text-foreground">
                                当时作答：{log.userAnswer}
                              </Text>
                            )}
                            {Boolean(log.aiFeedback) && (
                              <View className="gap-1">
                                <Text className="text-xs font-medium text-foreground">AI 点评：</Text>
                                <RichContent text={log.aiFeedback} />
                              </View>
                            )}
                          </View>
                        )}
                    </View>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </View>
      )}
    </View>
  );
}
