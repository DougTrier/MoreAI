// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * IdeOrchestraPanel.tsx — Agent Orchestra Panel
 *
 * Shows non-conductor agents in individual scrollable windows.
 * Always renders exactly `slotCount` cards (or more if orchestraModels > slotCount).
 * Filled cards show the agent's streaming output; empty cards are grey placeholders.
 * Clicking a filled card drills into a full message view with breadcrumb nav.
 */

import { useRef, useEffect, useState } from 'react';
import type { IdeMessage } from './IdeWorkspace';
import './IdeOrchestraPanel.css';

// ── Public types ──────────────────────────────────────────────────────────────

interface AgentModel {
  id: string;
  displayName: string;
}

interface Breadcrumb {
  label: string;
  modelId: string | null; // null = root orchestra view
}

export interface IdeOrchestraPanelProps {
  /** Non-conductor agent models (expanded for multi-instance). */
  models: AgentModel[];
  /** All IDE messages — each card filters its own slice. */
  ideMessages: IdeMessage[];
  /** Live Conductor/Orchestra assignments emitted before worker text exists. */
  liveAssignments?: OrchestraLiveAssignment[];
  /** Panel column width, controlled by the resize divider. */
  width: number;
  /** Fixed number of slots to show (empty ones are grey placeholders). */
  slotCount: number;
  /** Called when user clicks +/− to adjust slot count. */
  onSlotCountChange: (n: number) => void;
}

export interface OrchestraLiveAssignment {
  sessionId: string;
  modelId: string;
  directive: string;
  status: 'running' | 'repair' | 'done' | 'error';
  lines: string[];
  updatedAt: number;
}

// ── Orchestra Panel ───────────────────────────────────────────────────────────

export default function IdeOrchestraPanel({
  models,
  ideMessages,
  liveAssignments = [],
  width,
  slotCount,
  onSlotCountChange,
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

  // A model is assigned as soon as Conductor emits a worker/repair event. Older
  // paths only filled cards after assistant text arrived; that hid real workers
  // while they were reading files or running tools.
  const assignedModels = models.filter(m =>
    liveAssignments.some(a => a.modelId === m.id || a.modelId.startsWith(m.id + ':')) ||
    ideMessages.some(
      msg =>
        msg.role === 'assistant' &&
        (msg.modelId === m.id || msg.modelId?.startsWith(m.id + ':')),
    ),
  );

  // Show at least slotCount slots. If the Conductor assigns more agents than
  // the current slot count, auto-add slots so every active agent has a card.
  const displayCount = Math.max(slotCount, assignedModels.length);
  const slots: (AgentModel | null)[] = Array.from(
    { length: displayCount },
    (_, i) => assignedModels[i] ?? null,
  );

  return (
    <aside
      className="ide-orchestra-panel"
      style={{ width, minWidth: width, maxWidth: width }}
    >
      {/* ── Header: breadcrumb navigation + slot controls ── */}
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

        {isRoot ? (
          /* Slot count controls — shown only in root grid view */
          <div className="ide-orchestra-slot-controls">
            <button
              className="ide-orchestra-slot-btn"
              onClick={() => onSlotCountChange(Math.max(1, slotCount - 1))}
              title="Remove a slot"
            >−</button>
            <span className="ide-orchestra-slot-count">{slotCount}</span>
            <button
              className="ide-orchestra-slot-btn"
              onClick={() => onSlotCountChange(Math.min(16, slotCount + 1))}
              title="Add a slot"
            >+</button>
          </div>
        ) : (
          <button
            className="ide-orchestra-back-btn"
            onClick={() => navigateTo(breadcrumbs.length - 2)}
          >
            ← Back
          </button>
        )}
      </div>

      {/* ── Agent grid (root) or expanded single-agent view (drilled in) ── */}
      {isRoot ? (
        <div className="ide-orchestra-grid">
          {slots.map((model, i) =>
            model ? (
              <AgentCard
                key={model.id}
                model={model}
                assignment={liveAssignments.find(a => a.modelId === model.id || a.modelId.startsWith(model.id + ':'))}
                slotNumber={i + 1}
                messages={ideMessages.filter(
                  m =>
                    m.role === 'assistant' &&
                    (m.modelId === model.id || m.modelId?.startsWith(model.id + ':')),
                )}
                onDrillIn={() => drillInto(model)}
              />
            ) : (
              <EmptySlot key={`empty-${i}`} slotNumber={i + 1} />
            ),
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
                m.modelId?.startsWith(current.modelId + ':')),
          )}
        />
      )}
    </aside>
  );
}

// ── Empty slot placeholder ────────────────────────────────────────────────────

function EmptySlot({ slotNumber }: { slotNumber: number }) {
  return (
    <div className="ide-agent-card ide-agent-card--empty">
      <div className="ide-agent-card-hdr">
        <div className="ide-agent-card-name">
          <span className="ide-agent-empty-label">Slot {slotNumber}</span>
        </div>
      </div>
      <div className="ide-agent-card-body ide-agent-card-waiting ide-agent-empty-body">
        Waiting for conductor assignment
      </div>
    </div>
  );
}

// ── Individual agent card (fills 1/N of available height) ─────────────────────

function AgentCard({
  model,
  assignment,
  slotNumber: _slotNumber,
  messages,
  onDrillIn,
}: {
  model: AgentModel;
  assignment?: OrchestraLiveAssignment;
  slotNumber: number;
  messages: IdeMessage[];
  onDrillIn: () => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const isStreaming = messages.some(m => m.streaming) || assignment?.status === 'running' || assignment?.status === 'repair';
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
            {assignment ? (
              <>
                <div className="ide-agent-card-msg-line">
                  <strong>{assignment.status === 'repair' ? 'Repair' : 'Assigned'}:</strong> {assignment.directive}
                </div>
                {assignment.lines.slice(-8).map((line, i) => (
                  <div key={i} className="ide-agent-card-msg-line">{line}</div>
                ))}
                {isStreaming && <span className="ide-typing-cursor">▌</span>}
              </>
            ) : (
              <span className="ide-typing-cursor">▌</span>
            )}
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

// ── Full expanded single-agent view ──────────────────────────────────────────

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
