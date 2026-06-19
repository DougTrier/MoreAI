// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * SkillBuilderWorkspace.tsx — Phase 12E: AI Skill Builder UI
 * ===========================================================
 * Three-tab workspace for creating, validating, compiling, and managing
 * reusable AI Skill programs.
 *
 *   [Design]    — NL describe → generate JSON → validate → compile → register
 *   [Library]   — browse registered skills, run, view history, uninstall
 *   [Templates] — pre-built plans to load as starting points (Phase 12G)
 */

import React, { useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { type ModelRecord } from '../types/models';
import { filterSelectableModels } from '../lib/modelUtils';
import ModelSelect from './ModelSelect';
import './SkillBuilderWorkspace.css';
import { useTranslation } from '../i18n';

// ─────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────

interface CheckResult {
  check_id: string;
  passed: boolean;
  message: string;
}

interface ValidationReport {
  passed: boolean;
  checks: CheckResult[];
  error_count: number;
}

interface CompiledSkill {
  compilation_hash: string;
  compiler_version: string;
  compiled_at: string;
  name: string;
  version: string;
  description?: string;
  execution_order: string[];
  steps: CompiledStep[];
  sandbox: SandboxRules;
  inputs?: SkillInput[];
}

interface SkillInput {
  name: string;
  type: string;
  required?: boolean;
}

interface CompiledStep {
  step_id: string;
  action: string;
  worker: { worker_id: string; worker_name: string; required_vram_gb: number; timeout_seconds: number };
}

interface SandboxRules {
  network_allowed: boolean;
  filesystem_allowed: boolean;
  vram_budget_gb: number;
}

interface SkillEntry {
  skill_id: string;
  name: string;
  description?: string;
  version: string;
  status: string;
  compilation_hash: string;
  created_at: string;
  deprecated_at?: string;
  compiled_skill_json?: string;
}

interface SkillRun {
  run_id: string;
  skill_id: string;
  status: string;
  inputs_hash: string;
  model_used?: string;
  error_message?: string;
  started_at: string;
  completed_at?: string;
}


// ─────────────────────────────────────────────
// Built-in skill templates (Phase 12G)
// ─────────────────────────────────────────────

interface Template {
  name: string;
  description: string;
  category: string;
  plan: object;
}

const TEMPLATES: Template[] = [
  {
    name: 'Blog Post Generator',
    description: 'Search the web for information on a topic and write a polished blog post.',
    category: 'Content',
    plan: {
      skill: {
        name: 'Blog Post Generator',
        version: '1.0.0',
        description: 'Search the web and generate a blog post on any topic',
        inputs: [
          { name: 'topic', type: 'string', required: true },
          { name: 'tone', type: 'string', required: false }
        ],
        steps: [
          { id: 'search',   action: 'web_search',        query: '{{topic}}' },
          { id: 'sanitize', action: 'sanitize_content',  depends_on: ['search'] },
          { id: 'write',    action: 'generate_blog_post', depends_on: ['sanitize'], tone: '{{tone}}' }
        ],
        outputs:     [{ name: 'blog_post', from: 'write' }],
        permissions: { network: true, filesystem: false }
      }
    }
  },
  {
    name: 'Document Summarizer',
    description: 'Read a text file and produce a concise summary.',
    category: 'Productivity',
    plan: {
      skill: {
        name: 'Document Summarizer',
        version: '1.0.0',
        description: 'Read a local file and summarize its contents',
        inputs: [
          { name: 'file_path', type: 'string', required: true },
          { name: 'max_words', type: 'number', required: false }
        ],
        steps: [
          { id: 'read',      action: 'read_file',      path: '{{file_path}}' },
          { id: 'summarize', action: 'summarize_text', depends_on: ['read'], max_words: '{{max_words}}' }
        ],
        outputs:     [{ name: 'summary', from: 'summarize' }],
        permissions: { network: false, filesystem: true, allowed_paths: ['{{file_path}}'] }
      }
    }
  },
  {
    name: 'Research Report',
    description: 'Search the web and produce a structured research report with sources.',
    category: 'Research',
    plan: {
      skill: {
        name: 'Research Report',
        version: '1.0.0',
        description: 'Search the web and write a structured research report',
        inputs: [
          { name: 'query', type: 'string', required: true },
          { name: 'depth', type: 'string', required: false }
        ],
        steps: [
          { id: 'search',   action: 'web_search',       query: '{{query}}' },
          { id: 'sanitize', action: 'sanitize_content', depends_on: ['search'] },
          {
            id: 'report', action: 'generate_text', depends_on: ['sanitize'],
            instruction: 'Write a structured research report. Depth: {{depth}}'
          }
        ],
        outputs:     [{ name: 'report', from: 'report' }],
        permissions: { network: true, filesystem: false }
      }
    }
  },
  {
    name: 'Voice Narration',
    description: 'Generate text and convert it to spoken audio.',
    category: 'Media',
    plan: {
      skill: {
        name: 'Voice Narration',
        version: '1.0.0',
        description: 'Generate text content and narrate it with voice synthesis',
        inputs: [
          { name: 'topic', type: 'string', required: true },
          { name: 'voice_style', type: 'string', required: false }
        ],
        steps: [
          { id: 'write',   action: 'generate_text',  instruction: 'Write a short engaging narration about: {{topic}}' },
          { id: 'narrate', action: 'generate_voice',  depends_on: ['write'], style: '{{voice_style}}' }
        ],
        outputs:     [{ name: 'audio', from: 'narrate' }],
        permissions: { network: false, filesystem: false }
      }
    }
  },
  {
    name: 'Meeting Audio → Action Items',
    description: 'Transcribe a meeting recording and extract structured action items.',
    category: 'Productivity',
    plan: {
      skill: {
        name: 'Meeting Audio to Action Items',
        version: '1.0.0',
        description: 'Transcribe audio and extract action items',
        inputs: [
          { name: 'audio_path', type: 'string', required: true }
        ],
        steps: [
          { id: 'transcribe', action: 'transcribe_audio', path: '{{audio_path}}' },
          { id: 'summarize',  action: 'summarize_text',   depends_on: ['transcribe'] },
          { id: 'actions',    action: 'generate_text',    depends_on: ['summarize'],
            instruction: 'Extract a bulleted list of action items with owners and deadlines.' }
        ],
        outputs:     [{ name: 'action_items', from: 'actions' }],
        permissions: { network: false, filesystem: true }
      }
    }
  },
  {
    name: 'Competitor Monitor Brief',
    description: 'Search for competitor activity and generate a strategic brief.',
    category: 'Research',
    plan: {
      skill: {
        name: 'Competitor Monitor Brief',
        version: '1.0.0',
        description: 'Search web for competitor news and produce a strategic brief',
        inputs: [
          { name: 'competitor', type: 'string', required: true },
          { name: 'focus_area', type: 'string', required: false }
        ],
        steps: [
          { id: 'search',   action: 'web_search',       query: '{{competitor}} {{focus_area}} news announcements' },
          { id: 'sanitize', action: 'sanitize_content', depends_on: ['search'] },
          { id: 'brief',    action: 'generate_text',    depends_on: ['sanitize'],
            instruction: 'Write a concise strategic brief covering: key announcements, product changes, and strategic implications.' }
        ],
        outputs:     [{ name: 'brief', from: 'brief' }],
        permissions: { network: true, filesystem: false }
      }
    }
  },
  {
    name: 'Code File → Documentation',
    description: 'Read a source file and generate API docs and a README.',
    category: 'Developer',
    plan: {
      skill: {
        name: 'Code to Documentation',
        version: '1.0.0',
        description: 'Read source code and generate API documentation',
        inputs: [
          { name: 'file_path', type: 'string', required: true },
          { name: 'language', type: 'string', required: false }
        ],
        steps: [
          { id: 'read',   action: 'read_file',      path: '{{file_path}}' },
          { id: 'docs',   action: 'generate_text',  depends_on: ['read'],
            instruction: 'Write detailed API documentation for this {{language}} code.' },
          { id: 'readme', action: 'generate_text',  depends_on: ['read'],
            instruction: 'Write a concise README explaining usage and examples.' },
          { id: 'save',   action: 'write_file',     depends_on: ['docs', 'readme'],
            path: '{{file_path}}.docs.md' }
        ],
        outputs:     [{ name: 'documentation', from: 'docs' }, { name: 'readme', from: 'readme' }],
        permissions: { network: false, filesystem: true }
      }
    }
  },
  {
    name: 'SEO Content Pipeline',
    description: 'Research keywords, write an SEO article, and generate a thumbnail.',
    category: 'Marketing',
    plan: {
      skill: {
        name: 'SEO Content Pipeline',
        version: '1.0.0',
        description: 'Research + write SEO article + generate thumbnail',
        inputs: [
          { name: 'keyword', type: 'string', required: true },
          { name: 'target_audience', type: 'string', required: false }
        ],
        steps: [
          { id: 'research',  action: 'web_search',        query: '{{keyword}} best practices guide 2025' },
          { id: 'sanitize',  action: 'sanitize_content',  depends_on: ['research'] },
          { id: 'article',   action: 'generate_blog_post', depends_on: ['sanitize'],
            instruction: 'Write an SEO-optimized article for keyword: {{keyword}}. Target: {{target_audience}}' },
          { id: 'thumbnail', action: 'generate_image',    depends_on: ['article'],
            instruction: 'Professional thumbnail for: {{keyword}}' }
        ],
        outputs: [
          { name: 'article', from: 'article' },
          { name: 'thumbnail', from: 'thumbnail' }
        ],
        permissions: { network: true, filesystem: false }
      }
    }
  },
];

// ─────────────────────────────────────────────
// Main component
// ─────────────────────────────────────────────

type WorkspaceTab = 'design' | 'library' | 'templates';

const SkillBuilderWorkspace: React.FC = () => {
  const { t } = useTranslation();
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('design');

  // ── Design tab state ──
  const [planJson, setPlanJson]       = useState('');
  const [validating, setValidating]   = useState(false);
  const [compiling, setCompiling]     = useState(false);
  const [registering, setRegistering] = useState(false);
  const [validationReport, setValidationReport] = useState<ValidationReport | null>(null);
  const [compiled, setCompiled]       = useState<CompiledSkill | null>(null);
  const [compiledRaw, setCompiledRaw] = useState('');
  const [registerSuccess, setRegisterSuccess] = useState<string | null>(null);
  const [designError, setDesignError] = useState<string | null>(null);

  // ── NL generator state ──
  const [description, setDescription]     = useState('');
  const [genModelId, setGenModelId]       = useState('');
  const [generating, setGenerating]       = useState(false);
  const [models, setModels]               = useState<ModelRecord[]>([]);

  // ── Library tab state ──
  const [skills, setSkills]       = useState<SkillEntry[]>([]);
  const [loadingSkills, setLoadingSkills] = useState(false);
  const [runningSkill, setRunningSkill]   = useState<SkillEntry | null>(null);
  const [runInputs, setRunInputs]         = useState<Record<string, string>>({});
  const [runResult, setRunResult]         = useState<object | null>(null);
  const [runError, setRunError]           = useState<string | null>(null);
  const [running, setRunning]             = useState(false);
  const [historySkill, setHistorySkill]   = useState<SkillEntry | null>(null);
  const [skillHistory, setSkillHistory]   = useState<SkillRun[]>([]);

  // Load models for the generator dropdown
  useEffect(() => {
    invoke<ModelRecord[]>('list_models')
      .then(ms => {
        // Skill design prompts are text-generation jobs. Use the same runnable
        // selector as Chat instead of a hand-rolled "not image/audio" filter.
        const textModels = filterSelectableModels(ms, { purpose: 'chat' });
        setModels(textModels);
        if (textModels.length > 0 && !genModelId) setGenModelId(textModels[0].id);
      })
      .catch(() => {});
  }, []);

  const loadSkills = useCallback(async () => {
    setLoadingSkills(true);
    try {
      const list = await invoke<SkillEntry[]>('list_skills', { includeDeprecated: false });
      setSkills(list);
    } catch (e) {
      console.error('list_skills failed:', e);
    } finally {
      setLoadingSkills(false);
    }
  }, []);

  useEffect(() => {
    if (activeTab === 'library') loadSkills();
  }, [activeTab, loadSkills]);

  // ── NL → Skill JSON ──
  const handleGenerate = async () => {
    if (!description.trim()) { setDesignError(t('skillbuild.describeFirst', 'Describe what your skill should do first.')); return; }
    if (!genModelId)         { setDesignError(t('skillbuild.selectModelFirst', 'Select a model to generate the plan.')); return; }
    setGenerating(true);
    setDesignError(null);
    setValidationReport(null);
    setCompiled(null);
    setRegisterSuccess(null);
    try {
      const json = await invoke<string>('generate_skill_plan', {
        description: description.trim(),
        modelId: genModelId,
      });
      setPlanJson(json);
    } catch (e) {
      setDesignError(String(e));
    } finally {
      setGenerating(false);
    }
  };

  // ── Design: validate ──
  const handleValidate = async () => {
    if (!planJson.trim()) { setDesignError(t('skillbuild.pasteOrGenerateFirst', 'Paste or generate a skill plan JSON first.')); return; }
    setValidating(true);
    setDesignError(null);
    setValidationReport(null);
    setCompiled(null);
    setRegisterSuccess(null);
    try {
      const report = await invoke<ValidationReport>('validate_skill_plan', { skillJson: planJson });
      setValidationReport(report);
    } catch (e) {
      setDesignError(String(e));
    } finally {
      setValidating(false);
    }
  };

  // ── Design: compile ──
  const handleCompile = async () => {
    if (!planJson.trim()) { setDesignError(t('skillbuild.pasteOrGenerateFirst', 'Paste or generate a skill plan JSON first.')); return; }
    setCompiling(true);
    setDesignError(null);
    setCompiled(null);
    setRegisterSuccess(null);
    try {
      const raw = await invoke<string>('compile_skill_plan', { skillJson: planJson });
      const cs: CompiledSkill = JSON.parse(raw);
      setCompiled(cs);
      setCompiledRaw(raw);
    } catch (e) {
      setDesignError(String(e));
    } finally {
      setCompiling(false);
    }
  };

  // ── Design: register ──
  const handleRegister = async () => {
    if (!compiled || !compiledRaw) return;
    setRegistering(true);
    setDesignError(null);
    setRegisterSuccess(null);
    try {
      const skillId = await invoke<string>('register_skill', {
        input: {
          name:                    compiled.name,
          description:             compiled.description ?? null,
          version:                 compiled.version ?? '1.0.0',
          compiled_skill_json:     compiledRaw,
          policy_snapshot_id:      'dev',
          worker_registry_version: '1.0.0',
        }
      });
      setRegisterSuccess(skillId);
    } catch (e) {
      setDesignError(String(e));
    } finally {
      setRegistering(false);
    }
  };

  // ── Library: run skill ──
  const handleRunSkill = async () => {
    if (!runningSkill) return;
    setRunning(true);
    setRunResult(null);
    setRunError(null);
    try {
      const inputs: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(runInputs)) {
        const n = Number(v);
        inputs[k] = isNaN(n) || v === '' ? v : n;
      }
      const result = await invoke<object>('run_skill', {
        skillId: runningSkill.skill_id,
        inputs,
        modelId: null,
      });
      setRunResult(result);
    } catch (e) {
      setRunError(String(e));
    } finally {
      setRunning(false);
    }
  };

  // ── Library: load history ──
  const handleViewHistory = async (skill: SkillEntry) => {
    setHistorySkill(skill);
    try {
      const runs = await invoke<SkillRun[]>('list_skill_runs', { skillId: skill.skill_id });
      setSkillHistory(runs);
    } catch {
      setSkillHistory([]);
    }
  };

  // ── Library: uninstall ──
  const handleUninstall = async (skillId: string) => {
    try {
      await invoke('uninstall_skill', { skillId });
      loadSkills();
    } catch (e) {
      alert(String(e));
    }
  };

  // ── Templates: load ──
  const loadTemplate = (t: Template) => {
    setPlanJson(JSON.stringify(t.plan, null, 2));
    setValidationReport(null);
    setCompiled(null);
    setRegisterSuccess(null);
    setDesignError(null);
    setActiveTab('design');
  };

  // ── Parse declared inputs from a skill's compiled JSON ──
  const getDeclaredInputs = (skill: SkillEntry): SkillInput[] => {
    try {
      if (skill.compiled_skill_json) {
        const cs: CompiledSkill = JSON.parse(skill.compiled_skill_json);
        if (cs.inputs && cs.inputs.length > 0) return cs.inputs;
      }
    } catch {}
    return [{ name: 'input', type: 'string', required: false }];
  };

  // ── Render ──
  return (
    <div className="skb-workspace">

      {/* Header */}
      <div className="skb-header">
        <div className="skb-header__text">
          <h2>{t('skillbuild.title', 'AI Skill Builder')}</h2>
          <p>{t('skillbuild.subtitle', 'Design reusable AI micro-programs that chain actions, enforce permissions, and run as sealed artifacts.')}</p>
        </div>
        <nav className="skb-tabs">
          {(['design', 'library', 'templates'] as WorkspaceTab[]).map(tab => (
            <button
              key={tab}
              className={`skb-tab${activeTab === tab ? ' skb-tab--active' : ''}`}
              onClick={() => setActiveTab(tab)}
            >
              {tab === 'design' ? `✏ ${t('skillbuild.tabDesign', 'Design')}` : tab === 'library' ? `📦 ${t('skillbuild.tabLibrary', 'Library')}` : `⚡ ${t('skillbuild.tabTemplates', 'Templates')}`}
            </button>
          ))}
        </nav>
      </div>

      {/* ── DESIGN TAB ── */}
      {activeTab === 'design' && (
        <div className="skb-design">
          <div className="skb-design__left">

            {/* NL Generator */}
            <div className="skb-generate-box">
              <div className="skb-generate-box__label">{t('skillbuild.describeLabel', 'Describe your skill in plain English')}</div>
              <textarea
                className="skb-describe-input"
                value={description}
                onChange={e => setDescription(e.target.value)}
                placeholder={t('skillbuild.describePlaceholder', 'e.g. Search the web for news about a company and write a 500-word brief with key takeaways')}
                rows={3}
              />
              <div className="skb-generate-row">
                <ModelSelect
                  className="skb-model-select"
                  models={models}
                  value={genModelId}
                  onChange={setGenModelId}
                  disabled={generating || models.length === 0}
                  placeholder={models.length === 0 ? t('skillbuild.noModelsAvailable', 'No models available') : t('skillbuild.selectModel', '— select model —')}
                  filterKinds={['chat', 'reasoning']}
                />
                <button
                  className="skb-btn skb-btn--generate"
                  onClick={handleGenerate}
                  disabled={generating || !description.trim() || !genModelId}
                >
                  {generating ? t('skillbuild.generating', 'Generating…') : `✦ ${t('skillbuild.generatePlan', 'Generate Plan')}`}
                </button>
              </div>
            </div>

            <div className="skb-divider"><span>{t('skillbuild.orEditJson', 'or edit JSON directly')}</span></div>

            <div className="skb-editor-header">
              <span>{t('skillbuild.skillPlanJson', 'Skill Plan JSON')}</span>
              <button className="skb-btn skb-btn--ghost" onClick={() => { setPlanJson(''); setValidationReport(null); setCompiled(null); }}>{t('skillbuild.clear', 'Clear')}</button>
            </div>
            <textarea
              className="skb-editor"
              value={planJson}
              onChange={e => setPlanJson(e.target.value)}
              placeholder={PLAN_PLACEHOLDER}
              spellCheck={false}
            />
            <div className="skb-design__actions">
              <button className="skb-btn skb-btn--validate" onClick={handleValidate} disabled={validating}>
                {validating ? t('skillbuild.validating', 'Validating…') : `✓ ${t('skillbuild.validate', 'Validate')}`}
              </button>
              <button
                className="skb-btn skb-btn--compile"
                onClick={handleCompile}
                disabled={compiling || !(validationReport?.passed)}
                title={!validationReport?.passed ? t('skillbuild.runValidationFirst', 'Run validation first') : undefined}
              >
                {compiling ? t('skillbuild.compiling', 'Compiling…') : `⚙ ${t('skillbuild.compile', 'Compile')}`}
              </button>
              <button
                className="skb-btn skb-btn--register"
                onClick={handleRegister}
                disabled={registering || !compiled}
                title={!compiled ? t('skillbuild.compileFirst', 'Compile first') : undefined}
              >
                {registering ? t('skillbuild.registering', 'Registering…') : `📥 ${t('skillbuild.register', 'Register')}`}
              </button>
            </div>

            {designError && (
              <div className="skb-error">
                <strong>{t('skillbuild.error', 'Error')}</strong>
                <pre>{designError}</pre>
              </div>
            )}

            {registerSuccess && (
              <div className="skb-success">
                {t('skillbuild.skillRegisteredPrefix', 'Skill registered! ID:')} <code>{registerSuccess}</code>
                <button className="skb-btn skb-btn--ghost" style={{ marginLeft: '0.5rem' }} onClick={() => setActiveTab('library')}>
                  {t('skillbuild.viewInLibrary', 'View in Library →')}
                </button>
              </div>
            )}
          </div>

          <div className="skb-design__right">
            {/* Validation results */}
            {validationReport && (
              <div className="skb-panel">
                <div className="skb-panel__header">
                  <span>{t('skillbuild.validation', 'Validation')} — {validationReport.passed ? `✅ ${t('skillbuild.allChecksPassed', 'All checks passed')}` : `❌ ${validationReport.error_count} ${t('skillbuild.checksFailed', 'check(s) failed')}`}</span>
                </div>
                <div className="skb-checks">
                  {validationReport.checks.map(c => (
                    <div key={c.check_id} className={`skb-check${c.passed ? ' skb-check--pass' : ' skb-check--fail'}`}>
                      <span className="skb-check__id">{c.check_id}</span>
                      <span className="skb-check__icon">{c.passed ? '✓' : '✗'}</span>
                      <span className="skb-check__msg">{c.message}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Compilation results */}
            {compiled && (
              <div className="skb-panel">
                <div className="skb-panel__header">
                  <span>{t('skillbuild.compiledPrefix', 'Compiled')} — <code className="skb-hash">{compiled.compilation_hash.slice(0, 12)}…</code></span>
                </div>
                <div className="skb-compiled-info">
                  <div className="skb-info-row"><span>{t('skillbuild.name', 'Name')}</span><strong>{compiled.name}</strong></div>
                  <div className="skb-info-row"><span>{t('skillbuild.version', 'Version')}</span><strong>{compiled.version}</strong></div>
                  <div className="skb-info-row"><span>{t('skillbuild.steps', 'Steps')}</span><strong>{compiled.steps.length} ({compiled.execution_order.join(' → ')})</strong></div>
                  <div className="skb-info-row">
                    <span>{t('skillbuild.sandbox', 'Sandbox')}</span>
                    <strong>
                      net:{compiled.sandbox.network_allowed ? 'on' : 'off'} &nbsp;
                      fs:{compiled.sandbox.filesystem_allowed ? 'on' : 'off'} &nbsp;
                      vram:{compiled.sandbox.vram_budget_gb}GB
                    </strong>
                  </div>
                  <div className="skb-info-row"><span>{t('skillbuild.hash', 'Hash')}</span><code className="skb-hash-full">{compiled.compilation_hash}</code></div>
                </div>
                <div className="skb-workers">
                  {compiled.steps.map(s => (
                    <div key={s.step_id} className="skb-worker-row">
                      <code>{s.step_id}</code>
                      <span className="skb-worker-action">{s.action}</span>
                      <span className="skb-worker-id">{s.worker.worker_name}</span>
                      {s.worker.required_vram_gb > 0 && (
                        <span className="skb-worker-vram">{s.worker.required_vram_gb}GB</span>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {!validationReport && !compiled && (
              <div className="skb-panel skb-panel--empty">
                <p>{t('skillbuild.emptyHint1', 'Describe your skill above and click')} <strong>{t('skillbuild.generatePlan', 'Generate Plan')}</strong>{t('skillbuild.emptyHint1b', ', or paste a Skill JSON and click')} <strong>{t('skillbuild.validate', 'Validate')}</strong>.</p>
                <p>{t('skillbuild.emptyHint2', 'Need a starting point? Load a template from the')} <strong>{t('skillbuild.tabTemplates', 'Templates')}</strong> {t('skillbuild.emptyHint2b', 'tab.')}</p>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── LIBRARY TAB ── */}
      {activeTab === 'library' && (
        <div className="skb-library">
          <div className="skb-library__toolbar">
            <button className="skb-btn skb-btn--ghost" onClick={loadSkills} disabled={loadingSkills}>
              {loadingSkills ? t('skillbuild.refreshing', 'Refreshing…') : `↺ ${t('skillbuild.refresh', 'Refresh')}`}
            </button>
            <button className="skb-btn skb-btn--primary" onClick={() => setActiveTab('design')}>
              {t('skillbuild.newSkill', '+ New Skill')}
            </button>
          </div>

          {skills.length === 0 && !loadingSkills ? (
            <div className="skb-library__empty">
              <p>{t('skillbuild.noSkillsYet', 'No skills registered yet.')}</p>
              <p>{t('skillbuild.noSkillsHint', 'Design a skill in the Design tab or load a template to get started.')}</p>
            </div>
          ) : (
            <div className="skb-skill-grid">
              {skills.map(skill => (
                <div key={skill.skill_id} className="skb-skill-card">
                  <div className="skb-skill-card__header">
                    <div className="skb-skill-card__name">{skill.name}</div>
                    <span className={`skb-status skb-status--${skill.status}`}>{skill.status}</span>
                  </div>
                  {skill.description && (
                    <div className="skb-skill-card__desc">{skill.description}</div>
                  )}
                  <div className="skb-skill-card__meta">
                    <span>v{skill.version}</span>
                    <span className="skb-hash">{skill.compilation_hash.slice(0, 8)}</span>
                    <span>{new Date(skill.created_at).toLocaleDateString()}</span>
                  </div>
                  <div className="skb-skill-card__actions">
                    <button className="skb-btn skb-btn--run" onClick={() => { // run skill
                      setRunningSkill(skill);
                      // Pre-populate inputs from declared schema
                      const inputs: Record<string, string> = {};
                      getDeclaredInputs(skill).forEach(i => { inputs[i.name] = ''; });
                      setRunInputs(inputs);
                      setRunResult(null);
                      setRunError(null);
                    }}>
                      ▶ {t('skillbuild.run', 'Run')}
                    </button>
                    <button className="skb-btn skb-btn--ghost" onClick={() => handleViewHistory(skill)}>
                      {t('skillbuild.history', 'History')}
                    </button>
                    <button className="skb-btn skb-btn--danger" onClick={() => {
                      if (confirm(`${t('skillbuild.uninstall', 'Uninstall')} "${skill.name}"? ${t('skillbuild.uninstallCannotBeUndone', 'This cannot be undone.')}`)) handleUninstall(skill.skill_id);
                    }}>
                      {t('skillbuild.uninstall', 'Uninstall')}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Run Modal */}
          {runningSkill && (
            <div className="skb-modal-overlay" onClick={e => { if (e.target === e.currentTarget) setRunningSkill(null); }}>
              <div className="skb-modal">
                <div className="skb-modal__header">
                  <h3>{t('skillbuild.runPrefix', 'Run:')} {runningSkill.name}</h3>
                  <button className="skb-modal__close" onClick={() => setRunningSkill(null)}>✕</button>
                </div>
                <div className="skb-modal__body">
                  <p className="skb-modal__hint">{t('skillbuild.runModalHint', 'Provide input values for each declared input.')}</p>
                  <div className="skb-run-inputs">
                    {getDeclaredInputs(runningSkill).map(input => (
                      <label key={input.name} className="skb-run-input">
                        <span>
                          {input.name}
                          <span className="skb-input-type"> ({input.type})</span>
                          {input.required && <span className="skb-input-required"> *</span>}
                        </span>
                        <input
                          type="text"
                          value={runInputs[input.name] ?? ''}
                          placeholder={input.required ? t('skillbuild.required', 'required') : t('skillbuild.optional', 'optional')}
                          onChange={e => setRunInputs(prev => ({ ...prev, [input.name]: e.target.value }))}
                        />
                      </label>
                    ))}
                  </div>
                  {runError && <div className="skb-error"><pre>{runError}</pre></div>}
                  {runResult && (
                    <div className="skb-run-result">
                      <strong>{t('skillbuild.result', 'Result')}</strong>
                      <pre>{JSON.stringify(runResult, null, 2)}</pre>
                    </div>
                  )}
                </div>
                <div className="skb-modal__footer">
                  <button className="skb-btn skb-btn--ghost" onClick={() => setRunningSkill(null)}>{t('skillbuild.cancel', 'Cancel')}</button>
                  <button className="skb-btn skb-btn--run" onClick={handleRunSkill} disabled={running}>
                    {running ? t('skillbuild.running', 'Running…') : `▶ ${t('skillbuild.runSkill', 'Run Skill')}`}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* History Modal */}
          {historySkill && (
            <div className="skb-modal-overlay" onClick={e => { if (e.target === e.currentTarget) setHistorySkill(null); }}>
              <div className="skb-modal skb-modal--wide">
                <div className="skb-modal__header">
                  <h3>{t('skillbuild.historyPrefix', 'Run History:')} {historySkill.name}</h3>
                  <button className="skb-modal__close" onClick={() => setHistorySkill(null)}>✕</button>
                </div>
                <div className="skb-modal__body">
                  {skillHistory.length === 0 ? (
                    <p style={{ color: 'var(--color-text-dim)' }}>{t('skillbuild.noRunsYet', 'No runs recorded yet.')}</p>
                  ) : (
                    <table className="skb-history-table">
                      <thead>
                        <tr><th>{t('skillbuild.runId', 'Run ID')}</th><th>{t('skillbuild.status', 'Status')}</th><th>{t('skillbuild.started', 'Started')}</th><th>{t('skillbuild.duration', 'Duration')}</th><th>{t('skillbuild.error', 'Error')}</th></tr>
                      </thead>
                      <tbody>
                        {skillHistory.map(r => {
                          const dur = r.completed_at
                            ? Math.round((new Date(r.completed_at).getTime() - new Date(r.started_at).getTime()) / 1000)
                            : null;
                          return (
                            <tr key={r.run_id}>
                              <td><code>{r.run_id.slice(0, 8)}</code></td>
                              <td><span className={`skb-status skb-status--${r.status}`}>{r.status}</span></td>
                              <td>{new Date(r.started_at).toLocaleTimeString()}</td>
                              <td>{dur != null ? `${dur}s` : '—'}</td>
                              <td className="skb-history-error">{r.error_message ?? '—'}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ── TEMPLATES TAB ── */}
      {activeTab === 'templates' && (
        <div className="skb-templates">
          <div className="skb-templates__intro">
            <p>{t('skillbuild.templatesIntro', 'Pre-built skill plans ready to load, customize, and register. Click any template to open it in the Design editor.')}</p>
          </div>
          <div className="skb-template-grid">
            {TEMPLATES.map(tmpl => (
              <div key={tmpl.name} className="skb-template-card" onClick={() => loadTemplate(tmpl)}>
                <div className="skb-template-card__category">{tmpl.category}</div>
                <div className="skb-template-card__name">{tmpl.name}</div>
                <div className="skb-template-card__desc">{tmpl.description}</div>
                <div className="skb-template-card__cta">{t('skillbuild.loadTemplate', 'Load Template →')}</div>
              </div>
            ))}
          </div>
        </div>
      )}

    </div>
  );
};

const PLAN_PLACEHOLDER = `{
  "skill": {
    "name": "My Skill",
    "version": "1.0.0",
    "description": "What this skill does",
    "inputs": [
      { "name": "topic", "type": "string", "required": true }
    ],
    "steps": [
      { "id": "step_1", "action": "generate_text" }
    ],
    "outputs": [
      { "name": "result", "from": "step_1" }
    ],
    "permissions": {
      "network": false,
      "filesystem": false
    }
  }
}`;

export default SkillBuilderWorkspace;
