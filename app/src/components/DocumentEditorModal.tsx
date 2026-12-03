import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Keyboard, Platform, Pressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import { FileEdit, Save, X } from 'lucide-react-native';
import type { DocumentEditorModalProps } from '~/components/DocumentEditorModal.types';
import { SlideSheetModal } from '~/components/ui/animated-panels';
import { Button } from '~/components/ui/button';
import { Input } from '~/components/ui/input';
import { Text } from '~/components/ui/text';
import { useColorScheme } from '~/hooks/useColorScheme';
import { api, getAuthHeaders } from '~/lib/api';
import { invalidateCached } from '~/lib/cache';
import { getServerUrl } from '~/lib/server-config';
import { EDITOR_HTML } from '~/webviews/editor/editorHtml.generated';

export function DocumentEditorModal({
  visible,
  doc,
  projectId,
  onClose,
  onSaved,
}: DocumentEditorModalProps) {
  const insets = useSafeAreaInsets();
  const { isDarkColorScheme } = useColorScheme();
  const isNew = !doc?.id;

  const [filename, setFilename] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [webViewReady, setWebViewReady] = useState(false);
  const [keyboardHeight, setKeyboardHeight] = useState(0);

  const webViewRef = useRef<WebView<{}> | null>(null);
  const latestMarkdownRef = useRef('');
  const docSessionKeyRef = useRef('initial');
  const pendingRequestRef = useRef<{
    requestId: string;
    resolve: (md: string) => void;
    timer: ReturnType<typeof setTimeout>;
  } | null>(null);

  useEffect(() => {
    if (!visible || !doc) {
      setError('');
      setSaving(false);
      setWebViewReady(false);
      setKeyboardHeight(0);
      if (pendingRequestRef.current) {
        clearTimeout(pendingRequestRef.current.timer);
        pendingRequestRef.current = null;
      }
      return;
    }
    docSessionKeyRef.current = `${doc.id ?? 'new'}-${Date.now()}`;
    setFilename(doc.filename || (doc.id ? '' : '新建笔记.md'));
    latestMarkdownRef.current = doc.markdownContent ?? '';
    setError('');
  }, [visible, doc]);

  useEffect(() => {
    if (!visible) {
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

  const sendInitDoc = useCallback(() => {
    if (!doc || !webViewRef.current) return;
    const authHeaders = getAuthHeaders();
    const bearer = authHeaders.Authorization?.replace(/^Bearer\s+/i, '') ?? null;
    webViewRef.current.postMessage(
      JSON.stringify({
        type: 'INIT_DOC',
        payload: {
          docKey: docSessionKeyRef.current,
          markdown: latestMarkdownRef.current,
          isDark: isDarkColorScheme,
          serverUrl: getServerUrl(),
          authToken: bearer,
        },
      })
    );
  }, [doc, isDarkColorScheme]);

  useEffect(() => {
    if (visible && doc && webViewReady) {
      sendInitDoc();
    }
  }, [visible, doc, webViewReady, sendInitDoc]);

  const handleMessage = useCallback(
    (event: WebViewMessageEvent) => {
      try {
        const msg = JSON.parse(event.nativeEvent.data) as {
          type?: string;
          payload?: { markdown?: string; requestId?: string };
        };
        if (msg.type === 'READY') {
          setWebViewReady(true);
        } else if (msg.type === 'CHANGE' && typeof msg.payload?.markdown === 'string') {
          latestMarkdownRef.current = msg.payload.markdown;
        } else if (msg.type === 'MARKDOWN_RESPONSE') {
          const pending = pendingRequestRef.current;
          if (pending && msg.payload?.requestId === pending.requestId) {
            clearTimeout(pending.timer);
            pendingRequestRef.current = null;
            pending.resolve(msg.payload?.markdown ?? latestMarkdownRef.current);
          }
        }
      } catch {
        // Ignore non-JSON messages
      }
    },
    []
  );

  const requestCurrentMarkdown = (): Promise<string> => {
    if (!webViewRef.current || !webViewReady) {
      return Promise.resolve(latestMarkdownRef.current);
    }
    const requestId = `req-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pendingRequestRef.current = null;
        resolve(latestMarkdownRef.current);
      }, 350);
      pendingRequestRef.current = { requestId, resolve, timer };
      webViewRef.current?.postMessage(
        JSON.stringify({ type: 'REQUEST_MARKDOWN', payload: { requestId } })
      );
    });
  };

  const handleSave = async () => {
    if (!doc || saving) return;
    const rawMarkdown = (await requestCurrentMarkdown()).trim();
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

  const serverOrigin = getServerUrl();
  const webViewSource = useMemo(
    () => ({
      html: EDITOR_HTML,
      ...(serverOrigin ? { baseUrl: serverOrigin } : {}),
    }),
    [serverOrigin]
  );

  return (
    <SlideSheetModal
      visible={visible && Boolean(doc)}
      onRequestClose={onClose}
      contentStyle={{
        paddingTop: Platform.OS === 'android' ? insets.top : 0,
        paddingBottom: keyboardHeight > 0 ? keyboardHeight : insets.bottom,
      }}
    >
      {/* Editor Header */}
      <View className="px-4 py-3 border-b border-border bg-card flex-row items-center gap-2">
        <View className="flex-row items-center gap-2 flex-1 min-w-0">
          <FileEdit size={16} color="#0284c7" />
          <Input
            className="flex-1 min-w-0 native:h-9 native:text-sm"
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
              <Text className="text-xs font-semibold text-primary-foreground" numberOfLines={1}>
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

      {/* Native WebView WYSIWYG Editor */}
      {doc && (
        <View className="flex-1 min-h-0 relative">
          {!webViewReady && (
            <View className="absolute inset-0 items-center justify-center bg-background z-10 gap-2">
              <ActivityIndicator size="small" color="#0284c7" />
              <Text className="text-xs text-muted-foreground">正在加载所见即所得编辑器...</Text>
            </View>
          )}
          <WebView<{}>
            ref={webViewRef}
            originWhitelist={['*']}
            source={webViewSource}
            style={{ flex: 1, backgroundColor: isDarkColorScheme ? '#09090b' : '#ffffff' }}
            javaScriptEnabled
            domStorageEnabled
            keyboardDisplayRequiresUserAction={false}
            automaticallyAdjustContentInsets={false}
            scrollEnabled={false}
            onMessage={handleMessage}
          />
        </View>
      )}
    </SlideSheetModal>
  );
}
