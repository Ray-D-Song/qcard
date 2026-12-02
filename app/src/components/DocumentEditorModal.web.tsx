import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, View } from 'react-native';
import { FileEdit, Save, X } from 'lucide-react-native';
import type { DocumentEditorModalProps } from '~/components/DocumentEditorModal.types';
import { SlideSheetModal } from '~/components/ui/animated-panels';
import { Button } from '~/components/ui/button';
import { Input } from '~/components/ui/input';
import { Text } from '~/components/ui/text';
import { useColorScheme } from '~/hooks/useColorScheme';
import { api } from '~/lib/api';
import { invalidateCached } from '~/lib/cache';
import { getAuthToken, getServerUrl } from '~/lib/server-config';
import {
  MarkdownWysiwygEditor,
  type MarkdownEditorHandle,
} from '~/webviews/editor/MarkdownWysiwygEditor';

export function DocumentEditorModal({
  visible,
  doc,
  projectId,
  onClose,
  onSaved,
}: DocumentEditorModalProps) {
  const { isDarkColorScheme } = useColorScheme();
  const isNew = !doc?.id;

  const [filename, setFilename] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const editorRef = useRef<MarkdownEditorHandle | null>(null);
  const latestMarkdownRef = useRef('');

  useEffect(() => {
    if (!visible || !doc) {
      setError('');
      setSaving(false);
      return;
    }
    setFilename(doc.filename || (doc.id ? '' : '新建笔记.md'));
    latestMarkdownRef.current = doc.markdownContent ?? '';
    setError('');
  }, [visible, doc]);

  const handleSave = async () => {
    if (!doc || saving) return;
    const rawMarkdown = (editorRef.current?.getMarkdown() ?? latestMarkdownRef.current).trim();
    const cleanFilename = filename.trim() || (isNew ? '新建笔记.md' : doc.filename);
    if (!rawMarkdown) {
      setError('Markdown 内容不能为空');
      return;
    }

    setSaving(true);
    setError('');
    try {
      if (doc.id) {
        const res = await api.updateDocument(projectId, doc.id, {
          filename: cleanFilename,
          markdownContent: rawMarkdown,
        });
        invalidateCached('projects');
        invalidateCached(`project:${projectId}`);
        onSaved({
          id: res.document.id,
          filename: res.document.filename,
          markdownContent: res.document.markdownContent,
        });
      } else {
        const res = await api.createMarkdownDocument(projectId, {
          filename: cleanFilename,
          markdownContent: rawMarkdown,
        });
        invalidateCached('projects');
        invalidateCached(`project:${projectId}`);
        onSaved({
          id: res.document.id,
          filename: res.document.filename,
          markdownContent: rawMarkdown,
        });
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const docKey = doc ? `${doc.id ?? 'new'}-${visible ? 'open' : 'closed'}` : 'empty';

  return (
    <SlideSheetModal visible={visible && Boolean(doc)} onRequestClose={onClose}>
      {/* Editor Header */}
      <View className="px-4 py-3 border-b border-border bg-card flex-row items-center gap-2">
        <View className="flex-row items-center gap-2 flex-1 min-w-0">
          <FileEdit size={16} color="#0284c7" />
          <Input
            className="flex-1 min-w-0 h-9 text-sm"
            value={filename}
            editable={!saving}
            onChangeText={setFilename}
            placeholder="输入文件名，如 知识笔记.md"
            autoCapitalize="none"
            autoCorrect={false}
          />
        </View>

        <View className="flex-row items-center gap-2 shrink-0">
          <Button size="sm" disabled={saving} onPress={() => void handleSave()}>
            <View className="flex-row items-center gap-1.5">
              {saving ? (
                <ActivityIndicator size="small" color="#ffffff" />
              ) : (
                <Save size={14} color="#ffffff" />
              )}
              <Text className="text-xs font-semibold text-primary-foreground">
                {saving ? '保存中...' : isNew ? '创建' : '保存'}
              </Text>
            </View>
          </Button>
          <Pressable
            disabled={saving}
            onPress={onClose}
            className="p-1.5 rounded-lg active:bg-accent"
          >
            <X size={18} color="#64748b" />
          </Pressable>
        </View>
      </View>

      {Boolean(error) && (
        <View className="px-4 py-2 bg-red-50 dark:bg-red-950/40 border-b border-red-200 dark:border-red-900">
          <Text className="text-xs text-red-700 dark:text-red-300">{error}</Text>
        </View>
      )}

      {/* WYSIWYG Editor */}
      {doc && (
        <View className="flex-1 min-h-0">
          <MarkdownWysiwygEditor
            docKey={docKey}
            initialMarkdown={doc.markdownContent}
            isDark={isDarkColorScheme}
            serverUrl={getServerUrl()}
            authToken={getAuthToken()}
            editorRef={editorRef}
            onChange={(md) => {
              latestMarkdownRef.current = md;
            }}
          />
        </View>
      )}
    </SlideSheetModal>
  );
}
