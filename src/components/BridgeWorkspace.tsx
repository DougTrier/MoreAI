// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * BridgeWorkspace.tsx — Phase 19 Bridge Agent & Distributed Compute
 * ==================================================================
 * Left panel: launch more-ai-bridge on this machine (local server mode).
 * Right panel: register and probe remote bridge nodes.
 */

import { useState, useEffect, useCallback, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import './BridgeWorkspace.css';
import { useTranslation } from '../i18n';
import { OLLAMA_BASE_URL } from '../lib/constants';

// ── Types ─────────────────────────────────────────────────────────────────────

interface LocalBridgeStatus {
  running:  boolean;
  port:     number | null;
  pid:      number | null;
  api_key:  string;
  url:      string | null;
}

interface BridgeNode {
  id:               string;
  name:             string;
  url:              string;
  api_key:          string;
  cert_fingerprint: string | null;
  status:           string;
  latency_ms:       number | null;
  created_at:       string;
}

interface BridgeTestResult {
  reachable:  boolean;
  version:    string | null;
  latency_ms: number;
  error:      string | null;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function generateKey(): string {
  return 'sk-bridge-' + Array.from(crypto.getRandomValues(new Uint8Array(16)))
    .map(b => b.toString(16).padStart(2, '0')).join('');
}

function keyHint(key: string): string {
  if (!key || key.length <= 4) return '****';
  return key.slice(0, 12) + '…' + key.slice(-4);
}

function latencyColor(ms: number | null): string {
  if (ms === null) return 'inherit';
  if (ms < 50) return '#22c55e';
  if (ms < 200) return '#f59e0b';
  return '#ef4444';
}

async function copyText(text: string) {
  try { await navigator.clipboard.writeText(text); } catch { /* ignore */ }
}

// ── Local Bridge Panel ────────────────────────────────────────────────────────

function LocalBridgePanel() {
  const { t } = useTranslation();
  const [status, setStatus]           = useState<LocalBridgeStatus | null>(null);
  const [port, setPort]               = useState('7871');
  const [apiKey, setApiKey]           = useState('');
  const [upstreamUrl, setUpstreamUrl] = useState(`${OLLAMA_BASE_URL}/v1/chat/completions`);
  const [allowedModels, setAllowedModels] = useState('');
  const [isStarting, setIsStarting]   = useState(false);
  const [error, setError]             = useState<string | null>(null);
  const [copied, setCopied]           = useState<string | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const refreshStatus = useCallback(async () => {
    try {
      const s = await invoke<LocalBridgeStatus>('get_local_bridge_status');
      setStatus(s);
      // Sync the api_key field when bridge is not running (preserve last known key)
      if (!s.running && s.api_key) setApiKey(s.api_key);
    } catch { /* ignore */ }
  }, []);

  useEffect(() => {
    // Generate a default key on first mount
    setApiKey(generateKey());
    refreshStatus();
    pollRef.current = setInterval(refreshStatus, 5000);
    return () => { if (pollRef.current) clearInterval(pollRef.current); };
  }, [refreshStatus]);

  const handleStart = async () => {
    setError(null);
    setIsStarting(true);
    try {
      const models = allowedModels.split(',').map(s => s.trim()).filter(Boolean);
      const s = await invoke<LocalBridgeStatus>('start_local_bridge', {
        port:          parseInt(port, 10),
        apiKey,
        upstreamUrl,
        allowedModels: models,
      });
      setStatus(s);
    } catch (e) {
      setError(String(e));
    } finally {
      setIsStarting(false);
    }
  };

  const handleStop = async () => {
    setError(null);
    try {
      await invoke('stop_local_bridge');
      setStatus(prev => prev ? { ...prev, running: false, pid: null } : null);
    } catch (e) {
      setError(String(e));
    }
  };

  const copy = async (text: string, id: string) => {
    await copyText(text);
    setCopied(id);
    setTimeout(() => setCopied(null), 1500);
  };

  const isRunning  = status?.running ?? false;
  const dotClass   = isStarting ? 'bridge-dot--starting' : isRunning ? 'bridge-dot--running' : 'bridge-dot--stopped';
  const statusText = isStarting ? t('bridge.starting', 'Starting…') : isRunning ? `${t('bridge.running', 'Running')}  PID ${status!.pid}  ${t('bridge.port', 'port')} ${status!.port}` : t('bridge.stopped', 'Stopped');

  return (
    <div className="bridge-panel">
      <div className="bridge-panel-header">
        <span>🖥</span>
        <h3>{t('bridge.yourLocalBridge', 'Your Local Bridge')}</h3>
      </div>
      <div className="bridge-panel-body">
        <div className="bridge-status-row">
          <span className={`bridge-dot ${dotClass}`} />
          <span style={{ fontSize: 'var(--font-size-sm)' }}>{statusText}</span>
        </div>

        {!isRunning && (
          <>
            <div className="bridge-field">
              <label htmlFor="bridge-port">{t('bridge.port', 'Port')}</label>
              <input id="bridge-port" name="bridge-port" value={port} onChange={e => setPort(e.target.value)} disabled={isStarting} />
            </div>

            <div className="bridge-field">
              <label htmlFor="bridge-upstream-url">{t('bridge.upstreamLlm', 'Upstream LLM (Ollama / LM Studio)')}</label>
              <input id="bridge-upstream-url" name="bridge-upstream-url" value={upstreamUrl} onChange={e => setUpstreamUrl(e.target.value)} disabled={isStarting} />
            </div>

            <div className="bridge-field">
              <label htmlFor="bridge-allowed-models">{t('bridge.allowedModels', 'Allowed models (comma-separated, blank = all)')}</label>
              <input
                id="bridge-allowed-models"
                name="bridge-allowed-models"
                value={allowedModels}
                onChange={e => setAllowedModels(e.target.value)}
                placeholder={t('bridge.allowedModelsPlaceholder', 'llama3, mistral')}
                disabled={isStarting}
              />
            </div>

            <div className="bridge-field">
              <label htmlFor="bridge-api-key">{t('bridge.apiKey', 'API Key')}</label>
              <div className="bridge-copy-row">
                <input id="bridge-api-key" name="bridge-api-key" value={apiKey} onChange={e => setApiKey(e.target.value)} disabled={isStarting} />
                <button className="bridge-btn bridge-btn--sm" onClick={() => setApiKey(generateKey())} disabled={isStarting}>
                  {t('bridge.regenerate', 'Regenerate')}
                </button>
              </div>
            </div>

            <div className="bridge-actions">
              <button className="bridge-btn bridge-btn--primary" onClick={handleStart} disabled={isStarting}>
                {isStarting ? t('bridge.starting', 'Starting…') : t('bridge.startBridge', 'Start Bridge')}
              </button>
            </div>
          </>
        )}

        {isRunning && status && (
          <>
            <div className="bridge-info-box">
              <span className="bridge-info-box-label">{t('bridge.shareWithRemote', 'Share with remote machines')}</span>
              <div className="bridge-copy-row">
                <input
                  name="bridge-status-url"
                  value={status.url ?? `https://localhost:${status.port}`}
                  readOnly
                  title="Replace 'localhost' with your LAN IP for remote access"
                />
                <button className="bridge-btn bridge-btn--sm"
                  onClick={() => copy(status.url ?? '', 'url')}>
                  {copied === 'url' ? '✓' : t('bridge.copy', 'Copy')}
                </button>
              </div>

              <div className="bridge-copy-row">
                <input name="bridge-status-apikey" value={status.api_key} readOnly />
                <button className="bridge-btn bridge-btn--sm"
                  onClick={() => copy(status.api_key, 'key')}>
                  {copied === 'key' ? '✓' : t('bridge.copy', 'Copy')}
                </button>
              </div>
            </div>

            <div className="bridge-field">
              <label htmlFor="bridge-upstream-url-ro">{t('bridge.upstreamUrlReadOnly', 'Upstream URL (read-only while running)')}</label>
              <input id="bridge-upstream-url-ro" name="bridge-upstream-url-ro" value={upstreamUrl} readOnly />
            </div>

            <div className="bridge-actions">
              <button className="bridge-btn bridge-btn--danger" onClick={handleStop}>
                {t('bridge.stopBridge', 'Stop Bridge')}
              </button>
            </div>
          </>
        )}

        {error && <div className="bridge-notice bridge-notice--error">{error}</div>}

        <div className="bridge-divider" />
        <p style={{ fontSize: 'var(--font-size-xs)', color: 'var(--text-tertiary)', margin: 0 }}>
          Serves HTTPS on all interfaces. Replace <code>localhost</code> with your LAN IP when sharing.
          Requires <code>more-ai-bridge.exe</code> built alongside the app or in
          <code> more-ai-bridge/target/release/</code>.
        </p>
      </div>
    </div>
  );
}

// ── Remote Nodes Panel ────────────────────────────────────────────────────────

function RemoteNodesPanel() {
  const { t } = useTranslation();
  const [nodes, setNodes]               = useState<BridgeNode[]>([]);
  const [showForm, setShowForm]         = useState(false);
  const [addName, setAddName]           = useState('');
  const [addUrl, setAddUrl]             = useState('');
  const [addApiKey, setAddApiKey]       = useState('');
  const [testResult, setTestResult]     = useState<BridgeTestResult | null>(null);
  const [isTesting, setIsTesting]       = useState(false);
  const [isAdding, setIsAdding]         = useState(false);
  const [refreshingId, setRefreshingId] = useState<string | null>(null);
  const [error, setError]               = useState<string | null>(null);

  const loadNodes = useCallback(async () => {
    try {
      const list = await invoke<BridgeNode[]>('list_bridge_nodes');
      setNodes(list);
    } catch { /* ignore */ }
  }, []);

  useEffect(() => { loadNodes(); }, [loadNodes]);

  const handleTest = async () => {
    if (!addUrl.trim()) return;
    setIsTesting(true);
    setTestResult(null);
    try {
      const r = await invoke<BridgeTestResult>('test_bridge_connection', { url: addUrl.trim() });
      setTestResult(r);
    } catch (e) {
      setTestResult({ reachable: false, version: null, latency_ms: 0, error: String(e) });
    } finally {
      setIsTesting(false);
    }
  };

  const handleAdd = async () => {
    if (!addName.trim() || !addUrl.trim() || !addApiKey.trim()) {
      setError(t('bridge.nameUrlKeyRequired', 'Name, URL, and API Key are required'));
      return;
    }
    setError(null);
    setIsAdding(true);
    try {
      await invoke<BridgeNode>('add_bridge_node', {
        name: addName.trim(),
        url: addUrl.trim(),
        apiKey: addApiKey.trim(),
        certFingerprint: null,
      });
      setShowForm(false);
      setAddName(''); setAddUrl(''); setAddApiKey(''); setTestResult(null);
      await loadNodes();
    } catch (e) {
      setError(String(e));
    } finally {
      setIsAdding(false);
    }
  };

  const handleRemove = async (id: string) => {
    try {
      await invoke('remove_bridge_node', { id });
      setNodes(prev => prev.filter(n => n.id !== id));
    } catch (e) {
      setError(String(e));
    }
  };

  const handleRefresh = async (id: string) => {
    setRefreshingId(id);
    try {
      const updated = await invoke<BridgeNode>('refresh_bridge_node', { id });
      setNodes(prev => prev.map(n => n.id === id ? updated : n));
    } catch { /* ignore */ } finally {
      setRefreshingId(null);
    }
  };

  return (
    <div className="bridge-panel">
      <div className="bridge-panel-header">
        <span>🌐</span>
        <h3>{t('bridge.remoteBridgeNodes', 'Remote Bridge Nodes')}</h3>
      </div>
      <div className="bridge-panel-body">

        {!showForm && (
          <div className="bridge-add-toggle">
            <button className="bridge-btn bridge-btn--primary" onClick={() => setShowForm(true)}>
              {t('bridge.addNode', '+ Add Node')}
            </button>
            <button className="bridge-btn" onClick={loadNodes}>
              {t('bridge.refresh', 'Refresh')}
            </button>
          </div>
        )}

        {showForm && (
          <div className="bridge-add-form">
            <div className="bridge-field">
              <label htmlFor="bridge-add-name">{t('bridge.name', 'Name')}</label>
              <input id="bridge-add-name" name="bridge-add-name" value={addName} onChange={e => setAddName(e.target.value)} placeholder={t('bridge.namePlaceholder', 'Gaming PC')} />
            </div>
            <div className="bridge-field">
              <label htmlFor="bridge-add-url">{t('bridge.bridgeUrl', 'Bridge URL')}</label>
              <input id="bridge-add-url" name="bridge-add-url" value={addUrl} onChange={e => { setAddUrl(e.target.value); setTestResult(null); }}
                placeholder={t('bridge.bridgeUrlPlaceholder', 'https://192.168.1.100:7871')} />
            </div>
            <div className="bridge-field">
              <label htmlFor="bridge-add-apikey">{t('bridge.apiKey', 'API Key')}</label>
              <input id="bridge-add-apikey" name="bridge-add-apikey" value={addApiKey} onChange={e => setAddApiKey(e.target.value)}
                placeholder={t('bridge.apiKeyPlaceholder', 'sk-bridge-…')} />
            </div>

            {testResult && (
              <div className={`bridge-test-result ${testResult.reachable ? 'bridge-test-result--ok' : 'bridge-test-result--fail'}`}>
                {testResult.reachable
                  ? `✓ Online  ${testResult.latency_ms}ms${testResult.version ? `  v${testResult.version}` : ''}`
                  : `✗ Unreachable — ${testResult.error}`}
              </div>
            )}

            <div className="bridge-actions">
              <button className="bridge-btn" onClick={handleTest} disabled={isTesting || !addUrl.trim()}>
                {isTesting ? t('bridge.testing', 'Testing…') : t('bridge.testConnection', 'Test Connection')}
              </button>
              <button className="bridge-btn bridge-btn--primary" onClick={handleAdd} disabled={isAdding}>
                {isAdding ? t('bridge.saving', 'Saving…') : t('bridge.saveNode', 'Save Node')}
              </button>
              <button className="bridge-btn" onClick={() => { setShowForm(false); setTestResult(null); setError(null); }}>
                {t('bridge.cancel', 'Cancel')}
              </button>
            </div>
            {error && <div className="bridge-notice bridge-notice--error">{error}</div>}
          </div>
        )}

        <div className="bridge-nodes-list">
          {nodes.length === 0 && !showForm && (
            <div className="bridge-empty">
              {t('bridge.noRemoteNodes', 'No remote bridge nodes.')}<br />
              {t('bridge.noRemoteNodesHint', 'Start')} <code>more-ai-bridge.exe</code> {t('bridge.noRemoteNodesHint2', 'on another machine, then add it here.')}
            </div>
          )}

          {nodes.map(node => (
            <div key={node.id} className="bridge-node-card">
              <div className="bridge-node-top">
                <span className={`bridge-dot bridge-dot--${node.status}`} />
                <span className="bridge-node-name">{node.name}</span>
                {node.latency_ms !== null && (
                  <span className="bridge-node-latency" style={{ color: latencyColor(node.latency_ms) }}>
                    {node.latency_ms}ms
                  </span>
                )}
              </div>
              <div className="bridge-node-url">{node.url}</div>
              <div className="bridge-node-url" style={{ color: 'var(--text-tertiary)' }}>
                {t('bridge.key', 'Key:')} {keyHint(node.api_key)}
              </div>
              <div className="bridge-node-actions">
                <button className="bridge-btn bridge-btn--sm"
                  onClick={() => handleRefresh(node.id)}
                  disabled={refreshingId === node.id}>
                  {refreshingId === node.id ? '…' : t('bridge.probe', 'Probe')}
                </button>
                <button className="bridge-btn bridge-btn--sm"
                  onClick={() => copyText(node.url)}>
                  {t('bridge.copyUrl', 'Copy URL')}
                </button>
                <button className="bridge-btn bridge-btn--sm"
                  onClick={() => copyText(node.api_key)}>
                  {t('bridge.copyKey', 'Copy Key')}
                </button>
                <button className="bridge-btn bridge-btn--sm bridge-btn--danger"
                  onClick={() => handleRemove(node.id)}>
                  {t('bridge.remove', 'Remove')}
                </button>
              </div>
            </div>
          ))}
        </div>

        <div className="bridge-divider" />
        <p style={{ fontSize: 'var(--font-size-xs)', color: 'var(--text-tertiary)', margin: 0 }}>
          Remote nodes connect via HTTPS (self-signed cert). Add the URL and key displayed by
          the remote bridge. Use the node URL as the base URL when adding a custom model in
          the Model Registry.
        </p>
      </div>
    </div>
  );
}

// ── Root ──────────────────────────────────────────────────────────────────────

export default function BridgeWorkspace() {
  const { t } = useTranslation();
  return (
    <div className="bridge-workspace">
      <div className="bridge-header">
        <div className="bridge-header-icon">🔗</div>
        <div className="bridge-header-text">
          <h2>{t('bridge.title', 'Bridge Agent')}</h2>
          <p>{t('bridge.subtitle', 'Distributed compute — turn any machine into an OpenAI-compatible relay node')}</p>
        </div>
      </div>
      <div className="bridge-body">
        <LocalBridgePanel />
        <RemoteNodesPanel />
      </div>
    </div>
  );
}

