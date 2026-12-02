import React, { useMemo, useState } from 'react';
import { Linking, Modal, Pressable, View, Image } from 'react-native';
import { EnrichedMarkdownText, type MarkdownStyle } from 'react-native-enriched-markdown';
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
  preserveNewlines = true,
  className,
}: RichContentProps) {
  const { isDarkColorScheme } = useColorScheme();
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const authHeaders = useMemo(() => getAuthHeaders(), []);

  const markdownStyle = useMemo<MarkdownStyle>(
    () => ({
      paragraph: {
        color: isDarkColorScheme ? '#f8fafc' : '#0f172a',
        fontSize: 14,
        lineHeight: 22,
        marginBottom: 6,
      },
      link: {
        color: isDarkColorScheme ? '#38bdf8' : '#0284c7',
      },
      code: {
        backgroundColor: isDarkColorScheme ? '#1e293b' : '#f1f5f9',
        color: isDarkColorScheme ? '#e2e8f0' : '#0f172a',
      },
      codeBlock: {
        backgroundColor: isDarkColorScheme ? '#1e293b' : '#f8fafc',
        borderRadius: 10,
        padding: 10,
      },
      blockquote: {
        borderColor: isDarkColorScheme ? '#334155' : '#cbd5e1',
        backgroundColor: isDarkColorScheme ? '#0f172a' : '#f8fafc',
      },
    }),
    [isDarkColorScheme]
  );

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
        allowTrailingMargin={false}
        markdownStyle={markdownStyle}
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
          {text.split(CLOZE_SPLIT_RE).map((part, idx) => {
            if (!part) return null;
            const match = part.match(CLOZE_MATCH_RE);
            if (!match) {
              return renderMarkdownBlock(part, idx);
            }
            const { answer, hint } = splitClozeAnswerAndHint(match[1] ?? '');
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
          })}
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
