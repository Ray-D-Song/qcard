import type { ChatCreatedCardSummary, QuestionFollowUpMessage } from '@qcard/shared';
import { useNavigation, useRoute, type CompositeNavigationProp, type RouteProp } from '@react-navigation/native';
import type { BottomTabNavigationProp } from '@react-navigation/bottom-tabs';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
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
  ChevronRight,
  Globe,
  History,
  ImagePlus,
  Layers,
  MessageSquarePlus,
  Play,
  Send,
  Trash2,
  X,
} from 'lucide-react-native';
import { MessageBubble } from '~/components/FollowUpChat';
import { ImageLightbox } from '~/components/ImageLightbox';
import { RichContent } from '~/components/RichContent';
import { SlideSheetModal } from '~/components/ui/animated-panels';
import { Badge } from '~/components/ui/badge';
import { Button } from '~/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '~/components/ui/dialog';
import { Text } from '~/components/ui/text';
import { Textarea } from '~/components/ui/textarea';
import { useAuth } from '~/hooks/useAuth';
import { useColorScheme } from '~/hooks/useColorScheme';
import { useDueCount } from '~/hooks/useDueCount';
import {
  api,
  getAuthHeaders,
  type ChatThreadItem,
  type GlobalChatMessageItem,
  type ProjectSummary,
  type UploadableFile,
} from '~/lib/api';
import { getCached, invalidateCached, setCached } from '~/lib/cache';
import {
  extractImageFilesFromDataTransfer,
  pickImages,
  prepareImageForUpload,
} from '~/lib/media-adapter';
import type { MainTabParamList, RootStackParamList } from '~/lib/navigation';
import { cn } from '~/lib/utils';

type ChatNavProp = CompositeNavigationProp<
  BottomTabNavigationProp<MainTabParamList, 'Chat'>,
  NativeStackNavigationProp<RootStackParamList>
>;

interface PendingChatImage {
  id: string;
  previewUri: string;
  uploadedUrl?: string;
  uploading: boolean;
}

const STARTER_SUGGESTION_CACHE = new Map<string, string[]>();

function InlineCreatedCards({
  cards,
  onOpenProjectCards,
  onStartReview,
}: {
  cards: ChatCreatedCardSummary[];
  onOpenProjectCards: (projectId: string) => void;
  onStartReview: (projectId: string) => void;
}) {
  const [revealedIds, setRevealedIds] = useState<Record<string, boolean>>({});
  if (cards.length === 0) return null;

  return (
    <View className="mt-1 rounded-xl border border-emerald-200 bg-emerald-50/50 dark:border-emerald-800/70 dark:bg-emerald-950/30 p-3 gap-2.5">
      <View className="flex-row items-center justify-between gap-2">
        <View className="flex-row items-center gap-1.5">
          <Layers size={14} color="#059669" />
          <Text className="text-xs font-semibold text-emerald-700 dark:text-emerald-300">
            已制作 {cards.length} 张 Anki 记忆卡
          </Text>
        </View>
      </View>

      <View className="gap-2">
        {cards.map((card) => {
          const revealed = Boolean(revealedIds[card.id]);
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
                  <Text className="text-xs font-semibold text-foreground" numberOfLines={1}>
                    {card.conceptName}
                  </Text>
                </View>
                <Pressable
                  onPress={() => onOpenProjectCards(card.projectId)}
                  className="flex-row items-center gap-0.5 rounded-md bg-secondary/70 px-2 py-0.5 active:opacity-80"
                >
                  <Text className="text-[11px] text-primary font-medium">{card.projectTitle}</Text>
                  <ChevronRight size={11} color="#0284c7" />
                </Pressable>
              </View>

              <RichContent
                text={card.front}
                clozeMode={card.cardType === 'cloze' ? (revealed ? 'revealed' : 'hidden') : 'none'}
              />

              {revealed && card.back ? (
                <View className="rounded-md bg-secondary/45 px-2.5 py-2 gap-0.5">
                  <Text className="text-[11px] font-medium text-muted-foreground">参考答案</Text>
                  <RichContent text={card.back} />
                </View>
              ) : null}

              <View className="flex-row items-center justify-between gap-2 pt-1 border-t border-border/60">
                <Pressable
                  onPress={() =>
                    setRevealedIds((prev) => ({ ...prev, [card.id]: !prev[card.id] }))
                  }
                  className="py-0.5"
                >
                  <Text className="text-[11px] font-medium text-primary">
                    {revealed ? '收起答案' : '查看背面答案'}
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => onStartReview(card.projectId)}
                  className="flex-row items-center gap-1 rounded-md bg-primary/10 px-2 py-1 active:opacity-80"
                >
                  <Play size={11} color="#0284c7" />
                  <Text className="text-[11px] font-medium text-primary">去复习</Text>
                </Pressable>
              </View>
            </View>
          );
        })}
      </View>
    </View>
  );
}

function ThreadListContent({
  threads,
  activeThreadId,
  onSelect,
  onCreateNew,
  onDelete,
}: {
  threads: ChatThreadItem[];
  activeThreadId: string | null;
  onSelect: (thread: ChatThreadItem) => void;
  onCreateNew: () => void;
  onDelete: (threadId: string) => void;
}) {
  return (
    <View className="flex-1 flex-col">
      <View className="p-3 border-b border-border flex-row items-center justify-between gap-2">
        <Text className="text-sm font-semibold text-foreground">对话记录</Text>
        <Button size="sm" onPress={onCreateNew}>
          <View className="flex-row items-center gap-1">
            <MessageSquarePlus size={14} color="#ffffff" />
            <Text className="text-xs font-semibold text-primary-foreground">新对话</Text>
          </View>
        </Button>
      </View>

      <ScrollView className="flex-1" contentContainerStyle={{ padding: 10, gap: 6 }}>
        {threads.length === 0 ? (
          <View className="py-8 items-center">
            <Text className="text-xs text-muted-foreground">暂无历史对话</Text>
          </View>
        ) : (
          threads.map((item) => {
            const active = item.id === activeThreadId;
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
                  onPress={() => onSelect(item)}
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
                  onPress={() => onDelete(item.id)}
                  accessibilityLabel="删除对话"
                  className="p-1.5 rounded-lg active:bg-red-50 dark:active:bg-red-950/40 shrink-0"
                >
                  <Trash2 size={14} color="#94a3b8" />
                </Pressable>
              </View>
            );
          })
        )}
      </ScrollView>
    </View>
  );
}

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
  const authHeaders = useMemo(() => getAuthHeaders(), []);
  const seenCreatedCardIdsRef = useRef<Set<string>>(new Set());

  const [projects, setProjects] = useState<ProjectSummary[]>(
    () => getCached<ProjectSummary[]>('projects') ?? []
  );
  const [threads, setThreads] = useState<ChatThreadItem[]>(
    () => getCached<ChatThreadItem[]>('chat:threads') ?? []
  );
  const [activeThreadId, setActiveThreadId] = useState<string | null>(
    () => route.params?.threadId ?? getCached<ChatThreadItem[]>('chat:threads')?.[0]?.id ?? null
  );
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [messages, setMessages] = useState<GlobalChatMessageItem[]>([]);
  const [loadingThreads, setLoadingThreads] = useState(
    () => getCached<ChatThreadItem[]>('chat:threads') === undefined
  );
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [draft, setDraft] = useState('');
  const [pendingImages, setPendingImages] = useState<PendingChatImage[]>([]);
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);
  const [scopePickerOpen, setScopePickerOpen] = useState(false);
  const [historySheetOpen, setHistorySheetOpen] = useState(false);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [loadingSuggestions, setLoadingSuggestions] = useState(false);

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
          if (!seenCreatedCardIdsRef.current.has(card.id)) {
            seenCreatedCardIdsRef.current.add(card.id);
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
      const [projRes, threadRes] = await Promise.all([api.listProjects(), api.listChatThreads()]);
      setProjects(projRes.projects);
      setCached('projects', projRes.projects);
      setThreads(threadRes.threads);
      setCached('chat:threads', threadRes.threads);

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
            : ['梳理当前知识库的核心考点框架', '帮我对比几个最容易混淆的概念', '根据重点内容制作 3 张 Anki 记忆卡'];
        STARTER_SUGGESTION_CACHE.set(key, next);
        setSuggestions(next);
      })
      .catch((err) => {
        if ((err as { name?: string })?.name === 'AbortError') return;
        setSuggestions([
          '梳理当前知识库的核心考点框架',
          '帮我对比几个最容易混淆的概念',
          '根据重点内容制作 3 张 Anki 记忆卡',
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

  const addImageFiles = useCallback(
    async (files: Array<{ file: UploadableFile; previewUri?: string }>) => {
      if (!supportsVision || files.length === 0) return;
      for (const item of files.slice(0, 3)) {
        const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const fallbackPreview =
          item.previewUri ??
          (typeof File !== 'undefined' && item.file instanceof File
            ? URL.createObjectURL(item.file)
            : (item.file as { uri: string }).uri);

        setPendingImages((prev) => [...prev, { id, previewUri: fallbackPreview, uploading: true }]);
        try {
          const prepared = await prepareImageForUpload(item.file);
          const res = await api.uploadChatAsset(prepared);
          setPendingImages((prev) =>
            prev.map((img) =>
              img.id === id ? { ...img, uploadedUrl: res.asset.url, uploading: false } : img
            )
          );
        } catch {
          setPendingImages((prev) => prev.filter((img) => img.id !== id));
        }
      }
    },
    [supportsVision]
  );

  const handlePickImage = async () => {
    try {
      const picked = await pickImages('library');
      await addImageFiles(picked.map((p) => ({ file: p.file })));
    } catch {
      // cancelled
    }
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
    ]
  );

  const handleSend = () => {
    if (pendingImages.some((i) => i.uploading)) return;
    void sendText(draft);
  };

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

  return (
    <View
      className="flex-1 bg-background flex-row"
      style={{
        paddingTop: Platform.OS === 'web' ? 0 : Math.max(insets.top, 0),
      }}
    >
      {/* Desktop Left Thread Sidebar */}
      {isWideDesktop && (
        <View className="w-64 border-r border-border bg-card h-full shrink-0">
          <ThreadListContent
            threads={threads}
            activeThreadId={activeThreadId}
            onSelect={(t) => {
              setActiveThreadId(t.id);
              setSelectedProjectId(t.projectId ?? null);
            }}
            onCreateNew={() => void handleCreateThread(selectedProjectId)}
            onDelete={(id) => void handleDeleteThread(id)}
          />
        </View>
      )}

      {/* Main Conversation Column */}
      <View className="flex-1 min-w-0 flex-col">
        {/* Top Bar */}
        <View className="px-4 py-3 border-b border-border bg-card flex-row items-center justify-between gap-2">
          <View className="flex-row items-center gap-2 flex-1 min-w-0">
            {!isWideDesktop && (
              <Pressable
                onPress={() => setHistorySheetOpen(true)}
                accessibilityLabel="对话记录"
                className="p-1.5 rounded-lg border border-border bg-background active:bg-accent"
              >
                <History size={16} color={iconFg} />
              </Pressable>
            )}
            <Text className="text-sm font-semibold text-foreground" numberOfLines={1}>
              {activeThread?.title || 'AI 知识库对话'}
            </Text>
            <Badge variant={activeScopeProject ? 'secondary' : 'default'}>
              {activeScopeProject ? activeScopeProject.title : '全局知识库'}
            </Badge>
          </View>

          {!isWideDesktop && (
            <Button size="sm" variant="outline" onPress={() => void handleCreateThread(selectedProjectId)}>
              <View className="flex-row items-center gap-1">
                <MessageSquarePlus size={14} color={iconFg} />
                <Text className="text-xs font-medium text-foreground">新对话</Text>
              </View>
            </Button>
          )}
        </View>

        {/* Message List */}
        <ScrollView
          ref={scrollRef}
          className="flex-1"
          contentContainerStyle={{ padding: 16, gap: 12, maxWidth: 820, width: '100%', alignSelf: 'center' }}
        >
          {loadingThreads || loadingMessages ? (
            <View className="py-12 items-center gap-2">
              <ActivityIndicator size="small" color="#0284c7" />
              <Text className="text-xs text-muted-foreground">正在加载对话记录...</Text>
            </View>
          ) : messages.length === 0 ? (
            <View className="py-10 gap-5">
              <View className="items-center gap-2">
                <View className="h-12 w-12 rounded-2xl bg-primary/10 items-center justify-center">
                  {activeScopeProject ? (
                    <BookOpen size={22} color="#0284c7" />
                  ) : (
                    <Globe size={22} color="#0284c7" />
                  )}
                </View>
                <Text className="text-base font-semibold text-foreground text-center">
                  {activeScopeProject
                    ? `围绕「${activeScopeProject.title}」提问或制卡`
                    : '跨全部知识库自由提问与制卡'}
                </Text>
                <Text className="text-xs text-muted-foreground text-center max-w-md leading-relaxed">
                  支持检索全部项目资料，也可以直接让助手为你动态制作 Anki 记忆卡并加入复习队列。
                </Text>
              </View>

              {suggestionsEnabled && (loadingSuggestions || suggestions.length > 0) && (
                <View className="gap-2 max-w-lg w-full self-center">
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
              )}
            </View>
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

            {pendingImages.length > 0 && (
              <View className="flex-row flex-wrap gap-2">
                {pendingImages.map((img) => (
                  <View
                    key={img.id}
                    className="relative h-14 w-14 rounded-lg border border-border overflow-hidden bg-white"
                  >
                    <Image
                      source={{ uri: img.previewUri, headers: authHeaders }}
                      className="w-full h-full"
                      resizeMode="cover"
                    />
                    {img.uploading && (
                      <View className="absolute inset-0 bg-black/45 items-center justify-center">
                        <ActivityIndicator size="small" color="#ffffff" />
                      </View>
                    )}
                    <Pressable
                      onPress={() =>
                        setPendingImages((prev) => prev.filter((item) => item.id !== img.id))
                      }
                      className="absolute top-0.5 right-0.5 h-4 w-4 rounded-full bg-black/70 items-center justify-center"
                    >
                      <X size={10} color="#ffffff" />
                    </Pressable>
                  </View>
                ))}
              </View>
            )}

            <View
              className="flex-row items-end gap-2 rounded-xl border border-input bg-background px-2.5 py-1.5"
              {...(Platform.OS === 'web'
                ? ({
                    onPaste: (e: unknown) => {
                      const ev = e as {
                        clipboardData?: DataTransfer;
                        preventDefault?: () => void;
                        stopPropagation?: () => void;
                      };
                      const files = extractImageFilesFromDataTransfer(ev.clipboardData);
                      if (files.length === 0) return;
                      ev.preventDefault?.();
                      ev.stopPropagation?.();
                      void addImageFiles(files.map((file) => ({ file })));
                    },
                  } as Record<string, unknown>)
                : {})}
            >
              {supportsVision && (
                <Pressable
                  onPress={() => void handlePickImage()}
                  accessibilityLabel="添加图片"
                  className="p-1.5 rounded-lg active:bg-accent mb-0.5"
                >
                  <ImagePlus size={18} color="#0284c7" />
                </Pressable>
              )}
              <Textarea
                value={draft}
                onChangeText={setDraft}
                placeholder={
                  supportsVision
                    ? '向知识库提问、粘贴图片，或要求「把重点做成 Anki 卡」...'
                    : '向知识库提问，或要求「帮我把某个概念做成 Anki 卡」...'
                }
                className="flex-1 min-h-[38px] max-h-24 border-0 bg-transparent px-1 py-1.5 text-sm"
                onKeyPress={
                  Platform.OS === 'web'
                    ? (e) => {
                        const nativeEvent = e.nativeEvent as unknown as {
                          key?: string;
                          shiftKey?: boolean;
                        };
                        if (nativeEvent.key === 'Enter' && !nativeEvent.shiftKey) {
                          (e as unknown as { preventDefault?: () => void }).preventDefault?.();
                          handleSend();
                        }
                      }
                    : undefined
                }
              />
              <Pressable
                disabled={
                  isGenerating ||
                  pendingImages.some((i) => i.uploading) ||
                  (!draft.trim() && pendingImages.every((i) => !i.uploadedUrl))
                }
                onPress={handleSend}
                className={cn(
                  'h-8 w-8 rounded-lg bg-primary items-center justify-center mb-0.5',
                  (isGenerating ||
                    (!draft.trim() && pendingImages.every((i) => !i.uploadedUrl))) &&
                    'opacity-40'
                )}
              >
                {isGenerating ? (
                  <ActivityIndicator size="small" color="#ffffff" />
                ) : (
                  <Send size={15} color="#ffffff" />
                )}
              </Pressable>
            </View>
          </View>
        </View>
      </View>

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
        <ThreadListContent
          threads={threads}
          activeThreadId={activeThreadId}
          onSelect={(t) => {
            setActiveThreadId(t.id);
            setSelectedProjectId(t.projectId ?? null);
            setHistorySheetOpen(false);
          }}
          onCreateNew={() => void handleCreateThread(selectedProjectId)}
          onDelete={(id) => void handleDeleteThread(id)}
        />
      </SlideSheetModal>

      <ImageLightbox src={lightboxSrc} onClose={() => setLightboxSrc(null)} title="对话图片预览" />
    </View>
  );
}
