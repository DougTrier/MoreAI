// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

// Intentionally retained: Agent Builder components are dormant pending Phase 12 Skill Builder rollout.
import React, { useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from '../../i18n';
import { Brain, DollarSign, Clock, ThumbsUp, ThumbsDown, ChevronDown, ChevronUp } from 'lucide-react';
import './AgentRuntime.css';

interface RoutingResult {
  output: string;
  provider_used: string;
  model_used: string;
  cost_usd: number;
  latency_ms: number;
  decision_id: string;
  capability: string;
  complexity: number;
}

export const AgentRuntime: React.FC = () => {
  const { t } = useTranslation();
  const [prompt, setPrompt] = useState('');
  const [privacy, setPrivacy] = useState<'high' | 'medium' | 'low'>('medium');
  const [budget, setBudget] = useState<number>(0.1);
  const [fanout, setFanout] = useState(false);
  const [isRunning, setIsRunning] = useState(false);
  const [result, setResult] = useState<RoutingResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showWhy, setShowWhy] = useState(false);
  const [rating, setRating] = useState<'up' | 'down' | null>(null);

  const handleRun = async () => {
    if (!prompt.trim()) return;

    setIsRunning(true);
    setError(null);
    setResult(null);
    setRating(null);
    setShowWhy(false);

    try {
      const res: RoutingResult = await invoke('route_and_execute', {
        prompt,
        privacy,
        budgetUsd: budget,
        fanout
      });
      setResult(res);
    } catch (err) {
      setError(String(err));
    } finally {
      setIsRunning(false);
    }
  };

  const handleRate = async (val: 'up' | 'down') => {
    if (!result) return;
    try {
      await invoke('record_user_rating', {
        decisionId: result.decision_id,
        rating: val === 'up' ? 5 : 1
      });
      setRating(val);
    } catch (err) {
      console.error("Failed to record rating", err);
    }
  };

  return (
    <div className="agent-runtime">
      <div className="ar-config-panel">
        <div className="ar-prompt-area">
          <label className="ar-label" htmlFor="ar-prompt">{t('agent_builder.prompt_label') || 'Test Prompt'}</label>
          <textarea
            id="ar-prompt"
            name="ar-prompt"
            className="ar-textarea"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder={t('agent_builder.prompt_placeholder') || 'Enter a prompt to test routing...'}
          />
        </div>

        <div className="ar-controls-row">
          <div className="ar-control-group">
            <label className="ar-label" htmlFor="ar-privacy">{t('agent_builder.privacy') || 'Privacy Level'}</label>
            <select
              id="ar-privacy"
              name="ar-privacy"
              className="ar-select"
              value={privacy}
              onChange={(e) => setPrivacy(e.target.value as 'high' | 'medium' | 'low')}
            >
              <option value="low">{t('agent_builder.privacy_low') || 'Low (Cloud Allowed)'}</option>
              <option value="medium">{t('agent_builder.privacy_medium') || 'Medium (Local Preferred)'}</option>
              <option value="high">{t('agent_builder.privacy_high') || 'High (Local Only)'}</option>
            </select>
          </div>

          <div className="ar-control-group">
            <label className="ar-label">
              <span>{t('agent_builder.budget') || 'Budget Cap'}</span>
              <span>${budget.toFixed(3)}</span>
            </label>
            <input
              id="ar-budget"
              name="ar-budget"
              type="range"
              className="ar-input-range"
              min="0.001"
              max="1.0"
              step="0.001"
              value={budget}
              onChange={(e) => setBudget(parseFloat(e.target.value))}
            />
          </div>

          <div className="ar-control-group">
            <label className="ar-label">{t('agent_builder.options') || 'Advanced'}</label>
            <label className="ar-checkbox-wrapper">
              <input
                name="ar-fanout"
                type="checkbox"
                checked={fanout}
                onChange={(e) => setFanout(e.target.checked)}
              />
              {t('agent_builder.fanout') || 'Fan-out & Judge (Pick Best of 2)'}
            </label>
          </div>
        </div>

        <button 
          className="ar-button-primary"
          onClick={handleRun}
          disabled={isRunning || !prompt.trim()}
        >
          {isRunning ? (t('agent_builder.running') || 'Routing & Executing...') : (t('agent_builder.run') || 'Run')}
        </button>
      </div>

      {error && (
        <div className="ar-result-panel" style={{ borderColor: 'var(--color-error)' }}>
          <div className="ar-result-content" style={{ color: 'var(--color-error)' }}>
            {error}
          </div>
        </div>
      )}

      {result && (
        <div className="ar-result-panel">
          <div className="ar-result-header">
            <div className="ar-result-stats">
              <div className="ar-stat-badge">
                <Brain size={14} style={{ display: 'inline', marginRight: '4px' }} />
                {t('agent_builder.provider') || 'Provider'}: <strong>{result.provider_used} ({result.model_used})</strong>
              </div>
              <div className="ar-stat-badge">
                <DollarSign size={14} style={{ display: 'inline', marginRight: '4px' }} />
                {t('agent_builder.cost') || 'Cost'}: <strong>${result.cost_usd.toFixed(4)}</strong>
              </div>
              <div className="ar-stat-badge">
                <Clock size={14} style={{ display: 'inline', marginRight: '4px' }} />
                {t('agent_builder.latency') || 'Latency'}: <strong>{result.latency_ms}ms</strong>
              </div>
            </div>
          </div>
          
          <div className="ar-result-content">
            {result.output}
          </div>

          <div className="ar-rating">
            <span className="ar-label" style={{ margin: 0 }}>{t('agent_builder.rate_response') || 'Rate this response for Agent Learning:'}</span>
            <div className="ar-rating-buttons">
              <button 
                className={`ar-icon-btn ${rating === 'up' ? 'active-up' : ''}`}
                onClick={() => handleRate('up')}
                title={t('agent_builder.rate_good') || 'Good response'}
              >
                <ThumbsUp size={16} />
              </button>
              <button 
                className={`ar-icon-btn ${rating === 'down' ? 'active-down' : ''}`}
                onClick={() => handleRate('down')}
                title={t('agent_builder.rate_bad') || 'Poor response'}
              >
                <ThumbsDown size={16} />
              </button>
            </div>
          </div>

          <div className="ar-why-provider">
            <div className="ar-why-header" onClick={() => setShowWhy(!showWhy)}>
              <span>{t('agent_builder.why_provider') || 'Why was this provider chosen?'}</span>
              {showWhy ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
            </div>
            {showWhy && (
              <div className="ar-why-content">
                <p>{t('agent_builder.classifier_output') || 'Classifier Output:'}</p>
                <ul>
                  <li><strong>Capability:</strong> {result.capability}</li>
                  <li><strong>Complexity:</strong> Level {result.complexity}</li>
                </ul>
                <p style={{ marginTop: '0.5rem' }}>
                  {t('agent_builder.matrix_lookup') || 'Based on the decision matrix, this request was routed to the most capable provider within the selected privacy constraint and budget limit.'}
                </p>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

