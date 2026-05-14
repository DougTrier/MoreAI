// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
import React, { useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from '../i18n';
import './TurnIntoSkillButton.css';

interface SkillFromSession {
  skill_id: string;
  name: string;
  prompt_template: string;
  preferred_model_id: string;
}

interface TurnIntoSkillButtonProps {
  sessionId: string;
  onCreated?: (skillId: string) => void;
}

export const TurnIntoSkillButton: React.FC<TurnIntoSkillButtonProps> = ({
  sessionId,
  onCreated,
}) => {
  const { t } = useTranslation();
  const [state, setState] = useState<'idle' | 'naming' | 'loading' | 'done'>('idle');
  const [skillName, setSkillName] = useState('');
  const [result, setResult] = useState<SkillFromSession | null>(null);

  const handleCreate = async () => {
    if (!skillName.trim()) return;
    setState('loading');
    try {
      const skill = await invoke<SkillFromSession>('convert_session_to_skill', {
        sessionId,
        skillName: skillName.trim(),
      });
      setResult(skill);
      setState('done');
      onCreated?.(skill.skill_id);
      // Navigate to Skill Builder with the new skill highlighted (Task 7.5)
      window.dispatchEvent(new CustomEvent('navigate:tab', { detail: 'skills' }));
    } catch (err) {
      console.error(err);
      setState('naming');
    }
  };

  if (state === 'idle') {
    return (
      <button
        className="turn-skill-btn"
        onClick={() => setState('naming')}
        title={t('turnskill.btnTitle', 'Save this session as a reusable Skill')}
      >
        💾 {t('turnskill.btnLabel', 'Turn Into Skill')}
      </button>
    );
  }

  if (state === 'naming') {
    return (
      <div className="turn-skill-form">
        <input
          className="turn-skill-input"
          placeholder={t('turnskill.namePlaceholder', 'Skill name…')}
          value={skillName}
          onChange={(e) => setSkillName(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') handleCreate(); if (e.key === 'Escape') setState('idle'); }}
          autoFocus
        />
        <button className="turn-skill-confirm" onClick={handleCreate} disabled={!skillName.trim()}>
          {t('turnskill.create', 'Create')}
        </button>
        <button className="turn-skill-cancel" onClick={() => setState('idle')}>✕</button>
      </div>
    );
  }

  if (state === 'loading') {
    return <span className="turn-skill-loading">{t('turnskill.creating', 'Creating skill…')}</span>;
  }

  // done
  return (
    <div className="turn-skill-done">
      ✔ {t('turnskill.saved', 'Skill saved:')} <strong>{result?.name}</strong>
    </div>
  );
};

export default TurnIntoSkillButton;
