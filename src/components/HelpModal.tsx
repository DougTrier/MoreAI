// Intentionally retained: dormant component pending future phase.
// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useEffect } from 'react';
import { openUrl } from '@tauri-apps/plugin-opener';
import './HelpModal.css';
import { useTranslation } from '../i18n';

interface HelpModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export default function HelpModal({ isOpen, onClose }: HelpModalProps) {
  const { t } = useTranslation();
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    if (isOpen) document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div className="help-backdrop" onClick={onClose}>
      <div className="help-modal" onClick={(e) => e.stopPropagation()}>
        <div className="help-header">
          <h2>{t('help.title', 'How to use More AI')}</h2>
          <button className="help-close" onClick={onClose} aria-label={t('help.close', 'Close')}>?</button>
        </div>

        <div className="help-content">
          <section>
            <h3>{t('help.what_title', 'What is More AI?')}</h3>
            <p>
              {t('help.what_desc', 'More AI is a local-first AI orchestration IDE. It allows you to send a single prompt to multiple AI models simultaneously (local, cloud, and free community models) and view their streaming responses side-by-side.')}
            </p>
          </section>

          <section>
            <h3>{t('help.local_llm_title', '1. Setting up Local LLMs (FREE)')}</h3>
            <p>
              {t('help.local_llm_desc', 'You can run powerful AI models entirely on your own hardware using')} <strong>Ollama</strong>. {t('help.local_llm_desc2', 'This means no API costs, complete privacy, and no internet required.')}
            </p>
            <ol>
              <li>{t('help.local_step1', 'Download and install')} <strong>Ollama</strong> {t('help.local_step1b', 'from')} <button className="help-link" onClick={() => openUrl("https://ollama.com")}>ollama.com</button>.</li>
              <li>{t('help.local_step2', 'Open your terminal and run')} <code>ollama run llama3</code> {t('help.local_step2b', '(or any other model you prefer).')}</li>
              <li>{t('help.local_step3', 'In More AI, go to the')} <strong>{t('help.ai_admin_tab', 'AI Admin')}</strong> {t('help.local_step3b', 'tab.')}</li>
              <li>{t('help.local_step4', 'Add a new model with the type')} <strong>{t('help.openai_compat', 'OpenAI Compatible')}</strong>.</li>
              <li>{t('help.local_step5', 'Set the Endpoint URL to')} <code>http://127.0.0.1:11434/v1</code></li>
              <li>{t('help.local_step6', 'Set the Model Name to exactly what you downloaded (e.g.,')} <code>llama3</code>).</li>
              <li>{t('help.local_step7', 'Leave the API Key blank. Click Save!')}</li>
            </ol>
          </section>

          <section>
            <h3>{t('help.free_api_title', '2. Setting up Free Online APIs')}</h3>
            <p>
              {t('help.free_api_desc', "If your computer isn't powerful enough for local models, you can use community-provided free endpoints like")} <strong>OpenRouter</strong> {t('help.or', 'or')} <strong>Groq</strong>.
            </p>
            <h4>{t('help.openrouter_title', 'OpenRouter (Free Community Models)')}</h4>
            <ol>
              <li>{t('help.openrouter_step1', 'Go to')} <button className="help-link" onClick={() => openUrl("https://openrouter.ai")}>openrouter.ai</button> {t('help.openrouter_step1b', 'and create an account.')}</li>
              <li>{t('help.openrouter_step2', 'Navigate to Keys and generate a free API Key.')}</li>
              <li>{t('help.openrouter_step3', 'In More AI, add a new')} <strong>{t('help.openai_compat', 'OpenAI Compatible')}</strong> {t('help.model', 'model.')}</li>
              <li>{t('help.openrouter_step4', 'Set Endpoint URL to')} <code>https://openrouter.ai/api/v1</code></li>
              <li>{t('help.openrouter_step5', 'Set Model Name to')} <code>openrouter/auto</code> {t('help.openrouter_step5b', '(or a specific free model ID).')}</li>
              <li>{t('help.openrouter_step6', 'Paste your API key and save.')}</li>
            </ol>
          </section>

          <section>
            <h3>{t('help.paid_api_title', '3. Setting up Paid Cloud APIs')}</h3>
            <p>
              {t('help.paid_api_desc', 'For the smartest frontier models (like GPT-4o or Claude 3.5 Sonnet), you will need to provide your own API key directly from the provider.')}
            </p>
            <h4>{t('help.openai_title', 'OpenAI (ChatGPT)')}</h4>
            <ul>
              <li>{t('help.openai_step1', 'Get your key from')} <button className="help-link" onClick={() => openUrl("https://platform.openai.com/api-keys")}>platform.openai.com</button>.</li>
              <li>{t('help.openai_step2', 'In More AI, choose')} <strong>{t('help.openai_compat', 'OpenAI Compatible')}</strong>, {t('help.openai_step2b', 'set URL to')} <code>https://api.openai.com/v1</code>, {t('help.openai_step2c', 'Model Name to')} <code>gpt-4o</code>, {t('help.openai_step2d', 'and paste your key.')}</li>
            </ul>
            <h4>{t('help.anthropic_google_title', 'Anthropic (Claude) / Google (Gemini)')}</h4>
            <p>
              <em>{t('help.anthropic_google_desc', 'Native provider types for Anthropic and Google are currently in development for Phase 2. To use them today, we recommend routing them through OpenRouter.')}</em>
            </p>
          </section>
        </div>
      </div>
    </div>
  );
}
