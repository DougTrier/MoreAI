// Intentionally retained: dormant component pending future phase.
// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// DORMANT COMPONENT — Phase 12.1
// Returns simulated placeholder workflow output. No app route.

import { useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from '../i18n';
import './OnboardingWorkspace.css';

interface PipelineConfig {
  id: string;
  name: string;
  description: string;
  trigger_type: string;
  nodes_json: string;
  edges_json: string;
}

interface OnboardingWorkspaceProps {
  onComplete: () => void;
}

export default function OnboardingWorkspace({ onComplete }: OnboardingWorkspaceProps) {
  const { t } = useTranslation();
  const [jobDescription, setJobDescription] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const [pipelines, setPipelines] = useState<PipelineConfig[]>([]);
  const [testedPipelineId, setTestedPipelineId] = useState<string | null>(null);
  const [testOutput, setTestOutput] = useState<string | null>(null);
  const [isTesting, setIsTesting] = useState(false);

  const handleGenerate = async () => {
    if (!jobDescription.trim()) return;
    setIsGenerating(true);
    try {
      const res = await invoke<PipelineConfig[]>('generate_starter_workflows', {
        jobDescription,
        fastModelId: 'local-fast-model-id' // would be dynamically chosen
      });
      setPipelines(res);
    } catch (e) {
      alert(`Error generating workflows: ${e}`);
    } finally {
      setIsGenerating(false);
    }
  };

  const handleTest = async (pipeline: PipelineConfig) => {
    setIsTesting(true);
    setTestedPipelineId(pipeline.id);
    setTestOutput(null);
    try {
      // Parse the first node to get the prompt
      const nodes = JSON.parse(pipeline.nodes_json);
      const prompt = nodes[0]?.content || "Test prompt";

      // Simulate running the first step locally. In reality, we'd hit `execute_prompt`.
      // For this test, we just provide mock output to demonstrate the UI works deterministically.
      await new Promise(resolve => setTimeout(resolve, 1000));

      setTestOutput(`(Simulated output for ${pipeline.name})\n\nExecuted prompt: "${prompt}"\n\nResult: This is a placeholder local execution result proving the workflow is wired up correctly.`);
    } catch (e) {
      setTestOutput(`Error testing workflow: ${e}`);
    } finally {
      setIsTesting(false);
    }
  };

  const handleAccept = async () => {
    try {
      await invoke('set_onboarding_completed');
      onComplete();
    } catch (e) {
      alert(`Error saving config: ${e}`);
    }
  };

  const handleSkip = async () => {
    try {
      await invoke('set_onboarding_completed');
      onComplete();
    } catch (e) {
      alert(`Error saving config: ${e}`);
    }
  };

  return (
    <div className="onboarding-workspace">
      <div className="onboarding-container">
        <h1 className="onboarding-title">{t('onboard.title', 'Welcome to More AI')}</h1>
        <p className="onboarding-subtitle">
          {t('onboard.subtitle', "Let's set up some automations. What do you do for work?")}
        </p>

        {pipelines.length === 0 ? (
          <div className="onboarding-input-section">
            <textarea
              className="onboarding-textarea"
              placeholder={t('onboard.jobPlaceholder', 'e.g. I am a Social Media Manager. I write weekly newsletters, manage an editorial calendar, and create monthly analytic reports.')}
              value={jobDescription}
              onChange={e => setJobDescription(e.target.value)}
              rows={5}
            />
            <div className="onboarding-actions">
              <button
                className="btn-generate"
                onClick={handleGenerate}
                disabled={isGenerating || !jobDescription.trim()}
              >
                {isGenerating ? t('onboard.generating', 'Generating Workflows...') : t('onboard.generate', 'Generate Workflows')}
              </button>
              <button className="btn-skip" onClick={handleSkip}>
                {t('onboard.skip', 'Skip Onboarding')}
              </button>
            </div>
          </div>
        ) : (
          <div className="onboarding-results">
            <h2>{t('onboard.resultsTitle', 'Your Custom Starter Workflows')}</h2>
            <p>{t('onboard.resultsDesc', "I've generated 5 workflows based on your role. You can test them now or save them to the Scheduler.")}</p>

            <div className="workflows-grid">
              {pipelines.map(p => (
                <div key={p.id} className="workflow-card">
                  <h3>{p.name}</h3>
                  <p>{p.description}</p>

                  {testedPipelineId === p.id && testOutput && (
                    <div className="test-output">
                      {testOutput}
                    </div>
                  )}

                  <button
                    className="btn-test"
                    onClick={() => handleTest(p)}
                    disabled={isTesting}
                  >
                    {isTesting && testedPipelineId === p.id ? t('onboard.testing', 'Testing...') : t('onboard.testWorkflow', 'Test this workflow')}
                  </button>
                </div>
              ))}
            </div>

            <div className="onboarding-actions">
              <button className="btn-accept" onClick={handleAccept}>
                {t('onboard.accept', 'Accept & Continue')}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
