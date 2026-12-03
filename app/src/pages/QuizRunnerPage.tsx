import { useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { AgentStepLog, QuizStatus } from '@qcard/shared';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  Platform,
  Pressable,
  ScrollView,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  AlertTriangle,
  ArrowLeft,
  Bot,
  BrainCircuit,
  CheckCircle2,
  Lightbulb,
  MessageSquare,
  Sparkles,
  Trash2,
  X,
  XCircle,
} from 'lucide-react-native';
import { AgentTimeline } from '~/components/AgentTimeline';
import { DiagnosticCoverageBar } from '~/components/DiagnosticCoverageBar';
import { QuestionFollowUpChat } from '~/components/FollowUpChat';
import { ImageLightbox } from '~/components/ImageLightbox';
import { QuestionImageUploader } from '~/components/QuestionImageUploader';
import { RichContent } from '~/components/RichContent';
import { DockedSidePanel, SlideSheetModal } from '~/components/ui/animated-panels';
import { KeyboardAvoidingContainer } from '~/components/ui/keyboard-avoiding';
import { Badge } from '~/components/ui/badge';
import { Button } from '~/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '~/components/ui/card';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '~/components/ui/dialog';
import { Progress } from '~/components/ui/progress';
import { Skeleton } from '~/components/ui/skeleton';
import { Text } from '~/components/ui/text';
import { Textarea } from '~/components/ui/textarea';
import { useAuth } from '~/hooks/useAuth';
import {
  api,
  getAuthHeaders,
  resolveAssetUrl,
  type MemoryProfileDetail,
  type QuizQuestionItem,
} from '~/lib/api';
import { getCached, invalidateCached, setCached } from '~/lib/cache';
import type { RootStackParamList } from '~/lib/navigation';
import { cn } from '~/lib/utils';

interface QuizRunnerCache {
  session: {
    id: string;
    mode: string;
    status: QuizStatus;
    questionCount: number;
    score: number | null;
    aiFeedback: string;
    generationLogs: AgentStepLog[];
    createdAt: string;
  };
  questions: QuizQuestionItem[];
  memoryProfile: MemoryProfileDetail | null;
}

export function QuizRunnerPage() {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const route = useRoute<RouteProp<RootStackParamList, 'QuizRunner'>>();
  const { projectId, sessionId, questionId: deepLinkQuestionId } = route.params;

  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const isWideSplit = Platform.OS === 'web' && width >= 1024;
  const authHeaders = useMemo(() => getAuthHeaders(), []);

  const { capabilities } = useAuth();
  const supportsVision = capabilities.supportsVision;
  const cacheKey = `quiz:${sessionId}`;
  const cached = getCached<QuizRunnerCache>(cacheKey);

  const [session, setSession] = useState<QuizRunnerCache['session'] | null>(
    () => cached?.session ?? null
  );
  const [questions, setQuestions] = useState<QuizQuestionItem[]>(() => cached?.questions ?? []);
  const [answers, setAnswers] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {};
    for (const q of cached?.questions ?? []) {
      if (q.userAnswer) init[q.id] = q.userAnswer;
    }
    return init;
  });
  const [answerImages, setAnswerImages] = useState<Record<string, string[]>>(() => {
    const init: Record<string, string[]> = {};
    for (const q of cached?.questions ?? []) {
      if (q.userImages?.length) init[q.id] = q.userImages;
    }
    return init;
  });
  const [updatedProfile, setUpdatedProfile] = useState<MemoryProfileDetail | null>(
    () => cached?.memoryProfile ?? null
  );
  const [loading, setLoading] = useState(() => !cached);
  const [submitting, setSubmitting] = useState(false);
  const [generatingCards, setGeneratingCards] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [phaseStartedAt, setPhaseStartedAt] = useState<number>(() => Date.now());
  const [activeChatQuestionId, setActiveChatQuestionId] = useState<string | null>(
    deepLinkQuestionId ?? null
  );
  const [hintModalQuestionId, setHintModalQuestionId] = useState<string | null>(null);
  const [previewImageSrc, setPreviewImageSrc] = useState<string | null>(null);
  const [draftStatus, setDraftStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [error, setError] = useState('');

  const pendingDraftRef = useRef<Map<string, { userAnswer: string; userImages: string[] }>>(
    new Map()
  );
  const draftTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const answersRef = useRef(answers);
  answersRef.current = answers;
  const answerImagesRef = useRef(answerImages);
  answerImagesRef.current = answerImages;

  const flushDraft = useCallback(
    async (keepalive = false) => {
      if (pendingDraftRef.current.size === 0) return;
      const entries = Array.from(pendingDraftRef.current.entries()).map(
        ([questionId, payload]) => ({
          questionId,
          userAnswer: payload.userAnswer,
          userImages: payload.userImages,
        })
      );
      pendingDraftRef.current.clear();
      try {
        await api.saveQuizDraft(sessionId, entries, keepalive);
        setDraftStatus('saved');
      } catch {
        setDraftStatus('error');
      }
    },
    [sessionId]
  );

  useEffect(() => {
    return () => {
      if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
      void flushDraft(true);
    };
  }, [flushDraft]);

  const fetchQuiz = useCallback(async () => {
    const res = await api.getQuiz(sessionId);
    const mergedQuestions = res.questions.map((q) => {
      const pending = pendingDraftRef.current.get(q.id);
      return pending ? { ...q, userAnswer: pending.userAnswer, userImages: pending.userImages } : q;
    });
    setSession(res.session);
    setQuestions(mergedQuestions);
    if (res.memoryProfile) {
      setUpdatedProfile(res.memoryProfile);
    }
    setCached<QuizRunnerCache>(cacheKey, {
      session: res.session,
      questions: mergedQuestions,
      memoryProfile: res.memoryProfile ?? null,
    });
    if (res.session.status === 'completed') {
      invalidateCached(`project:${projectId}`);
      invalidateCached('projects');
    }
    setAnswers((prev) => {
      const next = { ...prev };
      for (const q of mergedQuestions) {
        if (!pendingDraftRef.current.has(q.id) && next[q.id] === undefined && q.userAnswer) {
          next[q.id] = q.userAnswer;
        }
      }
      return next;
    });
    setAnswerImages((prev) => {
      const next = { ...prev };
      for (const q of mergedQuestions) {
        if (!pendingDraftRef.current.has(q.id) && next[q.id] === undefined && q.userImages?.length) {
          next[q.id] = q.userImages;
        }
      }
      return next;
    });
    return res;
  }, [sessionId, cacheKey, projectId]);

  useEffect(() => {
    fetchQuiz()
      .then((res) => {
        const logs = res.session.generationLogs ?? [];
        const firstTs = logs[0]?.updatedAt
          ? Date.parse(logs[0].updatedAt)
          : Date.parse(res.session.createdAt);
        setPhaseStartedAt(Number.isFinite(firstTs) ? firstTs : Date.now());
      })
      .catch((err) => setError(err instanceof Error ? err.message : '加载测验失败'))
      .finally(() => setLoading(false));
  }, [fetchQuiz]);

  const isBackgroundActive = session?.status === 'generating' || session?.status === 'grading';

  useEffect(() => {
    if (!isBackgroundActive) return;
    const pollTimer = setInterval(() => {
      void fetchQuiz().catch(() => {});
    }, 1000);
    return () => clearInterval(pollTimer);
  }, [isBackgroundActive, fetchQuiz]);

  useEffect(() => {
    if (!isBackgroundActive) return;
    const updateElapsed = () => {
      setElapsedSec(Math.max(0, Math.round((Date.now() - phaseStartedAt) / 1000)));
    };
    updateElapsed();
    const timer = setInterval(updateElapsed, 1000);
    return () => clearInterval(timer);
  }, [isBackgroundActive, phaseStartedAt]);

  const queueDraftSync = useCallback(
    (questionId: string, userAnswer: string, userImages: string[]) => {
      pendingDraftRef.current.set(questionId, { userAnswer, userImages });
      setDraftStatus('saving');
      if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
      draftTimerRef.current = setTimeout(() => {
        void flushDraft(false);
      }, 350);
    },
    [flushDraft]
  );

  const handleAnswerChange = (questionId: string, value: string) => {
    const currentImages = answerImagesRef.current[questionId] ?? [];
    answersRef.current = { ...answersRef.current, [questionId]: value };
    setAnswers((prev) => ({ ...prev, [questionId]: value }));
    queueDraftSync(questionId, value, currentImages);
  };

  const handleImagesChange = (questionId: string, nextImages: string[]) => {
    const currentAnswer = answersRef.current[questionId] ?? '';
    answerImagesRef.current = { ...answerImagesRef.current, [questionId]: nextImages };
    setAnswerImages((prev) => ({ ...prev, [questionId]: nextImages }));
    queueDraftSync(questionId, currentAnswer, nextImages);
  };

  const handleSubmit = async () => {
    setSubmitting(true);
    setError('');
    try {
      await flushDraft(false);
      const payload = questions.map((q) => ({
        questionId: q.id,
        userAnswer: answersRef.current[q.id] ?? '',
        userImages: answerImagesRef.current[q.id] ?? [],
        hintViewed: Boolean(q.hintViewed),
      }));
      await api.submitQuiz(sessionId, payload);
      setPhaseStartedAt(Date.now());
      await fetchQuiz();
    } catch (err) {
      setError(err instanceof Error ? err.message : '提交批改失败');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteQuiz = (askConfirm: boolean) => {
    const perform = async () => {
      await api.deleteQuiz(sessionId);
      invalidateCached(`quiz:${sessionId}`);
      invalidateCached(`project:${projectId}`);
      navigation.navigate('ProjectDetail', { projectId });
    };
    if (!askConfirm) {
      void perform();
      return;
    }
    if (Platform.OS === 'web') {
      if (window.confirm('确定删除这场测验记录吗？')) void perform();
      return;
    }
    Alert.alert('删除测验', '确定删除这场测验记录吗？', [
      { text: '取消', style: 'cancel' },
      { text: '删除', style: 'destructive', onPress: () => void perform() },
    ]);
  };

  const handleGenerateCards = async () => {
    setGeneratingCards(true);
    try {
      await api.generateCards(projectId, { preferWeak: true, cardTypes: ['basic', 'cloze'] });
      invalidateCached(`project:${projectId}`);
      navigation.navigate('ProjectDetail', { projectId, tab: 'cards' });
    } catch (err) {
      setError(err instanceof Error ? err.message : '启动制卡失败');
    } finally {
      setGeneratingCards(false);
    }
  };

  const topPadding = Platform.OS === 'web' ? 24 : Math.max(insets.top + 12, 20);
  const answeredCount = questions.filter(
    (q) => (answers[q.id] ?? '').trim().length > 0 || (answerImages[q.id]?.length ?? 0) > 0
  ).length;

  if (loading) {
    return (
      <View className="flex-1 bg-background">
        <View className="p-6 max-w-2xl self-center w-full gap-4">
          <Skeleton className="h-5 w-28" />
          <Skeleton className="h-24 w-full rounded-xl" />
          <Skeleton className="h-56 w-full rounded-xl" />
        </View>
      </View>
    );
  }

  if (!session) {
    return (
      <View className="flex-1 bg-background items-center justify-center p-6 gap-4">
        <Text className="text-sm text-destructive">{error || '测验记录不存在'}</Text>
        <Button
          variant="outline"
          onPress={() => navigation.navigate('ProjectDetail', { projectId })}
        >
          返回项目
        </Button>
      </View>
    );
  }

  if (session.status === 'generating' || session.status === 'grading' || session.status === 'failed') {
    const isFailed = session.status === 'failed';
    const logs = session.generationLogs ?? [];
    return (
      <ScrollView
        className="flex-1 bg-background"
        contentContainerStyle={{
          paddingTop: topPadding,
          paddingBottom: 32,
          paddingHorizontal: 16,
        }}
      >
        <View className="w-full max-w-2xl self-center gap-5">
          <Pressable
            onPress={() => navigation.navigate('ProjectDetail', { projectId })}
            className="flex-row items-center gap-1 self-start"
          >
            <ArrowLeft size={16} color="#64748b" />
            <Text className="text-sm text-muted-foreground">返回项目</Text>
          </Pressable>

          <Card>
            <CardHeader>
              <View className="flex-row items-center justify-between gap-2">
                <View className="flex-row items-center gap-2 flex-1">
                  <Bot size={20} color="#0284c7" />
                  <CardTitle className="text-base">
                    {isFailed
                      ? '生成失败'
                      : session.status === 'grading'
                        ? `正在批改并更新记忆档案 (${elapsedSec}s)`
                        : `正在阅读资料并出题 (${elapsedSec}s)`}
                  </CardTitle>
                </View>
                <Badge variant={isFailed ? 'destructive' : 'default'}>
                  {isFailed ? '失败' : '执行中'}
                </Badge>
              </View>
              {Boolean(session.aiFeedback) && (
                <CardDescription className="text-destructive mt-1">
                  {session.aiFeedback}
                </CardDescription>
              )}
            </CardHeader>
            <CardContent className="gap-4">
              <AgentTimeline logs={logs} />
              {isFailed && (
                <View className="flex-row gap-2">
                  <Button onPress={() => navigation.navigate('ProjectDetail', { projectId })}>
                    返回项目重新出题
                  </Button>
                  <Button variant="outline" onPress={() => handleDeleteQuiz(false)}>
                    删除记录
                  </Button>
                </View>
              )}
            </CardContent>
          </Card>
        </View>
      </ScrollView>
    );
  }

  const isCompleted = session.status === 'completed';
  const activeChatIdx = activeChatQuestionId
    ? questions.findIndex((q) => q.id === activeChatQuestionId)
    : -1;
  const activeChatQuestion = isCompleted && activeChatIdx >= 0 ? questions[activeChatIdx]! : null;
  const hintModalQuestion = hintModalQuestionId
    ? questions.find((q) => q.id === hintModalQuestionId)
    : undefined;

  return (
    <View className="flex-1 bg-background flex-row justify-center">
      <KeyboardAvoidingContainer className="flex-1 min-w-0">
        <ScrollView
          className="flex-1"
          contentContainerStyle={{
            paddingTop: topPadding,
            paddingBottom: Math.max(insets.bottom + 32, 40),
            paddingHorizontal: 16,
          }}
          keyboardDismissMode="interactive"
          keyboardShouldPersistTaps="handled"
        >
        <View className="w-full max-w-2xl self-center gap-5">
          <View className="flex-row items-center justify-between gap-2">
            <Pressable
              onPress={() => navigation.navigate('ProjectDetail', { projectId })}
              className="flex-row items-center gap-1 py-1"
            >
              <ArrowLeft size={16} color="#64748b" />
              <Text className="text-sm text-muted-foreground">返回项目</Text>
            </Pressable>
            <View className="flex-row items-center gap-2">
              <Badge variant={session.mode === 'diagnostic' ? 'default' : 'secondary'}>
                {session.mode === 'diagnostic'
                  ? '摸底测验'
                  : session.mode === 'weak_focus'
                    ? '薄弱项强化'
                    : '综合练习'}
              </Badge>
              {!isCompleted && (
                <Pressable
                  onPress={() => handleDeleteQuiz(true)}
                  className="flex-row items-center gap-1 px-2 py-1 rounded-md active:bg-red-50 dark:active:bg-red-950/40"
                >
                  <Trash2 size={14} color="#64748b" />
                  <Text className="text-xs text-muted-foreground">删除测验</Text>
                </Pressable>
              )}
            </View>
          </View>

          {!isCompleted && (
            <Card>
              <CardContent className="p-3.5 gap-2">
                <View className="flex-row justify-between items-center">
                  <View className="flex-row items-center gap-2">
                    <Text className="text-xs font-medium text-foreground">答题进度</Text>
                    {draftStatus === 'saving' && (
                      <Text className="text-[11px] text-muted-foreground">保存中...</Text>
                    )}
                    {draftStatus === 'saved' && (
                      <Text className="text-[11px] text-emerald-600 dark:text-emerald-400">已保存</Text>
                    )}
                  </View>
                  <Text className="text-xs font-semibold text-primary">
                    {answeredCount} / {questions.length} 题
                  </Text>
                </View>
                <Progress value={(answeredCount / Math.max(1, questions.length)) * 100} />
              </CardContent>
            </Card>
          )}

          {Boolean(error) && (
            <View className="rounded-xl bg-red-50 border border-red-200 dark:bg-red-950/40 dark:border-red-800/70 px-4 py-3 flex-row items-center gap-2">
              <AlertTriangle size={16} color="#dc2626" />
              <Text className="text-xs text-red-700 dark:text-red-300 flex-1">{error}</Text>
            </View>
          )}

          {isCompleted && (
            <Card className="border-primary/25 bg-primary/5">
              <CardHeader>
                <View className="flex-row items-center justify-between gap-2">
                  <View className="flex-row items-center gap-2 flex-1">
                    <BrainCircuit size={20} color="#0284c7" />
                    <CardTitle>
                      {updatedProfile
                        ? `记忆档案已更新至 v${updatedProfile.version}`
                        : '测验已完成'}
                    </CardTitle>
                  </View>
                  <Text className="text-2xl font-bold text-primary">
                    {Math.round(session.score ?? 0)} 分
                  </Text>
                </View>
                <CardDescription className="mt-2">{session.aiFeedback}</CardDescription>
              </CardHeader>
              <CardContent className="gap-3">
                {updatedProfile && (
                  <DiagnosticCoverageBar
                    coverage={updatedProfile.diagnosticCoverage ?? 0}
                    note={updatedProfile.coverageNote}
                    compact
                  />
                )}
                <View className="flex-row flex-wrap gap-2">
                  <Button disabled={generatingCards} onPress={() => void handleGenerateCards()}>
                    <View className="flex-row items-center gap-1.5">
                      <Sparkles size={15} color="#ffffff" />
                      <Text className="text-xs font-semibold text-primary-foreground">
                        {generatingCards ? 'AI 正在制卡...' : '按最新档案生成 Anki 记忆卡'}
                      </Text>
                    </View>
                  </Button>
                  <Button
                    variant="outline"
                    onPress={() => navigation.navigate('ProjectDetail', { projectId })}
                  >
                    查看完整记忆档案
                  </Button>
                </View>
              </CardContent>
            </Card>
          )}

          <View className="gap-4">
            {questions.map((q, idx) => {
              const isChatSelected = activeChatQuestion?.id === q.id;
              const currentQImages = answerImages[q.id] ?? q.userImages ?? [];
              return (
                <Card
                  key={q.id}
                  className={cn(isChatSelected && 'border-primary')}
                >
                  <CardHeader className="pb-3">
                    <View className="flex-row flex-wrap items-center justify-between gap-2">
                      <Badge variant="outline">{`第 ${idx + 1} 题 · ${q.conceptName}`}</Badge>
                      <View className="flex-row items-center gap-1.5">
                        {!isCompleted && Boolean(q.hint) && (
                          <Button
                            size="sm"
                            variant={q.hintViewed ? 'secondary' : 'outline'}
                            onPress={() => {
                              setHintModalQuestionId(q.id);
                              if (!q.hintViewed) {
                                void api.viewQuestionHint(q.id).catch(() => {});
                                setQuestions((prev) =>
                                  prev.map((item) =>
                                    item.id === q.id ? { ...item, hintViewed: true } : item
                                  )
                                );
                              }
                            }}
                          >
                            <View className="flex-row items-center gap-1">
                              <Lightbulb size={13} color="#0284c7" />
                              <Text className="text-xs text-foreground">
                                {q.hintViewed ? '已看提示' : '提示'}
                              </Text>
                            </View>
                          </Button>
                        )}
                        {isCompleted &&
                          (q.isCorrect ? (
                            <Badge variant="success">
                              <View className="flex-row items-center gap-1">
                                <CheckCircle2 size={12} color="#059669" />
                                <Text className="text-xs text-emerald-700 dark:text-emerald-300">正确</Text>
                              </View>
                            </Badge>
                          ) : (
                            <Badge variant="destructive">
                              <View className="flex-row items-center gap-1">
                                <XCircle size={12} color="#ffffff" />
                                <Text className="text-xs text-destructive-foreground">需加强</Text>
                              </View>
                            </Badge>
                          ))}
                      </View>
                    </View>
                    <View className="mt-2">
                      <RichContent text={q.prompt} />
                    </View>
                  </CardHeader>

                  <CardContent className="gap-3">
                    {q.questionType === 'short_answer' ? (
                      <View className="gap-2.5">
                        <Textarea
                          editable={!isCompleted}
                          placeholder={
                            supportsVision
                              ? '输入你的理解或关键要点（支持附手写解答图片）...'
                              : '输入你的理解或关键要点...'
                          }
                          value={answers[q.id] ?? ''}
                          onChangeText={(val) => handleAnswerChange(q.id, val)}
                        />
                        {!isCompleted && (supportsVision || currentQImages.length > 0) && (
                          <QuestionImageUploader
                            projectId={projectId}
                            images={currentQImages}
                            onChange={(next) => handleImagesChange(q.id, next)}
                          />
                        )}
                      </View>
                    ) : (
                      <View className="gap-2">
                        {q.options.map((opt) => {
                          const selected = answers[q.id] === opt;
                          const isAnswer = isCompleted && q.correctAnswer === opt;
                          const isWrongSelected = isCompleted && selected && !q.isCorrect;
                          return (
                            <Pressable
                              key={opt}
                              disabled={isCompleted}
                              onPress={() => handleAnswerChange(q.id, opt)}
                              className={cn(
                                'rounded-xl border px-4 py-3 min-h-[44px]',
                                !isCompleted && selected && 'border-primary bg-primary/10',
                                !isCompleted && !selected && 'border-border bg-card',
                                isCompleted && isAnswer && 'border-emerald-500 bg-emerald-50 dark:border-emerald-600 dark:bg-emerald-950/40',
                                isCompleted && isWrongSelected && 'border-red-400 bg-red-50 dark:border-red-600 dark:bg-red-950/40'
                              )}
                            >
                              <RichContent text={opt} />
                            </Pressable>
                          );
                        })}
                        {!isCompleted && (supportsVision || currentQImages.length > 0) && (
                          <QuestionImageUploader
                            projectId={projectId}
                            images={currentQImages}
                            onChange={(next) => handleImagesChange(q.id, next)}
                            variant="compact"
                          />
                        )}
                      </View>
                    )}

                    {isCompleted && currentQImages.length > 0 && (
                      <View className="gap-1.5">
                        <Text className="text-xs font-medium text-muted-foreground">
                          提交的手写 / 图片作答
                        </Text>
                        <View className="flex-row flex-wrap gap-2">
                          {currentQImages.map((url) => (
                            <Pressable
                              key={url}
                              onPress={() => setPreviewImageSrc(url)}
                              className="h-20 w-20 rounded-xl border border-border bg-white overflow-hidden"
                            >
                              <Image
                                source={{ uri: resolveAssetUrl(url), headers: authHeaders }}
                                className="w-full h-full"
                                resizeMode="cover"
                              />
                            </Pressable>
                          ))}
                        </View>
                      </View>
                    )}

                    {isCompleted && (
                      <View className="rounded-xl bg-secondary/60 p-3 gap-2">
                        <View className="gap-1.5">
                          <Text className="text-xs font-semibold text-foreground">参考答案：</Text>
                          <RichContent text={q.correctAnswer ?? ''} />
                        </View>
                        {Boolean(q.aiGradingNote) && (
                          <View className="gap-1">
                            <Text className="text-xs font-semibold text-foreground">AI 批注：</Text>
                            <RichContent text={q.aiGradingNote!} />
                          </View>
                        )}
                        {Boolean(q.explanation) && (
                          <View className="gap-1">
                            <Text className="text-xs font-semibold text-foreground">解析：</Text>
                            <RichContent text={q.explanation!} />
                          </View>
                        )}
                        <View className="items-end pt-1">
                          <Button
                            size="sm"
                            variant={isChatSelected ? 'default' : q.isCorrect ? 'outline' : 'secondary'}
                            onPress={() =>
                              setActiveChatQuestionId(isChatSelected ? null : q.id)
                            }
                          >
                            <View className="flex-row items-center gap-1.5">
                              <MessageSquare
                                size={13}
                                color={isChatSelected ? '#ffffff' : '#0284c7'}
                              />
                              <Text
                                className={cn(
                                  'text-xs font-medium',
                                  isChatSelected ? 'text-primary-foreground' : 'text-foreground'
                                )}
                              >
                                {isChatSelected
                                  ? '收起对话框'
                                  : (q.chatMessageCount ?? 0) > 0
                                    ? `查看历史对话 (${q.chatMessageCount})`
                                    : q.isCorrect
                                      ? '追问 AI'
                                      : '错题追问 AI'}
                              </Text>
                            </View>
                          </Button>
                        </View>
                      </View>
                    )}
                  </CardContent>
                </Card>
              );
            })}
          </View>

          {!isCompleted && questions.length > 0 && (
            <Button
              size="lg"
              disabled={submitting}
              onPress={() => void handleSubmit()}
            >
              <View className="flex-row items-center gap-2">
                {submitting && <ActivityIndicator size="small" color="#ffffff" />}
                <Text className="text-base font-semibold text-primary-foreground">
                  {submitting ? '正在提交批改...' : '提交试卷并更新记忆档案'}
                </Text>
              </View>
            </Button>
          )}
        </View>
      </ScrollView>
      </KeyboardAvoidingContainer>

      {/* Desktop Split Follow-up Chat */}
      <DockedSidePanel open={isWideSplit && Boolean(activeChatQuestion)} width={400}>
        {activeChatQuestion && (
          <QuestionFollowUpChat
            projectId={projectId}
            question={activeChatQuestion}
            questionIndex={activeChatIdx + 1}
            onClose={() => setActiveChatQuestionId(null)}
          />
        )}
      </DockedSidePanel>

      {/* Mobile / Native Modal Chat */}
      <SlideSheetModal
        visible={!isWideSplit && Boolean(activeChatQuestion)}
        onRequestClose={() => setActiveChatQuestionId(null)}
        contentStyle={{
          paddingTop: Platform.OS === 'android' ? insets.top : 0,
          paddingBottom: insets.bottom,
        }}
      >
        {activeChatQuestion && (
          <QuestionFollowUpChat
            projectId={projectId}
            question={activeChatQuestion}
            questionIndex={activeChatIdx + 1}
            onClose={() => setActiveChatQuestionId(null)}
          />
        )}
      </SlideSheetModal>

      {/* Hint Dialog */}
      <Dialog
        open={Boolean(hintModalQuestion)}
        onOpenChange={(open) => !open && setHintModalQuestionId(null)}
      >
        <DialogContent>
          <DialogHeader>
            <View className="flex-row items-center justify-between">
              <DialogTitle>解题提示</DialogTitle>
              <Pressable onPress={() => setHintModalQuestionId(null)}>
                <X size={18} color="#64748b" />
              </Pressable>
            </View>
          </DialogHeader>
          {Boolean(hintModalQuestion?.hint) && <RichContent text={hintModalQuestion!.hint!} />}
        </DialogContent>
      </Dialog>

      <ImageLightbox
        src={previewImageSrc}
        onClose={() => setPreviewImageSrc(null)}
        title="手写作答预览"
      />
    </View>
  );
}
