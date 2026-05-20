// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
/**
 * BrowserProofPanel.tsx
 * ====================================================
 * Renders the full proof report from `browser_get_proof_report`
 */

import React from 'react';
import { convertFileSrc } from '@tauri-apps/api/core';
import './BrowserProofPanel.css';
import { useTranslation } from '../i18n';

export interface BrowserActionLog {
    step_number: number;
    action_type: string;
    action_params: string;
    result_text?: string | null;
    screenshot_path?: string | null;
    page_url?: string | null;
    page_title?: string | null;
    success: boolean;
    error_message?: string | null;
    duration_ms?: number | null;
    screenshot_b64?: string;
}

export interface BrowserProofReport {
    task_prompt: string;
    model_id: string;
    total_steps: number;
    steps: BrowserActionLog[];
    final_url?: string | null;
    status: string;
    success: boolean;
    screenshots: string[];
    extracted_texts: string[];
    duration_ms: number;
    finish_summary?: string | null;
}

export interface BrowserProofPanelProps {
    report: BrowserProofReport | null;
}

const BrowserProofPanel: React.FC<BrowserProofPanelProps> = ({ report }) => {
    const { t } = useTranslation();

    if (!report) {
        return (
            <div className="browser-proof-panel" style={{ alignItems: 'center', justifyContent: 'center', minHeight: '300px' }}>
                <span style={{ color: 'var(--color-text-secondary)' }}>No proof report loaded.</span>
            </div>
        );
    }

    return (
        <div className="browser-proof-panel">
            <div className="browser-proof-header">
                <h2 className="browser-proof-title">{t('browser.panel.proofLog', 'Proof Log')}</h2>
                <div className="browser-proof-meta">
                    <div className="browser-proof-meta-item">
                        <span>Task:</span>
                        <span className="browser-proof-meta-value">{report.task_prompt}</span>
                    </div>
                </div>
                <div className="browser-proof-meta" style={{ marginTop: '0.5rem' }}>
                    <div className="browser-proof-meta-item">
                        <span>Model:</span>
                        <span className="browser-proof-meta-value">{report.model_id}</span>
                    </div>
                    <div className="browser-proof-meta-item">
                        <span>Steps:</span>
                        <span className="browser-proof-meta-value">{report.total_steps}</span>
                    </div>
                    <div className="browser-proof-meta-item">
                        <span>Status:</span>
                        <span className="browser-proof-meta-value" style={{ textTransform: 'capitalize' }}>{report.status}</span>
                    </div>
                    {report.final_url && (
                        <div className="browser-proof-meta-item">
                            <span>Final URL:</span>
                            <span className="browser-proof-meta-value">{report.final_url}</span>
                        </div>
                    )}
                </div>
            </div>

            <div className="browser-proof-section">
                <h3 className="browser-proof-section-title">Execution Steps</h3>
                <div className="browser-proof-steps">
                    {report.steps.map((step, idx) => (
                        <div key={idx} className="browser-proof-step">
                            <div className="browser-proof-step-header">
                                <div className="browser-proof-step-action">
                                    {step.step_number}. {step.action_type.toUpperCase()}
                                </div>
                                <div className="browser-proof-step-meta">
                                    <span className={`browser-proof-status ${step.success ? 'success' : 'error'}`}>
                                        {step.success ? 'SUCCESS' : 'ERROR'}
                                    </span>
                                    {step.duration_ms !== null && step.duration_ms !== undefined && (
                                        <span>{step.duration_ms}ms</span>
                                    )}
                                </div>
                            </div>
                            <div className="browser-proof-step-content">
                                {step.action_params && step.action_params !== '{}' && (
                                    <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.85rem', color: 'var(--color-text-secondary)' }}>
                                        Params: {step.action_params}
                                    </div>
                                )}
                                {step.error_message && (
                                    <div style={{ color: 'var(--color-error)' }}>
                                        {step.error_message}
                                    </div>
                                )}
                                {step.result_text && (
                                    <div className="browser-proof-step-result">
                                        {step.result_text.length > 200 ? step.result_text.substring(0, 200) + '...' : step.result_text}
                                    </div>
                                )}
                                {step.screenshot_path && (
                                    <img 
                                        className="browser-proof-screenshot" 
                                        src={convertFileSrc(step.screenshot_path)} 
                                        alt={`Step ${step.step_number} Screenshot`} 
                                    />
                                )}
                            </div>
                        </div>
                    ))}
                </div>
            </div>
        </div>
    );
};

export default BrowserProofPanel;
