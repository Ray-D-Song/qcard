import { useNavigation, useRoute, type CompositeNavigationProp, type RouteProp } from '@react-navigation/native';
import type { BottomTabNavigationProp } from '@react-navigation/bottom-tabs';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { CardGenerationJobItem, QuizStatus } from '@qcard/shared';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Platform,
  Pressable,
  ScrollView,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  AlertTriangle,
  ArrowLeft,
  Bot,
  BrainCircuit,
  Download,
  FilePlus2,
  FileText,
  History,
  Layers,
  Layers2,
  MessageSquare,
  Pencil,
  Play,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react-native';
import { AgentTimeline } from '~/components/AgentTimeline';
import { AnkiReviewHistory } from '~/components/AnkiReviewHistory';
import { DiagnosticCoverageBar } from '~/components/DiagnosticCoverageBar';
import { DocumentEditorModal } from '~/components/DocumentEditorModal';
import type { EditableDocumentData } from '~/components/DocumentEditorModal.types';
import { DocumentPreviewModal, type PreviewDocumentData } from '~/components/DocumentPreviewModal';
import { QuestionFollowUpChat } from '~/components/FollowUpChat';
import { MaterialUploader } from '~/components/MaterialUploader';
import { RichContent } from '~/components/RichContent';
import { SlideSheetModal } from '~/components/ui/animated-panels';
import { KeyboardAvoidingContainer } from '~/components/ui/keyboard-avoiding';
import { Badge, type BadgeVariant } from '~/components/ui/badge';
import { Button } from '~/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '~/components/ui/card';
import { Input } from '~/components/ui/input';
import { Progress } from '~/components/ui/progress';
import { Skeleton } from '~/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '~/components/ui/tabs';
import { Text } from '~/components/ui/text';
import { useColorScheme } from '~/hooks/useColorScheme';
import { useDueCount } from '~/hooks/useDueCount';
import {
  api,
  buildApiUrl,
  getAuthHeaders,
  type DocumentItem,
  type FlashcardItem,
  type MemoryProfileDetail,
  type ProjectChatHistoryItem,
  type ProjectSummary,
  type QuizQuestionItem,
} from '~/lib/api';
import { getCached, invalidateCached, setCached } from '~/lib/cache';
import { downloadProtectedFile } from '~/lib/media-adapter';
import type { MainTabParamList, RootStackParamList } from '~/lib/navigation';
import { getServerUrl } from '~/lib/server-config';
import { cn } from '~/lib/utils';

type DetailNavProp = CompositeNavigationProp<
  NativeStackNavigationProp<RootStackParamList, 'ProjectDetail'>,
  BottomTabNavigationProp<MainTabParamList>
>;

const statusLabels: Record<string, { label: string; variant: BadgeVariant }> = {
  weak: { label: '薄弱', variant: 'destructive' },
  learning: { label: '巩固中', variant: 'warning' },
  mastered: { label: '已掌握', variant: 'success' },
  unassessed: { label: '待评估', variant: 'secondary' },
};

interface ProjectDetailCache {
  project: ProjectSummary;
  documents: DocumentItem[];
  profile: MemoryProfileDetail | null;
  stats: { cardCount: number; dueCount: number };
  cards: FlashcardItem[];
  cardJob?: CardGenerationJobItem | null;
  chatHistories?: ProjectChatHistoryItem[];
  quizzes: Array<{
    id: string;
    mode: string;
    status: QuizStatus;
    questionCount: number;
    score: number | null;
    aiFeedback: string;
    createdAt: string;
  }>;
}

export function ProjectDetailPage() {
  const navigation = useNavigation<DetailNavProp>();
  const route = useRoute<RouteProp<RootStackParamList, 'ProjectDetail'>>();
  const { projectId, tab: initialTab } = route.params;
  const insets = useSafeAreaInsets();
  const { isDarkColorScheme } = useColorScheme();
  const iconFg = isDarkColorScheme ? '#f8fafc' : '#0f172a';
  const { refreshDueCount } = useDueCount();

  const cacheKey = `project:${projectId}`;
  const tabKey = `projectTab:${projectId}`;
  const cached = getCached<ProjectDetailCache>(cacheKey);

  const [project, setProject] = useState<ProjectSummary | null>(() => cached?.project ?? null);
  const [documents, setDocuments] = useState<DocumentItem[]>(() => cached?.documents ?? []);
  const [profile, setProfile] = useState<MemoryProfileDetail | null>(() => cached?.profile ?? null);
  const [cards, setCards] = useState<FlashcardItem[]>(() => cached?.cards ?? []);
  const [cardJob, setCardJob] = useState<CardGenerationJobItem | null>(() => cached?.cardJob ?? null);
  const [cardElapsedSec, setCardElapsedSec] = useState(0);
  const [chatHistories, setChatHistories] = useState<ProjectChatHistoryItem[]>(
    () => cached?.chatHistories ?? []
  );
  const [quizzes, setQuizzes] = useState<ProjectDetailCache['quizzes']>(
    () => cached?.quizzes ?? []
  );
  const [stats, setStats] = useState(() => cached?.stats ?? { cardCount: 0, dueCount: 0 });
  const [tab, setTab] = useState<string>(
    () => initialTab ?? getCached<string>(tabKey) ?? 'profile'
  );
  const [loading, setLoading] = useState(() => !cached);
  const [generatingQuiz, setGeneratingQuiz] = useState(false);
  const [generatingCards, setGeneratingCards] = useState(false);
  const [evaluatingCoverage, setEvaluatingCoverage] = useState(false);
  const [exportingApkg, setExportingApkg] = useState(false);

  const [quizCount, setQuizCount] = useState<number | 'auto'>('auto');
  const [quizMode, setQuizMode] = useState<'diagnostic' | 'weak_focus' | 'practice'>('practice');
  const [focusTopic, setFocusTopic] = useState('');
  const [cardsSubView, setCardsSubView] = useState<'list' | 'history'>('list');
  const [cardSearch, setCardSearch] = useState('');

  const [previewDoc, setPreviewDoc] = useState<PreviewDocumentData | null>(null);
  const [editingDoc, setEditingDoc] = useState<EditableDocumentData | null>(null);
  const [loadingDocId, setLoadingDocId] = useState<string | null>(null);
  const [activeChatHistory, setActiveChatHistory] = useState<ProjectChatHistoryItem | null>(null);
  const [error, setError] = useState('');

  const openDocumentModal = useCallback(
    async (docId: string, target: 'view' | 'edit') => {
      if (loadingDocId) return;
      setLoadingDocId(docId);
      setError('');
      try {
        const res = await api.previewDocument(projectId, docId);
        const data = {
          id: res.id,
          filename: res.filename,
          markdownContent: res.markdownContent,
        };
        if (target === 'edit') {
          setEditingDoc(data);
        } else {
          setPreviewDoc(data);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : '加载文档失败');
      } finally {
        setLoadingDocId(null);
      }
    },
    [loadingDocId, projectId]
  );

  const handleTabChange = useCallback(
    (nextTab: string) => {
      setTab(nextTab);
      setCached(tabKey, nextTab);
    },
    [tabKey]
  );

  const loadAll = useCallback(async () => {
    try {
      const [detail, quizList, cardList, jobRes, chatRes] = await Promise.all([
        api.getProject(projectId),
        api.listQuizzes(projectId),
        api.listProjectCards(projectId),
        api.getCardGenJob(projectId).catch(() => ({ job: null })),
        api.listProjectChatHistories(projectId).catch(() => ({ histories: [] })),
      ]);

      setProject(detail.project);
      setDocuments(detail.documents);
      setProfile(detail.memoryProfile);
      setStats(detail.stats);
      setQuizzes(quizList.quizzes);
      setCards(cardList.cards);
      setCardJob(jobRes.job);
      setChatHistories(chatRes.histories);

      setCached<ProjectDetailCache>(cacheKey, {
        project: detail.project,
        documents: detail.documents,
        profile: detail.memoryProfile,
        stats: detail.stats,
        quizzes: quizList.quizzes,
        cards: cardList.cards,
        cardJob: jobRes.job,
        chatHistories: chatRes.histories,
      });

      if (detail.memoryProfile) {
        setQuizMode((prev) => (prev === 'practice' ? 'weak_focus' : prev));
      }
      void refreshDueCount();
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载项目失败');
    } finally {
      setLoading(false);
    }
  }, [projectId, cacheKey, refreshDueCount]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const isCardJobGenerating = cardJob?.status === 'generating';

  useEffect(() => {
    if (!isCardJobGenerating) return;
    const timer = setInterval(() => {
      api
        .getCardGenJob(projectId)
        .then((res) => {
          setCardJob(res.job);
          if (res.job && res.job.status !== 'generating') {
            invalidateCached('projects');
            void loadAll();
          }
        })
        .catch(() => {});
    }, 1000);
    return () => clearInterval(timer);
  }, [isCardJobGenerating, projectId, loadAll]);

  useEffect(() => {
    if (!cardJob || cardJob.status !== 'generating') {
      setCardElapsedSec(0);
      return;
    }
    const startMs = Date.parse(cardJob.createdAt) || Date.now();
    const update = () => setCardElapsedSec(Math.max(0, Math.round((Date.now() - startMs) / 1000)));
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [cardJob]);

  const confirmAction = (title: string, msg: string, onConfirm: () => Promise<void>) => {
    if (Platform.OS === 'web') {
      if (window.confirm(msg)) void onConfirm();
      return;
    }
    Alert.alert(title, msg, [
      { text: '取消', style: 'cancel' },
      { text: '确定', style: 'destructive', onPress: () => void onConfirm() },
    ]);
  };

  const handleStartQuiz = async (overrideMode?: 'diagnostic' | 'weak_focus' | 'practice') => {
    setGeneratingQuiz(true);
    setError('');
    try {
      const effectiveMode = !profile ? 'diagnostic' : (overrideMode ?? quizMode);
      const res = await api.createQuiz(projectId, {
        mode: effectiveMode,
        ...(typeof quizCount === 'number' ? { questionCount: quizCount } : {}),
        focusTopic: focusTopic.trim() || undefined,
      });
      invalidateCached(cacheKey);
      navigation.navigate('QuizRunner', { projectId, sessionId: res.session.id });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'AI 出题失败');
    } finally {
      setGeneratingQuiz(false);
    }
  };

  const handleGenerateCards = async () => {
    setGeneratingCards(true);
    setError('');
    try {
      const res = await api.generateCards(projectId, {
        preferWeak: true,
        cardTypes: ['basic', 'cloze'],
      });
      setCardJob(res.job);
      invalidateCached('projects');
      handleTabChange('cards');
    } catch (err) {
      setError(err instanceof Error ? err.message : '生成卡片失败');
    } finally {
      setGeneratingCards(false);
    }
  };

  const handleExportApkg = async () => {
    if (exportingApkg) return;
    setExportingApkg(true);
    setError('');
    try {
      const safeTitle = (project?.title || 'qcard').replace(/[^\w\u4e00-\u9fa5-]+/g, '_');
      await downloadProtectedFile(
        buildApiUrl(`/projects/${projectId}/cards/export.apkg`),
        `${safeTitle}.apkg`,
        getAuthHeaders(),
        Platform.OS === 'web' && !getServerUrl()
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : '导出 .apkg 失败');
    } finally {
      setExportingApkg(false);
    }
  };

  const handleReevaluateCoverage = async () => {
    setEvaluatingCoverage(true);
    setError('');
    try {
      const res = await api.evaluateProjectCoverage(projectId);
      setProfile((prev) =>
        prev
          ? {
              ...prev,
              diagnosticCoverage: res.diagnosticCoverage,
              coverageNote: res.coverageNote,
            }
          : prev
      );
      invalidateCached('projects');
      void loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : '摸底覆盖率评估失败');
    } finally {
      setEvaluatingCoverage(false);
    }
  };

  const filteredCards = useMemo(() => {
    const kw = cardSearch.trim().toLowerCase();
    if (!kw) return cards;
    return cards.filter(
      (c) =>
        c.conceptName.toLowerCase().includes(kw) ||
        c.front.toLowerCase().includes(kw) ||
        c.back.toLowerCase().includes(kw)
    );
  }, [cards, cardSearch]);

  const activeAgentQuiz = quizzes.find((q) => q.status === 'generating' || q.status === 'grading');
  const topPadding = Platform.OS === 'web' ? 24 : Math.max(insets.top + 12, 20);

  if (loading) {
    return (
      <View className="flex-1 bg-background">
        <View className="p-6 max-w-4xl self-center w-full gap-4">
          <Skeleton className="h-5 w-28" />
          <Skeleton className="h-8 w-56" />
          <Skeleton className="h-10 w-full rounded-xl" />
          <Skeleton className="h-64 w-full rounded-2xl" />
        </View>
      </View>
    );
  }

  if (!project) {
    return (
      <View className="flex-1 bg-background items-center justify-center p-6 gap-4">
        <Text className="text-base text-muted-foreground">项目不存在或无权访问</Text>
        <Button variant="outline" onPress={() => navigation.navigate('MainTabs', { screen: 'Projects' })}>
          返回项目库
        </Button>
      </View>
    );
  }

  return (
    <View className="flex-1 bg-background flex-row">
      <KeyboardAvoidingContainer className="flex-1 min-w-0">
        <ScrollView
          className="flex-1"
          contentContainerStyle={{
            paddingTop: topPadding,
            paddingBottom: Math.max(insets.bottom + 24, 36),
            paddingHorizontal: 16,
          }}
          keyboardDismissMode="interactive"
          keyboardShouldPersistTaps="handled"
        >
        <View className="w-full max-w-5xl self-center gap-5">
          {/* Header with Back Button */}
          <View className="gap-3">
            <Pressable
              onPress={() => navigation.navigate('MainTabs', { screen: 'Projects' })}
              className="flex-row items-center gap-1 self-start py-1"
            >
              <ArrowLeft size={15} color="#64748b" />
              <Text className="text-xs text-muted-foreground">返回项目库</Text>
            </Pressable>

            <View className="flex-row flex-wrap items-start justify-between gap-3">
              <View className="flex-1 min-w-[200px] gap-1">
                <Text className="text-2xl font-bold text-foreground tracking-tight">
                  {project.title}
                </Text>
                {Boolean(project.description) && (
                  <Text className="text-sm text-muted-foreground">{project.description}</Text>
                )}
              </View>

              <View className="flex-row flex-wrap gap-2">
                {stats.dueCount > 0 ? (
                  <Button
                    onPress={() =>
                      navigation.navigate('MainTabs', {
                        screen: 'Review',
                        params: { projectId, scope: 'due' },
                      })
                    }
                  >
                    <View className="flex-row items-center gap-1.5">
                      <Layers2 size={16} color="#ffffff" />
                      <Text className="text-xs font-semibold text-primary-foreground">
                        复习到期卡片 ({stats.dueCount})
                      </Text>
                    </View>
                  </Button>
                ) : stats.cardCount > 0 ? (
                  <Button
                    onPress={() =>
                      navigation.navigate('MainTabs', {
                        screen: 'Review',
                        params: { projectId, scope: 'all' },
                      })
                    }
                  >
                    <View className="flex-row items-center gap-1.5">
                      <Layers2 size={16} color="#ffffff" />
                      <Text className="text-xs font-semibold text-primary-foreground">
                        学习项目卡片 ({stats.cardCount})
                      </Text>
                    </View>
                  </Button>
                ) : null}

                {stats.dueCount > 0 && stats.cardCount > stats.dueCount && (
                  <Button
                    variant="outline"
                    onPress={() =>
                      navigation.navigate('MainTabs', {
                        screen: 'Review',
                        params: { projectId, scope: 'all' },
                      })
                    }
                  >
                    <View className="flex-row items-center gap-1.5">
                      <Play size={14} color={iconFg} />
                      <Text className="text-xs font-medium text-foreground">
                        自由练习全部 ({stats.cardCount})
                      </Text>
                    </View>
                  </Button>
                )}

                {documents.length > 0 && (
                  <Button variant="outline" onPress={() => handleTabChange('quiz')}>
                    <View className="flex-row items-center gap-1.5">
                      <BrainCircuit size={14} color={iconFg} />
                      <Text className="text-xs font-medium text-foreground">做题测验</Text>
                    </View>
                  </Button>
                )}

                {stats.cardCount > 0 && (
                  <Button
                    variant="outline"
                    disabled={exportingApkg}
                    onPress={() => void handleExportApkg()}
                  >
                    <View className="flex-row items-center gap-1.5">
                      <Download size={14} color={iconFg} />
                      <Text className="text-xs font-medium text-foreground">
                        {exportingApkg ? '导出中...' : '导出 .apkg'}
                      </Text>
                    </View>
                  </Button>
                )}
              </View>
            </View>
          </View>

          {activeAgentQuiz && (
            <Pressable
              onPress={() =>
                navigation.navigate('QuizRunner', { projectId, sessionId: activeAgentQuiz.id })
              }
            >
              <Card className="border-primary/40 bg-primary/5">
                <CardContent className="p-4 flex-row items-center justify-between gap-3">
                  <View className="flex-row items-center gap-2.5 flex-1">
                    <Sparkles size={16} color="#0284c7" />
                    <Text className="text-sm font-medium text-foreground flex-1">
                      {activeAgentQuiz.status === 'grading'
                        ? '正在批改并更新档案 · 点击查看'
                        : '正在出题中 · 点击查看进度'}
                    </Text>
                  </View>
                  <Badge>{activeAgentQuiz.status === 'grading' ? '批改中' : '出题中'}</Badge>
                </CardContent>
              </Card>
            </Pressable>
          )}

          {Boolean(error) && (
            <View className="rounded-xl bg-red-50 border border-red-200 dark:bg-red-950/40 dark:border-red-800/70 px-4 py-3 flex-row items-start gap-2">
              <AlertTriangle size={16} color="#dc2626" />
              <Text className="text-sm text-red-800 dark:text-red-300 flex-1">{error}</Text>
            </View>
          )}

          <Tabs value={tab} onValueChange={handleTabChange}>
            <TabsList>
              <TabsTrigger value="profile">记忆档案</TabsTrigger>
              <TabsTrigger value="docs">{`资料库 (${documents.length})`}</TabsTrigger>
              <TabsTrigger value="quiz">做题模式</TabsTrigger>
              <TabsTrigger value="cards">{`Anki 卡 (${stats.cardCount})`}</TabsTrigger>
              <TabsTrigger value="chats">{`历史对话 (${chatHistories.length})`}</TabsTrigger>
            </TabsList>

            {/* Tab 1: Memory Profile */}
            <TabsContent value="profile" className="gap-4">
              {documents.length === 0 ? (
                <Card>
                  <CardHeader>
                    <CardTitle>上传学习资料</CardTitle>
                    <CardDescription>
                      支持 .docx、.md、.pdf、.txt 与含图 .zip
                    </CardDescription>
                  </CardHeader>
                  <CardContent>
                    <MaterialUploader
                      projectId={projectId}
                      onUploaded={loadAll}
                      onError={setError}
                    />
                  </CardContent>
                </Card>
              ) : !profile ? (
                <Card className="border-primary/30 bg-primary/5">
                  <CardHeader>
                    <View className="flex-row items-center gap-2">
                      <Sparkles size={18} color="#0284c7" />
                      <CardTitle>开始摸底测验</CardTitle>
                    </View>
                    <CardDescription>
                      已导入 {documents.length} 份资料，完成测验后将评估各知识点掌握度。
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="flex-row flex-wrap items-center gap-2">
                    <Button disabled={generatingQuiz} onPress={() => void handleStartQuiz('diagnostic')}>
                      <View className="flex-row items-center gap-1.5">
                        <BrainCircuit size={16} color="#ffffff" />
                        <Text className="text-xs font-semibold text-primary-foreground">
                          {generatingQuiz
                            ? 'AI 正在结合资料出题...'
                            : quizCount === 'auto'
                              ? '开始首次摸底 (AI 智能题量)'
                              : `开始首次摸底 (${quizCount} 题)`}
                        </Text>
                      </View>
                    </Button>
                    {(['auto', 4, 6, 8] as const).map((n) => (
                      <Button
                        key={String(n)}
                        size="sm"
                        variant={quizCount === n ? 'default' : 'outline'}
                        onPress={() => setQuizCount(n)}
                      >
                        {n === 'auto' ? 'AI 智能' : `${n} 题`}
                      </Button>
                    ))}
                  </CardContent>
                </Card>
              ) : (
                <View className="gap-4">
                  <Card>
                    <CardHeader>
                      <View className="flex-row items-center justify-between gap-2">
                        <CardTitle className="flex-1 min-w-0">
                          {`记忆档案 v${profile.version}`}
                        </CardTitle>
                        <Text className="text-2xl font-bold text-primary shrink-0">
                          {profile.overallMastery}%
                        </Text>
                      </View>
                      <CardDescription className="mt-1">{profile.summary}</CardDescription>
                    </CardHeader>
                    <CardContent className="gap-4">
                      <Progress value={profile.overallMastery} />
                      <DiagnosticCoverageBar
                        coverage={profile.diagnosticCoverage ?? 0}
                        note={profile.coverageNote}
                        evaluating={evaluatingCoverage}
                        onReevaluate={() => void handleReevaluateCoverage()}
                      />
                      <View className="flex-row flex-wrap gap-2">
                        <Button
                          size="sm"
                          disabled={generatingQuiz}
                          onPress={() => void handleStartQuiz('weak_focus')}
                        >
                          针对薄弱项强化训练
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={generatingCards || isCardJobGenerating}
                          onPress={() => void handleGenerateCards()}
                        >
                          {generatingCards || isCardJobGenerating
                            ? 'AI 制卡中...'
                            : '基于记忆档案智能制卡'}
                        </Button>
                      </View>
                    </CardContent>
                  </Card>

                  <View className="gap-2.5">
                    <Text className="text-sm font-semibold text-foreground">
                      知识点掌握明细 ({profile.concepts.length})
                    </Text>
                    {profile.concepts.map((c, idx) => {
                      const st = statusLabels[c.status] ?? statusLabels.unassessed;
                      return (
                        <Card key={`${c.name}-${idx}`}>
                          <CardContent className="p-3.5 gap-2">
                            <View className="flex-row items-center justify-between gap-2">
                              <Text className="text-sm font-medium text-foreground flex-1">
                                {c.name}
                              </Text>
                              <Badge variant={st.variant}>{st.label}</Badge>
                              <Text className="text-xs font-semibold text-primary">
                                {c.mastery}%
                              </Text>
                            </View>
                            <Progress value={c.mastery} />
                            {Boolean(c.description) && (
                              <Text className="text-xs text-muted-foreground">
                                {c.description}
                              </Text>
                            )}
                            {c.misconceptions.length > 0 && (
                              <Text className="text-xs text-amber-700 dark:text-amber-400">
                                易错点：{c.misconceptions.join('；')}
                              </Text>
                            )}
                          </CardContent>
                        </Card>
                      );
                    })}
                  </View>
                </View>
              )}
            </TabsContent>

            {/* Tab 2: Materials */}
            <TabsContent value="docs" className="gap-4">
              <MaterialUploader
                projectId={projectId}
                compact
                onUploaded={loadAll}
                onError={setError}
              />

              <View className="flex-row items-center justify-between gap-2">
                <Text className="text-xs text-muted-foreground">
                  {documents.length > 0
                    ? `共 ${documents.length} 份资料，支持在线查看与编辑公式`
                    : '也可直接新建 Markdown 笔记，支持公式所见即所得'}
                </Text>
                <Button
                  size="sm"
                  variant="outline"
                  onPress={() =>
                    setEditingDoc({
                      filename: '新建笔记.md',
                      markdownContent: '',
                    })
                  }
                >
                  <View className="flex-row items-center gap-1.5">
                    <FilePlus2 size={14} color="#0284c7" />
                    <Text className="text-xs font-medium text-foreground">新建 Markdown</Text>
                  </View>
                </Button>
              </View>

              {documents.length === 0 ? (
                <Card className="border-dashed">
                  <CardContent className="py-8 items-center">
                    <Text className="text-sm text-muted-foreground">暂无上传资料</Text>
                  </CardContent>
                </Card>
              ) : (
                <View className="gap-2.5">
                  {documents.map((doc) => {
                    const isBusy = loadingDocId === doc.id;
                    return (
                      <Card key={doc.id}>
                        <CardContent className="p-3.5 flex-row items-center justify-between gap-2.5">
                          <View className="flex-row items-center gap-2.5 flex-1 min-w-0">
                            <FileText size={17} color="#0284c7" />
                            <View className="flex-1 min-w-0">
                              <Text className="text-sm font-medium text-foreground" numberOfLines={1}>
                                {doc.filename}
                              </Text>
                              <Text className="text-xs text-muted-foreground">
                                {doc.charCount.toLocaleString()} 字 ·{' '}
                                {Math.max(1, Math.round(doc.fileSize / 1024))} KB
                              </Text>
                            </View>
                          </View>
                          <View className="flex-row items-center gap-1.5 shrink-0">
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={Boolean(loadingDocId)}
                              onPress={() => void openDocumentModal(doc.id, 'view')}
                            >
                              {isBusy ? '加载中...' : '查看'}
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={Boolean(loadingDocId)}
                              onPress={() => void openDocumentModal(doc.id, 'edit')}
                            >
                              <View className="flex-row items-center gap-1">
                                <Pencil size={12} color="#0284c7" />
                                <Text className="text-xs font-medium text-foreground">编辑</Text>
                              </View>
                            </Button>
                            <Pressable
                              onPress={() =>
                                confirmAction(
                                  '删除资料',
                                  `确定删除资料「${doc.filename}」吗？`,
                                  async () => {
                                    await api.deleteDocument(projectId, doc.id);
                                    invalidateCached('projects');
                                    await loadAll();
                                  }
                                )
                              }
                              className="p-2 rounded-lg dark:active:bg-red-950/40 active:bg-red-50"
                            >
                              <Trash2 size={15} color="#94a3b8" />
                            </Pressable>
                          </View>
                        </CardContent>
                      </Card>
                    );
                  })}
                </View>
              )}
            </TabsContent>

            {/* Tab 3: Quiz Mode */}
            <TabsContent value="quiz" className="gap-4">
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">发起 AI 测验</CardTitle>
                  <CardDescription>
                    结合资料库内容与当前记忆档案动态生成综合练习或薄弱项专练。
                  </CardDescription>
                </CardHeader>
                <CardContent className="gap-4">
                  <View className="flex-row flex-wrap gap-2">
                    {[
                      { id: 'diagnostic' as const, label: '全面摸底' },
                      { id: 'weak_focus' as const, label: '薄弱项强化' },
                      { id: 'practice' as const, label: '综合练习' },
                    ].map((opt) => (
                      <Button
                        key={opt.id}
                        size="sm"
                        variant={quizMode === opt.id ? 'default' : 'outline'}
                        onPress={() => setQuizMode(opt.id)}
                      >
                        {opt.label}
                      </Button>
                    ))}
                  </View>

                  <View className="flex-row flex-wrap items-center gap-2">
                    <Text className="text-xs text-muted-foreground">题量：</Text>
                    {(['auto', 3, 6, 10] as const).map((n) => (
                      <Button
                        key={String(n)}
                        size="sm"
                        variant={quizCount === n ? 'default' : 'outline'}
                        onPress={() => setQuizCount(n)}
                      >
                        {n === 'auto' ? 'AI 智能' : `${n} 题`}
                      </Button>
                    ))}
                  </View>

                  <Input
                    value={focusTopic}
                    onChangeText={setFocusTopic}
                    placeholder="可选：指定侧重知识点或章节（例如：锁存器与触发器对比）"
                  />

                  <Button
                    disabled={generatingQuiz || documents.length === 0}
                    onPress={() => void handleStartQuiz()}
                  >
                    {generatingQuiz
                      ? '正在出题中...'
                      : documents.length === 0
                        ? '请先在资料库上传学习资料'
                        : quizCount === 'auto'
                          ? '生成并开始测验 (AI 智能题量)'
                          : `生成并开始测验 (${quizCount} 题)`}
                  </Button>
                </CardContent>
              </Card>

              <View className="gap-2.5">
                <Text className="text-sm font-semibold text-foreground">
                  历史测验记录 ({quizzes.length})
                </Text>
                {quizzes.length === 0 ? (
                  <Card className="border-dashed">
                    <CardContent className="py-8 items-center">
                      <Text className="text-xs text-muted-foreground">尚未发起过测验</Text>
                    </CardContent>
                  </Card>
                ) : (
                  quizzes.map((q) => (
                    <Card key={q.id}>
                      <Pressable
                        onPress={() =>
                          navigation.navigate('QuizRunner', { projectId, sessionId: q.id })
                        }
                      >
                        <CardContent className="p-3.5 flex-row items-center justify-between gap-2">
                          <View className="flex-1 min-w-0 gap-1">
                            <View className="flex-row items-center gap-2">
                              <Badge variant={q.status === 'completed' ? 'success' : 'secondary'}>
                                {q.status === 'completed'
                                  ? `${Math.round(q.score ?? 0)} 分`
                                  : q.status === 'generating'
                                    ? '出题中'
                                    : q.status === 'grading'
                                      ? '批改中'
                                      : q.status === 'failed'
                                        ? '失败'
                                        : '作答中'}
                              </Badge>
                              <Text className="text-xs text-muted-foreground">
                                {q.status === 'generating' && q.questionCount === 0
                                  ? 'AI 规划题量中'
                                  : `${q.questionCount} 题`}{' '}
                                · {new Date(q.createdAt).toLocaleString('zh-CN')}
                              </Text>
                            </View>
                            {Boolean(q.aiFeedback) && (
                              <Text className="text-xs text-muted-foreground" numberOfLines={1}>
                                {q.aiFeedback}
                              </Text>
                            )}
                          </View>
                          <Pressable
                            onPress={() =>
                              confirmAction('删除测验', '确定删除这条测验记录吗？', async () => {
                                await api.deleteQuiz(q.id);
                                invalidateCached(`quiz:${q.id}`);
                                await loadAll();
                              })
                            }
                            className="p-1.5 rounded-lg dark:active:bg-red-950/40 active:bg-red-50"
                          >
                            <Trash2 size={15} color="#94a3b8" />
                          </Pressable>
                        </CardContent>
                      </Pressable>
                    </Card>
                  ))
                )}
              </View>
            </TabsContent>

            {/* Tab 4: Anki Cards */}
            <TabsContent value="cards" className="gap-4">
              <View className="flex-row flex-wrap items-center justify-between gap-2">
                <View className="flex-row rounded-lg border border-border bg-secondary/60 p-0.5">
                  <Pressable
                    onPress={() => setCardsSubView('list')}
                    className={cn(
                      'px-3 py-1.5 rounded-md flex-row items-center gap-1',
                      cardsSubView === 'list' ? 'bg-card' : ''
                    )}
                  >
                    <Layers size={14} color={cardsSubView === 'list' ? iconFg : '#64748b'} />
                    <Text className="text-xs font-medium text-foreground">
                      卡片库 ({cards.length})
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={() => setCardsSubView('history')}
                    className={cn(
                      'px-3 py-1.5 rounded-md flex-row items-center gap-1',
                      cardsSubView === 'history' ? 'bg-card' : ''
                    )}
                  >
                    <History size={14} color={cardsSubView === 'history' ? iconFg : '#64748b'} />
                    <Text className="text-xs font-medium text-foreground">复习历史</Text>
                  </Pressable>
                </View>

                {cards.length > 0 && (
                  <Button
                    size="sm"
                    onPress={() =>
                      navigation.navigate('MainTabs', {
                        screen: 'Review',
                        params: { projectId, scope: stats.dueCount > 0 ? 'due' : 'all' },
                      })
                    }
                  >
                    {stats.dueCount > 0
                      ? `复习到期 (${stats.dueCount})`
                      : `自由练习全部 (${cards.length})`}
                  </Button>
                )}
              </View>

              {cardsSubView === 'history' ? (
                <AnkiReviewHistory projectId={projectId} />
              ) : (
                <View className="gap-4">
                  <Card>
                    <CardContent className="p-4 flex-row flex-wrap items-center justify-between gap-3">
                      <View className="flex-1 min-w-[200px] gap-0.5">
                        <Text className="text-sm font-medium text-foreground">智能制卡</Text>
                        <Text className="text-xs text-muted-foreground">
                          根据当前掌握度与错题自动生成记忆卡。
                        </Text>
                      </View>
                      <Button
                        disabled={generatingCards || isCardJobGenerating || !profile}
                        onPress={() => void handleGenerateCards()}
                      >
                        <View className="flex-row items-center gap-1.5">
                          <Sparkles size={14} color="#ffffff" />
                          <Text className="text-xs font-semibold text-primary-foreground">
                            {generatingCards || isCardJobGenerating
                              ? '正在生成卡片...'
                              : profile
                                ? '智能生成 Anki 卡'
                                : '请先完成摸底测验'}
                          </Text>
                        </View>
                      </Button>
                    </CardContent>
                  </Card>

                  {cardJob && cardJob.status === 'generating' && (
                    <Card className="border-primary/30 bg-primary/5">
                      <CardHeader className="pb-3">
                        <View className="flex-row items-center justify-between gap-2">
                          <View className="flex-row items-center gap-2 flex-1">
                            <Bot size={18} color="#0284c7" />
                            <CardTitle className="text-base">
                              正在生成卡片 ({cardElapsedSec}s)
                            </CardTitle>
                          </View>
                          <Badge>
                            {cardJob.plannedCount > 0
                              ? `${cardJob.createdCount}/${cardJob.plannedCount}`
                              : '规划中'}
                          </Badge>
                        </View>
                      </CardHeader>
                      <CardContent>
                        <AgentTimeline logs={cardJob.generationLogs} />
                      </CardContent>
                    </Card>
                  )}

                  {cards.length > 0 && (
                    <View className="relative justify-center">
                      <View className="absolute left-3 z-10">
                        <Search size={14} color="#64748b" />
                      </View>
                      <Input
                        value={cardSearch}
                        onChangeText={setCardSearch}
                        placeholder="搜索卡片正面、背面或知识点..."
                        className="pl-8"
                      />
                    </View>
                  )}

                  {filteredCards.map((card) => (
                    <Card key={card.id} className={cn(card.suspended && 'opacity-60')}>
                      <CardContent className="p-4 gap-2.5">
                        <View className="flex-row items-center justify-between gap-2">
                          <View className="flex-row flex-wrap items-center gap-1.5 flex-1">
                            <Badge variant="outline">{card.conceptName}</Badge>
                            <Badge variant="secondary">
                              {card.cardType === 'cloze' ? 'Cloze' : '问答'}
                            </Badge>
                            {card.suspended && <Badge variant="warning">已暂停</Badge>}
                          </View>
                          <View className="flex-row items-center gap-1.5">
                            <Button
                              size="sm"
                              variant="outline"
                              onPress={() =>
                                void api
                                  .updateCard(card.id, { suspended: !card.suspended })
                                  .then(() => loadAll())
                              }
                            >
                              {card.suspended ? '恢复' : '暂停'}
                            </Button>
                            <Pressable
                              onPress={() =>
                                confirmAction('删除卡片', '确定删除这张记忆卡吗？', async () => {
                                  await api.deleteCard(card.id);
                                  invalidateCached('projects');
                                  await loadAll();
                                })
                              }
                              className="p-1.5 rounded-lg dark:active:bg-red-950/40 active:bg-red-50"
                            >
                              <Trash2 size={15} color="#94a3b8" />
                            </Pressable>
                          </View>
                        </View>
                        <RichContent
                          text={card.front}
                          clozeMode={card.cardType === 'cloze' ? 'revealed' : 'none'}
                        />
                        <View className="border-t border-border pt-2">
                          <RichContent text={card.back} />
                        </View>
                      </CardContent>
                    </Card>
                  ))}
                </View>
              )}
            </TabsContent>

            {/* Tab 5: Chat Histories */}
            <TabsContent value="chats" className="gap-3">
              {chatHistories.length === 0 ? (
                <Card className="border-dashed">
                  <CardContent className="py-10 items-center gap-2">
                    <MessageSquare size={26} color="#94a3b8" />
                    <Text className="text-sm font-medium text-foreground">暂无做题拓展对话记录</Text>
                    <Text className="text-xs text-muted-foreground">
                      在测验批改结果中点击「追问 AI」，对话会保留在这里方便随时复习。
                    </Text>
                  </CardContent>
                </Card>
              ) : (
                chatHistories.map((item) => (
                  <Card key={item.questionId}>
                    <Pressable onPress={() => setActiveChatHistory(item)}>
                      <CardContent className="p-4 gap-2">
                        <View className="flex-row items-center justify-between gap-2">
                          <Badge variant="outline">{item.question.conceptName}</Badge>
                          <Text className="text-xs text-muted-foreground">
                            {item.messageCount} 条消息
                          </Text>
                        </View>
                        <RichContent text={item.question.prompt} />
                        {Boolean(item.lastAssistantPreview || item.lastUserPreview) && (
                          <Text className="text-xs text-muted-foreground" numberOfLines={2}>
                            最近内容：{item.lastAssistantPreview || item.lastUserPreview}
                          </Text>
                        )}
                      </CardContent>
                    </Pressable>
                  </Card>
                ))
              )}
            </TabsContent>
          </Tabs>
        </View>
      </ScrollView>
      </KeyboardAvoidingContainer>

      {/* Document Preview + Selection-to-Card Modal */}
      <DocumentPreviewModal
        visible={Boolean(previewDoc)}
        doc={previewDoc}
        projectId={projectId}
        projectTitle={project?.title}
        onClose={() => setPreviewDoc(null)}
        onEdit={(docToEdit) => {
          setPreviewDoc(null);
          setEditingDoc({
            id: docToEdit.id,
            filename: docToEdit.filename,
            markdownContent: docToEdit.markdownContent,
          });
        }}
        onCardsMutated={() => {
          invalidateCached('projects');
          invalidateCached(`project:${projectId}`);
          void loadAll();
          void refreshDueCount();
        }}
        onOpenProjectCards={() => handleTabChange('cards')}
        onStartReview={() =>
          navigation.navigate('MainTabs', {
            screen: 'Review',
            params: { projectId, scope: 'due' },
          })
        }
      />

      {/* Document WYSIWYG Markdown + Math Editor Modal */}
      <DocumentEditorModal
        visible={Boolean(editingDoc)}
        doc={editingDoc}
        projectId={projectId}
        onClose={() => setEditingDoc(null)}
        onSaved={() => {
          void loadAll();
        }}
      />

      {/* Follow-up Chat Modal / Drawer */}
      <SlideSheetModal
        visible={Boolean(activeChatHistory)}
        onRequestClose={() => setActiveChatHistory(null)}
        contentStyle={{
          paddingTop: Platform.OS === 'android' ? insets.top : 0,
          paddingBottom: insets.bottom,
        }}
      >
        {activeChatHistory && (
          <QuestionFollowUpChat
            projectId={projectId}
            question={activeChatHistory.question as unknown as QuizQuestionItem}
            questionIndex={1}
            onClose={() => {
              setActiveChatHistory(null);
              void loadAll();
            }}
          />
        )}
      </SlideSheetModal>
    </View>
  );
}
