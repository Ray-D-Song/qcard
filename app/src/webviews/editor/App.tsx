import React, { useEffect, useRef, useState } from 'react';
import { MarkdownWysiwygEditor, type MarkdownEditorHandle } from './MarkdownWysiwygEditor';

interface InitDocPayload {
  docKey: string;
  markdown: string;
  isDark?: boolean;
  serverUrl?: string;
  authToken?: string | null;
}

declare global {
  interface Window {
    ReactNativeWebView?: {
      postMessage: (message: string) => void;
    };
  }
}

function postToNative(type: string, payload?: unknown) {
  window.ReactNativeWebView?.postMessage(JSON.stringify({ type, payload }));
}

export default function EditorWebViewApp() {
  const [docState, setDocState] = useState<InitDocPayload>({
    docKey: 'initial',
    markdown: '',
    isDark: false,
    serverUrl: '',
    authToken: null,
  });
  const editorRef = useRef<MarkdownEditorHandle | null>(null);

  useEffect(() => {
    const handleRawMessage = (rawData: unknown) => {
      if (typeof rawData !== 'string') return;
      try {
        const msg = JSON.parse(rawData) as { type?: string; payload?: unknown };
        if (msg.type === 'INIT_DOC' && msg.payload && typeof msg.payload === 'object') {
          const p = msg.payload as InitDocPayload;
          setDocState({
            docKey: p.docKey || String(Date.now()),
            markdown: p.markdown ?? '',
            isDark: Boolean(p.isDark),
            serverUrl: p.serverUrl ?? '',
            authToken: p.authToken ?? null,
          });
        } else if (msg.type === 'REQUEST_MARKDOWN') {
          const requestId =
            msg.payload && typeof msg.payload === 'object'
              ? (msg.payload as { requestId?: string }).requestId
              : undefined;
          const markdown = editorRef.current?.getMarkdown() ?? '';
          postToNative('MARKDOWN_RESPONSE', { requestId, markdown });
        }
      } catch {
        // Ignore malformed bridge messages
      }
    };

    const onWindowMessage = (event: MessageEvent) => handleRawMessage(event.data);
    const onDocumentMessage = (event: Event) => {
      handleRawMessage((event as MessageEvent).data);
    };

    window.addEventListener('message', onWindowMessage);
    document.addEventListener('message', onDocumentMessage);
    postToNative('READY');

    return () => {
      window.removeEventListener('message', onWindowMessage);
      document.removeEventListener('message', onDocumentMessage);
    };
  }, []);

  return (
    <div style={{ width: '100%', height: '100%', overflow: 'hidden' }}>
      <MarkdownWysiwygEditor
        key={docState.docKey}
        docKey={docState.docKey}
        initialMarkdown={docState.markdown}
        isDark={docState.isDark}
        serverUrl={docState.serverUrl}
        authToken={docState.authToken}
        editorRef={editorRef}
        onChange={(markdown) => postToNative('CHANGE', { markdown })}
      />
    </div>
  );
}
