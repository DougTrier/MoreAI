// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useRef, useEffect } from 'react';
import Editor, { loader, OnMount } from '@monaco-editor/react';
import * as monacoEditor from 'monaco-editor';
import 'monaco-editor/esm/vs/language/css/monaco.contribution';
import 'monaco-editor/esm/vs/language/html/monaco.contribution';
import 'monaco-editor/esm/vs/language/json/monaco.contribution';
import 'monaco-editor/esm/vs/language/typescript/monaco.contribution';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import CssWorker from 'monaco-editor/esm/vs/language/css/css.worker?worker';
import HtmlWorker from 'monaco-editor/esm/vs/language/html/html.worker?worker';
import JsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker';
import TsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker';
import type { CoeIdeDiagnostic } from '../lib/coeIdeContract';

// Use the locally-bundled Monaco rather than the CDN — required inside Tauri's WebView
loader.config({ monaco: monacoEditor });

type MonacoEnvironmentHost = typeof globalThis & {
  MonacoEnvironment?: {
    getWorker: (_moduleId: string, label: string) => Worker;
  };
};

// Use bundled local workers so Monaco keeps diagnostics, IntelliSense, formatting,
// JSON/CSS/HTML validation, and large-file editor services inside the Tauri app.
const monacoHost = globalThis as MonacoEnvironmentHost;
if (!monacoHost.MonacoEnvironment) {
  monacoHost.MonacoEnvironment = {
    getWorker: (_moduleId: string, label: string) => {
      if (label === 'json') return new JsonWorker();
      if (label === 'css' || label === 'scss' || label === 'less') return new CssWorker();
      if (label === 'html' || label === 'handlebars' || label === 'razor') return new HtmlWorker();
      if (label === 'typescript' || label === 'javascript') return new TsWorker();
      return new EditorWorker();
    },
  };
}

let monacoLanguageServicesConfigured = false;

type MonacoLanguageDefaults = {
  setCompilerOptions?: (options: Record<string, unknown>) => void;
  setDiagnosticsOptions?: (options: Record<string, unknown>) => void;
  setEagerModelSync?: (value: boolean) => void;
  setOptions?: (options: Record<string, unknown>) => void;
};

type MonacoRuntime = typeof monacoEditor & {
  languages: typeof monacoEditor.languages & {
    css: {
      cssDefaults: MonacoLanguageDefaults;
      lessDefaults: MonacoLanguageDefaults;
      scssDefaults: MonacoLanguageDefaults;
    };
    html: { htmlDefaults: MonacoLanguageDefaults };
    json: { jsonDefaults: MonacoLanguageDefaults };
    typescript: {
      JsxEmit: { ReactJSX: unknown };
      ModuleKind: { ESNext: unknown };
      ModuleResolutionKind: { NodeJs: unknown };
      ScriptTarget: { ES2020: unknown };
      javascriptDefaults: MonacoLanguageDefaults;
      typescriptDefaults: MonacoLanguageDefaults;
    };
  };
};

function configureMonacoLanguageServices(monaco: typeof monacoEditor): void {
  if (monacoLanguageServicesConfigured) return;
  monacoLanguageServicesConfigured = true;

  const runtimeMonaco = monaco as MonacoRuntime;
  const ts = runtimeMonaco.languages.typescript;

  const tsCompilerOptions: Record<string, unknown> = {
    allowJs: true,
    allowNonTsExtensions: true,
    allowSyntheticDefaultImports: true,
    checkJs: true,
    esModuleInterop: true,
    jsx: ts.JsxEmit.ReactJSX,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.NodeJs,
    noEmit: true,
    resolveJsonModule: true,
    strict: true,
    target: ts.ScriptTarget.ES2020,
  };

  ts.typescriptDefaults.setDiagnosticsOptions?.({
    noSemanticValidation: false,
    noSyntaxValidation: false,
    noSuggestionDiagnostics: false,
  });
  ts.javascriptDefaults.setDiagnosticsOptions?.({
    noSemanticValidation: false,
    noSyntaxValidation: false,
    noSuggestionDiagnostics: false,
  });
  ts.typescriptDefaults.setCompilerOptions?.(tsCompilerOptions);
  ts.javascriptDefaults.setCompilerOptions?.(tsCompilerOptions);
  ts.typescriptDefaults.setEagerModelSync?.(true);
  ts.javascriptDefaults.setEagerModelSync?.(true);

  runtimeMonaco.languages.json.jsonDefaults.setDiagnosticsOptions?.({
    allowComments: true,
    schemas: [],
    validate: true,
  });
  runtimeMonaco.languages.css.cssDefaults.setOptions?.({ validate: true });
  runtimeMonaco.languages.css.scssDefaults.setOptions?.({ validate: true });
  runtimeMonaco.languages.css.lessDefaults.setOptions?.({ validate: true });
  runtimeMonaco.languages.html.htmlDefaults.setOptions?.({
    format: {
      contentUnformatted: 'pre,code,textarea',
      indentInnerHtml: true,
      maxPreserveNewLines: 2,
      preserveNewLines: true,
      tabSize: 2,
      unformatted: 'wbr',
      wrapLineLength: 120,
    },
  });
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
  onSelectionChange?: (text: string) => void;
  onDiagnosticsChange?: (diagnostics: CoeIdeDiagnostic[]) => void;
}

export default function IdeEditor({
  filename,
  value,
  readOnly = false,
  onChange,
  onChangeRaw,
  onSave,
  onCursorChange,
  onSelectionChange,
  onDiagnosticsChange,
}: IdeEditorProps) {
  const editorRef = useRef<monacoEditor.editor.IStandaloneCodeEditor | null>(null);
  const language = detectLanguage(filename);

  const handleMount: OnMount = (editor, monaco) => {
    editorRef.current = editor;
    configureMonacoLanguageServices(monaco);

    const markerSeverityLabel = (severity: number): CoeIdeDiagnostic['severity'] => {
      if (severity === monaco.MarkerSeverity.Error) return 'error';
      if (severity === monaco.MarkerSeverity.Warning) return 'warning';
      if (severity === monaco.MarkerSeverity.Info) return 'info';
      return 'hint';
    };
    const emitSelection = () => {
      const model = editor.getModel();
      const selection = editor.getSelection();
      if (!model || !selection || selection.isEmpty()) {
        onSelectionChange?.('');
        return;
      }
      onSelectionChange?.(model.getValueInRange(selection));
    };
    const emitDiagnostics = () => {
      const model = editor.getModel();
      if (!model) {
        onDiagnosticsChange?.([]);
        return;
      }
      const markers: monacoEditor.editor.IMarker[] = monaco.editor.getModelMarkers({ resource: model.uri });
      onDiagnosticsChange?.(markers.map((marker) => ({
        message: marker.message,
        severity: markerSeverityLabel(marker.severity),
        line: marker.startLineNumber,
        column: marker.startColumn,
        source: marker.source,
        code: typeof marker.code === 'string' ? marker.code : marker.code?.value,
      })));
    };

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

    const selectionDisposable = editor.onDidChangeCursorSelection(emitSelection);
    const markerDisposable = monaco.editor.onDidChangeMarkers((uris: readonly monacoEditor.Uri[]) => {
      const model = editor.getModel();
      if (!model) return;
      if (uris.some((uri: monacoEditor.Uri) => uri.toString() === model.uri.toString())) emitDiagnostics();
    });
    editor.onDidDispose(() => {
      selectionDisposable.dispose();
      markerDisposable.dispose();
    });
    emitSelection();
    setTimeout(emitDiagnostics, 0);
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
        codeLens: true,
        colorDecorators: true,
        contextmenu: true,
        find: { addExtraSpaceOnTop: false, autoFindInSelection: 'multiline' },
        formatOnPaste: true,
        formatOnType: true,
        inlayHints: { enabled: 'on' },
        lightbulb: { enabled: monacoEditor.editor.ShowLightbulbIconMode.On },
        links: true,
        multiCursorModifier: 'alt',
        parameterHints: { enabled: true, cycle: true },
        quickSuggestions: { other: true, comments: true, strings: true },
        renderValidationDecorations: 'on',
        selectionClipboard: true,
        snippetSuggestions: 'inline',
        stickyScroll: { enabled: true },
        suggest: {
          preview: true,
          showDeprecated: true,
          showInlineDetails: true,
          showStatusBar: true,
        },
        suggestOnTriggerCharacters: true,
      }}
      onChange={v => onChange?.(v ?? '')}
      onMount={handleMount}
    />
  );
}
