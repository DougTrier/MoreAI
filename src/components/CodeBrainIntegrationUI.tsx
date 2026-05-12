// Copyright © 2026 Doug Trier / Trier OS. MIT License.

/**
 * CodeBrainIntegrationUI.tsx — UX and Integration components
 * ==========================================================
 * Deadline mode, Fork/Follow buttons, Run Intel health, etc.
 */

import { invoke } from '@tauri-apps/api/core';

// Stub translation hook
function useTranslation() {
  return {
    t: (key: string) => {
      const keys: Record<string, string> = {
        'code_brain.deadline.button': 'Make it work',
        'code_brain.action.follow': 'Follow',
        'code_brain.action.fork': 'Fork',
        'code_brain.fork.justification_prompt': 'Why are you forking?',
        'code_brain.run_intel.health_header': 'Pattern health for this session',
        'code_brain.alert.drift': '⚠ ALERT: Success rate dropping',
        'code_brain.alert.see_alternatives': 'See alternatives',
        'code_brain.badge.peer': 'PEER',
        'code_brain.orchestra.context_injected': 'Code Brain context injected',
        'code_brain.orchestra.status_verifying': 'Critic checking against known failure patterns...',
      };
      return keys[key] || key;
    }
  };
}

export function DeadlineModeButton({ patternId, projectPath }: { patternId: string, projectPath: string }) {
  const { t } = useTranslation();

  const handleDeadlineMode = async () => {
    try {
      await invoke('record_deadline_mode_usage', { patternFingerprint: patternId, projectPath });
      // logic to bypass evidence and just return code
    } catch (e) {
      console.error(e);
    }
  };

  return (
    <button className="deadline-mode-btn" onClick={handleDeadlineMode}>
      {t('code_brain.deadline.button')}
    </button>
  );
}

export function PatternActions({ patternId, projectPath, filePath }: { patternId: string, projectPath: string, filePath: string }) {
  const { t } = useTranslation();

  const handleFollow = async () => {
    try {
      await invoke('follow_pattern', { patternFingerprint: patternId, projectPath, filePath });
      // Log decision
      await invoke('write_decision_log', {
        projectPath,
        decisionEntry: { patternId, project: projectPath, action: 'FOLLOW' }
      });
    } catch (e) {
      console.error(e);
    }
  };

  return (
    <div className="pattern-actions">
      <button onClick={handleFollow}>{t('code_brain.action.follow')}</button>
      <button>{t('code_brain.action.fork')}</button>
    </div>
  );
}

export function DriftAlert({ isDrifting }: { isDrifting: boolean }) {
  const { t } = useTranslation();
  if (!isDrifting) return null;

  return (
    <div className="drift-alert">
      <span>{t('code_brain.alert.drift')}</span>
      <button>{t('code_brain.alert.see_alternatives')}</button>
    </div>
  );
}

export function RunIntelPanel() {
  const { t } = useTranslation();
  return (
    <div className="run-intel-panel">
      <h3>{t('code_brain.run_intel.health_header')}</h3>
      {/* Visual stats here */}
    </div>
  );
}

