// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import './WorkflowCoachPanel.css';
import { useTranslation } from '../i18n';

export interface CoachRecommendation {
  id: string;
  type: string;
  title: string;
  description: string;
  estimated_savings_label: string;
  action_command_json: string;
  dismissed: boolean;
  snoozed_until: string | null;
  created_at: string;
}

interface Props {
  onClose: () => void;
  onRecommendationUpdate: (count: number) => void;
}

export default function WorkflowCoachPanel({ onClose, onRecommendationUpdate }: Props) {
  const { t } = useTranslation();
  const [recommendations, setRecommendations] = useState<CoachRecommendation[]>([]);
  const [loading, setLoading] = useState(true);

  const loadRecommendations = async () => {
    try {
      const recs = await invoke<CoachRecommendation[]>('get_coach_recommendations');
      setRecommendations(recs);
      onRecommendationUpdate(recs.length);
    } catch (e) {
      console.error('Failed to load coach recommendations:', e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadRecommendations();
    
    const unl = listen<CoachRecommendation>('coach:recommendation_available', () => {
      // Re-fetch to guarantee sorting
      loadRecommendations();
    });

    return () => {
      unl.then(f => f());
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleExecute = async (rec: CoachRecommendation) => {
    try {
      await invoke('execute_coach_action', { 
        id: rec.id, 
        actionJson: rec.action_command_json 
      });
      // The rust backend simulates the action and dismisses the card
      await loadRecommendations();
      alert(`Executed action: ${JSON.parse(rec.action_command_json).command}`);
    } catch (e) {
      alert(`Failed to execute: ${e}`);
    }
  };

  const handleSnooze = async (id: string, days: number = 7) => {
    try {
      await invoke('snooze_recommendation', { id, days });
      await loadRecommendations();
    } catch (e) {
      alert(`Failed to snooze: ${e}`);
    }
  };

  const handleDismiss = async (id: string) => {
    try {
      await invoke('dismiss_recommendation', { id });
      await loadRecommendations();
    } catch (e) {
      alert(`Failed to dismiss: ${e}`);
    }
  };

  return (
    <div className="coach-panel">
      <div className="coach-header">
        <div className="coach-header-title">
          <span className="coach-icon">💡</span>
          <h3>{t('wfcoach.title', 'AI Workflow Coach')}</h3>
        </div>
        <button className="coach-close" onClick={onClose}>×</button>
      </div>
      
      <div className="coach-content">
        {loading ? (
          <div className="coach-empty">{t('wfcoach.evaluating', 'Evaluating your recent pipeline runs...')}</div>
        ) : recommendations.length === 0 ? (
          <div className="coach-empty">
            <div className="coach-empty-icon">✓</div>
            <h4>{t('wfcoach.all_caught_up', "You're all caught up!")}</h4>
            <p>{t('wfcoach.no_recommendations', "I'll let you know if I find any cost savings or optimization opportunities in your future workflows.")}</p>
          </div>
        ) : (
          <div className="coach-list">
            {recommendations.map(rec => (
              <div key={rec.id} className="coach-card">
                <div className="coach-card-header">
                  <span className={`coach-type-badge type-${rec.type}`}>
                    {rec.type.replace('_', ' ').toUpperCase()}
                  </span>
                  <span className="coach-savings">{rec.estimated_savings_label}</span>
                </div>
                <h4>{rec.title}</h4>
                <p className="coach-desc">{rec.description}</p>
                <div className="coach-actions">
                  <button className="btn-coach-try" onClick={() => handleExecute(rec)}>{t('wfcoach.try_it', 'Try it')}</button>
                  <button className="btn-coach-snooze" onClick={() => handleSnooze(rec.id)}>{t('wfcoach.snooze_week', 'Snooze 1 week')}</button>
                  <button className="btn-coach-dismiss" onClick={() => handleDismiss(rec.id)}>{t('wfcoach.dismiss', 'Dismiss')}</button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

