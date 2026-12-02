import type { QuestionFollowUpMessage } from '@qcard/shared';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Platform,
  Pressable,
  ScrollView,
  Share,
  View,
} from 'react-native';
import {
  Brain,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  ImagePlus,
  RefreshCw,
  RotateCcw,
  Send,
  Sparkles,
  X,
} from 'lucide-react-native';
import { ImageLightbox } from '~/components/ImageLightbox';
import { RichContent } from '~/components/RichContent';
import { Badge, type BadgeVariant } from '~/components/ui/badge';
import { Text } from '~/components/ui/text';
import { Textarea } from '~/components/ui/textarea';
import { useAuth } from '~/hooks/useAuth';
import {
  api,
  getAuthHeaders,
  resolveAssetUrl,
  type FlashcardItem,
  type QuestionChatMessageItem,
  type QuizQuestionItem,
  type UploadableFile,
} from '~/lib/api';
import { getCached, invalidateCached, setCached } from '~/lib/cache';
import {
  extractImageFilesFromDataTransfer,
  pickImages,
  prepareImageForUpload,
} from '~/lib/media-adapter';
import { cn } from '~/lib/utils';

interface PendingChatImage {
  id: string;
  previewUri: string;
  uploadedUrl?: string;
  uploading: boolean;
  error?: string;
}

export interface FollowUpChatAdapter {
  subjectId: string;
  projectId: string;
  cacheKey: string;
  conceptName: string;
  badgeLabel: string;
  badgeVariant: BadgeVariant;
  clearTitle: string;
  placeholderWithVision: string;
  placeholderNoVision: string;
  renderContextStrip: (openLightbox: (url: string) => void) => React.ReactNode;
  getFallbackSuggestions: () => string[];
  fetchSuggestions: (signal?: AbortSignal) => Promise<{ suggestions: string[]; model: string }>;
  fetchMessages: (signal?: AbortSignal) => Promise<{ messages: QuestionChatMessageItem[] }>;
  sendChat: (
    messages: QuestionFollowUpMessage[]
  ) => Promise<{
    userMessage: QuestionChatMessageItem;
    assistantMessage: QuestionChatMessageItem;
  }>;
  retryMessage: (messageId: string) => Promise<{ message: QuestionChatMessageItem }>;
  clearMessages: () => Promise<{ ok: boolean }>;
  onMessageSent?: () => void;
  onCleared?: () => void;
}

const suggestionsCache = new Map<string, string[]>();

async function copyText(text: string): Promise<void> {
  if (Platform.OS === 'web' && typeof navigator !== 'undefined' && navigator.clipboard) {
    await navigator.clipboard.writeText(text);
    return;
  }
  await Share.share({ message: text });
}

function getQuestionFallbackSuggestions(question: QuizQuestionItem): string[] {
  if (!question.isCorrect) {
    return ['为什么我选/写错了？本质区别在哪', '如何记忆才能不再混淆？', '给我出一道类似的变式题练练'];
  }
  return ['背后的底层原理再讲深一点', '这道题常见的命题陷阱有哪些？', '如果题干条件改一下结论会怎么变？'];
}

export function MessageBubble({
  msg,
  isLastError,
  onRetry,
  onOpenLightbox,
  elapsedSec,
  extraContent,
}: {
  msg: QuestionChatMessageItem;
  isLastError: boolean;
  onRetry: (id: string) => void;
  onOpenLightbox: (url: string) => void;
  elapsedSec: number;
  extraContent?: React.ReactNode;
}) {
  const isUser = msg.role === 'user';
  const [showReasoning, setShowReasoning] = useState(false);
  const [copied, setCopied] = useState(false);
  const authHeaders = useMemo(() => getAuthHeaders(), []);

  const handleCopy = async () => {
    try {
      await copyText(msg.content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // user cancelled share
    }
  };

  if (isUser) {
    return (
      <View className="items-end">
        <View className="max-w-[85%] rounded-2xl rounded-tr-sm bg-primary px-3.5 py-2.5 gap-2">
          {Boolean(msg.images?.length) && (
            <View className="flex-row flex-wrap gap-1.5">
              {msg.images!.map((url) => (
                <Pressable
                  key={url}
                  onPress={() => onOpenLightbox(url)}
                  className="h-16 w-16 rounded-lg overflow-hidden bg-white"
                >
                  <Image
                    source={{ uri: resolveAssetUrl(url), headers: authHeaders }}
                    className="w-full h-full"
                    resizeMode="cover"
                  />
                </Pressable>
              ))}
            </View>
          )}
          {Boolean(msg.content) && (
            <Text className="text-sm text-primary-foreground leading-relaxed">{msg.content}</Text>
          )}
        </View>
      </View>
    );
  }

  return (
    <View className="items-start">
      <View className="max-w-[92%] rounded-2xl rounded-tl-sm border border-border bg-card px-3.5 py-2.5 gap-2">
        {Boolean(msg.reasoning) && (
          <View>
            <Pressable
              onPress={() => setShowReasoning((v) => !v)}
              className="flex-row items-center gap-1 py-0.5"
            >
              <Brain size={12} color="#64748b" />
              <Text className="text-[11px] text-muted-foreground">
                {showReasoning ? '收起思考过程' : '查看思考过程'}
              </Text>
              {showReasoning ? (
                <ChevronUp size={12} color="#64748b" />
              ) : (
                <ChevronDown size={12} color="#64748b" />
              )}
            </Pressable>
            {showReasoning && (
              <View className="mt-1 rounded-lg bg-secondary/50 p-2">
                <Text className="text-xs text-muted-foreground leading-relaxed">
                  {msg.reasoning}
                </Text>
              </View>
            )}
          </View>
        )}

        {msg.status === 'generating' ? (
          <View className="gap-2 py-1">
            {Boolean(msg.content) && <RichContent text={msg.content} />}
            <View className="flex-row items-center gap-2">
              <ActivityIndicator size="small" color="#0284c7" />
              <Text className="text-xs text-muted-foreground">
                助教思考中...{elapsedSec > 0 ? ` (${elapsedSec}s)` : ''}
              </Text>
            </View>
            {extraContent}
          </View>
        ) : msg.status === 'failed' ? (
          <View className="gap-1.5">
            <Text className="text-xs text-destructive">
              {msg.errorMessage || '回复生成失败，请重试'}
            </Text>
            {isLastError && !msg.id.startsWith('temp-') && (
              <Pressable
                onPress={() => onRetry(msg.id)}
                className="self-start flex-row items-center gap-1 rounded-md border border-border px-2.5 py-1 active:bg-accent"
              >
                <RefreshCw size={12} color="#0284c7" />
                <Text className="text-xs font-medium text-primary">重新生成</Text>
              </Pressable>
            )}
          </View>
        ) : (
          <View className="gap-2">
            <RichContent text={msg.content} />
            {extraContent}
            <View className="flex-row justify-end">
              <Pressable
                onPress={() => void handleCopy()}
                className="flex-row items-center gap-1 px-1.5 py-0.5 rounded active:bg-accent"
              >
                {copied ? <Check size={12} color="#059669" /> : <Copy size={12} color="#64748b" />}
                <Text className="text-[11px] text-muted-foreground">
                  {copied ? '已复制' : '复制'}
                </Text>
              </Pressable>
            </View>
          </View>
        )}
      </View>
    </View>
  );
}

function FollowUpChatThread({
  adapter,
  onClose,
}: {
  adapter: FollowUpChatAdapter;
  onClose: () => void;
}) {
  const { capabilities } = useAuth();
  const supportsVision = capabilities.supportsVision;
  const suggestionsEnabled = capabilities.followUpSuggestionsEnabled;
  const scrollRef = useRef<React.ComponentRef<typeof ScrollView> | null>(null);
  const authHeaders = useMemo(() => getAuthHeaders(), []);

  const initialCached = getCached<QuestionChatMessageItem[]>(adapter.cacheKey);
  const [chatMessages, setChatMessages] = useState<QuestionChatMessageItem[]>(
    () => initialCached ?? []
  );
  const chatMessagesRef = useRef(chatMessages);
  chatMessagesRef.current = chatMessages;

  const [loadingHistory, setLoadingHistory] = useState(() => initialCached === undefined);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [draft, setDraft] = useState('');
  const [pendingImages, setPendingImages] = useState<PendingChatImage[]>([]);
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);

  const [suggestions, setSuggestions] = useState<string[]>(
    () => suggestionsCache.get(adapter.cacheKey) ?? []
  );
  const [loadingSuggestions, setLoadingSuggestions] = useState(
    () => suggestionsEnabled && !suggestionsCache.has(adapter.cacheKey)
  );

  const adapterRef = useRef(adapter);
  adapterRef.current = adapter;

  const refreshMessages = useCallback(
    async (signal?: AbortSignal) => {
      const res = await adapterRef.current.fetchMessages(signal);
      setChatMessages(res.messages);
      setCached(adapter.cacheKey, res.messages);
      return res.messages;
    },
    [adapter.cacheKey]
  );

  useEffect(() => {
    const controller = new AbortController();
    refreshMessages(controller.signal)
      .catch(() => {})
      .finally(() => {
        if (!controller.signal.aborted) setLoadingHistory(false);
      });
    return () => controller.abort();
  }, [refreshMessages]);

  useEffect(() => {
    if (!suggestionsEnabled) {
      setSuggestions([]);
      setLoadingSuggestions(false);
      return;
    }
    const cached = suggestionsCache.get(adapter.cacheKey);
    if (cached) {
      setSuggestions(cached);
      setLoadingSuggestions(false);
      return;
    }
    const controller = new AbortController();
    setLoadingSuggestions(true);
    adapterRef.current
      .fetchSuggestions(controller.signal)
      .then((res) => {
        if ((res as { disabled?: boolean }).disabled) {
          setSuggestions([]);
          return;
        }
        const next =
          res.suggestions.length > 0 ? res.suggestions : adapterRef.current.getFallbackSuggestions();
        suggestionsCache.set(adapter.cacheKey, next);
        setSuggestions(next);
      })
      .catch((err) => {
        if ((err as { name?: string })?.name === 'AbortError') return;
        setSuggestions(adapterRef.current.getFallbackSuggestions());
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingSuggestions(false);
      });
    return () => controller.abort();
  }, [adapter.cacheKey, suggestionsEnabled]);

  const generatingMsg = chatMessages.find((m) => m.status === 'generating');
  const isGenerating = Boolean(generatingMsg);

  useEffect(() => {
    if (!isGenerating) return;
    const timer = setInterval(() => {
      void refreshMessages().catch(() => {});
    }, 1000);
    return () => clearInterval(timer);
  }, [isGenerating, refreshMessages]);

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
  }, [chatMessages.length]);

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

        setPendingImages((prev) => [
          ...prev,
          { id, previewUri: fallbackPreview, uploading: true },
        ]);
        try {
          const prepared = await prepareImageForUpload(item.file);
          const res = await api.uploadProjectAsset(adapterRef.current.projectId, prepared);
          setPendingImages((prev) =>
            prev.map((img) =>
              img.id === id ? { ...img, uploadedUrl: res.asset.url, uploading: false } : img
            )
          );
        } catch (err) {
          setPendingImages((prev) =>
            prev.map((img) =>
              img.id === id
                ? {
                    ...img,
                    uploading: false,
                    error: err instanceof Error ? err.message : '上传失败',
                  }
                : img
            )
          );
        }
      }
    },
    [supportsVision]
  );

  const sendText = useCallback(
    async (rawText: string, attachedUrls: string[] = []) => {
      const content = rawText.trim();
      if ((!content && attachedUrls.length === 0) || isGenerating) return;

      const now = new Date().toISOString();
      const tempUserId = `temp-user-${Date.now()}`;
      const tempAssistantId = `temp-assistant-${Date.now()}`;

      const completedHistory = chatMessagesRef.current
        .filter(
          (m) =>
            m.status === 'completed' && (m.content.trim().length > 0 || (m.images?.length ?? 0) > 0)
        )
        .map((m) => ({
          role: m.role,
          content: m.content,
          ...(m.images && m.images.length > 0 ? { images: m.images } : {}),
        }));

      const newTurn: QuestionFollowUpMessage = {
        role: 'user',
        content,
        ...(attachedUrls.length > 0 ? { images: attachedUrls } : {}),
      };

      const optimisticUser: QuestionChatMessageItem = {
        id: tempUserId,
        role: 'user',
        status: 'completed',
        content,
        images: attachedUrls,
        createdAt: now,
        updatedAt: now,
      };
      const optimisticAssistant: QuestionChatMessageItem = {
        id: tempAssistantId,
        role: 'assistant',
        status: 'generating',
        content: '',
        createdAt: now,
        updatedAt: now,
      };

      setChatMessages((prev) => [...prev, optimisticUser, optimisticAssistant]);

      try {
        const res = await adapterRef.current.sendChat([...completedHistory, newTurn]);
        setChatMessages((prev) => {
          const filtered = prev.filter((m) => m.id !== tempUserId && m.id !== tempAssistantId);
          const next = [...filtered, res.userMessage, res.assistantMessage];
          setCached(adapter.cacheKey, next);
          return next;
        });
        adapterRef.current.onMessageSent?.();
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : '发送失败，请重试';
        setChatMessages((prev) =>
          prev.map((m) =>
            m.id === tempAssistantId ? { ...m, status: 'failed', errorMessage: errMsg } : m
          )
        );
      }
    },
    [adapter.cacheKey, isGenerating]
  );

  const handleSend = () => {
    const readyUrls = pendingImages
      .filter((img) => img.uploadedUrl && !img.uploading && !img.error)
      .map((img) => img.uploadedUrl!);
    const stillUploading = pendingImages.some((img) => img.uploading);
    if (stillUploading) return;
    const textToSend = draft;
    setDraft('');
    setPendingImages([]);
    void sendText(textToSend, readyUrls);
  };

  const handleRetry = async (messageId: string) => {
    setChatMessages((prev) =>
      prev.map((m) =>
        m.id === messageId ? { ...m, status: 'generating', errorMessage: undefined } : m
      )
    );
    try {
      const res = await adapterRef.current.retryMessage(messageId);
      setChatMessages((prev) => {
        const next = prev.map((m) => (m.id === messageId ? res.message : m));
        setCached(adapter.cacheKey, next);
        return next;
      });
    } catch {
      void refreshMessages();
    }
  };

  const handleClear = async () => {
    await adapterRef.current.clearMessages();
    setChatMessages([]);
    invalidateCached(adapter.cacheKey);
    adapterRef.current.onCleared?.();
  };

  const handlePickImage = async () => {
    try {
      const picked = await pickImages('library');
      await addImageFiles(picked.map((p) => ({ file: p.file })));
    } catch {
      // cancelled
    }
  };

  const lastMessage = chatMessages[chatMessages.length - 1];
  const lastErrorId = lastMessage?.status === 'failed' ? lastMessage.id : undefined;

  return (
    <View className="flex-1 bg-background flex-col">
      <View className="px-4 py-3 border-b border-border flex-row items-center justify-between gap-2 bg-card">
        <View className="flex-row items-center gap-2 flex-1 min-w-0">
          <Text className="text-sm font-semibold text-foreground" numberOfLines={1}>
            拓展对话 · {adapter.conceptName}
          </Text>
          <Badge variant={adapter.badgeVariant}>{adapter.badgeLabel}</Badge>
        </View>
        <View className="flex-row items-center gap-1 shrink-0">
          {chatMessages.length > 0 && (
            <Pressable
              accessibilityLabel={adapter.clearTitle}
              onPress={() => void handleClear()}
              className="p-1.5 rounded-lg active:bg-accent"
            >
              <RotateCcw size={15} color="#64748b" />
            </Pressable>
          )}
          <Pressable
            accessibilityLabel="关闭拓展对话"
            onPress={onClose}
            className="p-1.5 rounded-lg active:bg-accent"
          >
            <X size={17} color="#64748b" />
          </Pressable>
        </View>
      </View>

      {adapter.renderContextStrip((url) => setLightboxSrc(url))}

      <ScrollView
        ref={scrollRef}
        className="flex-1"
        contentContainerStyle={{ padding: 14, gap: 12 }}
      >
        {loadingHistory ? (
          <View className="py-10 items-center gap-2">
            <ActivityIndicator size="small" color="#0284c7" />
            <Text className="text-xs text-muted-foreground">正在加载对话记录...</Text>
          </View>
        ) : chatMessages.length === 0 ? (
          suggestionsEnabled && (loadingSuggestions || suggestions.length > 0) ? (
            <View className="py-6 gap-4">
              <Text className="text-xs text-muted-foreground text-center">
                可以继续就细节或原理提问：
              </Text>
              <View className="gap-2">
                {loadingSuggestions ? (
                  <Text className="text-xs text-muted-foreground text-center">正在生成推荐问题...</Text>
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
            </View>
          ) : (
            <View className="py-10 items-center">
              <Text className="text-xs text-muted-foreground text-center">
                请输入你的问题开始对话
              </Text>
            </View>
          )
        ) : (
          chatMessages.map((msg) => (
            <MessageBubble
              key={msg.id}
              msg={msg}
              isLastError={msg.id === lastErrorId}
              onRetry={(id) => void handleRetry(id)}
              onOpenLightbox={(url) => setLightboxSrc(url)}
              elapsedSec={elapsedSec}
            />
          ))
        )}
      </ScrollView>

      <View className="p-3 border-t border-border bg-card gap-2">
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
              supportsVision ? adapter.placeholderWithVision : adapter.placeholderNoVision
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

      <ImageLightbox src={lightboxSrc} onClose={() => setLightboxSrc(null)} title="对话图片预览" />
    </View>
  );
}

export function QuestionFollowUpChat({
  projectId,
  question,
  questionIndex,
  onClose,
}: {
  projectId: string;
  question: QuizQuestionItem;
  questionIndex: number;
  onClose: () => void;
}) {
  const authHeaders = useMemo(() => getAuthHeaders(), []);
  const adapter: FollowUpChatAdapter = {
    subjectId: question.id,
    projectId,
    cacheKey: `qchat:${question.id}`,
    conceptName: question.conceptName,
    badgeLabel: `第 ${questionIndex} 题`,
    badgeVariant: question.isCorrect ? 'success' : 'destructive',
    clearTitle: '清空此题对话',
    placeholderWithVision: '继续提问，或粘贴手写图片...',
    placeholderNoVision: '针对这道题继续提问...',
    renderContextStrip: (openLightbox) => (
      <View className="px-4 py-2.5 bg-secondary/45 border-b border-border gap-1.5">
        <RichContent text={question.prompt} />
        <View className="flex-row flex-wrap gap-x-3 gap-y-1">
          <Text className="text-[11px] text-muted-foreground">
            你的作答：{question.userAnswer || (question.userImages?.length ? '（见手写图片）' : '未作答')}
          </Text>
          <Text className="text-[11px] text-foreground font-medium">
            参考答案：{question.correctAnswer ?? ''}
          </Text>
        </View>
        {Boolean(question.userImages?.length) && (
          <View className="flex-row flex-wrap gap-1.5 pt-0.5">
            {question.userImages!.map((url) => (
              <Pressable
                key={url}
                onPress={() => openLightbox(url)}
                className="h-11 w-11 rounded-md border border-border bg-white overflow-hidden"
              >
                <Image
                  source={{ uri: resolveAssetUrl(url), headers: authHeaders }}
                  className="w-full h-full"
                  resizeMode="cover"
                />
              </Pressable>
            ))}
          </View>
        )}
      </View>
    ),
    getFallbackSuggestions: () => getQuestionFallbackSuggestions(question),
    fetchSuggestions: (signal) => api.getQuestionSuggestions(question.id, signal),
    fetchMessages: (signal) => api.getQuestionMessages(question.id, signal),
    sendChat: (messages) => api.chatQuestionFollowUp(question.id, messages),
    retryMessage: (messageId) => api.retryQuestionChatMessage(question.id, messageId),
    clearMessages: () => api.clearQuestionMessages(question.id),
  };

  return <FollowUpChatThread key={question.id} adapter={adapter} onClose={onClose} />;
}

export function CardFollowUpChat({
  card,
  flipped,
  onClose,
  onMessageCountChange,
}: {
  card: FlashcardItem;
  flipped: boolean;
  onClose: () => void;
  onMessageCountChange?: (cardId: string, delta: 'inc' | 'clear') => void;
}) {
  const adapter: FollowUpChatAdapter = {
    subjectId: card.id,
    projectId: card.projectId,
    cacheKey: `cchat:${card.id}`,
    conceptName: card.conceptName,
    badgeLabel: card.cardType === 'cloze' ? 'Cloze' : 'Anki 问答',
    badgeVariant: 'secondary',
    clearTitle: '清空此卡拓展对话',
    placeholderWithVision: '对这张卡追问原理、对比或附手写图...',
    placeholderNoVision: '对这张卡追问底层原理或举一反三...',
    renderContextStrip: () => (
      <View className="px-4 py-2.5 bg-secondary/45 border-b border-border gap-1.5">
        <RichContent
          text={card.front}
          clozeMode={card.cardType === 'cloze' ? (flipped ? 'revealed' : 'hidden') : 'none'}
        />
        {flipped ? (
          <View className="gap-0.5">
            <Text className="text-[11px] font-medium text-foreground">参考背面：</Text>
            <RichContent text={card.back} />
          </View>
        ) : (
          <View className="flex-row items-center gap-1">
            <Sparkles size={12} color="#0284c7" />
            <Text className="text-[11px] text-muted-foreground flex-1">
              尚未翻面：可先向助教索要记忆提示，翻面后可继续深挖原理
            </Text>
          </View>
        )}
      </View>
    ),
    getFallbackSuggestions: () => [
      `${card.conceptName}为什么是这个结论？`,
      '有哪些容易混淆的变式或陷阱？',
      '用一个直白具体的例子帮我记牢',
    ],
    fetchSuggestions: (signal) => api.getCardSuggestions(card.id, signal),
    fetchMessages: (signal) => api.getCardMessages(card.id, signal),
    sendChat: (messages) => api.chatCardFollowUp(card.id, messages),
    retryMessage: (messageId) => api.retryCardChatMessage(card.id, messageId),
    clearMessages: () => api.clearCardMessages(card.id),
    onMessageSent: () => onMessageCountChange?.(card.id, 'inc'),
    onCleared: () => onMessageCountChange?.(card.id, 'clear'),
  };

  return <FollowUpChatThread key={card.id} adapter={adapter} onClose={onClose} />;
}
