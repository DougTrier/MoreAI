// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// Phase 36 — Negotiated Autonomy Protocol — Mid-run proposal modal

import { useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import './NegotiationPanel.css';
import { useTranslation } from '../i18n';

interface AgentProposal {
  id: string;
  session_id: string;
  round: number;
  proposer: string;
  current_profile: string;
  goal_completion_pct: number;
  current_cost_usd: number;
  proposed_additional_cost_usd: number;
  proposed_additional_time_sec: number;
  proposed_profile_upgrade: string | null;
  rationale: string;
  steps_requiring_upgrade: string[];
  status: string;
  human_response: string | null;
  expires_at: string;
  responded_at: string | null;
  created_at: string;
}

interface NegotiationPreferences {
  max_rounds: number;
  default_expiry_secs: number;
  auto_decline_on_expiry: boolean;
  notify_on_proposal: boolean;
}

// ── Preferences sub-panel (shown in Settings) ─────────────────────────────────

export function NegotiationPreferencesPanel() {
  const { t } = useTranslation();
  const [prefs, setPrefs] = useState<NegotiationPreferences | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    invoke<NegotiationPreferences>('get_negotiation_preferences')
      .then(setPrefs).catch(() => {});
  }, []);

  const save = async () => {
    if (!prefs) return;
    setSaving(true);
    try {
      await invoke('update_negotiation_preferences', { prefs });
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch {}
    setSaving(false);
  };

  if (!prefs) return <div className="neg-prefs-loading">{t('nego.loading', 'Loading…')}</div>;

  return (
    <div className="neg-prefs">
      <h3 className="neg-prefs-title">{t('nego.prefsTitle', 'Negotiated Autonomy')}</h3>
      <p className="neg-prefs-desc">
        {t('nego.prefsDesc', 'When an agent running under a constrained Execution Profile determines it cannot complete its goal within current limits, it surfaces a structured proposal rather than failing silently. Configure how those proposals are handled here.')}
      </p>
      <div className="neg-prefs-grid">
        <label>
          {t('nego.maxRounds', 'Max negotiation rounds')}
          <input
            type="number" min={1} max={10} value={prefs.max_rounds}
            onChange={e => setPrefs({ ...prefs, max_rounds: +e.target.value })}
          />
        </label>
        <label>
          {t('nego.defaultExpiry', 'Default proposal expiry (seconds)')}
          <input
            type="number" min={30} max={3600} value={prefs.default_expiry_secs}
            onChange={e => setPrefs({ ...prefs, default_expiry_secs: +e.target.value })}
          />
        </label>
        <label className="neg-prefs-check">
          <input
            type="checkbox" checked={prefs.auto_decline_on_expiry}
            onChange={e => setPrefs({ ...prefs, auto_decline_on_expiry: e.target.checked })}
          />
          {t('nego.autoDecline', 'Auto-decline expired proposals')}
        </label>
        <label className="neg-prefs-check">
          <input
            type="checkbox" checked={prefs.notify_on_proposal}
            onChange={e => setPrefs({ ...prefs, notify_on_proposal: e.target.checked })}
          />
          {t('nego.notifyOnProposal', 'Show notification banner when proposal arrives')}
        </label>
      </div>
      <button className="neg-prefs-save" onClick={save} disabled={saving}>
        {saved ? t('nego.saved', 'Saved!') : saving ? t('nego.saving', 'Saving…') : t('nego.savePrefs', 'Save Preferences')}
      </button>
    </div>
  );
}

// ── Countdown hook ─────────────────────────────────────────────────────────────

function useCountdown(expiresAt: string): number {
  const [secs, setSecs] = useState(() =>
    Math.max(0, Math.floor((new Date(expiresAt).getTime() - Date.now()) / 1000))
  );
  useEffect(() => {
    const id = setInterval(() => {
      setSecs(Math.max(0, Math.floor((new Date(expiresAt).getTime() - Date.now()) / 1000)));
    }, 1000);
    return () => clearInterval(id);
  }, [expiresAt]);
  return secs;
}

// ── Single proposal modal ──────────────────────────────────────────────────────

interface ProposalModalProps {
  proposal: AgentProposal;
  maxRounds: number;
  onRespond: () => void;
}

function ProposalModal({ proposal, maxRounds, onRespond }: ProposalModalProps) {
  const { t } = useTranslation();
  const [notes, setNotes] = useState('');
  const [responding, setResponding] = useState(false);
  const countdown = useCountdown(proposal.expires_at);

  const respond = async (response: string) => {
    setResponding(true);
    try {
      await invoke('respond_to_proposal', {
        input: { proposal_id: proposal.id, response, notes: notes || null }
      });
      onRespond();
    } catch (e) {
      console.error('Respond failed:', e);
    }
    setResponding(false);
  };

  const progressPct = Math.round(proposal.goal_completion_pct * 100);
  const totalCost = proposal.current_cost_usd + proposal.proposed_additional_cost_usd;
  const extraMins = Math.ceil(proposal.proposed_additional_time_sec / 60);
  const isLastRound = proposal.round >= maxRounds;
  const urgentTimer = countdown < 60;

  return (
    <div className="neg-modal-backdrop">
      <div className="neg-modal">
        <div className="neg-modal-header">
          <div className="neg-modal-icon">🤝</div>
          <div>
            <div className="neg-modal-title">{t('nego.agentProposal', 'Agent Proposal')}</div>
            <div className="neg-modal-subtitle">
              {t('nego.round', 'Round')} {proposal.round} {t('nego.of', 'of')} {maxRounds} · {t('nego.session', 'Session')} {proposal.session_id.slice(0, 8)}
            </div>
          </div>
          <div className={`neg-countdown${urgentTimer ? ' neg-countdown--urgent' : ''}`}>
            {countdown > 0 ? `${countdown}s` : t('nego.expired', 'Expired')}
          </div>
        </div>

        {/* Progress */}
        <div className="neg-progress-section">
          <div className="neg-progress-label">
            <span>{t('nego.taskProgress', 'Task Progress')}</span>
            <span>{progressPct}%</span>
          </div>
          <div className="neg-progress-bar">
            <div className="neg-progress-fill" style={{ width: `${progressPct}%` }} />
          </div>
          <div className="neg-progress-hint">{t('nego.progressHint', `Agent has completed ${progressPct}% of the goal and needs expanded permissions to finish`)}</div>
        </div>

        {/* Rationale */}
        <div className="neg-section">
          <div className="neg-section-label">{t('nego.agentRationale', 'Agent Rationale')}</div>
          <div className="neg-rationale">{proposal.rationale}</div>
        </div>

        {/* Cost & time */}
        <div className="neg-cost-grid">
          <div className="neg-cost-card">
            <div className="neg-cost-label">{t('nego.currentSpend', 'Current spend')}</div>
            <div className="neg-cost-value">${proposal.current_cost_usd.toFixed(4)}</div>
          </div>
          <div className="neg-cost-card neg-cost-card--extra">
            <div className="neg-cost-label">{t('nego.proposedAdditional', 'Proposed additional')}</div>
            <div className="neg-cost-value">+${proposal.proposed_additional_cost_usd.toFixed(4)}</div>
          </div>
          <div className="neg-cost-card">
            <div className="neg-cost-label">{t('nego.totalIfApproved', 'Total if approved')}</div>
            <div className="neg-cost-value">${totalCost.toFixed(4)}</div>
          </div>
          <div className="neg-cost-card">
            <div className="neg-cost-label">{t('nego.extraTime', 'Extra time')}</div>
            <div className="neg-cost-value">~{extraMins}m</div>
          </div>
        </div>

        {/* Profile upgrade */}
        {proposal.proposed_profile_upgrade && (
          <div className="neg-profile-upgrade">
            <span className="neg-profile-current">{proposal.current_profile}</span>
            <span className="neg-profile-arrow">→</span>
            <span className="neg-profile-proposed">{proposal.proposed_profile_upgrade}</span>
            <span className="neg-profile-scope">{t('nego.forTheseStepsOnly', 'for these steps only')}</span>
          </div>
        )}

        {/* Steps needing upgrade */}
        {proposal.steps_requiring_upgrade.length > 0 && (
          <div className="neg-section">
            <div className="neg-section-label">{t('nego.stepsRequiringExpanded', 'Steps requiring expanded permissions')}</div>
            <ul className="neg-steps-list">
              {proposal.steps_requiring_upgrade.map((s, i) => (
                <li key={i} className="neg-step">{s}</li>
              ))}
            </ul>
          </div>
        )}

        {/* Notes for counter/decline */}
        <div className="neg-section">
          <div className="neg-section-label">{t('nego.notesLabel', 'Notes (optional)')}</div>
          <textarea
            className="neg-notes"
            placeholder={t('nego.notesPlaceholder', 'Add context for the agent, or describe your counter-offer…')}
            value={notes}
            onChange={e => setNotes(e.target.value)}
            rows={2}
          />
        </div>

        {isLastRound && (
          <div className="neg-last-round-warning">
            {t('nego.lastRoundWarning', 'Final negotiation round — if declined, the run pauses and requires manual action.')}
          </div>
        )}

        {/* Actions */}
        <div className="neg-actions">
          <button className="neg-btn neg-btn--accept" onClick={() => respond('accept')} disabled={responding}>
            ✓ {t('nego.acceptThisTask', 'Accept (this task)')}
          </button>
          <button className="neg-btn neg-btn--accept-all" onClick={() => respond('accept_all')} disabled={responding}>
            ✓✓ {t('nego.acceptAll', 'Accept All')}
          </button>
          {!isLastRound && (
            <button className="neg-btn neg-btn--renegotiate" onClick={() => respond('renegotiate')} disabled={responding}>
              ↔ {t('nego.renegotiate', 'Renegotiate')}
            </button>
          )}
          <button className="neg-btn neg-btn--decline" onClick={() => respond('decline')} disabled={responding}>
            — {t('nego.decline', 'Decline')}
          </button>
          <button className="neg-btn neg-btn--abort" onClick={() => respond('abort')} disabled={responding}>
            ✕ {t('nego.abortRun', 'Abort Run')}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Root overlay — polls for pending proposals ────────────────────────────────

export default function NegotiationOverlay() {
  const { t: _t } = useTranslation();
  const [pending, setPending] = useState<AgentProposal[]>([]);
  const [maxRounds, setMaxRounds] = useState(3);

  const poll = useCallback(async () => {
    try {
      const proposals = await invoke<AgentProposal[]>('list_pending_proposals');
      setPending(proposals);
    } catch {}
  }, []);

  useEffect(() => {
    invoke<NegotiationPreferences>('get_negotiation_preferences')
      .then(p => setMaxRounds(p.max_rounds)).catch(() => {});
  }, []);

  useEffect(() => {
    poll();
    const id = setInterval(poll, 3000);
    return () => clearInterval(id);
  }, [poll]);

  if (pending.length === 0) return null;

  return (
    <ProposalModal
      proposal={pending[0]}
      maxRounds={maxRounds}
      onRespond={() => poll()}
    />
  );
}

