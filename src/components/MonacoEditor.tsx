import { useEffect, useRef } from 'react';
import * as monaco from 'monaco-editor';

interface Props {
  value: string;
  language: string;
  onChange?: (value: string) => void;
  onMount?: (editor: monaco.editor.IStandaloneCodeEditor) => void;
}

monaco.editor.defineTheme('devin-dark', {
  base: 'vs-dark',
  inherit: true,
  rules: [
    { token: 'keyword', foreground: 'ff7b72' },
    { token: 'keyword.control', foreground: 'ff7b72' },
    { token: 'string', foreground: 'a5d6ff' },
    { token: 'number', foreground: '79c0ff' },
    { token: 'type', foreground: 'ffa657' },
    { token: 'type.identifier', foreground: 'ffa657' },
    { token: 'comment', foreground: '8b949e', fontStyle: 'italic' },
    { token: 'delimiter', foreground: 'c9d1d9' },
    { token: 'tag', foreground: '7ee787' },
    { token: 'attribute.name', foreground: '79c0ff' },
    { token: 'attribute.value', foreground: 'a5d6ff' },
    { token: 'function', foreground: 'd2a8ff' },
    { token: 'variable', foreground: 'e6edf3' },
  ],
  colors: {
    'editor.background': '#0d1117',
    'editor.foreground': '#e6edf3',
    'editor.lineHighlightBackground': '#161b22',
    'editorLineNumber.foreground': '#3d444d',
    'editorLineNumber.activeForeground': '#8b949e',
    'editor.selectionBackground': '#1f6feb55',
    'editor.inactiveSelectionBackground': '#1f6feb2e',
    'editorIndentGuide.background': '#21262d',
    'editorIndentGuide.activeBackground': '#30363d',
    'editorCursor.foreground': '#5398ff',
    'editorWhitespace.foreground': '#21262d',
    'editorWidget.background': '#161b22',
    'editorWidget.border': '#30363d',
    'scrollbarSlider.background': '#30363d80',
    'scrollbarSlider.hoverBackground': '#484f5880',
    'scrollbarSlider.activeBackground': '#6e768180',
    'editorSuggestWidget.background': '#161b22',
    'editorSuggestWidget.border': '#30363d',
    'editorSuggestWidget.selectedBackground': '#1f6feb44',
  },
});

export default function MonacoEditor({ value, language, onChange, onMount }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const changeRef = useRef<monaco.IDisposable | null>(null);
  const cbRef = useRef({ onChange, onMount });
  cbRef.current = { onChange, onMount };
  const suppressRef = useRef(false);

  // create once
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const editor = monaco.editor.create(host, {
      value,
      language,
      theme: 'devin-dark',
      minimap: { enabled: false },
      fontSize: 12.5,
      fontFamily: "'JetBrains Mono', Menlo, Consolas, monospace",
      lineHeight: 20,
      padding: { top: 12 },
      smoothScrolling: true,
      cursorBlinking: 'smooth',
      cursorSmoothCaretAnimation: 'on',
      automaticLayout: true,
      scrollBeyondLastLine: false,
      renderLineHighlight: 'line',
      overviewRulerLanes: 0,
    });
    editorRef.current = editor;
    changeRef.current = editor.onDidChangeModelContent(() => {
      if (suppressRef.current) return;
      cbRef.current.onChange?.(editor.getValue());
    });
    cbRef.current.onMount?.(editor);
    const ro = new ResizeObserver(() => editor.layout());
    ro.observe(host);
    return () => {
      ro.disconnect();
      changeRef.current?.dispose();
      changeRef.current = null;
      editor.dispose();
      editorRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // sync value + language from props (external updates)
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    if (editor.getValue() !== value) {
      suppressRef.current = true;
      editor.setValue(value);
      suppressRef.current = false;
    }
    const model = editor.getModel();
    if (model && model.getLanguageId() !== language) {
      monaco.editor.setModelLanguage(model, language);
    }
  }, [value, language]);

  return <div ref={hostRef} style={{ height: '100%', width: '100%' }} />;
}
