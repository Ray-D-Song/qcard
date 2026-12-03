import React, { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { BlockMath, InlineMath } from '@tiptap/extension-mathematics';
import { Markdown } from '@tiptap/markdown';
import { TableKit } from '@tiptap/extension-table';
import Image from '@tiptap/extension-image';
import Placeholder from '@tiptap/extension-placeholder';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import { normalizeMathForEditor } from '../../lib/editor-markdown';
import './editor.css';

export interface MarkdownEditorHandle {
  getMarkdown: () => string;
}

export interface MarkdownWysiwygEditorProps {
  docKey: string;
  initialMarkdown: string;
  isDark?: boolean;
  serverUrl?: string;
  authToken?: string | null;
  placeholder?: string;
  onChange?: (markdown: string) => void;
  editorRef?: React.RefObject<MarkdownEditorHandle | null>;
}

interface MathDialogState {
  mode: 'inline' | 'block';
  latex: string;
  pos?: number;
}

const MATH_SNIPPETS: Array<{ label: string; insert: string }> = [
  { label: '分数', insert: '\\frac{a}{b}' },
  { label: '根号', insert: '\\sqrt{x}' },
  { label: '上标', insert: 'x^{2}' },
  { label: '下标', insert: 'x_{i}' },
  { label: '求和', insert: '\\sum_{i=1}^{n} ' },
  { label: '积分', insert: '\\int_{a}^{b} ' },
  { label: '非 ¬', insert: '\\neg ' },
  { label: '异或 ⊕', insert: '\\oplus ' },
  { label: '上划线', insert: '\\overline{A}' },
  { label: '箭头 →', insert: '\\rightarrow ' },
  { label: '≤', insert: '\\le ' },
  { label: '≥', insert: '\\ge ' },
  { label: '≠', insert: '\\ne ' },
];

const KATEX_BASE_OPTIONS = {
  throwOnError: false,
  strict: false,
} as const;

export function MarkdownWysiwygEditor({
  docKey,
  initialMarkdown,
  isDark = false,
  serverUrl = '',
  authToken = null,
  placeholder = '开始编写 Markdown 笔记，点击上方 $x$ / $$ 可可视化编辑公式...',
  onChange,
  editorRef,
}: MarkdownWysiwygEditorProps) {
  const [viewMode, setViewMode] = useState<'wysiwyg' | 'source'>('wysiwyg');
  const [sourceText, setSourceText] = useState(() => initialMarkdown);
  const [mathDialog, setMathDialog] = useState<MathDialogState | null>(null);
  const [, setSelectionTick] = useState(0);

  const mathInputRef = useRef<HTMLTextAreaElement | null>(null);
  const viewModeRef = useRef(viewMode);
  viewModeRef.current = viewMode;
  const sourceTextRef = useRef(sourceText);
  sourceTextRef.current = sourceText;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const serverUrlRef = useRef(serverUrl);
  serverUrlRef.current = serverUrl;
  const authTokenRef = useRef(authToken);
  authTokenRef.current = authToken;
  const normalizedInitial = useMemo(() => normalizeMathForEditor(initialMarkdown), [initialMarkdown]);

  const extensions = useMemo(() => {
    const CustomBlockMath = BlockMath.extend({
      markdownTokenizer: {
        name: 'blockMath',
        level: 'block',
        start: (src: string) => src.indexOf('$$'),
        tokenize: (src: string) => {
          const match = src.match(/^\$\$((?:\\.|[^$\\])+?)\$\$/);
          if (!match) return undefined;
          return {
            type: 'blockMath',
            raw: match[0],
            latex: match[1].trim(),
          };
        },
      },
    }).configure({
      katexOptions: { ...KATEX_BASE_OPTIONS, displayMode: true },
      onClick: (node, pos) => {
        setMathDialog({
          mode: 'block',
          latex: String(node.attrs.latex ?? ''),
          pos,
        });
      },
    });

    const CustomInlineMath = InlineMath.extend({
      markdownTokenizer: {
        name: 'inlineMath',
        level: 'inline',
        start: (src: string) => src.indexOf('$'),
        tokenize: (src: string) => {
          // Handle $$...$$ if embedded mid-paragraph/table cell, else single-line $...$
          const doubleMatch = src.match(/^\$\$((?:\\.|[^$\\\n])+?)\$\$/);
          if (doubleMatch) {
            return {
              type: 'inlineMath',
              raw: doubleMatch[0],
              latex: doubleMatch[1].trim(),
            };
          }
          const singleMatch = src.match(/^\$((?:\\.|[^$\\\n])+?)\$(?!\$)/);
          if (!singleMatch) return undefined;
          return {
            type: 'inlineMath',
            raw: singleMatch[0],
            latex: singleMatch[1].trim(),
          };
        },
      },
    }).configure({
      katexOptions: { ...KATEX_BASE_OPTIONS, displayMode: false },
      onClick: (node, pos) => {
        setMathDialog({
          mode: 'inline',
          latex: String(node.attrs.latex ?? ''),
          pos,
        });
      },
    });

    const AuthAwareImage = Image.extend({
      addNodeView() {
        return ({ node }) => {
          const img = document.createElement('img');
          const rawSrc = String(node.attrs.src ?? '');
          if (node.attrs.alt) img.alt = String(node.attrs.alt);
          if (node.attrs.title) img.title = String(node.attrs.title);

          let objectUrl: string | null = null;
          let cancelled = false;

          const base = serverUrlRef.current.replace(/\/+$/, '');
          const token = authTokenRef.current;
          const resolvedSrc = rawSrc.startsWith('/api/') && base ? `${base}${rawSrc}` : rawSrc;

          if (rawSrc.startsWith('/api/') && token) {
            fetch(resolvedSrc, { headers: { Authorization: `Bearer ${token}` } })
              .then((res) => (res.ok ? res.blob() : Promise.reject(new Error('image fetch failed'))))
              .then((blob) => {
                if (cancelled) return;
                objectUrl = URL.createObjectURL(blob);
                img.src = objectUrl;
              })
              .catch(() => {
                if (!cancelled) img.src = resolvedSrc;
              });
          } else {
            img.src = resolvedSrc;
          }

          return {
            dom: img,
            destroy() {
              cancelled = true;
              if (objectUrl) URL.revokeObjectURL(objectUrl);
            },
          };
        };
      },
    }).configure({ inline: false, allowBase64: true });

    return [
      StarterKit,
      Markdown,
      TableKit.configure({
        table: { resizable: false },
      }),
      AuthAwareImage,
      CustomBlockMath,
      CustomInlineMath,
      Placeholder.configure({ placeholder }),
    ];
  }, [placeholder]);

  const editor = useEditor(
    {
      extensions,
      content: normalizedInitial,
      contentType: 'markdown',
      editorProps: {
        attributes: {
          class: 'qcard-md-prose',
        },
      },
      onUpdate: ({ editor: ed }) => {
        const md = ed.getMarkdown();
        sourceTextRef.current = md;
        onChangeRef.current?.(md);
      },
      onSelectionUpdate: () => {
        setSelectionTick((t) => t + 1);
      },
    },
    [docKey]
  );

  // Sync when initialMarkdown updates externally for the same docKey (e.g. WebView async INIT_DOC)
  const lastLoadedRef = useRef<{ docKey: string; raw: string }>({
    docKey,
    raw: initialMarkdown,
  });

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    if (
      lastLoadedRef.current.docKey === docKey &&
      lastLoadedRef.current.raw === initialMarkdown
    ) {
      return;
    }
    lastLoadedRef.current = { docKey, raw: initialMarkdown };
    const normalized = normalizeMathForEditor(initialMarkdown);
    setSourceText(initialMarkdown);
    sourceTextRef.current = initialMarkdown;
    editor.commands.setContent(normalized, { contentType: 'markdown' });
  }, [editor, docKey, initialMarkdown]);

  const getCurrentMarkdown = useCallback(() => {
    if (viewModeRef.current === 'source') {
      return sourceTextRef.current;
    }
    return editor && !editor.isDestroyed ? editor.getMarkdown() : sourceTextRef.current;
  }, [editor]);

  useImperativeHandle(
    editorRef,
    () => ({
      getMarkdown: getCurrentMarkdown,
    }),
    [getCurrentMarkdown]
  );

  const switchViewMode = (next: 'wysiwyg' | 'source') => {
    if (next === viewMode || !editor || editor.isDestroyed) return;
    if (next === 'source') {
      const md = editor.getMarkdown();
      setSourceText(md);
      sourceTextRef.current = md;
      setViewMode('source');
    } else {
      const normalized = normalizeMathForEditor(sourceTextRef.current);
      editor.commands.setContent(normalized, { contentType: 'markdown' });
      setViewMode('wysiwyg');
    }
  };

  const handleSourceChange = (val: string) => {
    setSourceText(val);
    sourceTextRef.current = val;
    onChangeRef.current?.(val);
  };

  useEffect(() => {
    if (mathDialog) {
      const t = setTimeout(() => mathInputRef.current?.focus(), 40);
      return () => clearTimeout(t);
    }
  }, [mathDialog]);

  const previewHtml = useMemo(() => {
    if (!mathDialog) return '';
    const raw = mathDialog.latex.trim();
    if (!raw) return '<span style="opacity:0.5;font-size:12px">输入 LaTeX 公式实时预览</span>';
    return katex.renderToString(raw, {
      ...KATEX_BASE_OPTIONS,
      displayMode: mathDialog.mode === 'block',
    });
  }, [mathDialog]);

  const commitMathDialog = () => {
    if (!editor || editor.isDestroyed || !mathDialog) return;
    const latex = mathDialog.latex.trim();
    if (!latex) {
      if (mathDialog.pos !== undefined) {
        if (mathDialog.mode === 'block') {
          editor.chain().focus().deleteBlockMath({ pos: mathDialog.pos }).run();
        } else {
          editor.chain().focus().deleteInlineMath({ pos: mathDialog.pos }).run();
        }
      }
      setMathDialog(null);
      return;
    }

    if (mathDialog.pos !== undefined) {
      if (mathDialog.mode === 'block') {
        editor.chain().focus().updateBlockMath({ pos: mathDialog.pos, latex }).run();
      } else {
        editor.chain().focus().updateInlineMath({ pos: mathDialog.pos, latex }).run();
      }
    } else if (mathDialog.mode === 'block') {
      editor.chain().focus().insertBlockMath({ latex }).run();
    } else {
      editor.chain().focus().insertInlineMath({ latex }).run();
    }
    setMathDialog(null);
  };

  const deleteMathNode = () => {
    if (!editor || editor.isDestroyed || !mathDialog || mathDialog.pos === undefined) {
      setMathDialog(null);
      return;
    }
    if (mathDialog.mode === 'block') {
      editor.chain().focus().deleteBlockMath({ pos: mathDialog.pos }).run();
    } else {
      editor.chain().focus().deleteInlineMath({ pos: mathDialog.pos }).run();
    }
    setMathDialog(null);
  };

  const insertSnippet = (snippet: string) => {
    if (!mathDialog) return;
    const el = mathInputRef.current;
    if (!el) {
      setMathDialog({ ...mathDialog, latex: `${mathDialog.latex}${snippet}` });
      return;
    }
    const start = el.selectionStart ?? mathDialog.latex.length;
    const end = el.selectionEnd ?? start;
    const nextLatex =
      mathDialog.latex.slice(0, start) + snippet + mathDialog.latex.slice(end);
    setMathDialog({ ...mathDialog, latex: nextLatex });
    requestAnimationFrame(() => {
      el.focus();
      const cursor = start + snippet.length;
      el.setSelectionRange(cursor, cursor);
    });
  };

  return (
    <div className={`qcard-md-editor${isDark ? ' is-dark' : ''}`}>
      {/* Toolbar */}
      <div className="qcard-md-toolbar">
        <div className="qcard-md-seg">
          <button
            type="button"
            className={`qcard-md-seg-btn${viewMode === 'wysiwyg' ? ' is-active' : ''}`}
            onClick={() => switchViewMode('wysiwyg')}
          >
            可视化
          </button>
          <button
            type="button"
            className={`qcard-md-seg-btn${viewMode === 'source' ? ' is-active' : ''}`}
            onClick={() => switchViewMode('source')}
          >
            源码
          </button>
        </div>

        {viewMode === 'wysiwyg' && editor && !editor.isDestroyed && (
          <>
            <div className="qcard-md-divider" />
            <button
              type="button"
              className="qcard-md-tool-btn is-math"
              onClick={() => setMathDialog({ mode: 'inline', latex: '' })}
              title="插入行内公式 $...$"
            >
              $x$ 行内公式
            </button>
            <button
              type="button"
              className="qcard-md-tool-btn is-math"
              onClick={() => setMathDialog({ mode: 'block', latex: '' })}
              title="插入块级公式 $$...$$"
            >
              $$ 块公式
            </button>
            <div className="qcard-md-divider" />
            <button
              type="button"
              className={`qcard-md-tool-btn${editor.isActive('heading', { level: 1 }) ? ' is-active' : ''}`}
              onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}
            >
              H1
            </button>
            <button
              type="button"
              className={`qcard-md-tool-btn${editor.isActive('heading', { level: 2 }) ? ' is-active' : ''}`}
              onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
            >
              H2
            </button>
            <button
              type="button"
              className={`qcard-md-tool-btn${editor.isActive('heading', { level: 3 }) ? ' is-active' : ''}`}
              onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}
            >
              H3
            </button>
            <button
              type="button"
              className={`qcard-md-tool-btn${editor.isActive('bold') ? ' is-active' : ''}`}
              onClick={() => editor.chain().focus().toggleBold().run()}
            >
              B
            </button>
            <button
              type="button"
              className={`qcard-md-tool-btn${editor.isActive('italic') ? ' is-active' : ''}`}
              onClick={() => editor.chain().focus().toggleItalic().run()}
            >
              <em>I</em>
            </button>
            <button
              type="button"
              className={`qcard-md-tool-btn${editor.isActive('bulletList') ? ' is-active' : ''}`}
              onClick={() => editor.chain().focus().toggleBulletList().run()}
            >
              • 列表
            </button>
            <button
              type="button"
              className={`qcard-md-tool-btn${editor.isActive('orderedList') ? ' is-active' : ''}`}
              onClick={() => editor.chain().focus().toggleOrderedList().run()}
            >
              1. 列表
            </button>
            <button
              type="button"
              className={`qcard-md-tool-btn${editor.isActive('blockquote') ? ' is-active' : ''}`}
              onClick={() => editor.chain().focus().toggleBlockquote().run()}
            >
              引用
            </button>
            <button
              type="button"
              className={`qcard-md-tool-btn${editor.isActive('code') ? ' is-active' : ''}`}
              onClick={() => editor.chain().focus().toggleCode().run()}
            >
              `代码`
            </button>
            <button
              type="button"
              className={`qcard-md-tool-btn${editor.isActive('codeBlock') ? ' is-active' : ''}`}
              onClick={() => editor.chain().focus().toggleCodeBlock().run()}
            >
              代码块
            </button>
            <button
              type="button"
              className="qcard-md-tool-btn"
              onClick={() =>
                editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
              }
            >
              表格
            </button>
            <div className="qcard-md-divider" />
            <button
              type="button"
              className="qcard-md-tool-btn"
              disabled={!editor.can().undo()}
              onClick={() => editor.chain().focus().undo().run()}
            >
              撤销
            </button>
            <button
              type="button"
              className="qcard-md-tool-btn"
              disabled={!editor.can().redo()}
              onClick={() => editor.chain().focus().redo().run()}
            >
              重做
            </button>
          </>
        )}
      </div>

      {/* Editor Body */}
      {viewMode === 'wysiwyg' ? (
        <div
          className="qcard-md-body"
          onClick={(e) => {
            if (e.target === e.currentTarget && editor && !editor.isDestroyed) {
              editor.commands.focus('end');
            }
          }}
        >
          <EditorContent editor={editor} />
        </div>
      ) : (
        <textarea
          className="qcard-md-source"
          value={sourceText}
          onChange={(e) => handleSourceChange(e.target.value)}
          placeholder="在此直接编辑 Markdown 源码，支持 $...$ 与 $$...$$ 公式..."
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
        />
      )}

      {/* LaTeX Formula Editor Modal */}
      {mathDialog && (
        <div
          className="qcard-math-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) setMathDialog(null);
          }}
        >
          <div className="qcard-math-modal">
            <div className="qcard-math-title">
              <span>
                {mathDialog.pos !== undefined ? '编辑' : '插入'}
                {mathDialog.mode === 'block' ? '块级公式 $$...$$' : '行内公式 $...$'}
              </span>
              <div className="qcard-md-seg">
                <button
                  type="button"
                  className={`qcard-md-seg-btn${mathDialog.mode === 'inline' ? ' is-active' : ''}`}
                  onClick={() => setMathDialog({ ...mathDialog, mode: 'inline' })}
                  disabled={mathDialog.pos !== undefined}
                >
                  行内
                </button>
                <button
                  type="button"
                  className={`qcard-md-seg-btn${mathDialog.mode === 'block' ? ' is-active' : ''}`}
                  onClick={() => setMathDialog({ ...mathDialog, mode: 'block' })}
                  disabled={mathDialog.pos !== undefined}
                >
                  块级
                </button>
              </div>
            </div>

            <div className="qcard-math-chips">
              {MATH_SNIPPETS.map((item) => (
                <button
                  key={item.label}
                  type="button"
                  className="qcard-math-chip"
                  onClick={() => insertSnippet(item.insert)}
                >
                  {item.label}
                </button>
              ))}
            </div>

            <textarea
              ref={mathInputRef}
              className="qcard-math-input"
              value={mathDialog.latex}
              onChange={(e) => setMathDialog({ ...mathDialog, latex: e.target.value })}
              placeholder="输入 LaTeX 表达式，例如：Y = AB + \neg AC"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                  e.preventDefault();
                  commitMathDialog();
                }
              }}
            />

            <div
              className="qcard-math-preview"
              dangerouslySetInnerHTML={{ __html: previewHtml }}
            />

            <div className="qcard-math-actions">
              {mathDialog.pos !== undefined && (
                <button
                  type="button"
                  className="qcard-math-btn is-danger"
                  onClick={deleteMathNode}
                >
                  删除
                </button>
              )}
              <button
                type="button"
                className="qcard-math-btn"
                onClick={() => setMathDialog(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="qcard-math-btn is-primary"
                onClick={commitMathDialog}
              >
                确定
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
