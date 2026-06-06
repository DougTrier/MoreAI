// Intentionally retained: dormant component pending future phase.
// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from '../i18n';
import './CopilotReviewBadge.css';

interface LineItem {
  location: string;
  issue: string;
  severity: string;
}

interface CopilotVerdict {
  verdict: string; // "PASS" | "REVIEW" | "FAIL"
  reasons: string[];
  line_items: LineItem[];
  raw_text: string;
}

interface CopilotReviewBadgeProps {
  codeContext: string;
  prompt: string; // the original prompt if available, or just the code context
  isLocalModel: boolean;
}

export default function CopilotReviewBadge({ codeContext, prompt, isLocalModel }: CopilotReviewBadgeProps) {
  const { t } = useTranslation();
  const [isAvailable, setIsAvailable] = useState(false);
  const [verdict, setVerdict] = useState<CopilotVerdict | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [reviewMode, setReviewMode] = useState<'inline' | 'chat'>('inline');
  const [showFollowUp, setShowFollowUp] = useState(false);
  const [hasActioned, setHasActioned] = useState(false);
  const [localConfidence, setLocalConfidence] = useState<number | null>(null);
  const [shadowFlagged, setShadowFlagged] = useState<string | null>(null);
  const [cohort, setCohort] = useState<'variant_a' | 'variant_b' | 'variant_c'>('variant_a');

  const handleVerdictAction = async (helpful: boolean) => {
    setHasActioned(true);
    if (!verdict) return;
    
    // Log the action
    invoke('log_copilot_interaction', {
      interaction: {
        trigger_location: `chat_${cohort}`,
        mode_used: reviewMode,
        follow_up_requested: showFollowUp,
        verdict_acted_on: helpful,
        user_feedback: helpful ? "thumbs up" : "thumbs down",
        code_type: "detected",
        latency_ms: 2500,
      }
    }).catch(console.error);

    if (helpful) {
      // Store in memory
      const entry = {
        id: crypto.randomUUID(),
        key: `copilot_review_${Date.now()}`,
        value: `Previous issue: ${verdict.verdict}\nFix hint: ${verdict.raw_text.substring(0, 200)}...\nOriginal Code snippet:\n${codeContext.substring(0, 150)}`,
        confidence: 0.85,
        provenance: "copilot_review",
        locked: false,
        frozen: false
      };
      
      invoke('save_memory', {
        scope: { PersonalWorkflow: null }, // Maps to MemoryScope::PersonalWorkflow
        entry,
        explicitUserAction: true
      }).catch(console.error);
    }
  };

  useEffect(() => {
    if (!isLocalModel || !codeContext) return;
    invoke('copilot_is_available').then((res) => {
      setIsAvailable(res as boolean);
    }).catch(() => setIsAvailable(false));

    // A/B Test Cohort Assignment
    let userCohort = localStorage.getItem('copilot_ab_cohort') as 'variant_a' | 'variant_b' | 'variant_c' | null;
    if (!userCohort) {
      const random = Math.random();
      if (random < 0.33) userCohort = 'variant_a';
      else if (random < 0.66) userCohort = 'variant_b';
      else userCohort = 'variant_c';
      localStorage.setItem('copilot_ab_cohort', userCohort);
    }
    setCohort(userCohort);

    // Load preferred review mode
    invoke('get_user_review_mode').then((mode) => {
      if (mode === 'chat' || mode === 'inline') {
        setReviewMode(mode as 'inline' | 'chat');
      } else {
        // Apply cohort defaults if no user preference
        if (userCohort === 'variant_b') {
          setReviewMode('chat');
        } else {
          setReviewMode('inline');
        }
      }
    }).catch(() => {});

    // Phase 5B+ optional checks
    invoke('ask_local_confidence', { code: codeContext }).then((conf) => {
      setLocalConfidence(conf as number);
    }).catch(console.error);

    invoke<{ flagged: boolean; reason?: string }>('run_shadow_review', { code: codeContext }).then((res) => {
      if (res.flagged) {
        setShadowFlagged(res.reason || "Potential issue detected");
      }
    }).catch(console.error);
  }, [isLocalModel, codeContext]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.key.toLowerCase() === 'r') {
        e.preventDefault();
        if (e.shiftKey) {
          setReviewMode('chat');
          triggerReview('chat');
        } else {
          setReviewMode('inline');
          triggerReview('inline');
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [codeContext, isAvailable]);

  if (!isLocalModel || !codeContext || !isAvailable) return null;
  if (cohort === 'variant_c' && localStorage.getItem('copilot_variant_c_enabled') !== 'true') return null;

  // Emphasize if code is long, or has sensitive keywords
  let isEmphasized = codeContext.split('\n').length > 80 || 
    /(auth|crypto|payment|encrypt|token|password)/i.test(prompt) ||
    /(error|fail|exception)/i.test(codeContext);
    
  if (localConfidence !== null) {
    if (localConfidence > 90) isEmphasized = false;
    else if (localConfidence < 60) isEmphasized = true;
  }
  
  if (shadowFlagged) {
    isEmphasized = true;
  }

  let badgeText = t('copilot.badge.available', 'Expert review available');
  if (shadowFlagged) {
    badgeText = t('copilot.badge.shadowFlagged', 'Potential issue detected. Ask Expert to confirm?');
  } else if (isEmphasized) {
    badgeText = t('copilot.badge.recommended', 'Expert Review Recommended');
  }

  const triggerReview = async (mode: 'inline' | 'chat') => {
    if (isLoading || verdict) {
      if (verdict && mode === 'chat') {
        setShowFollowUp(true);
      }
      return;
    }
    setIsLoading(true);
    setReviewMode(mode);
    try {
      const res = await invoke<CopilotVerdict>('copilot_arbitrate', {
        packet: {
          code_context: codeContext,
          proposed_change: "Please review the above code.",
          rules_to_enforce: ["Check for security, bugs, and performance."]
        }
      });
      setVerdict(res);
      
      // Auto-determine if chat should be offered based on uncertainty signals
      const offeredChat = /(might have|consider|you could also|uncertain|maybe|perhaps)/i.test(res.raw_text);
      if (offeredChat) {
        setShowFollowUp(true);
      } else {
        setShowFollowUp(mode === 'chat');
      }
      
      // Log usage preference
      invoke('log_copilot_interaction', {
        interaction: {
          trigger_location: `chat_${cohort}`, // Passing cohort in trigger_location
          mode_used: mode,
          follow_up_requested: offeredChat || mode === 'chat',
          verdict_acted_on: false, // Would be updated by editor tracking
          user_feedback: "none",
          code_type: "detected", // Mock
          latency_ms: 2500, // Mock
        }
      }).catch(console.error);

      // Save preferred mode if they explicitly picked chat
      if (mode !== reviewMode) {
        invoke('set_user_review_mode', { mode }).catch(console.error);
      }
    } catch (e) {
      console.error("Copilot UIA Error:", e);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className={`copilot-review-container ${isEmphasized ? 'emphasized' : ''}`}>
      {!verdict && !isLoading && (
        <div className="copilot-badge" onClick={() => triggerReview(reviewMode)} title={`~2.5s, uses Copilot quota${localConfidence ? ` (Heuristic Risk Score: ${localConfidence}/100 — not model confidence)` : ''}`}>
          <span className="copilot-icon">?</span>
          {badgeText}
          {reviewMode === 'chat' ? ' (ask follow-ups)' : ''}
          <div className="copilot-mode-switcher" onClick={(e) => {
            e.stopPropagation();
            const newMode = reviewMode === 'inline' ? 'chat' : 'inline';
            setReviewMode(newMode);
            invoke('set_user_review_mode', { mode: newMode }).catch(console.error);
          }}>
            ?
          </div>
        </div>
      )}

      {isLoading && (
        <div className="copilot-badge loading">
          <span className="copilot-icon pulse">?</span> {t('copilot.analyzing', 'Analyzing code...')}
        </div>
      )}

      {verdict && reviewMode === 'inline' && !showFollowUp && (
        <div className="copilot-inline-summary">
          <div className="copilot-verdict-header" data-verdict={verdict.verdict}>
            {t('copilot.verdict', 'Verdict')}: {verdict.verdict} <span className="copilot-reviewed-by">({t('copilot.reviewedBy', 'Reviewed by')}: Copilot)</span>
          </div>
          <ul className="copilot-reasons">
            {verdict.reasons.map((r, i) => <li key={i}>{r}</li>)}
            {verdict.reasons.length === 0 && <li>See raw response for details.</li>}
          </ul>
          {/(might have|consider|you could also)/i.test(verdict.raw_text) && (
            <button className="copilot-chat-btn" onClick={() => setShowFollowUp(true)}>
              Continue conversation?
            </button>
          )}
          {!hasActioned && (
            <div className="copilot-action-btns">
              <button className="copilot-action-btn accept" onClick={() => handleVerdictAction(true)}>?? {t('copilot.helpful', 'Helpful (Learn from this)')}</button>
              <button className="copilot-action-btn reject" onClick={() => handleVerdictAction(false)}>?? {t('copilot.notHelpful', 'Not helpful')}</button>
            </div>
          )}
        </div>
      )}

      {(showFollowUp || reviewMode === 'chat') && verdict && (
        <div className="copilot-side-chat">
          <div className="copilot-side-chat-header">
            <div>
              {t('copilot.secondPerspective', 'Get a second perspective')}
              <div className="copilot-reviewed-by">{t('copilot.reviewedBy', 'Reviewed by')}: Copilot</div>
            </div>
            <button onClick={() => setShowFollowUp(false)}>×</button>
          </div>
          <div className="copilot-side-chat-body">
            <div className="copilot-chat-msg system">
              <strong>Verdict: {verdict.verdict}</strong>
              <p>{verdict.raw_text}</p>
            </div>
            {/* Future: chat input here */}
            <div className="copilot-chat-input-stub">
              <input type="text" placeholder={t('copilot.followUpPlaceholder', 'Ask follow-up questions...')} disabled />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
