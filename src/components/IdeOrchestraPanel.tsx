// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * IdeOrchestraPanel.tsx — Agent Orchestra Panel
 *
 * Shows non-conductor agents in individual scrollable windows.
 * Houses the Conductor Files box for plan / roadmap files.
 * Clicking an agent card drills into a full view with breadcrumb navigation.
 */

import { useRef, useEffect, useState } from 'react';
import type { IdeMessage } from './IdeWorkspace';
import './IdeOrchestraPanel.css';

// ── Public types ──────────────────────────────────────────────────────────────

export interface ConductorFile {
  name: string;
  path: string;
}

interface AgentModel {
  id: string;
  displayName: string;
}

interface Breadcrumb {
  label: string;
  modelId: string | null; // null = root orchestra view
}

export interface IdeOrchestraPanelProps {
  /** Non-conductor agent model list (expanded for multi-instance). */
  models: AgentModel[];
  /** All IDE messages — panel filters to show only each agent's slice. */
  ideMessages: IdeMessage[];
  /** Files the Conductor reads for context (plans, roadmaps). */
  conductorFiles: ConductorFile[];
  /** Panel column width, controlled externally by the resize divider. */
  width: number;
  onConductorFileAdd: () => void;
  onConductorFileOpen: (file: ConductorFile) => void;
  onConductorFileRemove: (path: string) => void;
}

// ── Orchestra Panel ───────────────────────────────────────────────────────────

export default function IdeOrchestraPanel({
  models,
  ideMessages,
  conductorFiles,
  width,
  onConductorFileAdd,
  onConductorFileOpen,
  onConductorFileRemove,
}: IdeOrchestraPanelProps) {
  const [breadcrumbs, setBreadcrumbs] = useState<Breadcrumb[]>([
    { label: 'Orchestra', modelId: null },
  ]);

  const current = breadcrumbs[breadcrumbs.length - 1];
  const isRoot = current.modelId === null;

  const drillInto = (model: AgentModel) => {
    setBreadcrumbs(prev => [...prev, { label: model.displayName, modelId: model.id }]);
  };

  const navigateTo = (index: number) => {
    setBreadcrumbs(prev => prev.slice(0, index + 1));
  };

  return (
    <aside
      className="ide-orchestra-panel"
      style={{ width, minWidth: width, maxWidth: width }}
    >
      {/* ── Header: breadcrumb navigation ── */}
      <div className="ide-orchestra-header">
        <div className="ide-orchestra-breadcrumbs">
          {breadcrumbs.map((crumb, i) => (
            <span key={i} className="ide-orchestra-crumb">
              {i > 0 && <span className="ide-orchestra-crumb-sep">›</span>}
              <button
                className={`ide-orchestra-crumb-btn${i === breadcrumbs.length - 1 ? ' active' : ''}`}
                onClick={() => navigateTo(i)}
                disabled={i === breadcrumbs.length - 1}
              >
                {crumb.label}
              </button>
            </span>
          ))}
        </div>
        {!isRoot && (
          <button
            className="ide-orchestra-back-btn"
            onClick={() => navigateTo(breadcrumbs.length - 2)}
          >
            ← Back
          </button>
        )}
      </div>

      {/* ── Conductor Files box (root view only) ── */}
      {isRoot && (
        <div className="ide-conductor-files-box">
          <div className="ide-conductor-files-hdr">
            <span className="ide-conductor-files-title">📋 Conductor Files</span>
            <button
              className="ide-conductor-files-add-btn"
              onClick={onConductorFileAdd}
              title="Add a plan or roadmap file for the Conductor"
            >
              + Add
            </button>
          </div>
          {conductorFiles.length === 0 ? (
            <div className="ide-conductor-files-empty">
              Add plan &amp; roadmap files — Conductor uses these as context.
            </div>
          ) : (
            <div className="ide-conductor-files-list">
              {conductorFiles.map(f => (
                <div key={f.path} className="ide-conductor-file-row">
                  <button
                    className="ide-conductor-file-name-btn"
                    onClick={() => onConductorFileOpen(f)}
                    title={f.path}
                  >
                    📄 {f.name}
                  </button>
                  <button
                    className="ide-conductor-file-remove-btn"
                    onClick={() => onConductorFileRemove(f.path)}
                    title="Remove from Conductor Files"
                  >
                    ✕
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ── Agent grid (root) or expanded single-agent view (drilled in) ── */}
      {isRoot ? (
        <div className="ide-orchestra-grid">
          {models.length === 0 ? (
            <div className="ide-orchestra-empty">
              Select more models to activate the Orchestra.
            </div>
          ) : (
            models.map(model => (
              <AgentCard
                key={model.id}
                model={model}
                messages={ideMessages.filter(
                  m =>
                    m.role === 'assistant' &&
                    (m.modelId === model.id || m.modelId?.startsWith(model.id + ':'))
                )}
                onDrillIn={() => drillInto(model)}
              />
            ))
          )}
        </div>
      ) : (
        <AgentFullView
          model={
            models.find(m => m.id === current.modelId) ?? {
              id: current.modelId!,
              displayName: current.label,
            }
          }
          messages={ideMessages.filter(
            m =>
              m.role === 'assistant' &&
              (m.modelId === current.modelId ||
                m.modelId?.startsWith(current.modelId + ':'))
          )}
        />
      )}
    </aside>
  );
}

// ── Agent card (grid view) ────────────────────────────────────────────────────

function AgentCard({
  model,
  messages,
  onDrillIn,
}: {
  model: AgentModel;
  messages: IdeMessage[];
  onDrillIn: () => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const isStreaming = messages.some(m => m.streaming);
  const lastContent = messages[messages.length - 1]?.content;

  // Auto-scroll to bottom while streaming
  useEffect(() => {
    if (scrollRef.current && isStreaming) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [lastContent, isStreaming]);

  return (
    <div className={`ide-agent-card${isStreaming ? ' ide-agent-card--streaming' : ''}`}>
      <div className="ide-agent-card-hdr">
        <div className="ide-agent-card-name">
          {isStreaming && <span className="ide-agent-stream-pulse" />}
          {model.displayName}
        </div>
        <button
          className="ide-agent-card-expand-btn"
          onClick={onDrillIn}
          title="Expand to full view"
        >
          ⤢
        </button>
      </div>
      <div className="ide-agent-card-body" ref={scrollRef}>
        {messages.length === 0 ? (
          <div className="ide-agent-card-waiting">
            <span className="ide-typing-cursor">▌</span>
          </div>
        ) : (
          messages.map((msg, i) => (
            <div key={i} className="ide-agent-card-msg-line">
              {msg.content
                ? msg.content
                : msg.streaming
                  ? <span className="ide-typing-cursor">▌</span>
                  : null}
              {msg.error && (
                <span className="ide-agent-card-error"> [Error: {msg.error}]</span>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}

// ── Full expanded agent view (drilled-in) ─────────────────────────────────────

function AgentFullView({
  model,
  messages,
}: {
  model: AgentModel;
  messages: IdeMessage[];
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const isStreaming = messages.some(m => m.streaming);
  const lastContent = messages[messages.length - 1]?.content;

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [lastContent, isStreaming]);

  return (
    <div className="ide-agent-full">
      <div className={`ide-agent-full-name${isStreaming ? ' ide-agent-full-name--streaming' : ''}`}>
        {isStreaming && <span className="ide-agent-stream-pulse" />}
        {model.displayName}
        {messages.length === 0 && (
          <span style={{ fontWeight: 400, opacity: 0.5, marginLeft: 8 }}>
            — waiting for first response
          </span>
        )}
      </div>
      <div className="ide-agent-full-body" ref={scrollRef}>
        {messages.map((msg, i) => (
          <div key={i} className="ide-agent-full-msg">
            <div className="ide-agent-full-badge">
              {msg.modelName ?? model.displayName}
            </div>
            <p className="ide-agent-full-text">
              {msg.content
                ? msg.content
                : msg.streaming
                  ? <span className="ide-typing-cursor">▌</span>
                  : ''}
            </p>
            {msg.error && (
              <p className="ide-agent-card-error" style={{ marginTop: 4 }}>
                Error: {msg.error}
              </p>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
