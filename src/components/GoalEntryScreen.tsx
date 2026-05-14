// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { ROLES, type RoleId } from '../lib/roles';
import { useTranslation } from '../i18n';
import './GoalEntryScreen.css';

const SAFETY = [
  'Nothing runs without your approval',
  'Nothing posts automatically — you control publishing',
  'Cost shown before every run',
  'Cancel anytime',
];

interface Props {
  onSelect: (tab: string, roleId: RoleId) => void;
  onDismiss: (permanent: boolean) => void;
}

export default function GoalEntryScreen({ onSelect, onDismiss }: Props) {
  const { t } = useTranslation();
  return (
    <div className="goal-screen-overlay">
      <div className="goal-screen">
        <button className="goal-screen-skip" onClick={() => onDismiss(false)}>
          {t('goal.skip', 'Skip for now')}
        </button>

        <div className="goal-screen-header">
          <h2 className="goal-screen-title">{t('goal.title', 'Choose your workspace role')}</h2>
          <p className="goal-screen-sub">{t('goal.subtitle', "We'll show only the tabs and tools that matter to you. Change anytime.")}</p>
        </div>

        <div className="goal-grid">
          {ROLES.map(role => (
            <button
              key={role.id}
              className="goal-tile"
              onClick={() => onSelect(role.defaultTab, role.id)}
            >
              <span className="goal-tile-icon">{role.icon}</span>
              <span className="goal-tile-label">{role.label}</span>
              <span className="goal-tile-sub">{role.sub}</span>
            </button>
          ))}
        </div>

        <div className="goal-safety">
          {SAFETY.map(s => (
            <div key={s} className="goal-safety-line">
              <span className="goal-safety-check">✅</span>
              {s}
            </div>
          ))}
        </div>

        <button className="goal-screen-dismiss" onClick={() => onDismiss(true)}>
          {t('goal.dismiss', "Don't show this again")}
        </button>
      </div>
    </div>
  );
}

