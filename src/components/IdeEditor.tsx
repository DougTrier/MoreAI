// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useRef, useEffect } from 'react';
import Editor, { loader, OnMount } from '@monaco-editor/react';
import * as monacoEditor from 'monaco-editor';

// Use the locally-bundled Monaco rather than the CDN — required inside Tauri's WebView
loader.config({ monaco: monacoEditor });

// Provide a no-op worker so Monaco never tries to spawn a blob/CDN worker.
// Editing + syntax highlighting work without workers; only IntelliSense is skipped.
if (typeof window !== 'undefined' && !(window as any).MonacoEnvironment) {
  (window as any).MonacoEnvironment = {
    getWorker: () => {
      const src = 'self.onmessage=function(){};';
      return new Worker(`data:application/javascript,${encodeURIComponent(src)}`);
    },
  };
}

const EXT_LANG: Record<string, string> = {
  ts: 'typescript', tsx: 'typescript', js: 'javascript', jsx: 'javascript',
  rs: 'rust', py: 'python', rb: 'ruby', go: 'go', java: 'java',
  kt: 'kotlin', swift: 'swift', cs: 'csharp', cpp: 'cpp', cc: 'cpp',
  c: 'c', h: 'c', hpp: 'cpp', asm: 'asm', s: 'asm',
  json: 'json', yaml: 'yaml', yml: 'yaml', toml: 'ini',
  md: 'markdown', html: 'html', css: 'css', scss: 'scss', less: 'less',
  sh: 'shell', bash: 'shell', ps1: 'powershell', sql: 'sql',
  xml: 'xml', svg: 'xml', dockerfile: 'dockerfile', makefile: 'makefile',
};

export function detectLanguage(filename: string): string {
  const lower = filename.toLowerCase();
  if (lower === 'dockerfile' || lower === 'makefile' || lower === 'cmakelists.txt') {
    return EXT_LANG[lower] ?? 'plaintext';
  }
  const ext = lower.split('.').pop() ?? '';
  return EXT_LANG[ext] ?? 'plaintext';
}

interface IdeEditorProps {
  filename: string;
  value: string;
  readOnly?: boolean;
  onChange?: (value: string) => void;
  onChangeRaw?: (changes: monacoEditor.editor.IModelContentChange[]) => void;
  onSave?: () => void;
  onCursorChange?: (line: number, col: number) => void;
}

export default function IdeEditor({
  filename,
  value,
  readOnly = false,
  onChange,
  onChangeRaw,
  onSave,
  onCursorChange,
}: IdeEditorProps) {
  const editorRef = useRef<monacoEditor.editor.IStandaloneCodeEditor | null>(null);
  const language = detectLanguage(filename);

  const handleMount: OnMount = (editor, monaco) => {
    editorRef.current = editor;

    // Ctrl+S / Cmd+S → save
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => onSave?.());

    // Cursor position → status bar
    editor.onDidChangeCursorPosition(e => {
      onCursorChange?.(e.position.lineNumber, e.position.column);
    });

    // Character-level change events for CRDT bridge
    editor.onDidChangeModelContent(e => {
      onChangeRaw?.(e.changes);
    });
  };

  // Keep editor value in sync when parent switches files
  useEffect(() => {
    const ed = editorRef.current;
    if (!ed) return;
    if (ed.getValue() !== value) {
      ed.setValue(value);
      ed.setScrollPosition({ scrollTop: 0, scrollLeft: 0 });
    }
  }, [filename]); // only on file switch, not every keystroke

  return (
    <Editor
      height="100%"
      language={language}
      defaultValue={value}
      theme="vs-dark"
      options={{
        readOnly,
        fontSize: 13,
        fontFamily: "'Cascadia Code', 'Fira Code', Consolas, 'Courier New', monospace",
        fontLigatures: true,
        minimap: { enabled: true, scale: 1 },
        scrollBeyondLastLine: false,
        wordWrap: 'off',
        lineNumbers: 'on',
        folding: true,
        bracketPairColorization: { enabled: true },
        renderLineHighlight: 'line',
        smoothScrolling: true,
        cursorSmoothCaretAnimation: 'on',
        padding: { top: 8, bottom: 8 },
        scrollbar: { verticalScrollbarSize: 8, horizontalScrollbarSize: 8 },
        automaticLayout: true,
        tabSize: 2,
        insertSpaces: true,
        renderWhitespace: 'selection',
        guides: { bracketPairs: true, indentation: true },
      }}
      onChange={v => onChange?.(v ?? '')}
      onMount={handleMount}
    />
  );
}

