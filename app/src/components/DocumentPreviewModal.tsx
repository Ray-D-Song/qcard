import type { QuestionFollowUpMessage } from '@qcard/shared';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  Easing,
  Keyboard,
  Platform,
  Pressable,
  ScrollView,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  FileText,
  Layers,
  Maximize2,
  MessageSquare,
  Minimize2,
  Pencil,
  Sparkles,
  X,
} from 'lucide-react-native';
import { ChatComposer } from '~/components/ChatComposer';
import { MessageBubble } from '~/components/ChatMessageBubble';
import { ImageLightbox } from '~/components/ImageLightbox';
import { InlineCreatedCards } from '~/components/InlineCreatedCards';
import { RichContent } from '~/components/RichContent';
import { SlideSheetModal } from '~/components/ui/animated-panels';
import { KeyboardAvoidingContainer, useKeyboardShow } from '~/components/ui/keyboard-avoiding';
import { Badge } from '~/components/ui/badge';
import { Text } from '~/components/ui/text';
import { useWebSelectionTooltip } from '~/hooks/useWebSelectionTooltip';
import { api, type GlobalChatMessageItem } from '~/lib/api';
import { extractNearbyMarkdownImages, type NearbyDocumentImage } from '~/lib/selection-images';

export interface PreviewDocumentData {
  id?: string;
  filename: string;
  markdownContent: string;
}

const FOLLOW_UP_QUICK_ACTIONS = [
  '精简卡片正面',
  '补充详细解析与例子',
  '改为 Cloze 填空卡',
  '拆分成多张卡片',
];

export function DocumentPreviewModal({
  visible,
  doc,
  projectId,
  projectTitle,
  onClose,
  onEdit,
  onCardsMutated,
  onOpenProjectCards,
  onStartReview,
}: {
  visible: boolean;
  doc: PreviewDocumentData | null;
  projectId: string;
  projectTitle?: string;
  onClose: () => void;
  onEdit?: (doc: PreviewDocumentData) => void;
  onCardsMutated?: () => void;
  onOpenProjectCards?: () => void;
  onStartReview?: () => void;
}) {
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();

  const overlayRef = useRef<React.ComponentRef<typeof View> | null>(null);
  const contentRef = useRef<React.ComponentRef<typeof View> | null>(null);
  const chatScrollRef = useRef<React.ComponentRef<typeof ScrollView> | null>(null);
  const syncedCardSigsRef = useRef<Set<string>>(new Set());

  const { tooltip, setTooltipWidth, evaluateSelection, clearSelection } = useWebSelectionTooltip({
    enabled: visible && Boolean(doc),
    overlayRef,
    contentRef,
  });

  const [sheetMounted, setSheetMounted] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [sheetExpanded, setSheetExpanded] = useState(false);
  const sheetAnim = useRef(new Animated.Value(0)).current;

  const [selectedSnippet, setSelectedSnippet] = useState('');
  const [threadId, setThreadId] = useState<string | null>(null);
  const [messages, setMessages] = useState<GlobalChatMessageItem[]>([]);
  const [draft, setDraft] = useState('');
  const [elapsedSec, setElapsedSec] = useState(0);
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);
  const [keyboardHeight, setKeyboardHeight] = useState(0);

  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const threadIdRef = useRef(threadId);
  threadIdRef.current = threadId;
  const onCardsMutatedRef = useRef(onCardsMutated);
  onCardsMutatedRef.current = onCardsMutated;

  const generatingMsg = messages.find((m) => m.status === 'generating');
  const isGenerating = Boolean(generatingMsg);
  const hasCreatedCards = useMemo(
    () => messages.some((m) => m.role === 'assistant' && (m.createdCards?.length ?? 0) > 0),
    [messages]
  );

  useEffect(() => {
    if (!visible || !doc) {
      clearSelection();
      setSheetOpen(false);
      setSheetMounted(false);
      setSheetExpanded(false);
      setSelectedSnippet('');
      setThreadId(null);
      setMessages([]);
      setDraft('');
      setKeyboardHeight(0);
      syncedCardSigsRef.current.clear();
    }
  }, [visible, doc, clearSelection]);

  useEffect(() => {
    if (Platform.OS === 'web' || !visible) {
      setKeyboardHeight(0);
      return;
    }
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const showSub = Keyboard.addListener(showEvent, (e) => {
      setKeyboardHeight(Math.max(0, (e.endCoordinates?.height ?? 0) - insets.bottom));
    });
    const hideSub = Keyboard.addListener(hideEvent, () => {
      setKeyboardHeight(0);
    });
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, [visible, insets.bottom]);

  // Animate bottom card-maker drawer
  useEffect(() => {
    if (sheetOpen) {
      setSheetMounted(true);
      const anim = Animated.timing(sheetAnim, {
        toValue: 1,
        duration: 240,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: false,
      });
      anim.start();
      return () => anim.stop();
    }
    const anim = Animated.timing(sheetAnim, {
      toValue: 0,
      duration: 180,
      easing: Easing.in(Easing.cubic),
      useNativeDriver: false,
    });
    anim.start(({ finished }) => {
      if (finished) setSheetMounted(false);
    });
    return () => anim.stop();
  }, [sheetOpen, sheetAnim]);

  const syncCardMutations = useCallback((items: GlobalChatMessageItem[]) => {
    let changed = false;
    for (const m of items) {
      for (const c of m.createdCards ?? []) {
        if (c.status === 'pending') continue;
        const sig = `${c.id}:${c.status ?? 'added'}:${c.action ?? 'created'}:${c.conceptName}:${c.cardType}:${c.front}:${c.back}`;
        if (!syncedCardSigsRef.current.has(sig)) {
          syncedCardSigsRef.current.add(sig);
          changed = true;
        }
      }
    }
    if (changed) {
      onCardsMutatedRef.current?.();
    }
  }, []);

  const refreshMessages = useCallback(
    async (tid: string, signal?: AbortSignal) => {
      const res = await api.listChatMessages(tid, signal);
      if (threadIdRef.current !== tid) return res.messages;
      setMessages(res.messages);
      syncCardMutations(res.messages);
      return res.messages;
    },
    [syncCardMutations]
  );

  // Poll while agent is generating or updating cards
  useEffect(() => {
    if (!visible || !isGenerating || !threadId) return;
    const timer = setInterval(() => {
      void refreshMessages(threadId).catch(() => {});
    }, 800);
    return () => clearInterval(timer);
  }, [visible, isGenerating, threadId, refreshMessages]);

  // Elapsed timer for generating bubble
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

  // Keep chat scrolled to latest output
  const lastMsg = messages[messages.length - 1];
  const scrollSignal = `${messages.length}:${lastMsg?.content?.length ?? 0}:${lastMsg?.reasoning?.length ?? 0}:${lastMsg?.createdCards?.length ?? 0}`;
  useEffect(() => {
    if (!sheetOpen) return;
    const timer = setTimeout(() => {
      chatScrollRef.current?.scrollToEnd({ animated: true });
    }, 40);
    return () => clearTimeout(timer);
  }, [sheetOpen, scrollSignal]);

  const sendMessageOnThread = useCallback(
    async (
      targetTid: string,
      content: string,
      baseMessages: GlobalChatMessageItem[],
      images?: string[]
    ) => {
      const cleanImages = (images ?? []).filter(Boolean);
      const historyPayload: QuestionFollowUpMessage[] = [
        ...baseMessages
          .filter((m) => m.status === 'completed' && (m.content.trim().length > 0 || (m.images?.length ?? 0) > 0))
          .map((m) => ({
            role: m.role,
            content: m.content,
            ...(m.images?.length ? { images: m.images } : {}),
          })),
        {
          role: 'user',
          content,
          ...(cleanImages.length > 0 ? { images: cleanImages } : {}),
        },
      ];

      const now = new Date().toISOString();
      const tempUserId = `temp-u-${Date.now()}`;
      const tempAssistantId = `temp-a-${Date.now()}`;

      const tempUser: GlobalChatMessageItem = {
        id: tempUserId,
        threadId: targetTid,
        projectId,
        projectTitle: projectTitle ?? null,
        role: 'user',
        status: 'completed',
        content,
        reasoning: '',
        images: cleanImages,
        createdCards: [],
        createdAt: now,
        updatedAt: now,
      };
      const tempAssistant: GlobalChatMessageItem = {
        id: tempAssistantId,
        threadId: targetTid,
        projectId,
        projectTitle: projectTitle ?? null,
        role: 'assistant',
        status: 'generating',
        content: '',
        reasoning: '',
        images: [],
        createdCards: [],
        createdAt: now,
        updatedAt: now,
      };
      setMessages((prev) => [...prev, tempUser, tempAssistant]);

      try {
        const res = await api.sendChatMessage(targetTid, {
          projectId,
          messages: historyPayload,
        });
        if (threadIdRef.current !== targetTid) return;
        setMessages((prev) => {
          const filtered = prev.filter((m) => m.id !== tempUserId && m.id !== tempAssistantId);
          return [...filtered, res.userMessage, res.assistantMessage];
        });
      } catch (err) {
        if (threadIdRef.current !== targetTid) return;
        const errMsg = err instanceof Error ? err.message : '发送失败，请重试';
        setMessages((prev) =>
          prev.map((m) =>
            m.id === tempAssistantId ? { ...m, status: 'failed', errorMessage: errMsg } : m
          )
        );
      }
    },
    [projectId, projectTitle]
  );

  const startSelectionToCard = useCallback(
    async (rawSelected: string, domSelectedImages?: NearbyDocumentImage[]) => {
      if (!doc) return;
      const snippet = rawSelected.slice(0, 2000).trim();
      if (!snippet) return;

      const nearbyImages = extractNearbyMarkdownImages(
        doc.markdownContent,
        snippet,
        domSelectedImages
      );
      const attachedAssetUrls = nearbyImages
        .map((img) => img.url)
        .filter((u) => /^\/api\/(?:projects|chat)\//.test(u));
      const externalImages = nearbyImages.filter(
        (img) => !/^\/api\/(?:projects|chat)\//.test(img.url)
      );

      clearSelection();
      setSelectedSnippet(snippet);
      setDraft('');
      setSheetExpanded(false);
      setSheetOpen(true);
      syncedCardSigsRef.current.clear();

      const assetImgList = nearbyImages.filter((img) => attachedAssetUrls.includes(img.url));
      const assetNote =
        assetImgList.length > 0
          ? `\n\n（已附带划选处附近的 ${assetImgList.length} 张资料配图：${assetImgList
              .map((img, idx) => `附图${idx + 1}${img.alt ? `「${img.alt}」` : ''}`)
              .join('、')}；请结合配图理解并在需要时于卡片 front/back 中原样保留对应图片）`
          : '';
      const externalNote =
        externalImages.length > 0
          ? `\n\n划选处附近外部配图：\n${externalImages
              .map((img, idx) => `- ![${img.alt || `配图${idx + 1}`}](${img.url})`)
              .join('\n')}`
          : '';
      const prompt = `请根据我在资料《${doc.filename}》中划选的这段内容制作 Anki 记忆卡（提炼核心考点，卡片数量由你根据内容信息量与知识点密度自主决定）：\n\n「${snippet}」${assetNote}${externalNote}`;
      const now = new Date().toISOString();
      const pendingTempUser: GlobalChatMessageItem = {
        id: 'init-u',
        threadId: 'init',
        projectId,
        projectTitle: projectTitle ?? null,
        role: 'user',
        status: 'completed',
        content: prompt,
        reasoning: '',
        images: attachedAssetUrls,
        createdCards: [],
        createdAt: now,
        updatedAt: now,
      };
      const pendingTempAssistant: GlobalChatMessageItem = {
        id: 'init-a',
        threadId: 'init',
        projectId,
        projectTitle: projectTitle ?? null,
        role: 'assistant',
        status: 'generating',
        content: '',
        reasoning: '',
        images: [],
        createdCards: [],
        createdAt: now,
        updatedAt: now,
      };
      setThreadId(null);
      setMessages([pendingTempUser, pendingTempAssistant]);

      try {
        const created = await api.createChatThread({
          projectId,
          title: `划词制卡 · ${doc.filename.slice(0, 42)}`,
        });
        const tid = created.thread.id;
        threadIdRef.current = tid;
        setThreadId(tid);
        setMessages([]);
        await sendMessageOnThread(tid, prompt, [], attachedAssetUrls);
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : '发起制卡对话失败，请重试';
        setMessages((prev) =>
          prev.map((m) =>
            m.id === 'init-a' ? { ...m, status: 'failed', errorMessage: errMsg } : m
          )
        );
      }
    },
    [doc, projectId, projectTitle, sendMessageOnThread, clearSelection]
  );

  const handleStartSelectionToCard = useCallback(async () => {
    if (!tooltip) return;
    await startSelectionToCard(tooltip.text, tooltip.images);
  }, [tooltip, startSelectionToCard]);

  const handleConfirmCard = useCallback(
    async (messageId: string, cardId: string) => {
      if (!threadId) return;
      await api.confirmChatCard(threadId, messageId, cardId);
      setMessages((prev) =>
        prev.map((m) => ({
          ...m,
          createdCards: (m.createdCards ?? []).map((c) =>
            c.id === cardId ? { ...c, status: 'added' as const } : c
          ),
        }))
      );
      onCardsMutatedRef.current?.();
    },
    [threadId]
  );

  const handleFollowUpSend = useCallback(
    (rawText?: string) => {
      const text = (rawText ?? draft).trim();
      if (!text || isGenerating || !threadId) return;
      if (rawText === undefined) setDraft('');
      void sendMessageOnThread(threadId, text, messagesRef.current);
    },
    [draft, isGenerating, threadId, sendMessageOnThread]
  );

  const handleRetry = useCallback(
    async (messageId: string) => {
      if (!threadId || isGenerating) return;
      setMessages((prev) =>
        prev.map((m) =>
          m.id === messageId
            ? { ...m, status: 'generating', errorMessage: undefined, createdCards: [] }
            : m
        )
      );
      try {
        await api.retryChatMessage(threadId, messageId);
        await refreshMessages(threadId);
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : '重试失败';
        setMessages((prev) =>
          prev.map((m) =>
            m.id === messageId ? { ...m, status: 'failed', errorMessage: errMsg } : m
          )
        );
      }
    },
    [threadId, isGenerating, refreshMessages]
  );

  const availableForSheet = Math.max(240, windowHeight - keyboardHeight - insets.top - 56);
  const sheetMaxHeight = Math.round(
    Math.min(
      availableForSheet,
      Math.max(320, windowHeight * (sheetExpanded ? 0.86 : 0.62))
    )
  );
  const sheetTranslateY = sheetAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [sheetMaxHeight + 24, 0],
  });
  const lastErrorId = messages[messages.length - 1]?.status === 'failed'
    ? messages[messages.length - 1]?.id
    : undefined;

  useKeyboardShow(() => {
    if (sheetOpen && messages.length > 0) {
      requestAnimationFrame(() => chatScrollRef.current?.scrollToEnd({ animated: true }));
    }
  });

  return (
    <SlideSheetModal
      visible={visible && Boolean(doc)}
      onRequestClose={onClose}
      contentStyle={{
        paddingTop: Platform.OS === 'android' ? insets.top : 0,
        paddingBottom: insets.bottom,
      }}
    >
      {/* Preview Top Bar */}
      <View className="px-4 py-3 border-b border-border flex-row items-center justify-between gap-2 bg-card">
        <View className="flex-row items-center gap-2 flex-1 min-w-0">
          <FileText size={16} color="#0284c7" />
          <Text className="text-sm font-semibold text-foreground" numberOfLines={1}>
            {doc?.filename}
          </Text>
          <Badge variant="outline" className="hidden sm:flex">
            {Platform.OS === 'web' ? '划词可一键制作 Anki 卡' : '长按选词点「制作 Anki 卡」'}
          </Badge>
        </View>

        <View className="flex-row items-center gap-1.5 shrink-0">
          {Boolean(onEdit && doc) && (
            <Pressable
              onPress={() => doc && onEdit?.(doc)}
              className="flex-row items-center gap-1 rounded-lg border border-border bg-background px-2.5 py-1 active:bg-accent"
            >
              <Pencil size={13} color="#0284c7" />
              <Text className="text-xs font-medium text-foreground">编辑</Text>
            </Pressable>
          )}
          {messages.length > 0 && !sheetOpen && (
            <Pressable
              onPress={() => setSheetOpen(true)}
              className="flex-row items-center gap-1 rounded-lg border border-primary/40 bg-primary/10 px-2.5 py-1 active:opacity-80"
            >
              <MessageSquare size={13} color="#0284c7" />
              <Text className="text-xs font-medium text-primary">制卡对话</Text>
            </Pressable>
          )}
          <Pressable onPress={onClose} className="p-1.5 rounded-lg active:bg-accent">
            <X size={18} color="#64748b" />
          </Pressable>
        </View>
      </View>

      {/* Relative Host for ScrollView + Floating Tooltip + Bottom Sliding Chat Sheet */}
      <KeyboardAvoidingContainer className="flex-1 min-h-0">
      <View ref={overlayRef} className="flex-1 relative min-h-0">
        <ScrollView
          className="flex-1"
          scrollEventThrottle={16}
          onScroll={
            Platform.OS === 'web'
              ? () => {
                  if (tooltip) {
                    requestAnimationFrame(evaluateSelection);
                  }
                }
              : undefined
          }
          contentContainerStyle={{
            paddingHorizontal: Platform.OS === 'web' ? 24 : 18,
            paddingTop: Platform.OS === 'web' ? 28 : 18,
            paddingBottom: sheetMounted ? 140 : 48,
            maxWidth: 740,
            width: '100%',
            alignSelf: 'center',
          }}
        >
          <View ref={contentRef} className="select-text">
            {Platform.OS !== 'web' && doc && (
              <View className="mb-3 rounded-lg border border-border/70 bg-secondary/50 px-3 py-1.5 flex-row items-center gap-1.5">
                <Sparkles size={12} color="#0284c7" />
                <Text className="text-[11px] text-muted-foreground flex-1">
                  长按正文划词，点击系统菜单「制作 Anki 卡」即可底部唤起制卡对话
                </Text>
              </View>
            )}
            {doc && (
              <RichContent
                text={doc.markdownContent}
                variant="document"
                onSelectTextForCard={(selected) => void startSelectionToCard(selected)}
              />
            )}
          </View>
        </ScrollView>

        {/* Web Floating Selection Tooltip */}
        {Platform.OS === 'web' && tooltip && (
          <View
            style={{
              position: 'absolute',
              left: tooltip.left,
              top: tooltip.top,
              zIndex: 40,
            }}
            {...({
              'data-selection-tooltip': 'true',
              onMouseDown: (e: { preventDefault?: () => void }) => e.preventDefault?.(),
            } as Record<string, unknown>)}
          >
            <Pressable
              onLayout={(e) => setTooltipWidth(e.nativeEvent.layout.width)}
              onPress={() => void handleStartSelectionToCard()}
              className="flex-row items-center gap-1.5 rounded-full bg-slate-900 dark:bg-sky-600 px-3.5 py-2 shadow-lg border border-white/15 active:opacity-90"
            >
              <Sparkles size={13} color="#ffffff" />
              <Text className="text-xs font-semibold text-white">制作 Anki 卡</Text>
            </Pressable>
          </View>
        )}

        {/* Bottom Sliding AI Card-Maker Chat Drawer */}
        {sheetMounted && (
          <Animated.View
            style={{
              position: 'absolute',
              left: 0,
              right: 0,
              bottom: keyboardHeight,
              height: sheetMaxHeight,
              opacity: sheetAnim,
              transform: [{ translateY: sheetTranslateY }],
              zIndex: 50,
            }}
          >
            <View
              className="flex-1 mx-auto w-full max-w-[900px] rounded-t-2xl border border-b-0 border-border bg-card overflow-hidden"
              style={{
                shadowColor: '#000',
                shadowOffset: { width: 0, height: -4 },
                shadowOpacity: 0.14,
                shadowRadius: 16,
                elevation: 16,
              }}
            >
              {/* Drawer Header */}
              <View className="px-4 py-2.5 border-b border-border flex-row items-center justify-between gap-2 bg-card">
                <View className="flex-row items-center gap-2 flex-1 min-w-0">
                  <View className="h-6 w-6 rounded-lg bg-primary/15 items-center justify-center">
                    <Layers size={14} color="#0284c7" />
                  </View>
                  <Text className="text-sm font-semibold text-foreground">划词制卡助手</Text>
                  {Boolean(projectTitle) && (
                    <Badge variant="secondary">{projectTitle}</Badge>
                  )}
                </View>

                <View className="flex-row items-center gap-1 shrink-0">
                  <Pressable
                    onPress={() => setSheetExpanded((v) => !v)}
                    accessibilityLabel={sheetExpanded ? '还原高度' : '展开对话'}
                    className="p-1.5 rounded-lg active:bg-accent"
                  >
                    {sheetExpanded ? (
                      <Minimize2 size={15} color="#64748b" />
                    ) : (
                      <Maximize2 size={15} color="#64748b" />
                    )}
                  </Pressable>
                  <Pressable
                    onPress={() => setSheetOpen(false)}
                    accessibilityLabel="收起制卡弹窗"
                    className="p-1.5 rounded-lg active:bg-accent"
                  >
                    <X size={16} color="#64748b" />
                  </Pressable>
                </View>
              </View>

              {/* Selected Snippet Strip */}
              {Boolean(selectedSnippet) && (
                <View className="px-4 py-2 bg-secondary/45 border-b border-border/70">
                  <View className="border-l-2 border-primary pl-2.5">
                    <Text className="text-[11px] font-medium text-primary">当前划词片段</Text>
                    <Text className="text-xs text-muted-foreground leading-relaxed" numberOfLines={2}>
                      {selectedSnippet}
                    </Text>
                  </View>
                </View>
              )}

              {/* Messages & Live Process & Preview Cards */}
              <ScrollView
                ref={chatScrollRef}
                className="flex-1 bg-background/60"
                keyboardDismissMode="interactive"
                keyboardShouldPersistTaps="handled"
                contentContainerStyle={{ padding: 14, gap: 10 }}
              >
                {messages.map((msg) => (
                  <MessageBubble
                    key={msg.id}
                    msg={msg}
                    isLastError={msg.id === lastErrorId}
                    onRetry={(id) => void handleRetry(id)}
                    onOpenLightbox={(url) => setLightboxSrc(url)}
                    elapsedSec={elapsedSec}
                    defaultShowReasoning
                    extraContent={
                      msg.role === 'assistant' && msg.createdCards?.length > 0 ? (
                        <InlineCreatedCards
                          cards={msg.createdCards}
                          defaultRevealed
                          hideProjectLink
                          onConfirmCard={(card) => handleConfirmCard(msg.id, card.id)}
                          onOpenProjectCards={
                            onOpenProjectCards
                              ? () => {
                                  onClose();
                                  onOpenProjectCards();
                                }
                              : undefined
                          }
                          onStartReview={
                            onStartReview
                              ? () => {
                                  onClose();
                                  onStartReview();
                                }
                              : undefined
                          }
                        />
                      ) : undefined
                    }
                  />
                ))}
              </ScrollView>

              {/* Quick Follow-Up Suggestions + Input Composer */}
              <View className="border-t border-border bg-card px-3 py-2.5 gap-2">
                {hasCreatedCards && !isGenerating && (
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={{ gap: 6 }}
                  >
                    {FOLLOW_UP_QUICK_ACTIONS.map((actionText) => (
                      <Pressable
                        key={actionText}
                        onPress={() => handleFollowUpSend(actionText)}
                        className="rounded-full border border-border bg-secondary/60 px-2.5 py-1 active:bg-accent"
                      >
                        <Text className="text-[11px] text-foreground">{actionText}</Text>
                      </Pressable>
                    ))}
                  </ScrollView>
                )}

                <ChatComposer
                  draft={draft}
                  onChangeDraft={setDraft}
                  onSend={() => handleFollowUpSend()}
                  placeholder="追问或修改卡片，如「精简正面」「补充公式推导」「改为填空卡」..."
                  isGenerating={isGenerating}
                  sendDisabled={!threadId}
                />
              </View>
            </View>
          </Animated.View>
        )}
      </View>
      </KeyboardAvoidingContainer>

      <ImageLightbox src={lightboxSrc} onClose={() => setLightboxSrc(null)} />
    </SlideSheetModal>
  );
}
