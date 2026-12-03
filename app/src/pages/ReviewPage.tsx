import AsyncStorage from '@react-native-async-storage/async-storage';
import { useNavigation, useRoute, type CompositeNavigationProp, type RouteProp } from '@react-navigation/native';
import type { BottomTabNavigationProp } from '@react-navigation/bottom-tabs';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { CardAnswerEvaluationResult, ReviewRating } from '@qcard/shared';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Platform,
  Pressable,
  ScrollView,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  Eye,
  History,
  Layers,
  MessageSquare,
  Play,
  RotateCcw,
  Sparkles,
  Trash2,
  XCircle,
} from 'lucide-react-native';
import { AnkiReviewHistory } from '~/components/AnkiReviewHistory';
import { CardFollowUpChat } from '~/components/FollowUpChat';
import { QuestionImageUploader } from '~/components/QuestionImageUploader';
import { RichContent } from '~/components/RichContent';
import { DockedSidePanel, SlideSheetModal } from '~/components/ui/animated-panels';
import { KeyboardAvoidingContainer, useKeyboardShow } from '~/components/ui/keyboard-avoiding';
import { Badge } from '~/components/ui/badge';
import { Button } from '~/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '~/components/ui/card';
import { Progress } from '~/components/ui/progress';
import { Skeleton } from '~/components/ui/skeleton';
import { Text } from '~/components/ui/text';
import { Textarea } from '~/components/ui/textarea';
import { useAuth } from '~/hooks/useAuth';
import { useColorScheme } from '~/hooks/useColorScheme';
import { useDueCount } from '~/hooks/useDueCount';
import { api, type FlashcardItem, type ProjectSummary } from '~/lib/api';
import { getCached, invalidateCached, setCached } from '~/lib/cache';
import { countClozeBlanks, formatClozeUserAnswer } from '~/lib/markdown-math';
import { extractImageFilesFromDataTransfer, prepareImageForUpload } from '~/lib/media-adapter';
import type { MainTabParamList, RootStackParamList } from '~/lib/navigation';
import { cn } from '~/lib/utils';

type ReviewMode = 'recite' | 'ai_eval';
type ReviewNavProp = CompositeNavigationProp<
  BottomTabNavigationProp<MainTabParamList, 'Review'>,
  NativeStackNavigationProp<RootStackParamList>
>;

const REVIEW_MODE_STORAGE_KEY = 'qcard_review_mode';
const REVIEW_CHAT_OPEN_KEY = 'qcard_review_chat_open';

export function ReviewPage() {
  const navigation = useNavigation<ReviewNavProp>();
  const route = useRoute<RouteProp<MainTabParamList, 'Review'>>();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const isWideSplit = Platform.OS === 'web' && width >= 1024;
  const isTwoCol = width >= 680;

  const { capabilities } = useAuth();
  const { isDarkColorScheme } = useColorScheme();
  const iconFg = isDarkColorScheme ? '#f8fafc' : '#0f172a';
  const { refreshDueCount } = useDueCount();
  const supportsVision = capabilities.supportsVision;

  const projectId = route.params?.projectId ?? null;
  const rawScope = route.params?.scope ?? null;
  const isHub = !projectId && rawScope !== 'mixed';
  const fetchAllInScope = rawScope === 'all';
  const cacheKey = `review:${projectId ?? 'all'}:${fetchAllInScope ? 'all' : 'due'}`;

  const cachedQueue = getCached<FlashcardItem[]>(cacheKey);
  const cachedProjects = getCached<ProjectSummary[]>('projects');

  const [view, setView] = useState<'review' | 'history'>('review');
  const [historyRefreshTick, setHistoryRefreshTick] = useState(0);
  const [projects, setProjects] = useState<ProjectSummary[]>(() => cachedProjects ?? []);
  const [projectsLoading, setProjectsLoading] = useState(() => cachedProjects === undefined);
  const [mode, setMode] = useState<ReviewMode>('recite');
  const [desktopChatOpen, setDesktopChatOpen] = useState<boolean>(true);
  const [mobileChatOpen, setMobileChatOpen] = useState(false);

  const [queue, setQueue] = useState<FlashcardItem[]>(() => cachedQueue ?? []);
  const currentCardIdRef = useRef<string | undefined>(undefined);
  currentCardIdRef.current = queue[0]?.id;
  const [totalInitial, setTotalInitial] = useState(() => cachedQueue?.length ?? 0);
  const [flipped, setFlipped] = useState(false);
  const [cardShownAt, setCardShownAt] = useState(() => Date.now());
  const [loading, setLoading] = useState(() => cachedQueue === undefined);
  const [submitting, setSubmitting] = useState(false);
  const [deletingCard, setDeletingCard] = useState(false);

  const [userAnswer, setUserAnswer] = useState('');
  const [clozeAnswers, setClozeAnswers] = useState<string[]>([]);
  const [userImages, setUserImages] = useState<string[]>([]);
  const [evaluating, setEvaluating] = useState(false);
  const [evaluation, setEvaluation] = useState<CardAnswerEvaluationResult | null>(null);
  const [evalError, setEvalError] = useState('');

  const reviewScrollRef = useRef<React.ComponentRef<typeof ScrollView> | null>(null);
  const answerCardYRef = useRef(0);
  const answerFocusedRef = useRef(false);
  const topPadding = Platform.OS === 'web' ? 24 : Math.max(insets.top + 12, 20);

  const scrollAnswerCardIntoView = useCallback(() => {
    if (Platform.OS === 'web') return;
    requestAnimationFrame(() => {
      reviewScrollRef.current?.scrollTo({
        y: Math.max(0, topPadding + answerCardYRef.current - 12),
        animated: true,
      });
    });
  }, [topPadding]);

  useKeyboardShow(() => {
    if (answerFocusedRef.current) {
      scrollAnswerCardIntoView();
    }
  });

  useEffect(() => {
    const hydratePrefs = async () => {
      try {
        if (Platform.OS === 'web' && typeof window !== 'undefined') {
          if (window.localStorage.getItem(REVIEW_MODE_STORAGE_KEY) === 'ai_eval') {
            setMode('ai_eval');
          }
          if (window.localStorage.getItem(REVIEW_CHAT_OPEN_KEY) === 'false') {
            setDesktopChatOpen(false);
          }
          return;
        }
        const [savedMode, savedChat] = await Promise.all([
          AsyncStorage.getItem(REVIEW_MODE_STORAGE_KEY),
          AsyncStorage.getItem(REVIEW_CHAT_OPEN_KEY),
        ]);
        if (savedMode === 'ai_eval') setMode('ai_eval');
        if (savedChat === 'false') setDesktopChatOpen(false);
      } catch {
        // ignore storage errors
      }
    };
    void hydratePrefs();
  }, []);

  const resetCardInteraction = useCallback(() => {
    setFlipped(false);
    setUserAnswer('');
    setClozeAnswers([]);
    setUserImages([]);
    setEvaluation(null);
    setEvalError('');
    setCardShownAt(Date.now());
  }, []);

  const handleModeSwitch = (nextMode: ReviewMode) => {
    if (nextMode === mode) return;
    setMode(nextMode);
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(REVIEW_MODE_STORAGE_KEY, nextMode);
      } catch {
        // ignore
      }
    } else {
      void AsyncStorage.setItem(REVIEW_MODE_STORAGE_KEY, nextMode).catch(() => {});
    }
    setEvalError('');
    if (nextMode === 'ai_eval' && flipped && !evaluation) {
      setFlipped(false);
    }
  };

  const loadProjects = useCallback(async () => {
    try {
      const res = await api.listProjects();
      setProjects(res.projects);
      setCached('projects', res.projects);
      void refreshDueCount();
    } finally {
      setProjectsLoading(false);
    }
  }, [refreshDueCount]);

  const loadQueue = useCallback(async () => {
    if (isHub) {
      setLoading(false);
      return;
    }
    try {
      const scopeParam = fetchAllInScope ? 'all' : 'due';
      const res = projectId
        ? await api.listProjectDueCards(projectId, scopeParam)
        : await api.listAllDueCards(scopeParam);
      const topCardChanged = currentCardIdRef.current !== res.cards[0]?.id;
      setQueue(res.cards);
      setTotalInitial(res.cards.length);
      setCached(cacheKey, res.cards);
      if (topCardChanged) {
        resetCardInteraction();
      }
      void refreshDueCount();
    } finally {
      setLoading(false);
    }
  }, [isHub, projectId, fetchAllInScope, cacheKey, refreshDueCount, resetCardInteraction]);

  useEffect(() => {
    setView('review');
  }, [projectId, rawScope]);

  useEffect(() => {
    const existingProj = getCached<ProjectSummary[]>('projects');
    if (existingProj) {
      setProjects(existingProj);
      setProjectsLoading(false);
    } else {
      setProjectsLoading(true);
    }
    void loadProjects();
  }, [loadProjects, isHub]);

  useEffect(() => {
    if (isHub) {
      setLoading(false);
      return;
    }
    const existing = getCached<FlashcardItem[]>(cacheKey);
    if (existing) {
      setQueue(existing);
      setTotalInitial(existing.length);
      setLoading(false);
    } else {
      setQueue([]);
      setTotalInitial(0);
      setLoading(true);
    }
    void loadQueue();
  }, [isHub, cacheKey, loadQueue]);

  const current = queue[0];
  const doneCount = Math.max(0, totalInitial - queue.length);
  const clozeCount = current?.cardType === 'cloze' ? countClozeBlanks(current.front) : 0;
  const hasInlineClozeInputs = mode === 'ai_eval' && current?.cardType === 'cloze' && clozeCount > 0;
  const effectiveUserAnswer = hasInlineClozeInputs
    ? formatClozeUserAnswer(clozeCount, clozeAnswers)
    : userAnswer.trim();

  const handleEvaluateAnswer = async () => {
    if (!current || evaluating) return;
    if (!effectiveUserAnswer && userImages.length === 0) {
      setEvalError(
        hasInlineClozeInputs
          ? '请先在上方空格中填写答案，或上传手写图片后再提交 AI 评估'
          : '请先输入你的回答，或上传手写图片后再提交 AI 评估'
      );
      return;
    }
    setEvaluating(true);
    setEvalError('');
    try {
      const result = await api.evaluateCardAnswer(current.id, {
        userAnswer: effectiveUserAnswer,
        ...(userImages.length > 0 ? { userImages } : {}),
      });
      setEvaluation(result);
      setFlipped(true);
    } catch (err) {
      setEvalError(err instanceof Error ? err.message : 'AI 评估失败，请重试或直接查看答案');
    } finally {
      setEvaluating(false);
    }
  };

  const handleRate = async (rating: ReviewRating) => {
    if (!current || submitting) return;
    setSubmitting(true);
    try {
      const durationMs = Math.max(0, Date.now() - cardShownAt);
      const res = await api.reviewCard(current.id, rating, durationMs, {
        reviewMode: evaluation ? 'ai_eval' : mode,
        ...(evaluation
          ? {
              userAnswer: effectiveUserAnswer,
              aiAccuracyScore: evaluation.accuracyScore,
              aiFeedback: evaluation.feedback,
            }
          : {}),
      });
      setQueue((prev) => {
        const rest = prev.slice(1);
        let next: FlashcardItem[];
        if (rating === 1) {
          // Cards rated Again stay active in the session so remaining count waits for recall.
          const updatedCard: FlashcardItem = {
            ...res.card,
            chatMessageCount: current.chatMessageCount ?? res.card.chatMessageCount,
          };
          const insertAt = Math.min(rest.length, 3);
          next = [...rest.slice(0, insertAt), updatedCard, ...rest.slice(insertAt)];
        } else {
          next = rest;
        }
        setCached(cacheKey, next);
        return next;
      });
      invalidateCached('projects');
      invalidateCached('reviewHistory:all');
      invalidateCached(`reviewHistory:${current.projectId}`);
      if (projectId) invalidateCached(`project:${projectId}`);
      setHistoryRefreshTick((t) => t + 1);
      resetCardInteraction();
      void refreshDueCount();
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteCurrentCard = () => {
    if (!current || submitting || deletingCard) return;
    const targetCard = current;
    const performDelete = async () => {
      setDeletingCard(true);
      try {
        await api.deleteCard(targetCard.id);
        setQueue((prev) => {
          const next = prev.filter((c) => c.id !== targetCard.id);
          setCached(cacheKey, next);
          return next;
        });
        setTotalInitial((prev) => Math.max(0, prev - 1));
        invalidateCached('projects');
        invalidateCached('reviewHistory:all');
        invalidateCached(`reviewHistory:${targetCard.projectId}`);
        invalidateCached(`project:${targetCard.projectId}`);
        invalidateCached(`review:${targetCard.projectId}:due`);
        invalidateCached(`review:${targetCard.projectId}:all`);
        invalidateCached(cacheKey === 'review:all:due' ? 'review:all:all' : 'review:all:due');
        resetCardInteraction();
        void refreshDueCount();
      } finally {
        setDeletingCard(false);
      }
    };

    const msg = `确定永久删除「${targetCard.conceptName}」这张记忆卡吗？`;
    if (Platform.OS === 'web') {
      if (window.confirm(msg)) void performDelete();
      return;
    }
    Alert.alert('删除卡片', msg, [
      { text: '取消', style: 'cancel' },
      { text: '删除', style: 'destructive', onPress: () => void performDelete() },
    ]);
  };

  const toggleDesktopChat = (nextOpen?: boolean) => {
    setDesktopChatOpen((prev) => {
      const next = nextOpen ?? !prev;
      if (Platform.OS === 'web' && typeof window !== 'undefined') {
        try {
          window.localStorage.setItem(REVIEW_CHAT_OPEN_KEY, next ? 'true' : 'false');
        } catch {
          // ignore
        }
      } else {
        void AsyncStorage.setItem(REVIEW_CHAT_OPEN_KEY, next ? 'true' : 'false').catch(() => {});
      }
      return next;
    });
  };

  const handleCardMessageCountChange = useCallback(
    (cardId: string, action: 'inc' | 'clear') => {
      setQueue((prev) => {
        const next = prev.map((c) =>
          c.id === cardId
            ? {
                ...c,
                chatMessageCount: action === 'clear' ? 0 : (c.chatMessageCount ?? 0) + 2,
              }
            : c
        );
        setCached(cacheKey, next);
        return next;
      });
    },
    [cacheKey]
  );

  const activeProject = projectId ? projects.find((p) => p.id === projectId) : undefined;
  const currentCardProject = current ? projects.find((p) => p.id === current.projectId) : undefined;

  if (view === 'history') {
    return (
      <KeyboardAvoidingContainer className="flex-1 bg-background">
        <ScrollView
          className="flex-1 bg-background"
          contentContainerStyle={{
            paddingTop: topPadding,
            paddingBottom: 32,
            paddingHorizontal: 16,
          }}
          keyboardDismissMode="interactive"
          keyboardShouldPersistTaps="handled"
        >
        <View className="w-full max-w-4xl self-center gap-4">
          <View className="flex-row flex-wrap items-center justify-between gap-2">
            <View className="flex-row items-center gap-2 flex-1">
              <History size={20} color="#0284c7" />
              <Text className="text-lg font-bold text-foreground">
                {activeProject ? `${activeProject.title} · 复习历史` : 'Anki 复习历史记录'}
              </Text>
            </View>
            <Button variant="outline" size="sm" onPress={() => setView('review')}>
              <View className="flex-row items-center gap-1.5">
                <Layers size={15} color={iconFg} />
                <Text className="text-xs font-medium text-foreground">
                  {isHub ? '返回按项目复习' : `返回复习队列 (${queue.length})`}
                </Text>
              </View>
            </Button>
          </View>

          <AnkiReviewHistory
            projectId={projectId}
            refreshSignal={historyRefreshTick}
            onNavigateProject={(pid) => navigation.navigate('ProjectDetail', { projectId: pid })}
          />
        </View>
      </ScrollView>
      </KeyboardAvoidingContainer>
    );
  }

  if (isHub) {
    const totalDue = projects.reduce((acc, p) => acc + p.dueCount, 0);
    const totalCards = projects.reduce((acc, p) => acc + p.cardCount, 0);
    const sortedProjects = [...projects].sort((a, b) => {
      if (b.dueCount !== a.dueCount) return b.dueCount - a.dueCount;
      if (b.cardCount !== a.cardCount) return b.cardCount - a.cardCount;
      return a.title.localeCompare(b.title);
    });

    return (
      <ScrollView
        className="flex-1 bg-background"
        contentContainerStyle={{
          paddingTop: topPadding,
          paddingBottom: 32,
          paddingHorizontal: 16,
        }}
      >
        <View className="w-full max-w-4xl self-center gap-5">
          <View className="flex-row flex-wrap items-center justify-between gap-3">
            <View className="flex-1 min-w-[220px]">
              <View className="flex-row items-center gap-2">
                <Layers size={22} color="#0284c7" />
                <Text className="text-2xl font-bold text-foreground tracking-tight">
                  今日复习
                </Text>
              </View>
              <Text className="text-sm text-muted-foreground mt-0.5">
                {totalDue > 0
                  ? `共 ${totalDue} 张待复习卡片`
                  : totalCards > 0
                    ? `今日卡片已全部完成（共 ${totalCards} 张）`
                    : '暂无复习卡片'}
              </Text>
            </View>

            <View className="flex-row flex-wrap gap-2">
              <Button variant="outline" size="sm" onPress={() => setView('history')}>
                <View className="flex-row items-center gap-1.5">
                  <History size={15} color={iconFg} />
                  <Text className="text-xs font-medium text-foreground">复习历史</Text>
                </View>
              </Button>
              {totalDue > 0 && (
                <Button
                  size="sm"
                  variant="secondary"
                  onPress={() =>
                    navigation.setParams({ projectId: undefined, scope: 'mixed' })
                  }
                >
                  <View className="flex-row items-center gap-1.5">
                    <Play size={14} color={iconFg} />
                    <Text className="text-xs font-medium text-secondary-foreground">
                      全部混合复习 ({totalDue})
                    </Text>
                  </View>
                </Button>
              )}
            </View>
          </View>

          {projectsLoading ? (
            <View className={cn('gap-4', isTwoCol && 'flex-row flex-wrap')}>
              {[1, 2].map((i) => (
                <Card key={i} className={cn('p-5 gap-3', isTwoCol && 'w-[48.8%]')}>
                  <Skeleton className="h-5 w-40" />
                  <Skeleton className="h-4 w-56" />
                  <Skeleton className="h-9 w-full rounded-lg" />
                </Card>
              ))}
            </View>
          ) : sortedProjects.length === 0 ? (
            <Card className="border-dashed">
              <CardContent className="py-12 items-center gap-3">
                <BookOpen size={30} color="#94a3b8" />
                <Text className="font-semibold text-base text-foreground">暂无知识库项目</Text>
                <Text className="text-xs text-muted-foreground">
                  先在项目库中创建项目并制作 Anki 卡片
                </Text>
                <Button onPress={() => navigation.navigate('Projects')}>前往项目库</Button>
              </CardContent>
            </Card>
          ) : (
            <View className={cn('gap-4', isTwoCol && 'flex-row flex-wrap')}>
              {sortedProjects.map((project) => (
                <Card
                  key={project.id}
                  className={cn(
                    isTwoCol ? 'w-[48.8%]' : 'w-full',
                    project.dueCount > 0 ? 'border-primary/40' : ''
                  )}
                >
                  <CardHeader className="pb-3">
                    <View className="flex-row items-start justify-between gap-2">
                      <View className="flex-1 min-w-0">
                        <CardTitle className="text-base" numberOfLines={1}>
                          {project.title}
                        </CardTitle>
                        <CardDescription numberOfLines={1} className="mt-0.5 text-xs">
                          {project.description || '暂无项目描述'}
                        </CardDescription>
                      </View>
                      {project.dueCount > 0 ? (
                        <Badge variant="warning">{`待复习 ${project.dueCount}`}</Badge>
                      ) : project.cardCount > 0 ? (
                        <Badge variant="success">今日已完成</Badge>
                      ) : (
                        <Badge variant="secondary">暂无卡片</Badge>
                      )}
                    </View>
                  </CardHeader>
                  <CardContent className="gap-3">
                    <View className="flex-row items-center justify-between">
                      <Text className="text-xs text-muted-foreground">
                        共 {project.cardCount} 张 Anki 卡
                      </Text>
                      <Pressable
                        onPress={() =>
                          navigation.navigate('ProjectDetail', {
                            projectId: project.id,
                            tab: 'cards',
                          })
                        }
                        className="flex-row items-center gap-1"
                      >
                        <Text className="text-xs text-primary">进入项目</Text>
                        <ArrowRight size={12} color="#0284c7" />
                      </Pressable>
                    </View>

                    <View className="flex-row flex-wrap gap-2">
                      {project.dueCount > 0 ? (
                        <>
                          <Button
                            size="sm"
                            className="flex-1"
                            onPress={() =>
                              navigation.setParams({
                                projectId: project.id,
                                scope: 'due',
                              })
                            }
                          >
                            <View className="flex-row items-center gap-1.5">
                              <Play size={13} color="#ffffff" />
                              <Text className="text-xs font-semibold text-primary-foreground">
                                开始复习 ({project.dueCount})
                              </Text>
                            </View>
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            onPress={() =>
                              navigation.setParams({
                                projectId: project.id,
                                scope: 'all',
                              })
                            }
                          >
                            全部练习
                          </Button>
                        </>
                      ) : project.cardCount > 0 ? (
                        <Button
                          size="sm"
                          variant="outline"
                          className="flex-1"
                          onPress={() =>
                            navigation.setParams({
                              projectId: project.id,
                              scope: 'all',
                            })
                          }
                        >
                          <View className="flex-row items-center gap-1.5">
                            <Layers size={13} color={iconFg} />
                            <Text className="text-xs font-medium text-foreground">
                              提前自由练习全部 ({project.cardCount})
                            </Text>
                          </View>
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          variant="outline"
                          className="flex-1"
                          onPress={() =>
                            navigation.navigate('ProjectDetail', {
                              projectId: project.id,
                            })
                          }
                        >
                          上传资料与生成卡片
                        </Button>
                      )}
                    </View>
                  </CardContent>
                </Card>
              ))}
            </View>
          )}
        </View>
      </ScrollView>
    );
  }

  if (loading) {
    return (
      <View className="flex-1 bg-background">
        <View className="p-6 max-w-xl self-center w-full gap-4">
          <Skeleton className="h-5 w-44" />
          <Skeleton className="h-2.5 w-full rounded-full" />
          <Skeleton className="h-72 w-full rounded-2xl" />
        </View>
      </View>
    );
  }

  if (!current) {
    return (
      <ScrollView
        className="flex-1 bg-background"
        contentContainerStyle={{
          paddingTop: topPadding,
          paddingHorizontal: 16,
          paddingBottom: 32,
        }}
      >
        <Card className="w-full max-w-xl self-center">
          <CardContent className="py-12 items-center gap-4">
            <View className="h-14 w-14 rounded-2xl bg-emerald-100 dark:bg-emerald-950/60 items-center justify-center">
              <CheckCircle2 size={28} color="#059669" />
            </View>
            <Text className="text-xl font-bold text-foreground">
              {activeProject ? `「${activeProject.title}」本轮已完成` : '今日复习队列已全部清零'}
            </Text>
            <Text className="text-sm text-muted-foreground text-center max-w-sm">
              本轮卡片已复习完毕。
            </Text>
            <View className="flex-row flex-wrap gap-2 justify-center">
              <Button
                variant="outline"
                onPress={() => navigation.setParams({ projectId: undefined, scope: undefined })}
              >
                <View className="flex-row items-center gap-1.5">
                  <ArrowLeft size={14} color="#64748b" />
                  <Text className="text-xs font-medium text-foreground">选择其他项目</Text>
                </View>
              </Button>
              {Boolean(projectId) && !fetchAllInScope && (
                <Button
                  variant="secondary"
                  onPress={() => navigation.setParams({ projectId: projectId!, scope: 'all' })}
                >
                  自由练习本项目全部卡片
                </Button>
              )}
              <Button variant="outline" onPress={() => setView('history')}>
                <View className="flex-row items-center gap-1.5">
                  <History size={14} color="#64748b" />
                  <Text className="text-xs font-medium text-foreground">复习历史</Text>
                </View>
              </Button>
              <Button variant="outline" onPress={() => void loadQueue()}>
                <View className="flex-row items-center gap-1.5">
                  <RotateCcw size={14} color="#64748b" />
                  <Text className="text-xs font-medium text-foreground">刷新队列</Text>
                </View>
              </Button>
            </View>
          </CardContent>
        </Card>
      </ScrollView>
    );
  }

  const ratings: Array<{ rating: ReviewRating; label: string; boxClass: string; textClass: string }> = [
    {
      rating: 1,
      label: '重来',
      boxClass: 'border-red-300 bg-red-50 dark:border-red-800/80 dark:bg-red-950/40',
      textClass: 'text-red-700 dark:text-red-300',
    },
    {
      rating: 2,
      label: '困难',
      boxClass: 'border-amber-300 bg-amber-50 dark:border-amber-800/80 dark:bg-amber-950/40',
      textClass: 'text-amber-800 dark:text-amber-300',
    },
    {
      rating: 3,
      label: '良好',
      boxClass: 'border-sky-300 bg-sky-50 dark:border-sky-800/80 dark:bg-sky-950/40',
      textClass: 'text-sky-800 dark:text-sky-300',
    },
    {
      rating: 4,
      label: '简单',
      boxClass: 'border-emerald-300 bg-emerald-50 dark:border-emerald-800/80 dark:bg-emerald-950/40',
      textClass: 'text-emerald-800 dark:text-emerald-300',
    },
  ];
  const suggestedRatingMeta = evaluation
    ? ratings.find((r) => r.rating === evaluation.suggestedRating)
    : undefined;
  const chatCount = current.chatMessageCount ?? 0;

  return (
    <View className="flex-1 bg-background flex-row justify-center">
      <KeyboardAvoidingContainer className="flex-1 min-w-0">
        <ScrollView
          ref={reviewScrollRef}
          className="flex-1"
          contentContainerStyle={{
            paddingTop: topPadding,
            paddingBottom: 36,
            paddingHorizontal: 16,
          }}
          keyboardDismissMode="interactive"
          keyboardShouldPersistTaps="handled"
        >
        <View className="w-full max-w-xl self-center gap-4">
          {/* Context Top Bar */}
          <View className="flex-row flex-wrap items-center justify-between gap-2">
            <View className="flex-row flex-wrap items-center gap-2 flex-1">
              <Pressable
                onPress={() => navigation.setParams({ projectId: undefined, scope: undefined })}
                className="flex-row items-center gap-1 py-1"
              >
                <ArrowLeft size={14} color="#64748b" />
                <Text className="text-xs text-muted-foreground">按项目选择</Text>
              </Pressable>
              <Badge variant="outline">
                {activeProject?.title ?? currentCardProject?.title ?? '全部项目混合'}
              </Badge>
              {fetchAllInScope && <Badge variant="secondary">自由练习模式</Badge>}
            </View>
            <View className="flex-row items-center gap-2.5">
              <Button
                variant="outline"
                size="sm"
                onPress={() => setView('history')}
                accessibilityLabel="复习历史"
                className="h-7 px-2"
              >
                <History size={14} color={iconFg} />
              </Button>
              {Boolean(projectId) && (
                <Pressable
                  onPress={() =>
                    navigation.navigate('ProjectDetail', { projectId: projectId! })
                  }
                >
                  <Text className="text-xs font-medium text-primary">进入项目</Text>
                </Pressable>
              )}
            </View>
          </View>

          {/* Header & Mode Switcher */}
          <View className="flex-row flex-wrap items-center justify-between gap-2">
            <View className="flex-row items-center gap-2">
              <Layers size={16} color="#0284c7" />
              <Text className="text-sm font-medium text-foreground">卡片复习</Text>
              <Text className="text-xs text-muted-foreground">
                剩余 {queue.length} / {totalInitial} 张
              </Text>
            </View>

            <View className="flex-row flex-wrap items-center gap-2">
              <View className="flex-row rounded-lg border border-border bg-secondary/60 p-0.5">
                <Pressable
                  onPress={() => handleModeSwitch('recite')}
                  className={cn(
                    'px-2.5 py-1 rounded-md flex-row items-center gap-1',
                    mode === 'recite' ? 'bg-card' : ''
                  )}
                >
                  <Eye size={13} color={mode === 'recite' ? iconFg : '#64748b'} />
                  <Text
                    className={cn(
                      'text-xs font-medium',
                      mode === 'recite' ? 'text-foreground' : 'text-muted-foreground'
                    )}
                  >
                    直接背诵
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => handleModeSwitch('ai_eval')}
                  className={cn(
                    'px-2.5 py-1 rounded-md flex-row items-center gap-1',
                    mode === 'ai_eval' ? 'bg-card' : ''
                  )}
                >
                  <Sparkles size={13} color={mode === 'ai_eval' ? '#0284c7' : '#64748b'} />
                  <Text
                    className={cn(
                      'text-xs font-medium',
                      mode === 'ai_eval' ? 'text-primary' : 'text-muted-foreground'
                    )}
                  >
                    输入回答 AI 评估
                  </Text>
                </Pressable>
              </View>

              <Button
                variant={
                  (isWideSplit ? desktopChatOpen : mobileChatOpen) ? 'default' : 'outline'
                }
                size="sm"
                onPress={() => {
                  if (isWideSplit) toggleDesktopChat();
                  else setMobileChatOpen(true);
                }}
              >
                <View className="flex-row items-center gap-1">
                  <MessageSquare
                    size={14}
                    color={
                      (isWideSplit ? desktopChatOpen : mobileChatOpen) ? '#ffffff' : iconFg
                    }
                  />
                  <Text
                    className={cn(
                      'text-xs font-medium',
                      (isWideSplit ? desktopChatOpen : mobileChatOpen)
                        ? 'text-primary-foreground'
                        : 'text-foreground'
                    )}
                  >
                    {chatCount > 0 ? `拓展对话 (${chatCount})` : '拓展对话'}
                  </Text>
                </View>
              </Button>
            </View>
          </View>

          <Progress value={(doneCount / Math.max(1, totalInitial)) * 100} />

          {/* Main Flashcard */}
          <Card>
            <CardContent className="p-6 min-h-[260px] justify-between gap-5">
              <View className="flex-row items-center justify-between gap-2">
                <Badge variant="outline">{current.conceptName}</Badge>
                <View className="flex-row items-center gap-1.5">
                  <Badge variant="secondary">
                    {current.cardType === 'cloze' ? 'Cloze' : '问答'}
                  </Badge>
                  <Pressable
                    disabled={submitting || deletingCard}
                    onPress={handleDeleteCurrentCard}
                    accessibilityLabel="删除当前卡片"
                    className="p-1.5 rounded-lg active:bg-red-50 dark:active:bg-red-950/40"
                  >
                    <Trash2 size={15} color="#94a3b8" />
                  </Pressable>
                </View>
              </View>

              <Pressable
                className="flex-1 justify-between gap-5"
                onPress={() => {
                  if (mode === 'recite' && !flipped) setFlipped(true);
                }}
              >
                <View className="gap-5 my-auto">
                  <RichContent
                    text={current.front}
                    clozeMode={
                      current.cardType === 'cloze'
                        ? flipped
                          ? 'revealed'
                          : hasInlineClozeInputs
                            ? 'input'
                            : 'hidden'
                        : 'none'
                    }
                    clozeInputs={clozeAnswers}
                    onClozeInputChange={(blankIdx, val) =>
                      setClozeAnswers((prev) => {
                        const next = [...prev];
                        next[blankIdx] = val;
                        return next;
                      })
                    }
                    clozeInputEditable={!evaluating}
                    onClozeSubmit={() => void handleEvaluateAnswer()}
                  />

                  {flipped && (
                    <View className="border-t border-border pt-4">
                      <RichContent text={current.back} />
                    </View>
                  )}
                </View>

                {!flipped && mode === 'recite' && (
                  <View className="flex-row items-center justify-center gap-1">
                    <Eye size={14} color="#64748b" />
                    <Text className="text-xs text-muted-foreground">点击卡片显示答案</Text>
                  </View>
                )}
              </Pressable>
            </CardContent>
          </Card>

          {/* AI Evaluation Input */}
          {mode === 'ai_eval' && !flipped && (
            <Card
              className="border-primary/25"
              onLayout={(e) => {
                answerCardYRef.current = e.nativeEvent.layout.y;
              }}
            >
              <CardContent
                className="p-4 gap-3"
                {...(Platform.OS === 'web'
                  ? ({
                      onPaste: async (e: unknown) => {
                        const ev = e as {
                          clipboardData?: DataTransfer;
                          preventDefault?: () => void;
                        };
                        if (!supportsVision || evaluating) return;
                        const files = extractImageFilesFromDataTransfer(ev.clipboardData);
                        if (files.length === 0) return;
                        ev.preventDefault?.();
                        const remaining = 4 - userImages.length;
                        if (remaining <= 0) {
                          setEvalError('单卡最多上传 4 张手写图片');
                          return;
                        }
                        try {
                          const urls: string[] = [];
                          for (const file of files.slice(0, remaining)) {
                            const prepared = await prepareImageForUpload(file);
                            const res = await api.uploadProjectAsset(current.projectId, prepared);
                            urls.push(res.asset.url);
                          }
                          setUserImages((prev) => Array.from(new Set([...prev, ...urls])).slice(0, 4));
                        } catch (err) {
                          setEvalError(err instanceof Error ? err.message : '图片上传失败');
                        }
                      },
                    } as Record<string, unknown>)
                  : {})}
              >
                <View className="flex-row items-center justify-between gap-2">
                  <View className="flex-row items-center gap-1.5">
                    <Sparkles size={14} color="#0284c7" />
                    <Text className="text-xs font-medium text-foreground">
                      {hasInlineClozeInputs ? '请直接在上方空格填写答案' : '主动回忆作答'}
                    </Text>
                  </View>
                  {supportsVision && (
                    <Text className="text-[11px] text-muted-foreground">支持上传手写图片</Text>
                  )}
                </View>

                {!hasInlineClozeInputs && (
                  <Textarea
                    value={userAnswer}
                    editable={!evaluating}
                    onChangeText={setUserAnswer}
                    onFocus={() => {
                      answerFocusedRef.current = true;
                      setTimeout(scrollAnswerCardIntoView, 120);
                    }}
                    onBlur={() => {
                      answerFocusedRef.current = false;
                    }}
                    placeholder="输入你回忆出的核心结论、公式或关键步骤..."
                  />
                )}

                {supportsVision && (
                  <QuestionImageUploader
                    projectId={current.projectId}
                    images={userImages}
                    onChange={setUserImages}
                    variant="compact"
                    maxImages={4}
                  />
                )}

                {Boolean(evalError) && (
                  <View className="rounded-lg bg-red-50 dark:bg-red-950/40 px-3 py-2">
                    <Text className="text-xs text-red-700 dark:text-red-300">{evalError}</Text>
                  </View>
                )}

                <View className="flex-row items-center gap-2">
                  <Button
                    size="lg"
                    className="flex-1 px-4"
                    disabled={evaluating}
                    onPress={() => void handleEvaluateAnswer()}
                  >
                    <View className="flex-row items-center gap-1.5">
                      {evaluating ? (
                        <ActivityIndicator size="small" color="#ffffff" />
                      ) : (
                        <Sparkles size={15} color="#ffffff" />
                      )}
                      <Text
                        className="text-sm font-semibold text-primary-foreground"
                        numberOfLines={1}
                      >
                        {evaluating ? '评估中...' : 'AI 评估'}
                      </Text>
                    </View>
                  </Button>
                  <Button
                    size="lg"
                    variant="outline"
                    className="px-4"
                    disabled={evaluating}
                    onPress={() => {
                      setEvalError('');
                      setFlipped(true);
                    }}
                  >
                    <Text className="text-sm font-medium text-foreground" numberOfLines={1}>
                      直接看答案
                    </Text>
                  </Button>
                </View>
              </CardContent>
            </Card>
          )}

          {/* AI Evaluation Result */}
          {evaluation && flipped && (
            <Card
              className={cn(
                evaluation.isCorrect
                  ? 'border-emerald-200 bg-emerald-50/50 dark:border-emerald-800/70 dark:bg-emerald-950/30'
                  : 'border-amber-200 bg-amber-50/60 dark:border-amber-800/70 dark:bg-amber-950/30'
              )}
            >
              <CardContent className="p-4 gap-2.5">
                <View className="flex-row flex-wrap items-center justify-between gap-2">
                  <View className="flex-row items-center gap-1.5">
                    {evaluation.isCorrect ? (
                      <CheckCircle2 size={16} color="#059669" />
                    ) : (
                      <XCircle size={16} color="#d97706" />
                    )}
                    <Text className="text-sm font-semibold text-foreground">
                      {evaluation.isCorrect ? '回忆基本正确' : '存在遗漏或偏差'}
                    </Text>
                    <Badge variant={evaluation.isCorrect ? 'success' : 'warning'}>
                      {`准确度 ${evaluation.accuracyScore}%`}
                    </Badge>
                  </View>
                  {suggestedRatingMeta && (
                    <Badge variant="outline">{`AI 建议：${suggestedRatingMeta.label}`}</Badge>
                  )}
                </View>

                {Boolean(effectiveUserAnswer) && (
                  <View className="rounded-lg bg-card border border-border px-2.5 py-1.5">
                    <Text className="text-xs text-muted-foreground">
                      你的回答：{effectiveUserAnswer}
                    </Text>
                  </View>
                )}

                <RichContent text={evaluation.feedback} />

                {suggestedRatingMeta && (
                  <Button
                    size="sm"
                    disabled={submitting}
                    onPress={() => void handleRate(evaluation.suggestedRating)}
                  >
                    {`采纳 AI 建议（${suggestedRatingMeta.label} · ${current.intervals[evaluation.suggestedRating]}）并进入下一张`}
                  </Button>
                )}
              </CardContent>
            </Card>
          )}

          {mode === 'recite' && !flipped && (
            <Button size="lg" className="h-14" onPress={() => setFlipped(true)}>
              显示答案
            </Button>
          )}

          {/* 4 FSRS Rating Buttons */}
          {flipped && (
            <View className="flex-row gap-2">
              {ratings.map((item) => {
                const isSuggested = evaluation?.suggestedRating === item.rating;
                return (
                  <Pressable
                    key={item.rating}
                    disabled={submitting}
                    onPress={() => void handleRate(item.rating)}
                    className={cn(
                      'flex-1 rounded-xl border py-3 px-1 items-center justify-center gap-0.5 min-h-[64px]',
                      item.boxClass,
                      isSuggested && 'border-2 border-primary'
                    )}
                  >
                    <Text className={cn('text-sm font-bold', item.textClass)}>{item.label}</Text>
                    <Text className={cn('text-[11px] opacity-80', item.textClass)}>
                      {current.intervals[item.rating]}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          )}
        </View>
      </ScrollView>
      </KeyboardAvoidingContainer>

      {/* Desktop Docked Follow-up Chat */}
      <DockedSidePanel open={isWideSplit && desktopChatOpen} width={380}>
        <CardFollowUpChat
          card={current}
          flipped={flipped}
          onClose={() => toggleDesktopChat(false)}
          onMessageCountChange={handleCardMessageCountChange}
        />
      </DockedSidePanel>

      {/* Mobile / Native Modal Sheet Follow-up Chat */}
      <SlideSheetModal
        visible={mobileChatOpen}
        onRequestClose={() => setMobileChatOpen(false)}
        contentStyle={{
          paddingTop: Platform.OS === 'android' ? insets.top : 0,
          paddingBottom: insets.bottom,
        }}
      >
        <CardFollowUpChat
          card={current}
          flipped={flipped}
          onClose={() => setMobileChatOpen(false)}
          onMessageCountChange={handleCardMessageCountChange}
        />
      </SlideSheetModal>
    </View>
  );
}
