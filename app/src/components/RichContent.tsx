import React, { useMemo, useState } from 'react';
import { Linking, Modal, Platform, Pressable, TextInput, View, Image } from 'react-native';
import {
  EnrichedMarkdownText,
  type MarkdownStyle,
  type TextContextMenuItem,
} from 'react-native-enriched-markdown';
import type { RichContentProps } from '~/components/RichContent.types';
import { Text } from '~/components/ui/text';
import { useColorScheme } from '~/hooks/useColorScheme';
import { getAuthHeaders, resolveAssetUrl } from '~/lib/api';
import {
  CLOZE_MATCH_RE,
  CLOZE_SPLIT_RE,
  preprocessMarkdownText,
  rewriteAssetLinksInMarkdown,
  splitClozeAnswerAndHint,
} from '~/lib/markdown-math';
import { cn } from '~/lib/utils';

export function RichContent({
  text,
  clozeMode = 'none',
  clozeInputs,
  onClozeInputChange,
  clozeInputEditable = true,
  onClozeSubmit,
  preserveNewlines = true,
  variant = 'compact',
  className,
  onSelectTextForCard,
}: RichContentProps) {
  const { isDarkColorScheme } = useColorScheme();
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const authHeaders = useMemo(() => getAuthHeaders(), []);
  const isDoc = variant === 'document';

  const markdownStyle = useMemo<MarkdownStyle>(() => {
    const fg = isDarkColorScheme ? '#f8fafc' : '#0f172a';
    const mutedFg = isDarkColorScheme ? '#94a3b8' : '#475569';
    const surfaceBg = isDarkColorScheme ? '#18181b' : '#f8fafc';
    const cardBg = isDarkColorScheme ? '#141418' : '#ffffff';
    const borderCol = isDarkColorScheme ? '#27272a' : '#e2e8f0';
    const baseSize = isDoc ? 16 : 14;
    const baseLine = isDoc ? 27 : 22;
    const baseGap = isDoc ? 14 : 6;
    return {
      paragraph: {
        color: fg,
        fontSize: baseSize,
        lineHeight: baseLine,
        marginBottom: baseGap,
      },
      h1: { color: fg, fontSize: isDoc ? 26 : 20, lineHeight: isDoc ? 34 : 28, marginBottom: isDoc ? 12 : 8 },
      h2: { color: fg, fontSize: isDoc ? 20 : 18, lineHeight: isDoc ? 28 : 26, marginTop: isDoc ? 18 : 12, marginBottom: isDoc ? 10 : 6 },
      h3: { color: fg, fontSize: isDoc ? 18 : 16, lineHeight: isDoc ? 26 : 24, marginTop: isDoc ? 14 : 10, marginBottom: isDoc ? 8 : 6 },
      h4: { color: fg, fontSize: isDoc ? 16 : 15, lineHeight: isDoc ? 24 : 22, marginBottom: 6 },
      h5: { color: mutedFg, fontSize: 14, lineHeight: 20, marginBottom: 4 },
      h6: { color: mutedFg, fontSize: 13, lineHeight: 20, marginBottom: 4 },
      list: {
        color: fg,
        fontSize: baseSize,
        lineHeight: baseLine,
        marginBottom: baseGap,
        bulletColor: mutedFg,
        markerColor: mutedFg,
      },
      link: {
        color: isDarkColorScheme ? '#38bdf8' : '#0284c7',
      },
      underline: { color: fg },
      strikethrough: { color: mutedFg },
      code: {
        backgroundColor: isDarkColorScheme ? '#1e293b' : '#f1f5f9',
        color: isDarkColorScheme ? '#e2e8f0' : '#0f172a',
        borderColor: borderCol,
      },
      codeBlock: {
        backgroundColor: isDarkColorScheme ? '#1e293b' : '#f8fafc',
        borderColor: borderCol,
        color: isDarkColorScheme ? '#e2e8f0' : '#0f172a',
        fontSize: isDoc ? 14 : 13,
        lineHeight: isDoc ? 22 : 20,
        borderRadius: 10,
        padding: isDoc ? 14 : 10,
        marginBottom: baseGap,
      },
      blockquote: {
        color: mutedFg,
        fontSize: baseSize,
        lineHeight: baseLine,
        borderColor: isDarkColorScheme ? '#334155' : '#cbd5e1',
        backgroundColor: isDarkColorScheme ? '#0f172a' : '#f8fafc',
        marginBottom: baseGap,
      },
      thematicBreak: {
        color: borderCol,
      },
      table: {
        color: fg,
        fontSize: isDoc ? 14 : 13,
        headerBackgroundColor: surfaceBg,
        headerTextColor: fg,
        rowEvenBackgroundColor: cardBg,
        rowOddBackgroundColor: surfaceBg,
        borderColor: borderCol,
        marginBottom: baseGap,
      },
      math: {
        color: fg,
        backgroundColor: surfaceBg,
      },
      inlineMath: {
        color: fg,
      },
    };
  }, [isDarkColorScheme, isDoc]);

  const contextMenuItems = useMemo<TextContextMenuItem[] | undefined>(() => {
    if (!onSelectTextForCard) return undefined;
    return [
      {
        text: '制作 Anki 卡',
        ...(Platform.OS === 'ios' ? { icon: 'sparkles' } : {}),
        onPress: ({ text: selected }) => {
          const trimmed = selected?.trim();
          if (trimmed) onSelectTextForCard(trimmed);
        },
      },
    ];
  }, [onSelectTextForCard]);

  const hasCloze = clozeMode !== 'none' && /\{\{c\d+::/.test(text);

  const renderMarkdownBlock = (md: string, key?: number) => {
    const prepared = rewriteAssetLinksInMarkdown(
      preprocessMarkdownText(md, { preserveSingleNewlines: preserveNewlines })
    );
    return (
      <EnrichedMarkdownText
        key={key}
        markdown={prepared}
        flavor="github"
        selectable
        allowTrailingMargin={false}
        markdownStyle={markdownStyle}
        contextMenuItems={contextMenuItems}
        imageRequestHeaders={authHeaders}
        onLinkPress={(event) => {
          if (event.url) {
            void Linking.openURL(event.url);
          }
        }}
        onImagePress={(event) => {
          if (event.url) {
            setPreviewUrl(resolveAssetUrl(event.url));
          }
        }}
      />
    );
  };

  return (
    <View className={cn('min-w-0', className)}>
      {!hasCloze ? (
        renderMarkdownBlock(text)
      ) : (
        <View className="gap-1.5">
          {(() => {
            let clozeBlankIdx = 0;
            return text.split(CLOZE_SPLIT_RE).map((part, idx) => {
              if (!part) return null;
              const match = part.match(CLOZE_MATCH_RE);
              if (!match) {
                return renderMarkdownBlock(part, idx);
              }
              const currentBlankIdx = clozeBlankIdx++;
              const { answer, hint } = splitClozeAnswerAndHint(match[1] ?? '');
              if (clozeMode === 'input') {
                return (
                  <TextInput
                    key={idx}
                    value={clozeInputs?.[currentBlankIdx] ?? ''}
                    editable={clozeInputEditable}
                    onChangeText={(val) => onClozeInputChange?.(currentBlankIdx, val)}
                    placeholder={hint || `第 ${currentBlankIdx + 1} 空`}
                    placeholderTextColor={isDarkColorScheme ? '#7dd3fc' : '#0284c7'}
                    returnKeyType="done"
                    onSubmitEditing={() => onClozeSubmit?.()}
                    className="min-w-[140px] self-start rounded-lg border border-primary/50 bg-primary/10 px-3 py-1.5 text-sm font-medium text-foreground"
                  />
                );
              }
              if (clozeMode === 'hidden') {
                return (
                  <View
                    key={idx}
                    className="self-start rounded-md border border-primary/25 bg-primary/10 px-2.5 py-1"
                  >
                    <Text className="text-sm font-semibold text-primary">
                      [{hint || '...'}]
                    </Text>
                  </View>
                );
              }
              return (
                <View
                  key={idx}
                  className="self-start rounded-md border border-emerald-300 bg-emerald-50 dark:border-emerald-700 dark:bg-emerald-950/60 px-2.5 py-1"
                >
                  {renderMarkdownBlock(answer, idx)}
                </View>
              );
            });
          })()}
        </View>
      )}

      <Modal
        visible={Boolean(previewUrl)}
        transparent
        animationType="fade"
        onRequestClose={() => setPreviewUrl(null)}
      >
        <Pressable
          onPress={() => setPreviewUrl(null)}
          className="flex-1 bg-black/80 items-center justify-center p-4"
        >
          {previewUrl && (
            <Image
              source={{ uri: previewUrl, headers: authHeaders }}
              className="w-full h-96 rounded-xl"
              resizeMode="contain"
            />
          )}
        </Pressable>
      </Modal>
    </View>
  );
}
