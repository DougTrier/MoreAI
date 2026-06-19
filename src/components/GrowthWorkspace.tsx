// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// GrowthWorkspace.tsx — Phase 13: Growth & Distribution Engine

import { useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { type ModelRecord } from '../types/models';
import { filterSelectableModels } from '../lib/modelUtils';
import ModelSelect from './ModelSelect';
import './GrowthWorkspace.css';
import { useTranslation } from '../i18n';

interface GrowthRun {
  id: string;
  pipeline: string;
  status: string;
  inputs_json: string;
  steps_json: string;
  outputs_json: string;
  manifest_json: string | null;
  export_path: string | null;
  model_id: string | null;
  error: string | null;
  created_at: string;
  completed_at: string | null;
}

interface PipelineStep {
  id: string;
  label: string;
  status: 'pending' | 'running' | 'completed' | 'failed' | 'skipped';
  output?: string;
  error?: string;
}

// ─── Pipeline definitions ─────────────────────────────────────────────────────

type PipelineId = 'seo' | 'repurpose' | 'video_seo' | 'newsletter';

interface PipelineDef {
  id: PipelineId;
  name: string;
  sublabel: string;
  description: string;
  icon: string;
  inputs: InputDef[];
  steps: string[];
}

interface InputDef {
  key: string;
  label: string;
  type: 'text' | 'textarea' | 'multiselect';
  placeholder: string;
  required: boolean;
  options?: string[];
}

const PIPELINES: PipelineDef[] = [
  {
    id: 'seo',
    name: 'SEO Content Pipeline',
    sublabel: '13A',
    description: 'Topic → keyword clusters → SEO-optimized article → title variants → meta description → tags',
    icon: '◎',
    inputs: [
      { key: 'topic',    label: 'Topic',          type: 'text',     placeholder: 'e.g. "best AI tools for small business 2026"', required: true },
      { key: 'audience', label: 'Target Audience', type: 'text',     placeholder: 'e.g. "startup founders, non-technical"', required: false },
      { key: 'tone',     label: 'Tone',            type: 'text',     placeholder: 'e.g. "professional but approachable"', required: false },
    ],
    steps: ['keyword_research', 'generate_article', 'optimize_seo', 'score_content', 'export'],
  },
  {
    id: 'repurpose',
    name: 'Content Repurposing',
    sublabel: '13B',
    description: 'One piece of content → LinkedIn post, Twitter thread, email newsletter, YouTube description',
    icon: '⇌',
    inputs: [
      { key: 'content', label: 'Source Content', type: 'textarea', placeholder: 'Paste your article, transcript, or any source content here…', required: true },
      {
        key: 'formats', label: 'Output Formats', type: 'multiselect', placeholder: '',  required: true,
        options: ['article', 'linkedin', 'twitter', 'email', 'youtube_description'],
      },
    ],
    steps: ['repurpose_content', 'score_content', 'export'],
  },
  {
    id: 'video_seo',
    name: 'Video SEO Optimizer',
    sublabel: '13C',
    description: 'Video topic or transcript → 3 title variants → description → tags → chapters template',
    icon: '▶',
    inputs: [
      { key: 'topic',      label: 'Video Topic / Transcript', type: 'textarea', placeholder: 'Paste your video transcript or describe your video topic…', required: true },
      { key: 'channel',    label: 'Channel Niche',           type: 'text',     placeholder: 'e.g. "AI tutorials for beginners"', required: false },
    ],
    steps: ['keyword_research', 'optimize_seo', 'generate_variants', 'score_content', 'export'],
  },
  {
    id: 'newsletter',
    name: 'Newsletter Generator',
    sublabel: '13D',
    description: 'Niche + audience → curated topic brief → segmented newsletter with subject line variants',
    icon: '✉',
    inputs: [
      { key: 'niche',     label: 'Newsletter Niche',  type: 'text',     placeholder: 'e.g. "AI productivity for entrepreneurs"', required: true },
      { key: 'audience',  label: 'Subscriber Profile', type: 'text',     placeholder: 'e.g. "early adopters, tech-savvy, busy professionals"', required: false },
      { key: 'tone',      label: 'Voice / Tone',      type: 'text',     placeholder: 'e.g. "smart but not stuffy, practical"', required: false },
    ],
    steps: ['keyword_research', 'generate_newsletter', 'generate_variants', 'score_content', 'export'],
  },
];

const STEP_LABELS: Record<string, string> = {
  keyword_research:   'Keyword Research',
  generate_article:   'Generate Article',
  optimize_seo:       'SEO Optimization',
  score_content:      'Quality Score',
  export:             'Export Package',
  repurpose_content:  'Content Repurposing',
  generate_newsletter:'Newsletter Generation',
  generate_variants:  'Generate Variants',
};

const FORMAT_LABELS: Record<string, string> = {
  article:             'SEO Article',
  linkedin:            'LinkedIn Post',
  twitter:             'Twitter Thread',
  email:               'Email Newsletter',
  youtube_description: 'YouTube Description',
};

// ─── Component ────────────────────────────────────────────────────────────────

type WorkspaceTab = 'run' | 'history';

export default function GrowthWorkspace() {
  const { t } = useTranslation();
  const [tab, setTab] = useState<WorkspaceTab>('run');
  const [selectedPipeline, setSelectedPipeline] = useState<PipelineId | null>(null);
  const [inputs, setInputs] = useState<Record<string, string | string[]>>({});
  const [selectedFormats, setSelectedFormats] = useState<string[]>(['linkedin', 'twitter', 'email']);
  const [models, setModels] = useState<ModelRecord[]>([]);
  const [modelId, setModelId] = useState('');
  const [running, setRunning] = useState(false);
  const [steps, setSteps] = useState<PipelineStep[]>([]);
  const [outputs, setOutputs] = useState<Record<string, string>>({});
  const [exportPath, setExportPath] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [qualityScore, setQualityScore] = useState<any>(null);
  const [history, setHistory] = useState<GrowthRun[]>([]);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);

  useEffect(() => {
    invoke<ModelRecord[]>('list_models').catch(() => []).then(all => {
      // Growth pipelines generate text plans and copy, so their default model
      // list follows the shared chat-purpose runnable selector.
      const filtered = filterSelectableModels(all, { purpose: 'chat' });
      setModels(filtered);
      if (filtered.length > 0) setModelId(filtered[0].id);
    });
    loadHistory();
  }, []);

  const loadHistory = useCallback(async () => {
    const runs = await invoke<GrowthRun[]>('list_growth_runs').catch(() => []);
    setHistory(runs);
  }, []);

  const pipeline = PIPELINES.find(p => p.id === selectedPipeline);

  function setInput(key: string, val: string) {
    setInputs(prev => ({ ...prev, [key]: val }));
  }

  function toggleFormat(fmt: string) {
    setSelectedFormats(prev =>
      prev.includes(fmt) ? prev.filter(f => f !== fmt) : [...prev, fmt]
    );
  }

  function initSteps(pdef: PipelineDef): PipelineStep[] {
    return pdef.steps.map(s => ({ id: s, label: STEP_LABELS[s] ?? s, status: 'pending' }));
  }

  function setStepStatus(
    stepList: PipelineStep[],
    stepId: string,
    status: PipelineStep['status'],
    output?: string,
    err?: string
  ): PipelineStep[] {
    return stepList.map(s => s.id === stepId ? { ...s, status, output, error: err } : s);
  }

  async function runPipeline() {
    if (!pipeline || !modelId) return;
    setError(null);
    setExportPath(null);
    setOutputs({});
    setQualityScore(null);
    setRunning(true);

    const runInputs: Record<string, string> = {};
    for (const inp of pipeline.inputs) {
      if (inp.key === 'formats') {
        runInputs[inp.key] = selectedFormats.join(',');
      } else {
        runInputs[inp.key] = (inputs[inp.key] as string) ?? '';
      }
    }

    let stepList = initSteps(pipeline);
    setSteps(stepList);

    const runId = await invoke<string>('create_growth_run', {
      pipeline: pipeline.id,
      inputsJson: JSON.stringify(runInputs),
      modelId,
    }).catch(() => null);
    if (runId) setActiveRunId(runId);

    const collectedOutputs: Record<string, string> = {};
    const collectedFiles: Record<string, string> = {};

    const markStep = (id: string, status: PipelineStep['status'], out?: string, err?: string) => {
      stepList = setStepStatus(stepList, id, status, out, err);
      setSteps([...stepList]);
    };

    try {
      // ── keyword_research ────────────────────────────────
      if (stepList.find(s => s.id === 'keyword_research')) {
        markStep('keyword_research', 'running');
        const topic = runInputs.topic || runInputs.niche || pipeline.id;
        const kwResult = await invoke<any>('keyword_research', { topic, modelId });
        collectedOutputs.keywords = JSON.stringify(kwResult, null, 2);
        collectedFiles['keywords.json'] = JSON.stringify(kwResult, null, 2);
        markStep('keyword_research', 'completed',
          `${kwResult.keywords?.length ?? 0} keywords · ${kwResult.topic_clusters?.length ?? 0} clusters`);
      }

      // ── generate_article / generate_newsletter ──────────
      if (stepList.find(s => s.id === 'generate_article')) {
        markStep('generate_article', 'running');
        const kwData = collectedOutputs.keywords
          ? JSON.parse(collectedOutputs.keywords)
          : { keywords: [], content_angles: [] };
        const kws = kwData.keywords?.slice(0, 8).map((k: any) => k.keyword) ?? [];
        const angle = kwData.content_angles?.[0] ?? '';
        const prompt = `Write a comprehensive SEO-optimized article about: "${runInputs.topic || runInputs.niche}".
${runInputs.audience ? `Target audience: ${runInputs.audience}.` : ''}
${runInputs.tone ? `Tone: ${runInputs.tone}.` : ''}
${angle ? `Lead with this angle: ${angle}.` : ''}
Naturally include these keywords: ${kws.join(', ')}.
Include: compelling intro, 3-4 H2 sections, actionable conclusion. 600-900 words.`;
        const article = await invoke<string>('generate_content', {
          systemPrompt: 'You are an expert content writer. Write exactly what is requested — no meta-commentary, no JSON, just the content.',
          userPrompt: prompt,
          modelId,
        }).catch(() => '[Article generation failed — check model config]');
        collectedOutputs.article = article;
        collectedFiles['article.md'] = article;
        markStep('generate_article', 'completed', `${article.split(' ').length} words`);
      }

      if (stepList.find(s => s.id === 'generate_newsletter')) {
        markStep('generate_newsletter', 'running');
        const kwData = collectedOutputs.keywords
          ? JSON.parse(collectedOutputs.keywords)
          : { keywords: [], topic_clusters: [] };
        const topics = kwData.topic_clusters?.slice(0, 3).join(', ') ?? runInputs.niche;
        const prompt = `Write a newsletter edition for the "${runInputs.niche || 'AI'}" niche.
${runInputs.audience ? `Subscribers: ${runInputs.audience}.` : ''}
${runInputs.tone ? `Voice: ${runInputs.tone}.` : ''}
Cover these trending topics: ${topics}.
Format: Subject line on line 1, then the newsletter body (400-600 words), then a clear CTA.`;
        const newsletter = await invoke<string>('generate_content', {
          systemPrompt: 'You are an expert newsletter writer. Write exactly what is requested — no meta-commentary, no JSON, just the content.',
          userPrompt: prompt,
          modelId,
        }).catch(() => '[Newsletter generation failed — check model config]');
        collectedOutputs.newsletter = newsletter;
        collectedFiles['newsletter.md'] = newsletter;
        markStep('generate_newsletter', 'completed', `${newsletter.split(' ').length} words`);
      }

      // ── repurpose_content ────────────────────────────────
      if (stepList.find(s => s.id === 'repurpose_content')) {
        markStep('repurpose_content', 'running');
        const content = runInputs.content;
        const result = await invoke<any>('repurpose_content', {
          content,
          formats: selectedFormats,
          modelId,
        });
        for (const fmt of selectedFormats) {
          const key = fmt === 'twitter' ? 'twitter_thread' : `${fmt}_post` in result ? `${fmt}_post` : fmt;
          const val = result[key] ?? result[fmt];
          if (val) {
            const text = Array.isArray(val) ? val.join('\n\n') : val;
            collectedOutputs[fmt] = text;
            collectedFiles[`${fmt}.txt`] = text;
          }
        }
        markStep('repurpose_content', 'completed',
          `${selectedFormats.length} formats generated`);
      }

      // ── optimize_seo ─────────────────────────────────────
      if (stepList.find(s => s.id === 'optimize_seo')) {
        markStep('optimize_seo', 'running');
        const contentForSeo = collectedOutputs.article
          || collectedOutputs.newsletter
          || runInputs.topic
          || runInputs.content
          || '';
        const kwData = collectedOutputs.keywords ? JSON.parse(collectedOutputs.keywords) : { keywords: [] };
        const kws = kwData.keywords?.slice(0, 6).map((k: any) => k.keyword) ?? [runInputs.topic ?? ''];
        const seoResult = await invoke<any>('optimize_seo', {
          content: contentForSeo.slice(0, 3000),
          keywords: kws,
          modelId,
        });
        collectedOutputs.seo = JSON.stringify(seoResult, null, 2);
        collectedFiles['seo_brief.md'] = [
          `# SEO Brief`,
          ``,
          `## Title Variants`,
          ...(seoResult.title_variants ?? []).map((t: string, i: number) => `${i + 1}. ${t}`),
          ``,
          `## H1 Suggestion`,
          seoResult.h1_suggestion ?? '',
          ``,
          `## Meta Description`,
          seoResult.meta_description ?? '',
          ``,
          `## Tags`,
          (seoResult.tags ?? []).join(', '),
          ``,
          `## Keyword Density Notes`,
          seoResult.keyword_density_notes ?? '',
        ].join('\n');
        markStep('optimize_seo', 'completed',
          `${seoResult.title_variants?.length ?? 0} title variants · ${seoResult.tags?.length ?? 0} tags`);
      }

      // ── generate_variants ─────────────────────────────────
      if (stepList.find(s => s.id === 'generate_variants')) {
        markStep('generate_variants', 'running');
        const seoData = collectedOutputs.seo ? JSON.parse(collectedOutputs.seo) : null;
        const headline = seoData?.title_variants?.[0] ?? runInputs.topic ?? runInputs.content?.slice(0, 100) ?? '';
        const varResult = await invoke<any>('generate_variants', {
          content: headline,
          element: 'headline',
          count: 4,
          modelId,
        });
        collectedOutputs.variants = JSON.stringify(varResult, null, 2);
        collectedFiles['variants_headline.txt'] = (varResult.variants ?? [])
          .map((v: any) => `[${v.label}] ${v.text}`)
          .join('\n\n');
        markStep('generate_variants', 'completed',
          `${varResult.variants?.length ?? 0} variants`);
      }

      // ── score_content ─────────────────────────────────────
      if (stepList.find(s => s.id === 'score_content')) {
        markStep('score_content', 'running');
        const contentToScore = collectedOutputs.article
          || collectedOutputs.newsletter
          || Object.values(collectedOutputs).find(v => v.length > 200)
          || runInputs.content
          || '';
        const kwData = collectedOutputs.keywords ? JSON.parse(collectedOutputs.keywords) : { keywords: [] };
        const kws = kwData.keywords?.slice(0, 5).map((k: any) => k.keyword) ?? [];
        const score = await invoke<any>('score_content', {
          content: contentToScore.slice(0, 3000),
          keywords: kws,
          threshold: 0.70,
          modelId,
        });
        setQualityScore(score);
        collectedOutputs.quality_score = JSON.stringify(score, null, 2);
        collectedFiles['quality_score.json'] = JSON.stringify(score, null, 2);
        markStep('score_content', 'completed',
          `Overall: ${(score.overall * 100).toFixed(0)}% — ${score.passed_gate ? '✓ Gate passed' : '⚠ Below threshold'}`);
      }

      // ── export ────────────────────────────────────────────
      if (stepList.find(s => s.id === 'export')) {
        markStep('export', 'running');
        const slug = (runInputs.topic || runInputs.niche || pipeline.id)
          .toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '').slice(0, 40);
        const exportResult = await invoke<any>('export_growth_package', {
          input: {
            campaign_slug: slug,
            pipeline: pipeline.id,
            outputs: collectedFiles,
            model_id: modelId,
            run_id: runId ?? 'unknown',
          },
        });
        setExportPath(exportResult.export_path);
        markStep('export', 'completed',
          `${exportResult.file_count} files → ${exportResult.export_path.split(/[\\/]/).pop()}`);
      }

      setOutputs(collectedOutputs);
      if (runId) {
        await invoke('update_growth_run', {
          id: runId,
          stepsJson: JSON.stringify(stepList),
          outputsJson: JSON.stringify(collectedOutputs),
          status: 'completed',
          error: null,
        }).catch(() => null);
      }
    } catch (e: any) {
      const msg = typeof e === 'string' ? e : e?.message ?? 'Unknown error';
      setError(msg);
      if (runId) {
        await invoke('update_growth_run', {
          id: runId,
          stepsJson: JSON.stringify(stepList),
          outputsJson: JSON.stringify(collectedOutputs),
          status: 'failed',
          error: msg,
        }).catch(() => null);
      }
    } finally {
      setRunning(false);
      loadHistory();
    }
  }

  function reset() {
    setSelectedPipeline(null);
    setInputs({});
    setSelectedFormats(['linkedin', 'twitter', 'email']);
    setSteps([]);
    setOutputs({});
    setExportPath(null);
    setError(null);
    setQualityScore(null);
    setActiveRunId(null);
  }

  // ── Render ───────────────────────────────────────────────

  const isComplete = steps.length > 0 && steps.every(s => s.status === 'completed' || s.status === 'skipped');

  return (
    <div className="grw-workspace">
      {/* Header */}
      <div className="grw-header">
        <div className="grw-header__text">
          <h2>{t('growth.title', 'Growth Engine')}</h2>
          <p>{t('growth.subtitle', 'SEO pipelines · Content repurposing · Quality scoring · Distribution packages')}</p>
        </div>
        <div className="grw-header__tabs">
          <button className={`grw-tab ${tab === 'run' ? 'grw-tab--active' : ''}`} onClick={() => setTab('run')}>{t('growth.tabRun', 'Run')}</button>
          <button className={`grw-tab ${tab === 'history' ? 'grw-tab--active' : ''}`} onClick={() => { setTab('history'); loadHistory(); }}>{t('growth.tabHistory', 'History')}</button>
        </div>
      </div>

      {tab === 'run' && (
        <div className="grw-run">
          {/* Step 1 — pick pipeline */}
          {!selectedPipeline && (
            <div className="grw-pipeline-grid">
              {PIPELINES.map(p => (
                <div key={p.id} className="grw-pipeline-card" onClick={() => setSelectedPipeline(p.id)}>
                  <div className="grw-pipeline-card__icon">{p.icon}</div>
                  <div className="grw-pipeline-card__badge">{p.sublabel}</div>
                  <div className="grw-pipeline-card__name">{p.name}</div>
                  <div className="grw-pipeline-card__desc">{p.description}</div>
                  <div className="grw-pipeline-card__cta">{t('growth.selectPipeline', 'Select pipeline →')}</div>
                </div>
              ))}
            </div>
          )}

          {/* Step 2 — inputs + run */}
          {selectedPipeline && !running && steps.length === 0 && pipeline && (
            <div className="grw-setup">
              <div className="grw-setup__back">
                <button className="grw-btn grw-btn--ghost" onClick={reset}>{t('growth.back', '← Back')}</button>
                <span className="grw-setup__title">{pipeline.icon} {pipeline.name}</span>
              </div>

              <div className="grw-setup__form">
                {pipeline.inputs.map(inp => (
                  <div key={inp.key} className="grw-input-group">
                    <label className="grw-input-label">
                      {inp.label}
                      {inp.required && <span className="grw-required"> *</span>}
                    </label>
                    {inp.type === 'textarea' ? (
                      <textarea
                        className="grw-textarea"
                        placeholder={inp.placeholder}
                        rows={6}
                        value={(inputs[inp.key] as string) ?? ''}
                        onChange={e => setInput(inp.key, e.target.value)}
                      />
                    ) : inp.type === 'multiselect' ? (
                      <div className="grw-format-toggles">
                        {(inp.options ?? []).map(opt => (
                          <button
                            key={opt}
                            className={`grw-format-toggle ${selectedFormats.includes(opt) ? 'grw-format-toggle--active' : ''}`}
                            onClick={() => toggleFormat(opt)}
                          >
                            {FORMAT_LABELS[opt] ?? opt}
                          </button>
                        ))}
                      </div>
                    ) : (
                      <input
                        className="grw-input"
                        type="text"
                        placeholder={inp.placeholder}
                        value={(inputs[inp.key] as string) ?? ''}
                        onChange={e => setInput(inp.key, e.target.value)}
                      />
                    )}
                  </div>
                ))}

                <div className="grw-input-group">
                  <label className="grw-input-label">{t('growth.aiModel', 'AI Model')} <span className="grw-required"> *</span></label>
                  <ModelSelect
                    className="grw-select"
                    models={models}
                    value={modelId}
                    onChange={setModelId}
                    filterKinds={['chat', 'reasoning']}
                  />
                </div>

                <div className="grw-setup__steps-preview">
                  <span className="grw-steps-label">{t('growth.pipelineSteps', 'Pipeline steps:')}</span>
                  {pipeline.steps.map((s, i) => (
                    <span key={s} className="grw-step-preview">
                      {i > 0 && <span className="grw-step-arrow">→</span>}
                      {STEP_LABELS[s] ?? s}
                    </span>
                  ))}
                </div>

                <button
                  className="grw-btn grw-btn--run"
                  disabled={
                    !modelId ||
                    pipeline.inputs.filter(i => i.required && i.type !== 'multiselect')
                      .some(i => !(inputs[i.key] as string)?.trim()) ||
                    (pipeline.id === 'repurpose' && selectedFormats.length === 0)
                  }
                  onClick={runPipeline}
                >
                  ▶ {t('growth.run', 'Run')} {pipeline.name}
                </button>
              </div>
            </div>
          )}

          {/* Step 3 — progress + results */}
          {steps.length > 0 && (
            <div className="grw-progress">
              <div className="grw-progress__header">
                <span className="grw-progress__title">{pipeline?.icon} {pipeline?.name}</span>
                {!running && (
                  <button className="grw-btn grw-btn--ghost grw-btn--sm" onClick={reset}>
                    {t('growth.newRun', '← New Run')}
                  </button>
                )}
              </div>

              {/* Step tracker */}
              <div className="grw-steps">
                {steps.map(s => (
                  <div key={s.id} className={`grw-step grw-step--${s.status}`}>
                    <span className="grw-step__icon">
                      {s.status === 'completed' ? '✓' :
                       s.status === 'running'   ? '⟳' :
                       s.status === 'failed'    ? '✗' : '○'}
                    </span>
                    <span className="grw-step__label">{s.label}</span>
                    {s.output && <span className="grw-step__output">{s.output}</span>}
                    {s.error  && <span className="grw-step__err">{s.error}</span>}
                  </div>
                ))}
              </div>

              {/* Quality score */}
              {qualityScore && (
                <div className="grw-score-card">
                  <div className="grw-score-card__header">
                    <span>{t('growth.qualityScore', 'Quality Score')}</span>
                    <span className={`grw-score-overall ${qualityScore.passed_gate ? 'grw-score--pass' : 'grw-score--fail'}`}>
                      {(qualityScore.overall * 100).toFixed(0)}%
                      {qualityScore.passed_gate ? ' ✓' : ' ⚠'}
                    </span>
                  </div>
                  <div className="grw-score-dims">
                    {(['seo','readability','brand_alignment','ai_search_structure'] as const).map(dim => (
                      <div key={dim} className="grw-score-dim">
                        <span className="grw-score-dim__label">{dim.replace('_', ' ')}</span>
                        <div className="grw-score-bar">
                          <div
                            className="grw-score-bar__fill"
                            style={{ width: `${(qualityScore[dim] ?? 0) * 100}%` }}
                          />
                        </div>
                        <span className="grw-score-dim__val">{((qualityScore[dim] ?? 0) * 100).toFixed(0)}%</span>
                      </div>
                    ))}
                  </div>
                  {qualityScore.improvements?.length > 0 && (
                    <div className="grw-improvements">
                      {qualityScore.improvements.slice(0, 3).map((imp: any, i: number) => (
                        <div key={i} className={`grw-improvement grw-improvement--${imp.priority}`}>
                          <span className="grw-improvement__dim">{imp.dimension}</span>
                          <span className="grw-improvement__note">{imp.note}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Error */}
              {error && (
                <div className="grw-error">
                  <strong>Error:</strong> {error}
                </div>
              )}

              {/* Export */}
              {exportPath && (
                <div className="grw-export-card">
                  <div className="grw-export-card__title">{t('growth.packageExported', 'Package exported')}</div>
                  <div className="grw-export-card__path">{exportPath}</div>
                  <div className="grw-export-card__actions">
                    <button
                      className="grw-btn grw-btn--primary"
                      onClick={() => invoke('open_export_folder', { path: exportPath }).catch(console.error)}
                    >
                      {t('growth.openFolder', 'Open Folder')}
                    </button>
                    {activeRunId && (
                      <div className="grw-feedback-row">
                        <span className="grw-feedback-label">{t('growth.howDidItPerform', 'How did it perform?')}</span>
                        <button className="grw-btn grw-btn--feedback grw-btn--pos"
                          onClick={() => invoke('add_growth_feedback', { runId: activeRunId, signal: 'positive', notes: null }).catch(console.error)}>
                          👍 {t('growth.feedbackGood', 'Good')}
                        </button>
                        <button className="grw-btn grw-btn--feedback grw-btn--neg"
                          onClick={() => invoke('add_growth_feedback', { runId: activeRunId, signal: 'negative', notes: null }).catch(console.error)}>
                          👎 {t('growth.feedbackNeedsWork', 'Needs work')}
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Output previews */}
              {isComplete && Object.keys(outputs).length > 0 && (
                <div className="grw-outputs">
                  <div className="grw-outputs__title">{t('growth.generatedOutputs', 'Generated Outputs')}</div>
                  {Object.entries(outputs).map(([key, val]) => {
                    if (key === 'quality_score' || key === 'variants') return null;
                    return (
                      <details key={key} className="grw-output-block">
                        <summary className="grw-output-block__summary">{key.replace(/_/g, ' ')}</summary>
                        <pre className="grw-output-block__pre">{val}</pre>
                      </details>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* History tab */}
      {tab === 'history' && (
        <div className="grw-history">
          {history.length === 0 ? (
            <div className="grw-history__empty">{t('growth.noHistory', 'No runs yet — run a pipeline to see history here.')}</div>
          ) : (
            <div className="grw-history-list">
              {history.map(run => {
                const inputs = JSON.parse(run.inputs_json || '{}');
                const slug = inputs.topic || inputs.niche || inputs.content?.slice(0, 60) || '—';
                return (
                  <div key={run.id} className="grw-history-card">
                    <div className="grw-history-card__header">
                      <span className="grw-history-card__name">{slug}</span>
                      <span className={`grw-status grw-status--${run.status}`}>{run.status}</span>
                    </div>
                    <div className="grw-history-card__meta">
                      <span>{run.pipeline}</span>
                      <span>{run.created_at.slice(0, 16).replace('T', ' ')}</span>
                      {run.model_id && <span>{run.model_id.slice(0, 20)}</span>}
                    </div>
                    {run.export_path && (
                      <div className="grw-history-card__actions">
                        <button
                          className="grw-btn grw-btn--ghost grw-btn--sm"
                          onClick={() => invoke('open_export_folder', { path: run.export_path! }).catch(console.error)}
                        >
                          {t('growth.openExport', 'Open Export →')}
                        </button>
                      </div>
                    )}
                    {run.error && <div className="grw-history-card__error">{run.error}</div>}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
