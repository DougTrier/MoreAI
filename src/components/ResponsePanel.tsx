// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * ResponsePanel.tsx — Streaming Model Response Panel
 * ===================================================
 * Displays the live streaming response for a single AI model within
 * the side-by-side workspace. Listens for Tauri events keyed to its
 * model_id and renders tokens as they arrive. Shows streaming indicator,
 * completion state, error state independently.
 *
 * -- TAURI EVENTS CONSUMED --
 *   stream:chunk:{session_id}:{model_id}
 *   stream:done:{session_id}:{model_id}
 *   stream:error:{session_id}:{model_id}
 */

import { useState, useEffect, useRef } from 'react';
import { listen } from '@tauri-apps/api/event';
import { useTranslation } from '../i18n';
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter';
import { vscDarkPlus } from 'react-syntax-highlighter/dist/esm/styles/prism';
import type { ModelRecord } from '../types/models';
import { PROVIDER_LABELS } from '../types/models';
import type { StreamChunkPayload, StreamDonePayload, StreamErrorPayload } from '../types/engine';
import { saveAsTxt, saveAsMd, saveAsPdf, saveAsDocx } from '../utils/docExport';
import FailureStateCard from './FailureStateCard';
import './ResponsePanel.css';

// ── Lyrics detection & rendering ─────────────────────────────────────────────

const SECTION_RE = /^\[([^\]]+)\]$|^\(([^)]+)\)$|^(Verse|Chorus|Bridge|Intro|Outro|Pre-Chorus|Hook|Instrumental|Break|Refrain|Tag)[\s\d]*:?\s*$/i;

interface LyricsSection { label: string; lines: string[]; }

function parseLyrics(text: string): LyricsSection[] {
  const sections: LyricsSection[] = [];
  let current: LyricsSection | null = null;
  for (const raw of text.split('\n')) {
    const trimmed = raw.trim();
    const m = trimmed.match(SECTION_RE);
    if (m) {
      if (current) sections.push(current);
      current = { label: (m[1] ?? m[2] ?? m[3] ?? trimmed).trim(), lines: [] };
    } else if (trimmed) {
      if (!current) current = { label: '', lines: [] };
      current.lines.push(trimmed);
    }
  }
  if (current) sections.push(current);
  return sections.filter(s => s.label || s.lines.length > 0);
}

function isLyricsContent(text: string): boolean {
  return SECTION_RE.test(text) && text.split('\n').length > 5;
}

function LyricsRenderer({ content }: { content: string }) {
  const sections = parseLyrics(content);
  return (
    <div className="lyrics-body">
      {sections.map((section, i) => (
        <div key={i} className="lyrics-section">
          {section.label && (
            <div className="lyrics-section-label">{section.label.toUpperCase()}</div>
          )}
          <div className="lyrics-lines">
            {section.lines.map((line, j) => (
              <div key={j} className="lyrics-line">{line}</div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────

const CodeBlock = ({ inline, className, children, ...props }: any) => {
  const match = /language-(\w+)/.exec(className || '');
  const lang = match ? match[1] : '';
  const codeContent = String(children).replace(/\n$/, '');

  const handleCopy = () => {
    navigator.clipboard.writeText(codeContent);
  };

  return !inline && match ? (
    <div className="code-block-container">
      <div className="code-block-header">
        <span className="code-lang">{lang}</span>
        <div className="code-actions">
          <button className="code-btn-copy" onClick={handleCopy}>Copy</button>
          <button className="code-btn-diff" disabled title="Diff preview coming soon">Preview Diff (Coming Soon)</button>
        </div>
      </div>
      <SyntaxHighlighter
        style={vscDarkPlus}
        language={lang}
        PreTag="div"
        className="code-block-content"
        {...props}
      >
        {codeContent}
      </SyntaxHighlighter>
    </div>
  ) : (
    <code className={className} {...props}>
      {children}
    </code>
  );
};

interface Props {
  model: ModelRecord;
  sessionId: string;
  isHistorical?: boolean;
  initialContent?: string;
  initialStatus?: Status;
  initialError?: string | null;
  onRetry?: () => void;
}

type Status = 'streaming' | 'complete' | 'error' | 'cancelled';

export default function ResponsePanel({
  model,
  sessionId,
  isHistorical = false,
  initialContent = '',
  initialStatus = 'streaming',
  initialError = null,
  onRetry
}: Props) {
  const { t } = useTranslation();
  const [content, setContent] = useState(initialContent);
  const [status, setStatus] = useState<Status>(initialStatus);
  const [errorMessage, setErrorMessage] = useState<string | null>(initialError);
  const [errorDismissed, setErrorDismissed] = useState(false);
  const [copyLabel, setCopyLabel] = useState<string>(t('response.copy', 'Copy'));
  const [saveMenuOpen, setSaveMenuOpen] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);

  // ── Model Attribution (Phase 3) ──
  const [tokenCount, setTokenCount] = useState(0);
  const startTimeRef = useRef<number>(Date.now());
  const [elapsedMs, setElapsedMs] = useState(0);

  const handleCopy = () => {
    if (!content) return;
    navigator.clipboard.writeText(content).then(() => {
      setCopyLabel(t('response.copied', 'Copied!'));
      setTimeout(() => setCopyLabel(t('response.copy', 'Copy')), 2000);
    });
  };

  useEffect(() => {
    if (isHistorical) {
      setContent(initialContent);
      setStatus(initialStatus);
      setErrorMessage(initialError);
      return;
    }

    // Reset state when session changes
    setContent('');
    setStatus('streaming');
    setErrorMessage(null);
    setErrorDismissed(false);
    setTokenCount(0);
    startTimeRef.current = Date.now();
    setElapsedMs(0);

    const chunkEvent = `stream:chunk:${sessionId}:${model.id}`;
    const doneEvent = `stream:done:${sessionId}:${model.id}`;
    const errorEvent = `stream:error:${sessionId}:${model.id}`;

    const unlistenChunk = listen<StreamChunkPayload>(chunkEvent, (e) => {
      setContent(prev => prev + e.payload.chunk);
      setTokenCount(prev => prev + 1);
    });

    const unlistenDone = listen<StreamDonePayload>(doneEvent, () => {
      setStatus('complete');
      setElapsedMs(Date.now() - startTimeRef.current);
    });

    const unlistenError = listen<StreamErrorPayload>(errorEvent, (e) => {
      setStatus('error');
      setErrorMessage(e.payload.error);
    });

    return () => {
      unlistenChunk.then(f => f());
      unlistenDone.then(f => f());
      unlistenError.then(f => f());
    };
  }, [sessionId, model.id]);

  // Auto-scroll to bottom while streaming
  useEffect(() => {
    if (status === 'streaming' && contentRef.current) {
      contentRef.current.scrollTop = contentRef.current.scrollHeight;
    }
  }, [content, status]);

  return (
    <div className={`response-panel response-panel--${status}`}>
      <div className="response-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span className={`response-source-badge response-source-badge--${model.source_class.includes('local') ? 'local' : model.source_class === 'online_api' ? 'api' : model.source_class.includes('bridge') ? 'bridge' : 'peer'}`}>
            {model.source_class.includes('local') ? 'LOCAL'
              : model.source_class === 'online_api'
                ? (model.api_key_ref === 'openrouter_api_key' ? 'OpenRouter' : (PROVIDER_LABELS[model.provider_type] ?? 'API'))
                : model.source_class.includes('bridge') ? 'BRIDGE' : 'PEER'}
          </span>
          <span className="response-model-name" title={`${model.display_name} (${model.model_name})`}>
            {model.display_name}
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {content && status !== 'streaming' && (
            <button className="response-copy-btn" onClick={handleCopy} title={t('response.copy', 'Copy response')}>
              {copyLabel}
            </button>
          )}
          {content && status !== 'streaming' && (
            <div style={{ position: 'relative' }}>
              <button
                className="response-save-btn"
                onClick={() => setSaveMenuOpen(p => !p)}
                title="Save as document"
              >
                Save As ▾
              </button>
              {saveMenuOpen && (
                <div className="response-save-menu" onMouseLeave={() => setSaveMenuOpen(false)}>
                  <button onClick={() => { setSaveMenuOpen(false); saveAsTxt(content, model.display_name); }}>
                    📄 Plain Text (.txt)
                  </button>
                  <button onClick={() => { setSaveMenuOpen(false); saveAsMd(content, model.display_name); }}>
                    📝 Markdown (.md)
                  </button>
                  <button onClick={() => { setSaveMenuOpen(false); saveAsPdf(content, model.display_name); }}>
                    🖨 PDF (print dialog)
                  </button>
                  <button onClick={() => { setSaveMenuOpen(false); saveAsDocx(content, model.display_name); }}>
                    📘 Word Document (.docx)
                  </button>
                </div>
              )}
            </div>
          )}
          <div className="response-status-indicator">
            {status === 'streaming' && <div className="indicator-pulse" title="Streaming..." />}
            {status === 'complete' && <span className="indicator-icon ok" title="Complete">✓</span>}
            {(status === 'error' || status === 'cancelled') && <span className="indicator-icon error" title={status === 'cancelled' ? 'Cancelled' : 'Error'}>!</span>}
          </div>
        </div>
      </div>

      <div className="response-content" ref={contentRef}>
        <div className="markdown-body">
          {isLyricsContent(content) ? (
            <LyricsRenderer content={content} />
          ) : (
            <ReactMarkdown
              remarkPlugins={[remarkGfm]}
              components={{ code: CodeBlock }}
              urlTransform={(url) => url.startsWith('data:image/') ? url : defaultUrlTransform(url)}
            >
              {content}
            </ReactMarkdown>
          )}
        </div>
        {(status === 'error' || status === 'cancelled') && !errorDismissed && errorMessage && (
          <FailureStateCard
            modelName={model.display_name}
            error={status === 'cancelled' ? 'Request cancelled' : errorMessage}
            onRetry={onRetry ? () => { setErrorDismissed(false); onRetry(); } : undefined}
            onDismiss={() => setErrorDismissed(true)}
          />
        )}
      </div>

      {/* ── Model Attribution Footer (Phase 3) ── */}
      {(status === 'complete' || status === 'streaming') && tokenCount > 0 && (
        <div className="response-attribution">
          <span className="attribution-tokens">{tokenCount} tokens</span>
          {status === 'complete' && elapsedMs > 0 && (
            <span className="attribution-latency">{(elapsedMs / 1000).toFixed(1)}s</span>
          )}
          {status === 'complete' && elapsedMs > 0 && tokenCount > 0 && (
            <span className="attribution-speed">{(tokenCount / (elapsedMs / 1000)).toFixed(0)} tok/s</span>
          )}
        </div>
      )}
    </div>
  );
}

