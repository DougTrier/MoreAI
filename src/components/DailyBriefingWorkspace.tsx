// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import './DailyBriefingWorkspace.css';
import { useTranslation } from '../i18n';

export interface BriefingItem {
  id: string;
  title: string;
  description: string;
  action_command: string | null;
}

export interface DailyBriefing {
  id: string;
  changed_items: BriefingItem[];
  attention_items: BriefingItem[];
  runnable_workflows: BriefingItem[];
  automatable_tasks: BriefingItem[];
  generated_at: string;
}

export default function DailyBriefingWorkspace() {
  const { t } = useTranslation();
  const [briefing, setBriefing] = useState<DailyBriefing | null>(null);
  const [history, setHistory] = useState<DailyBriefing[]>([]);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);

  const loadHistory = async () => {
    try {
      const hist = await invoke<DailyBriefing[]>('list_briefing_history');
      setHistory(hist);
      if (hist.length > 0 && !briefing) {
        setBriefing(hist[0]);
      }
    } catch (e) {
      console.error('Failed to load briefing history:', e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadHistory();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleGenerate = async () => {
    setGenerating(true);
    try {
      const newBriefing = await invoke<DailyBriefing>('generate_daily_briefing', {
        fastModelId: 'local-fast-model'
      });
      setBriefing(newBriefing);
      await loadHistory();
    } catch (e) {
      alert(`Failed to generate briefing: ${e}`);
    } finally {
      setGenerating(false);
    }
  };


  if (loading) {
    return <div className="briefing-workspace loading">{t('brief.loading', 'Loading your daily briefing...')}</div>;
  }

  return (
    <div className="briefing-workspace">
      <div className="briefing-header">
        <div>
          <h2>{t('brief.title', 'Morning Briefing')}</h2>
          <p className="briefing-subtitle">
            {briefing
              ? t('brief.generatedOn', `Generated on ${new Date(briefing.generated_at).toLocaleString()}`)
              : t('brief.noBriefing', 'No briefing available yet. Generate one to see your daily digest.')}
          </p>
        </div>
        <div className="briefing-actions">
          {history.length > 0 && (
            <select 
              className="briefing-history-select"
              value={briefing?.id || ''}
              onChange={(e) => {
                const b = history.find(h => h.id === e.target.value);
                if (b) setBriefing(b);
              }}
            >
              {history.map(h => (
                <option key={h.id} value={h.id}>
                  {new Date(h.generated_at).toLocaleDateString()}
                </option>
              ))}
            </select>
          )}
          <button 
            className="btn-generate-briefing" 
            onClick={handleGenerate}
            disabled={generating}
          >
            {generating ? t('brief.generating', 'Generating...') : t('brief.refresh', 'Refresh Briefing')}
          </button>
        </div>
      </div>

      {briefing && (
        <div className="briefing-grid">
          {/* Section 1: Attention Required */}
          <div className="briefing-section attention-section">
            <h3>{t('brief.attentionTitle', '⚠️ Attention Required')}</h3>
            {briefing.attention_items.length === 0 ? (
              <p className="briefing-empty">{t('brief.allNominal', 'All systems nominal.')}</p>
            ) : (
              <div className="briefing-cards">
                {briefing.attention_items.map(item => (
                  <div key={item.id} className="briefing-card alert-card">
                    <h4>{item.title}</h4>
                    <p>{item.description}</p>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Section 2: Runnable Workflows */}
          <div className="briefing-section runnable-section">
            <h3>{t('brief.workflowsTitle', '▶️ Pending Workflows')}</h3>
            {briefing.runnable_workflows.length === 0 ? (
              <p className="briefing-empty">{t('brief.noWorkflows', 'No workflows queued for today.')}</p>
            ) : (
              <div className="briefing-cards">
                {briefing.runnable_workflows.map(item => (
                  <div key={item.id} className="briefing-card action-card">
                    <h4>{item.title}</h4>
                    <p>{item.description}</p>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Section 3: File Changes & Run Intel */}
          <div className="briefing-section changes-section">
            <h3>{t('brief.changesTitle', '📁 What Changed While You Were Away')}</h3>
            {briefing.changed_items.length === 0 ? (
              <p className="briefing-empty">{t('brief.noChanges', 'No new files or pipeline anomalies detected.')}</p>
            ) : (
              <div className="briefing-cards">
                {briefing.changed_items.map(item => (
                  <div key={item.id} className="briefing-card info-card">
                    <h4>{item.title}</h4>
                    <p>{item.description}</p>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Section 4: Automatable Tasks */}
          <div className="briefing-section automatable-section">
            <h3>{t('brief.automationTitle', '🤖 Automation Opportunities')}</h3>
            {briefing.automatable_tasks.length === 0 ? (
              <p className="briefing-empty">{t('brief.noPatterns', 'No new patterns detected.')}</p>
            ) : (
              <div className="briefing-cards">
                {briefing.automatable_tasks.map(item => (
                  <div key={item.id} className="briefing-card suggest-card">
                    <h4>{item.title}</h4>
                    <p>{item.description}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

