import React, { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Platform,
  Pressable,
  Share,
  View,
} from 'react-native';
import {
  Brain,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  RefreshCw,
} from 'lucide-react-native';
import { RichContent } from '~/components/RichContent';
import { Text } from '~/components/ui/text';
import { getAuthHeaders, resolveAssetUrl, type QuestionChatMessageItem } from '~/lib/api';

async function copyText(text: string): Promise<void> {
  if (Platform.OS === 'web' && typeof navigator !== 'undefined' && navigator.clipboard) {
    await navigator.clipboard.writeText(text);
    return;
  }
  await Share.share({ message: text });
}

export function MessageBubble({
  msg,
  isLastError,
  onRetry,
  onOpenLightbox,
  elapsedSec,
  extraContent,
  defaultShowReasoning = false,
}: {
  msg: QuestionChatMessageItem;
  isLastError: boolean;
  onRetry: (id: string) => void;
  onOpenLightbox: (url: string) => void;
  elapsedSec: number;
  extraContent?: React.ReactNode;
  defaultShowReasoning?: boolean;
}) {
  const isUser = msg.role === 'user';
  const [showReasoning, setShowReasoning] = useState(defaultShowReasoning);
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
