// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useRef, useEffect, useState } from 'react';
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

const IDE_MODEL_SCHEME = 'more-ai-ide';

function buildModelUri(filename: string): monacoEditor.Uri {
  const safeName = encodeURIComponent(filename || 'untitled');
  return monacoEditor.Uri.from({ scheme: IDE_MODEL_SCHEME, path: `/${safeName}` });
}

function disposeIdeModel(model: monacoEditor.editor.ITextModel | null | undefined): void {
  if (!model || model.uri.scheme !== IDE_MODEL_SCHEME || model.isDisposed()) return;
  model.dispose();
}

function createEditorOptions(readOnly: boolean, minimapEnabled: boolean, inlineCompletionsEnabled: boolean): monacoEditor.editor.IStandaloneEditorConstructionOptions {
  return {
    readOnly,
    fontSize: 13,
    fontFamily: "'Cascadia Code', 'Fira Code', Consolas, 'Courier New', monospace",
    fontLigatures: true,
    minimap: { enabled: minimapEnabled, scale: 1 },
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
    // More AI shows its own compact Paste menu. Monaco's custom menu can
    // swallow right-click Paste even while Ctrl+V still works in WebView2.
    contextmenu: false,
    find: { addExtraSpaceOnTop: false, autoFindInSelection: 'multiline' },
    formatOnPaste: true,
    formatOnType: true,
    inlayHints: { enabled: 'on' },
    inlineSuggest: { enabled: inlineCompletionsEnabled, mode: 'subword', showToolbar: 'onHover' },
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
  };
}

function getOrCreateModel(filename: string, value: string, language: string): monacoEditor.editor.ITextModel {
  const uri = buildModelUri(filename);
  const existing = monacoEditor.editor.getModel(uri);
  if (existing) {
    monacoEditor.editor.setModelLanguage(existing, language);
    return existing;
  }
  return monacoEditor.editor.createModel(value, language, uri);
}

interface IdeEditorProps {
  filename: string;
  value: string;
  readOnly?: boolean;
  minimapEnabled?: boolean;
  inlineCompletionsEnabled?: boolean;
  inlineCompletionContextLabel?: string;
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
  minimapEnabled = false,
  inlineCompletionsEnabled = false,
  inlineCompletionContextLabel = '',
  onChange,
  onChangeRaw,
  onSave,
  onCursorChange,
  onSelectionChange,
  onDiagnosticsChange,
}: IdeEditorProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<monacoEditor.editor.IStandaloneCodeEditor | null>(null);
  const modelRef = useRef<monacoEditor.editor.ITextModel | null>(null);
  const disposablesRef = useRef<monacoEditor.IDisposable[]>([]);
  const applyingExternalValueRef = useRef(false);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [retryToken, setRetryToken] = useState(0);
  const [pasteMenu, setPasteMenu] = useState<{ x: number; y: number } | null>(null);
  const language = detectLanguage(filename);

  const onChangeRef = useRef(onChange);
  const onChangeRawRef = useRef(onChangeRaw);
  const onSaveRef = useRef(onSave);
  const onCursorChangeRef = useRef(onCursorChange);
  const onSelectionChangeRef = useRef(onSelectionChange);
  const onDiagnosticsChangeRef = useRef(onDiagnosticsChange);
  const inlineCompletionsEnabledRef = useRef(inlineCompletionsEnabled);
  const inlineCompletionContextLabelRef = useRef(inlineCompletionContextLabel);

  onChangeRef.current = onChange;
  onChangeRawRef.current = onChangeRaw;
  onSaveRef.current = onSave;
  onCursorChangeRef.current = onCursorChange;
  onSelectionChangeRef.current = onSelectionChange;
  onDiagnosticsChangeRef.current = onDiagnosticsChange;
  inlineCompletionsEnabledRef.current = inlineCompletionsEnabled;
  inlineCompletionContextLabelRef.current = inlineCompletionContextLabel;

  useEffect(() => {
    const host = containerRef.current;
    if (!host) return undefined;

    try {
      configureMonacoLanguageServices(monacoEditor);
      const model = getOrCreateModel(filename, value, language);
      const editor = monacoEditor.editor.create(host, {
        ...createEditorOptions(readOnly, minimapEnabled, inlineCompletionsEnabled),
        model,
      });

      editorRef.current = editor;
      modelRef.current = model;
      monacoEditor.editor.setTheme('vs-dark');
      setEditorError(null);

      const markerSeverityLabel = (severity: number): CoeIdeDiagnostic['severity'] => {
        if (severity === monacoEditor.MarkerSeverity.Error) return 'error';
        if (severity === monacoEditor.MarkerSeverity.Warning) return 'warning';
        if (severity === monacoEditor.MarkerSeverity.Info) return 'info';
        return 'hint';
      };
      const emitSelection = () => {
        const activeModel = editor.getModel();
        const selection = editor.getSelection();
        if (!activeModel || !selection || selection.isEmpty()) {
          onSelectionChangeRef.current?.('');
          return;
        }
        onSelectionChangeRef.current?.(activeModel.getValueInRange(selection));
      };
      const emitDiagnostics = () => {
        const activeModel = editor.getModel();
        if (!activeModel) {
          onDiagnosticsChangeRef.current?.([]);
          return;
        }
        const markers: monacoEditor.editor.IMarker[] = monacoEditor.editor.getModelMarkers({ resource: activeModel.uri });
        onDiagnosticsChangeRef.current?.(markers.map((marker) => ({
          message: marker.message,
          severity: markerSeverityLabel(marker.severity),
          line: marker.startLineNumber,
          column: marker.startColumn,
          source: marker.source,
          code: typeof marker.code === 'string' ? marker.code : marker.code?.value,
        })));
      };

      editor.addCommand(monacoEditor.KeyMod.CtrlCmd | monacoEditor.KeyCode.KeyS, () => onSaveRef.current?.());

      const inlineProvider = monacoEditor.languages.registerInlineCompletionsProvider(language, {
        provideInlineCompletions(activeModel, position) {
          if (!inlineCompletionsEnabledRef.current || readOnly) {
            return { items: [], dispose: () => {} };
          }
          const lineText = activeModel.getLineContent(position.lineNumber);
          const prefix = lineText.slice(0, Math.max(0, position.column - 1));
          const trimmedPrefix = prefix.trim();
          if (trimmedPrefix.length < 3 || /[{}()[\],.;:]$/.test(trimmedPrefix)) {
            return { items: [], dispose: () => {} };
          }
          const indent = prefix.match(/^\s*/)?.[0] ?? '';
          const label = inlineCompletionContextLabelRef.current || 'selected IDE context';
          const suggestion = language === 'markdown'
            ? `\n${indent}- Continue with ${label}: `
            : language === 'json'
              ? ''
              : trimmedPrefix.startsWith('//') || trimmedPrefix.startsWith('#')
                ? ` ${label}`
                : `\n${indent}// Continue with ${label}`;
          if (!suggestion) return { items: [], dispose: () => {} };
          return {
            items: [{
              insertText: suggestion,
              range: new monacoEditor.Range(position.lineNumber, position.column, position.lineNumber, position.column),
            }],
            dispose: () => {},
          };
        },
        disposeInlineCompletions() {
          // Monaco calls this after the ghost text lifecycle; no retained resources.
        },
      });

      disposablesRef.current = [
        inlineProvider,
        editor.onDidChangeCursorPosition(e => {
          onCursorChangeRef.current?.(e.position.lineNumber, e.position.column);
        }),
        editor.onDidChangeModelContent(e => {
          if (applyingExternalValueRef.current) return;
          onChangeRef.current?.(editor.getValue());
          onChangeRawRef.current?.(e.changes);
        }),
        editor.onDidChangeCursorSelection(emitSelection),
        editor.onDidChangeModel(() => {
          emitSelection();
          emitDiagnostics();
        }),
        monacoEditor.editor.onDidChangeMarkers((uris: readonly monacoEditor.Uri[]) => {
          const activeModel = editor.getModel();
          if (!activeModel) return;
          if (uris.some((uri: monacoEditor.Uri) => uri.toString() === activeModel.uri.toString())) emitDiagnostics();
        }),
      ];

      emitSelection();
      setTimeout(emitDiagnostics, 0);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('[IdeEditor] Monaco editor failed to start:', error);
      setEditorError(message);
    }

    return () => {
      disposablesRef.current.forEach(disposable => disposable.dispose());
      disposablesRef.current = [];
      const editor = editorRef.current;
      const model = modelRef.current;
      editorRef.current = null;
      modelRef.current = null;
      try {
        editor?.dispose();
      } finally {
        disposeIdeModel(model);
        onDiagnosticsChangeRef.current?.([]);
      }
    };
  }, [retryToken]); // Monaco is created once per editor mount/retry; file changes swap models below.

  // Keep editor value in sync when parent switches files
  useEffect(() => {
    const ed = editorRef.current;
    if (!ed) return;
    try {
      const previousModel = modelRef.current;
      const nextModel = getOrCreateModel(filename, value, language);
      if (nextModel.getValue() !== value) {
        applyingExternalValueRef.current = true;
        nextModel.setValue(value);
        applyingExternalValueRef.current = false;
      }
      if (previousModel !== nextModel) {
        applyingExternalValueRef.current = true;
        ed.setModel(nextModel);
        applyingExternalValueRef.current = false;
        disposeIdeModel(previousModel);
        modelRef.current = nextModel;
        ed.setScrollPosition({ scrollTop: 0, scrollLeft: 0 });
      }
    } catch (error) {
      applyingExternalValueRef.current = false;
      const message = error instanceof Error ? error.message : String(error);
      console.error('[IdeEditor] Monaco model switch failed:', error);
      setEditorError(message);
    }
  }, [filename, language]); // only on file switch, not every keystroke

  useEffect(() => {
    const ed = editorRef.current;
    if (!ed || ed.getValue() === value) return;
    try {
      applyingExternalValueRef.current = true;
      ed.setValue(value);
    } finally {
      applyingExternalValueRef.current = false;
    }
  }, [value]);

  useEffect(() => {
    editorRef.current?.updateOptions({ readOnly });
  }, [readOnly]);

  useEffect(() => {
    editorRef.current?.updateOptions({ minimap: { enabled: minimapEnabled, scale: 1 } });
  }, [minimapEnabled]);

  useEffect(() => {
    editorRef.current?.updateOptions({ inlineSuggest: { enabled: inlineCompletionsEnabled, mode: 'subword', showToolbar: 'onHover' } });
  }, [inlineCompletionsEnabled]);

  useEffect(() => {
    const runEditorAction = (actionId: string, fallbackId?: string) => {
      const editor = editorRef.current;
      if (!editor) return;
      editor.focus();
      const action = editor.getAction(actionId) ?? (fallbackId ? editor.getAction(fallbackId) : null);
      void action?.run();
    };
    const openFind = () => runEditorAction('actions.find');
    const openReplace = () => runEditorAction('editor.action.startFindReplaceAction', 'actions.find');
    const openDefinition = () => runEditorAction('editor.action.revealDefinition', 'editor.action.peekDefinition');
    const openReferences = () => runEditorAction('editor.action.referenceSearch.trigger');
    const openQuickFix = () => runEditorAction('editor.action.quickFix');
    window.addEventListener('moreai-ide-open-find', openFind);
    window.addEventListener('moreai-ide-open-replace', openReplace);
    window.addEventListener('moreai-ide-peek-definition', openDefinition);
    window.addEventListener('moreai-ide-peek-references', openReferences);
    window.addEventListener('moreai-ide-quick-fix', openQuickFix);
    return () => {
      window.removeEventListener('moreai-ide-open-find', openFind);
      window.removeEventListener('moreai-ide-open-replace', openReplace);
      window.removeEventListener('moreai-ide-peek-definition', openDefinition);
      window.removeEventListener('moreai-ide-peek-references', openReferences);
      window.removeEventListener('moreai-ide-quick-fix', openQuickFix);
    };
  }, []);

  useEffect(() => {
    if (!pasteMenu) return undefined;
    const close = () => setPasteMenu(null);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('scroll', close, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [pasteMenu]);

  const handleEditorContextMenu = (event: React.MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    if (readOnly) return;
    editorRef.current?.focus();
    setPasteMenu({ x: event.clientX, y: event.clientY });
  };

  const pasteClipboardIntoEditor = async () => {
    const editor = editorRef.current;
    const model = editor?.getModel();
    if (!editor || !model || readOnly) {
      setPasteMenu(null);
      return;
    }
    try {
      const text = await navigator.clipboard.readText();
      if (!text) {
        setPasteMenu(null);
        return;
      }
      const position = editor.getPosition() ?? { lineNumber: 1, column: 1 };
      const selection = editor.getSelection() ?? new monacoEditor.Selection(
        position.lineNumber,
        position.column,
        position.lineNumber,
        position.column,
      );
      editor.pushUndoStop();
      editor.executeEdits('ide-context-paste', [{
        range: selection,
        text,
        forceMoveMarkers: true,
      }]);
      editor.pushUndoStop();
      editor.focus();
    } catch (error) {
      editor.focus();
      try {
        if (document.execCommand('paste')) return;
      } catch {
        // Fall through to the diagnostic warning below.
      }
      console.warn('[IdeEditor] Clipboard paste failed:', error);
    } finally {
      setPasteMenu(null);
    }
  };

  if (editorError) {
    return (
      <div
        style={{
          display: 'flex',
          height: '100%',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 24,
          background: 'var(--bg-surface)',
          color: 'var(--text-muted)',
        }}
      >
        <div style={{ maxWidth: 520, textAlign: 'center' }}>
          <h3 style={{ margin: '0 0 8px', color: 'var(--text-primary)' }}>Editor needs a reset</h3>
          <p style={{ margin: '0 0 16px', lineHeight: 1.5 }}>
            Monaco released its previous editor service before this file finished opening.
          </p>
          <code style={{ display: 'block', marginBottom: 16, color: 'var(--error-color)', whiteSpace: 'pre-wrap' }}>
            {editorError}
          </code>
          <button
            type="button"
            onClick={() => {
              setEditorError(null);
              setRetryToken(token => token + 1);
            }}
            style={{
              border: '1px solid var(--color-border-active)',
              borderRadius: 8,
              background: 'var(--color-accent)',
              color: '#fff',
              cursor: 'pointer',
              fontWeight: 700,
              padding: '8px 14px',
            }}
          >
            Retry editor
          </button>
        </div>
      </div>
    );
  }

  return (
    <>
      <div
        ref={containerRef}
        onContextMenu={handleEditorContextMenu}
        style={{ height: '100%', width: '100%' }}
      />
      {pasteMenu && (
        <div
          className="ide-editor-context-menu"
          style={{ left: pasteMenu.x, top: pasteMenu.y }}
          onMouseDown={(event) => event.stopPropagation()}
        >
          <button type="button" onClick={pasteClipboardIntoEditor}>
            Paste
          </button>
        </div>
      )}
    </>
  );
}
