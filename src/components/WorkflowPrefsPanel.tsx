// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * WorkflowPrefsPanel.tsx — Global Workflow Preferences
 * ======================================================
 * Slide-in panel (right side) for routing + module configuration.
 * Two tabs: Routing (Auto / Manual) and Modules (capability toggles).
 *
 * State lives in App.tsx and is passed down as props so the same
 * preferences apply to Chat, IDE, and Pipeline.
 *
 * Modules V1: toggles persist in state; execution hooks ship in Phase 12.
 */

import { useState } from 'react';
import type { RoutingMode, TaskIntent, TaskPriority } from '../types/workflow';
import './WorkflowPrefsPanel.css';
import { useTranslation } from '../i18n';

// ─────────────────────────────────────────────
// Constants
// ─────────────────────────────────────────────

const INTENT_OPTIONS: { key: TaskIntent & string; icon: string; label: string }[] = [
  { key: 'code',     icon: '💻', label: 'Code'     },
  { key: 'write',    icon: '✍️', label: 'Write'    },
  { key: 'analyze',  icon: '🔍', label: 'Analyze'  },
  { key: 'research', icon: '📚', label: 'Research' },
  { key: 'create',   icon: '🎨', label: 'Create'   },
  { key: 'chat',     icon: '💬', label: 'Chat'     },
];

const PRIORITY_OPTIONS: { key: TaskPriority; icon: string; label: string; desc: string }[] = [
  { key: 'balanced',    icon: '⚖️',  label: 'Balanced',    desc: 'Best mix of speed, quality, and cost'    },
  { key: 'cheapest',    icon: '💰',  label: 'Cheapest',    desc: 'Minimize token cost — local models only' },
  { key: 'best_quality',icon: '🏆',  label: 'Best Quality',desc: 'Use the highest-capability model available' },
  { key: 'fastest',     icon: '⚡',  label: 'Fastest',     desc: 'Minimize latency — small fast models'    },
  { key: 'private',     icon: '🔒',  label: 'Private',     desc: 'Local only — nothing leaves your machine' },
];

interface ModuleDef {
  id:       string;
  label:    string;
  desc:     string;
  icon:     string;
  phase12:  boolean; // execution hook ships in Phase 12
}

const MODULES: ModuleDef[] = [
  { id: 'web_search',      label: 'Web Search',        desc: 'Pull live web results into responses',       icon: '🌐', phase12: false },
  { id: 'knowledge_base',  label: 'Knowledge Base',    desc: 'Search your indexed local workspace files',  icon: '🗂️', phase12: false },
  { id: 'code_runner',     label: 'Code Runner',       desc: 'Execute code blocks inline',                 icon: '⚡', phase12: true  },
  { id: 'image_gen',       label: 'Image Generation',  desc: 'Generate images mid-conversation',           icon: '🎨', phase12: true  },
  { id: 'document_reader', label: 'Document Reader',   desc: 'Deep-read attached files contextually',      icon: '📄', phase12: true  },
  { id: 'goal_tracker',    label: 'Goal Tracker',      desc: 'Monitor task drift vs declared intent',      icon: '🎯', phase12: false },
];

// ─────────────────────────────────────────────
// Props
// ─────────────────────────────────────────────

interface WorkflowPrefsPanelProps {
  isOpen:              boolean;
  onClose:             () => void;
  routingMode:         RoutingMode;
  onRoutingModeChange: (m: RoutingMode) => void;
  taskIntent:          TaskIntent;
  onTaskIntentChange:  (i: TaskIntent) => void;
  taskPriority:        TaskPriority;
  onTaskPriorityChange:(p: TaskPriority) => void;
  activeModules:       Set<string>;
  onModuleToggle:      (id: string) => void;
  onAutoConfigureStack?: () => void;
}

// ─────────────────────────────────────────────
// Component
// ─────────────────────────────────────────────

export default function WorkflowPrefsPanel({
  isOpen,
  onClose,
  routingMode,
  onRoutingModeChange,
  taskIntent,
  onTaskIntentChange,
  taskPriority,
  onTaskPriorityChange,
  activeModules,
  onModuleToggle,
  onAutoConfigureStack,
}: WorkflowPrefsPanelProps) {
  const { t } = useTranslation();
  const [activeTab, setActiveTab] = useState<'routing' | 'modules'>('routing');

  const currentPriorityLabel = PRIORITY_OPTIONS.find(p => p.key === taskPriority)?.label ?? 'Balanced';
  const currentIntentLabel   = taskIntent
    ? INTENT_OPTIONS.find(i => i.key === taskIntent)?.label
    : null;

  return (
    <div className={`wfp-overlay${isOpen ? ' wfp-overlay--open' : ''}`} aria-hidden={!isOpen}>
      <div className={`wfp-panel${isOpen ? ' wfp-panel--open' : ''}`} role="dialog" aria-label="Workflow Preferences">

        {/* Header */}
        <div className="wfp-header">
          <div className="wfp-title">
            <span className="wfp-title-dot" />
            {t('wfprefs.title', 'Workflow Preferences')}
          </div>
          <button className="wfp-close" onClick={onClose} aria-label={t('wfprefs.close', 'Close')}>✕</button>
        </div>

        {/* Mode summary chip */}
        <div className="wfp-summary">
          <span className={`wfp-mode-chip wfp-mode-chip--${routingMode}`}>
            {routingMode === 'auto' ? t('wfprefs.mode_auto', '⚡ Auto') : t('wfprefs.mode_manual', '⚙️ Manual')}
          </span>
          {routingMode === 'manual' && (
            <>
              {currentIntentLabel && <span className="wfp-summary-pill">{currentIntentLabel}</span>}
              <span className="wfp-summary-pill">{currentPriorityLabel}</span>
            </>
          )}
          <span className="wfp-summary-modules">
            {activeModules.size > 0
              ? `${activeModules.size} ${activeModules.size !== 1 ? t('wfprefs.modules_active_plural', 'modules active') : t('wfprefs.modules_active_singular', 'module active')}`
              : t('wfprefs.no_modules_active', 'No modules active')}
          </span>
        </div>

        {/* Tabs */}
        <div className="wfp-tabs">
          <button
            className={`wfp-tab${activeTab === 'routing' ? ' wfp-tab--active' : ''}`}
            onClick={() => setActiveTab('routing')}
          >
            {t('wfprefs.tab_routing', 'Routing')}
          </button>
          <button
            className={`wfp-tab${activeTab === 'modules' ? ' wfp-tab--active' : ''}`}
            onClick={() => setActiveTab('modules')}
          >
            {t('wfprefs.tab_modules', 'Modules')}
            {activeModules.size > 0 && <span className="wfp-tab-badge">{activeModules.size}</span>}
          </button>
        </div>

        {/* ── Routing Tab ── */}
        {activeTab === 'routing' && (
          <div className="wfp-content">

            <div className="wfp-section-label">{t('wfprefs.routing_mode', 'Routing Mode')}</div>
            <div className="wfp-mode-toggle">
              <button
                className={`wfp-mode-btn${routingMode === 'auto' ? ' active' : ''}`}
                onClick={() => onRoutingModeChange('auto')}
              >
                <span className="wfp-mode-btn-icon">⚡</span>
                <span className="wfp-mode-btn-body">
                  <span className="wfp-mode-btn-label">{t('wfprefs.auto', 'Auto')}</span>
                  <span className="wfp-mode-btn-desc">{t('wfprefs.auto_desc', 'Smart Router picks the best model automatically')}</span>
                </span>
              </button>
              <button
                className={`wfp-mode-btn${routingMode === 'manual' ? ' active' : ''}`}
                onClick={() => onRoutingModeChange('manual')}
              >
                <span className="wfp-mode-btn-icon">⚙️</span>
                <span className="wfp-mode-btn-body">
                  <span className="wfp-mode-btn-label">{t('wfprefs.manual', 'Manual')}</span>
                  <span className="wfp-mode-btn-desc">{t('wfprefs.manual_desc', 'You control intent, priority, and model selection')}</span>
                </span>
              </button>
            </div>

            {routingMode === 'auto' && (
              <div className="wfp-auto-note">
                {t('wfprefs.auto_note', 'Smart Router is active. It automatically selects the best available local model based on your task. Switch to Manual to take full control.')}
              </div>
            )}

            {routingMode === 'manual' && (
              <>
                <div className="wfp-section-label" style={{ marginTop: '20px' }}>{t('wfprefs.i_want_to', 'I Want To')}</div>
                <div className="wfp-chip-group">
                  {INTENT_OPTIONS.map(({ key, icon, label }) => (
                    <button
                      key={key}
                      className={`wfp-chip${taskIntent === key ? ' wfp-chip--active' : ''}`}
                      onClick={() => onTaskIntentChange(taskIntent === key ? null : key)}
                      title={`Set intent: ${label}`}
                    >
                      {icon} {label}
                    </button>
                  ))}
                </div>

                <div className="wfp-section-label" style={{ marginTop: '16px' }}>{t('wfprefs.priority', 'Priority')}</div>
                <div className="wfp-priority-group">
                  {PRIORITY_OPTIONS.map(({ key, icon, label, desc }) => (
                    <button
                      key={key}
                      className={`wfp-priority-btn${taskPriority === key ? ' wfp-priority-btn--active' : ''} wfp-priority-btn--${key}`}
                      onClick={() => onTaskPriorityChange(key)}
                      title={desc}
                    >
                      <span className="wfp-priority-icon">{icon}</span>
                      <span className="wfp-priority-body">
                        <span className="wfp-priority-label">{label}</span>
                        <span className="wfp-priority-desc">{desc}</span>
                      </span>
                    </button>
                  ))}
                </div>

                {onAutoConfigureStack && (
                  <button
                    className="wfp-auto-stack-btn"
                    onClick={() => { onAutoConfigureStack(); }}
                    title={t('wfprefs.auto_configure_title', 'Auto-configure the best available model for each category based on priority')}
                  >
                    {t('wfprefs.auto_configure_btn', '⚡ Auto Configure Model Stack')}
                  </button>
                )}
              </>
            )}
          </div>
        )}

        {/* ── Modules Tab ── */}
        {activeTab === 'modules' && (
          <div className="wfp-content">
            <div className="wfp-section-label">{t('wfprefs.attach_capabilities', 'Attach Capabilities')}</div>
            <p className="wfp-modules-hint">
              {t('wfprefs.modules_hint', 'Toggle modules to extend what your AI workflows can do.')}
              {' '}{t('wfprefs.modules_hint2', 'Modules marked')} <span className="wfp-phase12-tag">Phase 12</span> {t('wfprefs.modules_hint3', 'are coming in the next build.')}
            </p>

            <div className="wfp-module-list">
              {MODULES.map(mod => {
                const on = activeModules.has(mod.id);
                return (
                  <div
                    key={mod.id}
                    className={`wfp-module-row${on ? ' wfp-module-row--on' : ''}${mod.phase12 ? ' wfp-module-row--soon' : ''}`}
                  >
                    <span className="wfp-module-icon">{mod.icon}</span>
                    <span className="wfp-module-body">
                      <span className="wfp-module-label">
                        {mod.label}
                        {mod.phase12 && <span className="wfp-phase12-tag">Phase 12</span>}
                      </span>
                      <span className="wfp-module-desc">{mod.desc}</span>
                    </span>
                    <button
                      className={`wfp-toggle${on ? ' wfp-toggle--on' : ''}`}
                      onClick={() => !mod.phase12 && onModuleToggle(mod.id)}
                      disabled={mod.phase12}
                      aria-label={`${on ? t('wfprefs.disable', 'Disable') : t('wfprefs.enable', 'Enable')} ${mod.label}`}
                      title={mod.phase12 ? t('wfprefs.coming_phase12', 'Coming in Phase 12') : (on ? t('wfprefs.click_disable', 'Click to disable') : t('wfprefs.click_enable', 'Click to enable'))}
                    >
                      <span className="wfp-toggle-knob" />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

      </div>
    </div>
  );
}
