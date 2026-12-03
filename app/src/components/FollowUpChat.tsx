import type { QuestionFollowUpMessage } from '@qcard/shared';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Pressable,
  ScrollView,
  View,
} from 'react-native';
import {
  RotateCcw,
  Sparkles,
  X,
} from 'lucide-react-native';
import { ChatComposer, useChatImageAttachments } from '~/components/ChatComposer';
import { MessageBubble } from '~/components/ChatMessageBubble';
import { ImageLightbox } from '~/components/ImageLightbox';
import { RichContent } from '~/components/RichContent';
import { Badge, type BadgeVariant } from '~/components/ui/badge';
import { KeyboardAvoidingContainer, useKeyboardShow } from '~/components/ui/keyboard-avoiding';
import { Text } from '~/components/ui/text';
import { useAuth } from '~/hooks/useAuth';
import {
  api,
  getAuthHeaders,
  resolveAssetUrl,
  type FlashcardItem,
  type QuestionChatMessageItem,
  type QuizQuestionItem,
} from '~/lib/api';
import { getCached, invalidateCached, setCached } from '~/lib/cache';

export { MessageBubble };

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

function getQuestionFallbackSuggestions(question: QuizQuestionItem): string[] {
  if (!question.isCorrect) {
    return ['为什么我选/写错了？本质区别在哪', '如何记忆才能不再混淆？', '给我出一道类似的变式题练练'];
  }
  return ['背后的底层原理再讲深一点', '这道题常见的命题陷阱有哪些？', '如果题干条件改一下结论会怎么变？'];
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

  const initialCached = getCached<QuestionChatMessageItem[]>(adapter.cacheKey);
  const [chatMessages, setChatMessages] = useState<QuestionChatMessageItem[]>(
    () => initialCached ?? []
  );
  const chatMessagesRef = useRef(chatMessages);
  chatMessagesRef.current = chatMessages;

  const [loadingHistory, setLoadingHistory] = useState(() => initialCached === undefined);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [draft, setDraft] = useState('');
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);

  const [suggestions, setSuggestions] = useState<string[]>(
    () => suggestionsCache.get(adapter.cacheKey) ?? []
  );
  const [loadingSuggestions, setLoadingSuggestions] = useState(
    () => suggestionsEnabled && !suggestionsCache.has(adapter.cacheKey)
  );

  const adapterRef = useRef(adapter);
  adapterRef.current = adapter;

  const {
    pendingImages,
    setPendingImages,
    addImageFiles,
    pickAndAddImages,
    removeImage,
  } = useChatImageAttachments(supportsVision, (file) =>
    api.uploadProjectAsset(adapterRef.current.projectId, file)
  );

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

  const lastMessage = chatMessages[chatMessages.length - 1];
  const lastErrorId = lastMessage?.status === 'failed' ? lastMessage.id : undefined;

  useKeyboardShow(() => {
    if (chatMessages.length > 0) {
      requestAnimationFrame(() => scrollRef.current?.scrollToEnd({ animated: true }));
    }
  });

  return (
    <KeyboardAvoidingContainer className="flex-1 bg-background flex-col">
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
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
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

      <View className="p-3 border-t border-border bg-card">
        <ChatComposer
          draft={draft}
          onChangeDraft={setDraft}
          onSend={handleSend}
          placeholder={
            supportsVision ? adapter.placeholderWithVision : adapter.placeholderNoVision
          }
          isGenerating={isGenerating}
          supportsVision={supportsVision}
          pendingImages={pendingImages}
          onPickImage={() => void pickAndAddImages()}
          onPasteImageFiles={(files) => void addImageFiles(files.map((file) => ({ file })))}
          onRemoveImage={removeImage}
        />
      </View>

      <ImageLightbox src={lightboxSrc} onClose={() => setLightboxSrc(null)} title="对话图片预览" />
    </KeyboardAvoidingContainer>
  );
}

export function QuestionFollowUpChat({
  projectId,
  question,
  questionIndex,
  badgeLabel,
  onClose,
  onCleared,
}: {
  projectId: string;
  question: QuizQuestionItem;
  questionIndex: number;
  badgeLabel?: string;
  onClose: () => void;
  onCleared?: () => void;
}) {
  const authHeaders = useMemo(() => getAuthHeaders(), []);
  const adapter: FollowUpChatAdapter = {
    subjectId: question.id,
    projectId,
    cacheKey: `qchat:${question.id}`,
    conceptName: question.conceptName,
    badgeLabel: badgeLabel ?? `第 ${questionIndex} 题`,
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
    onCleared,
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
