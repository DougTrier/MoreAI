// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

// Intentionally retained: Agent Builder components are dormant pending Phase 12 Skill Builder rollout.
import React, { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from '../../i18n';
import type { ModelRecord } from '../../types/models';
import { filterSelectableModels } from '../../lib/modelUtils';
import './SkillCompiler.css';

interface SkillCompilationStatus {
  id: string;
  status: string;
  samples_generated: number;
  samples_kept: number;
  eval_score: number | null;
}

export const SkillCompiler: React.FC = () => {
  const { t } = useTranslation();
  const [skillName, setSkillName] = useState('');
  const [taskDesc, setTaskDesc] = useState('');
  const [capability, setCapability] = useState('general_chat');
  const [baseModel, setBaseModel] = useState('llama-3.1-8b');
  const [samplesTarget, setSamplesTarget] = useState(100);
  const [availableTeachers, setAvailableTeachers] = useState<Array<{ id: string; label: string }>>([]);
  const [teacherModelId, setTeacherModelId] = useState<string>('');

  const [compilationId, setCompilationId] = useState<string | null>(null);
  const [status, setStatus] = useState<SkillCompilationStatus | null>(null);

  useEffect(() => {
    invoke<ModelRecord[]>('list_models')
      .then(all => {
        // Dormant Agent Builder teacher choices still represent real paid/local
        // execution once enabled, so use the shared chat selector and then keep
        // the teacher lane to online/API-capable rows only.
        const cloud = filterSelectableModels(all, { purpose: 'chat' })
          .filter(m => m.source_class === 'online_api');
        const options = cloud.map(m => ({ id: m.id, label: m.display_name }));
        setAvailableTeachers(options);
        if (options.length > 0) setTeacherModelId(options[0].id);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    let interval: ReturnType<typeof setInterval>;
    if (compilationId && status?.status !== 'ready' && status?.status !== 'failed') {
      interval = setInterval(async () => {
        try {
          const res: SkillCompilationStatus = await invoke('get_skill_compilation_status', { compilationId });
          setStatus(res);
          if (res.status === 'ready' || res.status === 'failed') {
            clearInterval(interval);
          }
        } catch (err) {
          console.error("Failed to poll status", err);
        }
      }, 2000);
    }
    return () => clearInterval(interval);
  }, [compilationId, status?.status]);

  const handleEstimate = () => {
    // ~$0.01 per sample average for pro models
    const cost = samplesTarget * 0.01;
    alert(`Estimated data generation cost: $${cost.toFixed(2)}\nVRAM required: 14 GB\nEstimated time: ${Math.round(samplesTarget / 100)} hours`);
  };

  const handleCompile = async () => {
    try {
      const id: string = await invoke('start_skill_compilation', {
        skillName,
        taskDescription: taskDesc,
        capability,
        baseModel,
        teacherModels: teacherModelId ? [teacherModelId] : [],
        samplesTarget
      });
      setCompilationId(id);
      setStatus({
        id,
        status: 'pending',
        samples_generated: 0,
        samples_kept: 0,
        eval_score: null
      });
    } catch (err) {
      alert("Failed to start compilation: " + err);
    }
  };

  const handleCancel = async () => {
    if (!compilationId) return;
    try {
      await invoke('cancel_skill_compilation', { compilationId });
      setStatus(prev => prev ? { ...prev, status: 'failed' } : null);
    } catch (err) {
      console.error(err);
    }
  };

  const handleFinalize = async () => {
    if (!compilationId) return;
    try {
      await invoke('finalize_skill_compilation', { compilationId });
      alert("Skill successfully registered in Model Registry.");
    } catch (err) {
      alert("Failed to finalize: " + err);
    }
  };

  return (
    <div className="skill-compiler">
      <div className="sc-panel">
        <div className="sc-header">{t('agent_builder.compile_skill') || 'Compile New Skill'}</div>
        
        <div className="sc-form-group">
          <label className="sc-label" htmlFor="sc-skill-name">{t('agent_builder.skill_name') || 'Skill Name'}</label>
          <input
            id="sc-skill-name"
            name="sc-skill-name"
            className="sc-input"
            value={skillName}
            onChange={e => setSkillName(e.target.value)}
            placeholder="e.g. Python Bug Finder"
          />
        </div>

        <div className="sc-form-group">
          <label className="sc-label">{t('agent_builder.task_desc') || 'Task Description'}</label>
          <textarea 
            className="sc-textarea"
            value={taskDesc}
            onChange={e => setTaskDesc(e.target.value)}
            placeholder="What should this skill do? Be specific."
          />
        </div>

        <div className="sc-row">
          <div className="sc-form-group">
            <label className="sc-label">{t('agent_builder.capability') || 'Capability Category'}</label>
            <select className="sc-select" value={capability} onChange={e => setCapability(e.target.value)}>
              <option value="code_generation">Code Generation</option>
              <option value="code_explanation">Code Explanation</option>
              <option value="debug">Debug</option>
              <option value="refactor">Refactor</option>
              <option value="general_chat">General Chat</option>
              <option value="summarization">Summarization</option>
              <option value="extraction">Extraction</option>
              <option value="creative_writing">Creative Writing</option>
              <option value="translation">Translation</option>
              <option value="math_reasoning">Math Reasoning</option>
              <option value="planning">Planning</option>
            </select>
          </div>
          <div className="sc-form-group">
            <label className="sc-label">{t('agent_builder.base_model') || 'Base Model (Local)'}</label>
            <select className="sc-select" value={baseModel} onChange={e => setBaseModel(e.target.value)}>
              <option value="llama-3.1-8b">Llama 3.1 8B</option>
              <option value="qwen-2.5-7b">Qwen 2.5 7B</option>
            </select>
          </div>
        </div>

        <div className="sc-form-group">
          <label className="sc-label" htmlFor="sc-samples-target">{t('agent_builder.samples_target') || 'Training Samples Target'}</label>
          <div className="sc-range-container">
            <input
              id="sc-samples-target"
              name="sc-samples-target"
              type="range"
              className="sc-range"
              min="100" max="10000" step="100"
              value={samplesTarget}
              onChange={e => setSamplesTarget(parseInt(e.target.value))}
            />
            <span className="sc-range-val">{samplesTarget}</span>
          </div>
        </div>

        <div className="sc-form-group">
          <label className="sc-label">{t('agent_builder.teacher_model') || 'Teacher Model (Cloud)'}</label>
          {availableTeachers.length === 0 ? (
            <p className="sc-hint">No cloud models configured. Add a provider in Settings → Models.</p>
          ) : (
            <select className="sc-select" value={teacherModelId} onChange={e => setTeacherModelId(e.target.value)}>
              {availableTeachers.map(m => (
                <option key={m.id} value={m.id}>{m.label}</option>
              ))}
            </select>
          )}
        </div>

        <div className="sc-actions">
          <button className="sc-btn sc-btn-secondary" onClick={handleEstimate}>
            {t('agent_builder.estimate_cost') || 'Estimate Cost & Time'}
          </button>
          <button 
            className="sc-btn sc-btn-primary" 
            onClick={handleCompile}
            disabled={!skillName || !taskDesc || !teacherModelId || (status !== null && status.status !== 'failed' && status.status !== 'ready')}
          >
            {t('agent_builder.start_compile') || 'Start Compilation Pipeline'}
          </button>
        </div>
      </div>

      {status && (
        <div className="sc-progress-panel">
          <div className="sc-progress-header">
            <div className="sc-progress-title">Compilation Progress</div>
            <div className="sc-progress-status">{status.status.replace('_', ' ')}</div>
          </div>
          
          <div className="sc-progress-bar-container">
            <div 
              className="sc-progress-fill" 
              style={{ width: `${Math.min(100, (status.samples_generated / samplesTarget) * 100)}%` }} 
            />
          </div>

          <div className="sc-progress-details">
            <div>
              Generated Samples:
              <strong>{status.samples_generated} / {samplesTarget}</strong>
            </div>
            <div>
              Kept Samples (Filtered):
              <strong>{status.samples_kept}</strong>
            </div>
            <div>
              Eval Score:
              <strong>{status.eval_score !== null ? status.eval_score.toFixed(2) : '--'}</strong>
            </div>
          </div>

          <div className="sc-actions" style={{ marginTop: '1.5rem' }}>
            {status.status !== 'ready' && status.status !== 'failed' && (
              <button className="sc-btn sc-btn-danger" onClick={handleCancel}>
                Cancel Pipeline
              </button>
            )}
            {status.status === 'ready' && (
              <button className="sc-btn sc-btn-primary" onClick={handleFinalize}>
                Register Skill
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
