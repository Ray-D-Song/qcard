import type { QuestionFollowUpMessage } from '@qcard/shared';
import {
  useFocusEffect,
  useNavigation,
  useRoute,
  type CompositeNavigationProp,
  type RouteProp,
} from '@react-navigation/native';
import type { BottomTabNavigationProp } from '@react-navigation/bottom-tabs';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  ScrollView,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  BookOpen,
  Check,
  ChevronDown,
  Globe,
  History,
  MessageSquarePlus,
  X,
} from 'lucide-react-native';
import { ChatComposer, useChatImageAttachments } from '~/components/ChatComposer';
import { MessageBubble } from '~/components/ChatMessageBubble';
import { ChatThreadSidebar } from '~/components/ChatThreadSidebar';
import { QuestionFollowUpChat } from '~/components/FollowUpChat';
import { ImageLightbox } from '~/components/ImageLightbox';
import { InlineCreatedCards } from '~/components/InlineCreatedCards';
import { SlideSheetModal } from '~/components/ui/animated-panels';
import { KeyboardAvoidingContainer, useKeyboardShow } from '~/components/ui/keyboard-avoiding';
import { Button } from '~/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '~/components/ui/dialog';
import { Text } from '~/components/ui/text';
import { useAuth } from '~/hooks/useAuth';
import { useColorScheme } from '~/hooks/useColorScheme';
import { useDueCount } from '~/hooks/useDueCount';
import {
  api,
  type ChatThreadItem,
  type GlobalChatMessageItem,
  type ProjectChatHistoryItem,
  type ProjectSummary,
} from '~/lib/api';
import { getCached, invalidateCached, setCached } from '~/lib/cache';
import type { MainTabParamList, RootStackParamList } from '~/lib/navigation';
import { cn } from '~/lib/utils';

type ChatNavProp = CompositeNavigationProp<
  BottomTabNavigationProp<MainTabParamList, 'Chat'>,
  NativeStackNavigationProp<RootStackParamList>
>;

const STARTER_SUGGESTION_CACHE = new Map<string, string[]>();

export function ChatPage() {
  const navigation = useNavigation<ChatNavProp>();
  const route = useRoute<RouteProp<MainTabParamList, 'Chat'>>();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const isWideDesktop = Platform.OS === 'web' && width >= 1024;
  const { capabilities } = useAuth();
  const { isDarkColorScheme } = useColorScheme();
  const { refreshDueCount } = useDueCount();
  const supportsVision = capabilities.supportsVision;
  const suggestionsEnabled = capabilities.followUpSuggestionsEnabled;
  const iconFg = isDarkColorScheme ? '#f8fafc' : '#0f172a';

  const scrollRef = useRef<React.ComponentRef<typeof ScrollView> | null>(null);
  const seenCreatedCardIdsRef = useRef<Set<string>>(new Set());

  const [projects, setProjects] = useState<ProjectSummary[]>(
    () => getCached<ProjectSummary[]>('projects') ?? []
  );
  const [threads, setThreads] = useState<ChatThreadItem[]>(
    () => getCached<ChatThreadItem[]>('chat:threads') ?? []
  );
  const [questionHistories, setQuestionHistories] = useState<ProjectChatHistoryItem[]>(
    () => getCached<ProjectChatHistoryItem[]>('chat:questionHistories') ?? []
  );
  const [activeThreadId, setActiveThreadId] = useState<string | null>(
    () => route.params?.threadId ?? getCached<ChatThreadItem[]>('chat:threads')?.[0]?.id ?? null
  );
  const [activeQuestionHistory, setActiveQuestionHistory] =
    useState<ProjectChatHistoryItem | null>(null);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [messages, setMessages] = useState<GlobalChatMessageItem[]>([]);
  const [loadingThreads, setLoadingThreads] = useState(
    () => getCached<ChatThreadItem[]>('chat:threads') === undefined
  );
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [draft, setDraft] = useState('');
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);
  const [scopePickerOpen, setScopePickerOpen] = useState(false);
  const [historySheetOpen, setHistorySheetOpen] = useState(false);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [loadingSuggestions, setLoadingSuggestions] = useState(false);

  const {
    pendingImages,
    setPendingImages,
    addImageFiles,
    pickAndAddImages,
    removeImage,
  } = useChatImageAttachments(supportsVision, api.uploadChatAsset);

  const activeThread = useMemo(
    () => threads.find((t) => t.id === activeThreadId) ?? null,
    [threads, activeThreadId]
  );

  const activeScopeProject = useMemo(
    () => (selectedProjectId ? projects.find((p) => p.id === selectedProjectId) ?? null : null),
    [projects, selectedProjectId]
  );

  const syncCreatedCardsSideEffects = useCallback(
    (items: GlobalChatMessageItem[]) => {
      let hasNewCards = false;
      const touchedProjects = new Set<string>();
      for (const m of items) {
        for (const card of m.createdCards ?? []) {
          if (card.status === 'pending') continue;
          const sig = `${card.id}:${card.status ?? 'added'}:${card.action ?? 'created'}:${card.front}:${card.back}`;
          if (!seenCreatedCardIdsRef.current.has(sig)) {
            seenCreatedCardIdsRef.current.add(sig);
            hasNewCards = true;
            touchedProjects.add(card.projectId);
          }
        }
      }
      if (hasNewCards) {
        invalidateCached('projects');
        for (const pid of touchedProjects) {
          invalidateCached(`project:${pid}`);
          invalidateCached(`review:${pid}:due`);
          invalidateCached(`review:${pid}:all`);
        }
        invalidateCached('review:all:due');
        invalidateCached('review:all:all');
        void refreshDueCount();
        void api
          .listProjects()
          .then((res) => {
            setProjects(res.projects);
            setCached('projects', res.projects);
          })
          .catch(() => {});
      }
    },
    [refreshDueCount]
  );

  const loadThreadsAndProjects = useCallback(async () => {
    try {
      const [projRes, threadRes, qHistRes] = await Promise.all([
        api.listProjects(),
        api.listChatThreads(),
        api.listAllQuestionChatHistories().catch(() => ({ histories: [] })),
      ]);
      setProjects(projRes.projects);
      setCached('projects', projRes.projects);
      setThreads(threadRes.threads);
      setCached('chat:threads', threadRes.threads);
      setQuestionHistories(qHistRes.histories);
      setCached('chat:questionHistories', qHistRes.histories);

      setActiveThreadId((curr) => {
        if (route.params?.threadId && threadRes.threads.some((t) => t.id === route.params?.threadId)) {
          return route.params.threadId;
        }
        if (curr && threadRes.threads.some((t) => t.id === curr)) return curr;
        return threadRes.threads[0]?.id ?? null;
      });
    } finally {
      setLoadingThreads(false);
    }
  }, [route.params?.threadId]);

  useEffect(() => {
    void loadThreadsAndProjects();
  }, [loadThreadsAndProjects]);

  useFocusEffect(
    useCallback(() => {
      void loadThreadsAndProjects();
    }, [loadThreadsAndProjects])
  );

  const activeThreadIdVal = activeThread?.id;
  const activeThreadProjectId = activeThread?.projectId;
  useEffect(() => {
    if (activeThreadIdVal) {
      setSelectedProjectId(activeThreadProjectId ?? null);
    }
  }, [activeThreadIdVal, activeThreadProjectId]);

  const refreshMessages = useCallback(
    async (threadId: string, signal?: AbortSignal) => {
      const res = await api.listChatMessages(threadId, signal);
      setMessages(res.messages);
      setCached(`chat:msgs:${threadId}`, res.messages);
      for (const m of res.messages) {
        for (const c of m.createdCards ?? []) {
          seenCreatedCardIdsRef.current.add(c.id);
        }
      }
      setThreads((prev) =>
        prev.map((t) =>
          t.id === threadId
            ? {
                ...t,
                title: res.thread.title,
                projectId: res.thread.projectId,
                projectTitle: res.thread.projectTitle,
              }
            : t
        )
      );
      return res.messages;
    },
    []
  );

  useEffect(() => {
    if (!activeThreadId) {
      setMessages([]);
      setLoadingMessages(false);
      return;
    }
    const cached = getCached<GlobalChatMessageItem[]>(`chat:msgs:${activeThreadId}`);
    if (cached) {
      setMessages(cached);
      setLoadingMessages(false);
    } else {
      setMessages([]);
      setLoadingMessages(true);
    }
    const controller = new AbortController();
    refreshMessages(activeThreadId, controller.signal)
      .catch(() => {})
      .finally(() => {
        if (!controller.signal.aborted) setLoadingMessages(false);
      });
    return () => controller.abort();
  }, [activeThreadId, refreshMessages]);

  useEffect(() => {
    if (!suggestionsEnabled || messages.length > 0) {
      setSuggestions([]);
      setLoadingSuggestions(false);
      return;
    }
    const key = selectedProjectId ?? '__global__';
    const cached = STARTER_SUGGESTION_CACHE.get(key);
    if (cached) {
      setSuggestions(cached);
      setLoadingSuggestions(false);
      return;
    }
    const controller = new AbortController();
    setLoadingSuggestions(true);
    api
      .getChatSuggestions(selectedProjectId, controller.signal)
      .then((res) => {
        if (res.disabled) {
          setSuggestions([]);
          return;
        }
        const next =
          res.suggestions.length > 0
            ? res.suggestions
            : ['梳理当前知识库的核心考点框架', '帮我对比几个最容易混淆的概念', '根据重点内容制作 Anki 记忆卡'];
        STARTER_SUGGESTION_CACHE.set(key, next);
        setSuggestions(next);
      })
      .catch((err) => {
        if ((err as { name?: string })?.name === 'AbortError') return;
        setSuggestions([
          '梳理当前知识库的核心考点框架',
          '帮我对比几个最容易混淆的概念',
          '根据重点内容制作 Anki 记忆卡',
        ]);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingSuggestions(false);
      });
    return () => controller.abort();
  }, [suggestionsEnabled, selectedProjectId, messages.length]);

  const generatingMsg = messages.find((m) => m.status === 'generating');
  const isGenerating = Boolean(generatingMsg);

  useEffect(() => {
    if (!isGenerating || !activeThreadId) return;
    const timer = setInterval(() => {
      void refreshMessages(activeThreadId)
        .then((items) => syncCreatedCardsSideEffects(items))
        .catch(() => {});
    }, 1000);
    return () => clearInterval(timer);
  }, [isGenerating, activeThreadId, refreshMessages, syncCreatedCardsSideEffects]);

  useEffect(() => {
    if (!generatingMsg) {
      setElapsedSec(0);
      return;
    }
    const startMs = Date.parse(generatingMsg.createdAt) || Date.now();
    const update = () => setElapsedSec(Math.max(0, Math.round((Date.now() - startMs) / 1000)));
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [generatingMsg]);

  useEffect(() => {
    scrollRef.current?.scrollToEnd({ animated: true });
  }, [messages.length]);

  const handleCreateThread = useCallback(async (projectId: string | null = null) => {
    const res = await api.createChatThread({ projectId });
    setThreads((prev) => {
      const next = [res.thread, ...prev];
      setCached('chat:threads', next);
      return next;
    });
    setActiveQuestionHistory(null);
    setActiveThreadId(res.thread.id);
    setSelectedProjectId(res.thread.projectId);
    setMessages([]);
    setHistorySheetOpen(false);
    return res.thread;
  }, []);

  const handleDeleteThread = async (threadId: string) => {
    await api.deleteChatThread(threadId);
    setThreads((prev) => {
      const next = prev.filter((t) => t.id !== threadId);
      setCached('chat:threads', next);
      if (activeThreadId === threadId) {
        setActiveThreadId(next[0]?.id ?? null);
        setSelectedProjectId(next[0]?.projectId ?? null);
      }
      return next;
    });
  };

  const handleSelectScope = async (projectId: string | null) => {
    setSelectedProjectId(projectId);
    setScopePickerOpen(false);
    if (!activeThreadId) return;
    const proj = projectId ? projects.find((p) => p.id === projectId) : null;
    setThreads((prev) => {
      const next = prev.map((t) =>
        t.id === activeThreadId
          ? { ...t, projectId, projectTitle: proj?.title ?? null }
          : t
      );
      setCached('chat:threads', next);
      return next;
    });
    await api.updateChatThread(activeThreadId, { projectId }).catch(() => {});
  };

  const sendText = useCallback(
    async (rawText: string, explicitImages?: string[]) => {
      const content = rawText.trim();
      const attachedUrls =
        explicitImages ??
        pendingImages
          .map((img) => img.uploadedUrl)
          .filter((u): u is string => Boolean(u));
      if ((!content && attachedUrls.length === 0) || isGenerating) return;

      let targetThreadId = activeThreadId;
      if (!targetThreadId) {
        const created = await handleCreateThread(selectedProjectId);
        targetThreadId = created.id;
      }

      const historyPayload: QuestionFollowUpMessage[] = [
        ...messages
          .filter((m) => m.status === 'completed')
          .map((m) => ({
            role: m.role,
            content: m.content,
            ...(m.images?.length ? { images: m.images } : {}),
          })),
        {
          role: 'user',
          content,
          ...(attachedUrls.length > 0 ? { images: attachedUrls } : {}),
        },
      ];

      setDraft('');
      setPendingImages([]);

      const tempUser: GlobalChatMessageItem = {
        id: `temp-u-${Date.now()}`,
        threadId: targetThreadId,
        projectId: selectedProjectId,
        projectTitle: activeScopeProject?.title ?? null,
        role: 'user',
        status: 'completed',
        content,
        reasoning: '',
        images: attachedUrls,
        createdCards: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      const tempAssistant: GlobalChatMessageItem = {
        id: `temp-a-${Date.now()}`,
        threadId: targetThreadId,
        projectId: selectedProjectId,
        projectTitle: activeScopeProject?.title ?? null,
        role: 'assistant',
        status: 'generating',
        content: '',
        reasoning: '',
        images: [],
        createdCards: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, tempUser, tempAssistant]);

      try {
        const res = await api.sendChatMessage(targetThreadId, {
          projectId: selectedProjectId,
          messages: historyPayload,
        });
        setMessages((prev) => {
          const filtered = prev.filter((m) => m.id !== tempUser.id && m.id !== tempAssistant.id);
          const next = [...filtered, res.userMessage, res.assistantMessage];
          setCached(`chat:msgs:${targetThreadId}`, next);
          return next;
        });
        void api.listChatThreads().then((tRes) => {
          setThreads(tRes.threads);
          setCached('chat:threads', tRes.threads);
        });
      } catch (err) {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === tempAssistant.id
              ? {
                  ...m,
                  status: 'failed',
                  errorMessage: err instanceof Error ? err.message : '发送失败',
                }
              : m
          )
        );
      }
    },
    [
      pendingImages,
      isGenerating,
      activeThreadId,
      selectedProjectId,
      messages,
      activeScopeProject?.title,
      handleCreateThread,
      setPendingImages,
    ]
  );

  const handleSend = () => {
    if (pendingImages.some((i) => i.uploading)) return;
    void sendText(draft);
  };

  const handleConfirmCard = useCallback(
    async (messageId: string, cardId: string) => {
      if (!activeThreadId) return;
      await api.confirmChatCard(activeThreadId, messageId, cardId);
      setMessages((prev) => {
        const next = prev.map((m) => ({
          ...m,
          createdCards: (m.createdCards ?? []).map((c) =>
            c.id === cardId ? { ...c, status: 'added' as const } : c
          ),
        }));
        setCached(`chat:msgs:${activeThreadId}`, next);
        syncCreatedCardsSideEffects(next);
        return next;
      });
    },
    [activeThreadId, syncCreatedCardsSideEffects]
  );

  const handleRetry = async (messageId: string) => {
    if (!activeThreadId || isGenerating) return;
    setMessages((prev) =>
      prev.map((m) =>
        m.id === messageId
          ? { ...m, status: 'generating', errorMessage: undefined, createdCards: [] }
          : m
      )
    );
    try {
      await api.retryChatMessage(activeThreadId, messageId);
      const latest = await refreshMessages(activeThreadId);
      syncCreatedCardsSideEffects(latest);
    } catch (err) {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === messageId
            ? {
                ...m,
                status: 'failed',
                errorMessage: err instanceof Error ? err.message : '重试失败',
              }
            : m
        )
      );
    }
  };

  const lastMessage = messages[messages.length - 1];
  const lastErrorId = lastMessage?.status === 'failed' ? lastMessage.id : undefined;

  useKeyboardShow(() => {
    if (!activeQuestionHistory && messages.length > 0) {
      requestAnimationFrame(() => scrollRef.current?.scrollToEnd({ animated: true }));
    }
  });

  return (
    <View
      className="flex-1 bg-background flex-row"
      style={{
        paddingTop: Platform.OS === 'web' ? 0 : Math.max(insets.top, 0),
      }}
    >
      {/* Main Conversation Column */}
      <KeyboardAvoidingContainer className="flex-1 min-w-0 flex-col">
        {/* Narrow / Mobile Header Actions */}
        {!isWideDesktop && (
          <View className="px-4 py-2.5 border-b border-border bg-card flex-row items-center justify-between gap-2">
            <Pressable
              onPress={() => setHistorySheetOpen(true)}
              accessibilityLabel="对话记录"
              className="flex-row items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-border bg-background active:bg-accent"
            >
              <History size={15} color={iconFg} />
              <Text className="text-xs font-medium text-foreground">对话记录</Text>
            </Pressable>

            <Button size="sm" variant="outline" onPress={() => void handleCreateThread(selectedProjectId)}>
              <View className="flex-row items-center gap-1">
                <MessageSquarePlus size={14} color={iconFg} />
                <Text className="text-xs font-medium text-foreground">新对话</Text>
              </View>
            </Button>
          </View>
        )}

        {/* Main Pane: Question Follow-up OR Chat Thread */}
        {activeQuestionHistory ? (
          <QuestionFollowUpChat
            key={activeQuestionHistory.questionId}
            projectId={activeQuestionHistory.projectId}
            question={activeQuestionHistory.question}
            questionIndex={1}
            badgeLabel={activeQuestionHistory.projectTitle}
            onClose={() => {
              setActiveQuestionHistory(null);
              void loadThreadsAndProjects();
            }}
            onCleared={() => {
              setActiveQuestionHistory(null);
              void loadThreadsAndProjects();
            }}
          />
        ) : (
          <>
            {/* Message List */}
            <ScrollView
              ref={scrollRef}
              className="flex-1"
              keyboardDismissMode="interactive"
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={{
                padding: 16,
                gap: 12,
                maxWidth: 820,
                width: '100%',
                alignSelf: 'center',
                flexGrow: 1,
                justifyContent: messages.length === 0 ? 'center' : 'flex-start',
              }}
            >
              {loadingThreads || loadingMessages ? (
                <View className="py-12 items-center gap-2">
                  <ActivityIndicator size="small" color="#0284c7" />
                  <Text className="text-xs text-muted-foreground">正在加载对话记录...</Text>
                </View>
              ) : messages.length === 0 ? (
                suggestionsEnabled && (loadingSuggestions || suggestions.length > 0) ? (
                  <View className="gap-2 max-w-lg w-full self-center py-6">
                    <Text className="text-xs text-muted-foreground text-center">可以这样开始：</Text>
                    {loadingSuggestions ? (
                      <Text className="text-xs text-muted-foreground text-center">
                        正在生成推荐提问...
                      </Text>
                    ) : (
                      suggestions.map((q) => (
                        <Pressable
                          key={q}
                          onPress={() => void sendText(q)}
                          className="rounded-xl border border-border bg-card px-3.5 py-2.5 active:bg-accent"
                        >
                          <Text className="text-xs text-foreground leading-relaxed">{q}</Text>
                        </Pressable>
                      ))
                    )}
                  </View>
                ) : (
                  <View className="py-10 items-center">
                    <Text className="text-xs text-muted-foreground text-center">
                      请输入你的问题开始对话
                    </Text>
                  </View>
                )
              ) : (
                messages.map((msg) => (
                  <MessageBubble
                    key={msg.id}
                    msg={msg}
                    isLastError={msg.id === lastErrorId}
                    onRetry={(id) => void handleRetry(id)}
                    onOpenLightbox={(url) => setLightboxSrc(url)}
                    elapsedSec={elapsedSec}
                    extraContent={
                      msg.role === 'assistant' && msg.createdCards?.length > 0 ? (
                        <InlineCreatedCards
                          cards={msg.createdCards}
                          onConfirmCard={(card) => handleConfirmCard(msg.id, card.id)}
                          onOpenProjectCards={(pid) =>
                            navigation.navigate('ProjectDetail', { projectId: pid, tab: 'cards' })
                          }
                          onStartReview={(pid) =>
                            navigation.navigate('MainTabs', {
                              screen: 'Review',
                              params: { projectId: pid, scope: 'due' },
                            })
                          }
                        />
                      ) : undefined
                    }
                  />
                ))
              )}
            </ScrollView>

            {/* Bottom Composer with Built-in KB Selector */}
            <View className="border-t border-border bg-card px-3 py-2.5">
              <View className="w-full max-w-[820px] self-center gap-2">
                {/* Knowledge Base Scope Selector inside Chat Box */}
                <View className="flex-row flex-wrap items-center justify-between gap-2">
                  <Pressable
                    onPress={() => setScopePickerOpen(true)}
                    className="flex-row items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1.5 active:bg-accent"
                  >
                    {activeScopeProject ? (
                      <BookOpen size={13} color="#0284c7" />
                    ) : (
                      <Globe size={13} color="#0284c7" />
                    )}
                    <Text className="text-xs font-medium text-foreground">
                      知识库：{activeScopeProject ? activeScopeProject.title : '全部知识库（全局）'}
                    </Text>
                    <ChevronDown size={13} color="#64748b" />
                  </Pressable>

                  <Text className="text-[11px] text-muted-foreground">
                    可在对话中随时切换知识库或让助手制卡
                  </Text>
                </View>

                <ChatComposer
                  draft={draft}
                  onChangeDraft={setDraft}
                  onSend={handleSend}
                  placeholder={
                    supportsVision
                      ? '向知识库提问、粘贴图片，或要求「把重点做成 Anki 卡」...'
                      : '向知识库提问，或要求「帮我把某个概念做成 Anki 卡」...'
                  }
                  isGenerating={isGenerating}
                  supportsVision={supportsVision}
                  pendingImages={pendingImages}
                  onPickImage={() => void pickAndAddImages()}
                  onPasteImageFiles={(files) =>
                    void addImageFiles(files.map((file) => ({ file })))
                  }
                  onRemoveImage={removeImage}
                />
              </View>
            </View>
          </>
        )}
      </KeyboardAvoidingContainer>

      {/* Desktop Right Thread Sidebar */}
      {isWideDesktop && (
        <View className="w-64 border-l border-border bg-card h-full shrink-0">
          <ChatThreadSidebar
            threads={threads}
            activeThreadId={activeThreadId}
            questionHistories={questionHistories}
            activeQuestionId={activeQuestionHistory?.questionId ?? null}
            onSelectThread={(t) => {
              setActiveQuestionHistory(null);
              setActiveThreadId(t.id);
              setSelectedProjectId(t.projectId ?? null);
            }}
            onSelectQuestionHistory={(item) => setActiveQuestionHistory(item)}
            onCreateNew={() => void handleCreateThread(selectedProjectId)}
            onDeleteThread={(id) => void handleDeleteThread(id)}
          />
        </View>
      )}

      {/* Knowledge Base Scope Picker Dialog */}
      <Dialog open={scopePickerOpen} onOpenChange={setScopePickerOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>选择对话知识库</DialogTitle>
          </DialogHeader>
          <View className="gap-2">
            <Pressable
              onPress={() => void handleSelectScope(null)}
              className={cn(
                'rounded-xl border p-3.5 flex-row items-center justify-between gap-2',
                selectedProjectId === null ? 'border-primary bg-primary/10' : 'border-border bg-card'
              )}
            >
              <View className="flex-row items-center gap-2.5 flex-1 min-w-0">
                <Globe size={16} color="#0284c7" />
                <View className="flex-1 min-w-0">
                  <Text className="text-sm font-semibold text-foreground">全部知识库（全局）</Text>
                  <Text className="text-xs text-muted-foreground">
                    跨所有项目检索资料，制卡时自动匹配对应项目
                  </Text>
                </View>
              </View>
              {selectedProjectId === null && <Check size={16} color="#0284c7" />}
            </Pressable>

            {projects.map((p) => {
              const selected = selectedProjectId === p.id;
              return (
                <Pressable
                  key={p.id}
                  onPress={() => void handleSelectScope(p.id)}
                  className={cn(
                    'rounded-xl border p-3.5 flex-row items-center justify-between gap-2',
                    selected ? 'border-primary bg-primary/10' : 'border-border bg-card'
                  )}
                >
                  <View className="flex-row items-center gap-2.5 flex-1 min-w-0">
                    <BookOpen size={16} color="#0284c7" />
                    <View className="flex-1 min-w-0">
                      <Text className="text-sm font-semibold text-foreground" numberOfLines={1}>
                        {p.title}
                      </Text>
                      <Text className="text-xs text-muted-foreground">
                        {p.documentCount} 份资料 · {p.cardCount} 张卡片
                      </Text>
                    </View>
                  </View>
                  {selected && <Check size={16} color="#0284c7" />}
                </Pressable>
              );
            })}
          </View>
        </DialogContent>
      </Dialog>

      {/* Mobile / Narrow Thread History Drawer */}
      <SlideSheetModal
        visible={!isWideDesktop && historySheetOpen}
        onRequestClose={() => setHistorySheetOpen(false)}
        contentStyle={{
          paddingTop: Platform.OS === 'android' ? insets.top : 0,
          paddingBottom: insets.bottom,
        }}
      >
        <View className="px-4 py-3 border-b border-border flex-row items-center justify-between bg-card">
          <Text className="text-sm font-semibold text-foreground">历史对话</Text>
          <Pressable onPress={() => setHistorySheetOpen(false)} className="p-1.5 rounded-lg">
            <X size={18} color="#64748b" />
          </Pressable>
        </View>
        <ChatThreadSidebar
          threads={threads}
          activeThreadId={activeThreadId}
          questionHistories={questionHistories}
          activeQuestionId={activeQuestionHistory?.questionId ?? null}
          onSelectThread={(t) => {
            setActiveQuestionHistory(null);
            setActiveThreadId(t.id);
            setSelectedProjectId(t.projectId ?? null);
            setHistorySheetOpen(false);
          }}
          onSelectQuestionHistory={(item) => {
            setActiveQuestionHistory(item);
            setHistorySheetOpen(false);
          }}
          onCreateNew={() => void handleCreateThread(selectedProjectId)}
          onDeleteThread={(id) => void handleDeleteThread(id)}
        />
      </SlideSheetModal>

      <ImageLightbox src={lightboxSrc} onClose={() => setLightboxSrc(null)} title="对话图片预览" />
    </View>
  );
}
