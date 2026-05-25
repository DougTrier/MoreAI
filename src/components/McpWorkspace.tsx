// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * McpWorkspace.tsx — Phase 19B MCP Server Integration
 * ====================================================
 * Left: MCP connection registry — add/test/remove MCP servers.
 * Right: Tool explorer — list tools from a selected server and call them.
 */

import { useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import './McpWorkspace.css';
import { useTranslation } from '../i18n';

// ── Types ─────────────────────────────────────────────────────────────────────

interface McpConnection {
  id:            string;
  name:          string;
  url:           string;
  auth_type:     string;
  auth_token:    string | null;
  allowed_tools: string;
  active:        boolean;
  created_at:    string;
}

interface McpTool {
  name:         string;
  description:  string | null;
  input_schema: object | null;
}

interface McpTestResult {
  reachable:   boolean;
  server_name: string | null;
  server_ver:  string | null;
  tool_count:  number | null;
  latency_ms:  number;
  error:       string | null;
}

interface McpCallResult {
  content:  unknown;
  is_error: boolean;
}

// ── Connection Card ───────────────────────────────────────────────────────────

function ConnectionCard({
  conn,
  selected,
  onSelect,
  onRemove,
  onToggle,
}: {
  conn:     McpConnection;
  selected: boolean;
  onSelect: () => void;
  onRemove: () => void;
  onToggle: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      className={`mcp-conn-card ${selected ? 'mcp-conn-card--selected' : ''}`}
      onClick={onSelect}
    >
      <div className="mcp-conn-top">
        <span className={`mcp-dot ${conn.active ? 'mcp-dot--active' : 'mcp-dot--inactive'}`} />
        <span className="mcp-conn-name">{conn.name}</span>
      </div>
      <div className="mcp-conn-url">{conn.url}</div>
      <div className="mcp-conn-meta">
        <span className={`mcp-badge ${conn.auth_type === 'none' ? 'mcp-badge--none' : ''}`}>
          {conn.auth_type}
        </span>
      </div>
      <div className="mcp-conn-actions" onClick={e => e.stopPropagation()}>
        <button className="mcp-btn mcp-btn--sm" onClick={onToggle}>
          {conn.active ? t('mcp.disable', 'Disable') : t('mcp.enable', 'Enable')}
        </button>
        <button className="mcp-btn mcp-btn--sm mcp-btn--danger" onClick={onRemove}>
          {t('mcp.remove', 'Remove')}
        </button>
      </div>
    </div>
  );
}

// ── Add Connection Form ───────────────────────────────────────────────────────

function AddConnectionForm({
  onSave,
  onCancel,
}: {
  onSave:   (conn: McpConnection) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [name, setName]           = useState('');
  const [url, setUrl]             = useState('');
  const [authType, setAuthType]   = useState<'none' | 'bearer' | 'api_key'>('none');
  const [authToken, setAuthToken] = useState('');
  const [allowedTools, setAllowedTools] = useState('');
  const [testResult, setTestResult] = useState<McpTestResult | null>(null);
  const [isTesting, setIsTesting]   = useState(false);
  const [isSaving, setIsSaving]     = useState(false);
  const [error, setError]           = useState<string | null>(null);

  const handleTest = async () => {
    if (!url.trim()) return;
    setIsTesting(true);
    setTestResult(null);
    try {
      const r = await invoke<McpTestResult>('test_mcp_connection', {
        url: url.trim(),
        authType,
        authToken: authToken.trim() || null,
      });
      setTestResult(r);
    } catch (e) {
      setTestResult({ reachable: false, server_name: null, server_ver: null, tool_count: null, latency_ms: 0, error: String(e) });
    } finally {
      setIsTesting(false);
    }
  };

  const handleSave = async () => {
    if (!name.trim() || !url.trim()) {
      setError(t('mcp.nameUrlRequired', 'Name and URL are required'));
      return;
    }
    setError(null);
    setIsSaving(true);
    try {
      const tools = allowedTools.split(',').map(s => s.trim()).filter(Boolean);
      const conn = await invoke<McpConnection>('add_mcp_connection', {
        name: name.trim(),
        url: url.trim(),
        authType,
        authToken: authToken.trim() || null,
        allowedTools: tools,
      });
      onSave(conn);
    } catch (e) {
      setError(String(e));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="mcp-add-form">
      <div className="mcp-field">
        <label>{t('mcp.name', 'Name')}</label>
        <input value={name} onChange={e => setName(e.target.value)} placeholder={t('mcp.namePlaceholder', 'GitHub MCP')} />
      </div>
      <div className="mcp-field">
        <label>{t('mcp.serverUrl', 'Server URL')}</label>
        <input value={url} onChange={e => { setUrl(e.target.value); setTestResult(null); }}
          placeholder={t('mcp.serverUrlPlaceholder', 'http://localhost:3000/mcp')} />
      </div>
      <div className="mcp-field">
        <label>{t('mcp.authType', 'Auth Type')}</label>
        <select value={authType} onChange={e => setAuthType(e.target.value as typeof authType)}>
          <option value="none">{t('mcp.authNone', 'None')}</option>
          <option value="bearer">{t('mcp.authBearer', 'Bearer Token')}</option>
          <option value="api_key">{t('mcp.authApiKey', 'API Key (x-api-key)')}</option>
        </select>
      </div>
      {authType !== 'none' && (
        <div className="mcp-field">
          <label>{authType === 'bearer' ? t('mcp.bearerToken', 'Bearer Token') : t('mcp.apiKey', 'API Key')}</label>
          <input value={authToken} onChange={e => setAuthToken(e.target.value)} type="password" />
        </div>
      )}
      <div className="mcp-field">
        <label>{t('mcp.allowedTools', 'Allowed tools (comma-separated, blank = all)')}</label>
        <input value={allowedTools} onChange={e => setAllowedTools(e.target.value)}
          placeholder={t('mcp.allowedToolsPlaceholder', 'read_file, write_file')} />
      </div>

      {testResult && (
        <div className={`mcp-test-result ${testResult.reachable ? 'mcp-test-result--ok' : 'mcp-test-result--fail'}`}>
          {testResult.reachable
            ? `✓ ${testResult.server_name ?? 'MCP Server'}${testResult.server_ver ? ` v${testResult.server_ver}` : ''}  ${testResult.tool_count != null ? `${testResult.tool_count} tools` : ''}  ${testResult.latency_ms}ms`
            : `✗ ${testResult.error}`}
        </div>
      )}

      {error && <div className="mcp-notice mcp-notice--error">{error}</div>}

      <div className="mcp-actions">
        <button className="mcp-btn" onClick={handleTest} disabled={isTesting || !url.trim()}>
          {isTesting ? t('mcp.testing', 'Testing…') : t('mcp.test', 'Test')}
        </button>
        <button className="mcp-btn mcp-btn--primary" onClick={handleSave} disabled={isSaving}>
          {isSaving ? t('mcp.saving', 'Saving…') : t('mcp.save', 'Save')}
        </button>
        <button className="mcp-btn" onClick={onCancel}>{t('mcp.cancel', 'Cancel')}</button>
      </div>
    </div>
  );
}

// ── Tool Card ─────────────────────────────────────────────────────────────────

function ToolCard({ tool, onCall }: { tool: McpTool; onCall: (name: string) => void }) {
  const { t } = useTranslation();
  return (
    <div className="mcp-tool-card">
      <div className="mcp-tool-name">{tool.name}</div>
      {tool.description && <div className="mcp-tool-desc">{tool.description}</div>}
      <div className="mcp-actions" style={{ marginTop: 'auto' }}>
        <button className="mcp-btn mcp-btn--sm mcp-btn--primary" onClick={() => onCall(tool.name)}>
          {t('mcp.call', 'Call')}
        </button>
      </div>
    </div>
  );
}

// ── Tool Explorer ─────────────────────────────────────────────────────────────

function ToolExplorer({ conn }: { conn: McpConnection | null }) {
  const { t } = useTranslation();
  const [tools, setTools]           = useState<McpTool[]>([]);
  const [loading, setLoading]       = useState(false);
  const [callingTool, setCallingTool] = useState<string | null>(null);
  const [callArgs, setCallArgs]     = useState('{}');
  const [callResult, setCallResult] = useState<string | null>(null);
  const [callIsError, setCallIsError] = useState(false);
  const [loadError, setLoadError]   = useState<string | null>(null);
  const [serverInfo, setServerInfo] = useState<{ name?: string; ver?: string } | null>(null);

  const loadTools = useCallback(async () => {
    if (!conn) return;
    setLoading(true);
    setLoadError(null);
    setTools([]);
    setServerInfo(null);
    try {
      // Get server info via test
      const info = await invoke<McpTestResult>('test_mcp_connection', {
        url: conn.url,
        authType: conn.auth_type,
        authToken: conn.auth_token,
      });
      if (info.reachable) {
        setServerInfo({ name: info.server_name ?? undefined, ver: info.server_ver ?? undefined });
      }
      const list = await invoke<McpTool[]>('list_mcp_tools', {
        url: conn.url,
        authType: conn.auth_type,
        authToken: conn.auth_token,
      });
      setTools(list);
    } catch (e) {
      setLoadError(String(e));
    } finally {
      setLoading(false);
    }
  }, [conn]);

  useEffect(() => {
    setTools([]);
    setCallingTool(null);
    setCallResult(null);
    setServerInfo(null);
    setLoadError(null);
    if (conn) loadTools();
  }, [conn, loadTools]);

  const handleCall = async () => {
    if (!conn || !callingTool) return;
    let parsed: unknown;
    try { parsed = JSON.parse(callArgs); }
    catch { setCallResult(t('mcp.invalidJson', 'Invalid JSON arguments')); setCallIsError(true); return; }

    setCallResult(null);
    setCallIsError(false);
    try {
      // AUDIT-CRIT-003: Pass connection_id only — backend fetches URL/auth from DB
      // and enforces the allowed_tools list. Do not send credentials over IPC.
      const r = await invoke<McpCallResult>('call_mcp_tool', {
        connectionId: conn.id,
        toolName: callingTool,
        arguments: parsed,
      });
      setCallResult(JSON.stringify(r.content, null, 2));
      setCallIsError(r.is_error);
    } catch (e) {
      setCallResult(String(e));
      setCallIsError(true);
    }
  };

  if (!conn) {
    return (
      <div className="mcp-tools-empty">
        <span className="mcp-tools-empty-icon">🔌</span>
        <span>{t('mcp.selectConnection', 'Select a connection to explore its tools')}</span>
      </div>
    );
  }

  return (
    <div className="mcp-tools-col">
      {serverInfo && (
        <div className="mcp-server-info">
          <span className="mcp-server-info-name">{serverInfo.name ?? conn.name}</span>
          {serverInfo.ver && <span className="mcp-server-info-ver">v{serverInfo.ver}</span>}
          <button className="mcp-btn mcp-btn--sm" onClick={loadTools} disabled={loading}
            style={{ marginLeft: 'auto' }}>
            {loading ? t('mcp.loading', 'Loading…') : t('mcp.reload', 'Reload')}
          </button>
        </div>
      )}

      <div className="mcp-tools-body">
        {loadError && <div className="mcp-notice mcp-notice--error">{loadError}</div>}

        {!loading && !loadError && tools.length === 0 && (
          <div className="mcp-empty-list">{t('mcp.noToolsFound', 'No tools found on this server.')}</div>
        )}

        {tools.length > 0 && (
          <>
            <div className="mcp-tools-grid">
              {tools.map(toolItem => (
                <ToolCard key={toolItem.name} tool={toolItem} onCall={name => {
                  setCallingTool(name);
                  setCallArgs('{}');
                  setCallResult(null);
                }} />
              ))}
            </div>

            {callingTool && (
              <div className="mcp-call-panel">
                <div className="mcp-call-panel-header">
                  <h4>{callingTool}</h4>
                  <button className="mcp-btn mcp-btn--sm" onClick={() => { setCallingTool(null); setCallResult(null); }}>
                    {t('mcp.close', '✕ Close')}
                  </button>
                </div>
                <div className="mcp-call-body">
                  <div className="mcp-field">
                    <label>{t('mcp.argumentsJson', 'Arguments (JSON)')}</label>
                    <textarea
                      className="mcp-call-textarea"
                      value={callArgs}
                      onChange={e => setCallArgs(e.target.value)}
                      rows={4}
                      spellCheck={false}
                    />
                  </div>
                  <div className="mcp-actions">
                    <button className="mcp-btn mcp-btn--primary" onClick={handleCall}>
                      {t('mcp.runTool', 'Run Tool')}
                    </button>
                  </div>
                  {callResult !== null && (
                    <pre className={`mcp-call-result ${callIsError ? 'mcp-call-result--error' : ''}`}>
                      {callResult}
                    </pre>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

// ── Root ──────────────────────────────────────────────────────────────────────

export default function McpWorkspace() {
  const { t } = useTranslation();
  const [connections, setConnections] = useState<McpConnection[]>([]);
  const [selectedId, setSelectedId]   = useState<string | null>(null);
  const [showAdd, setShowAdd]         = useState(false);

  const loadConnections = useCallback(async () => {
    try {
      const list = await invoke<McpConnection[]>('list_mcp_connections');
      setConnections(list);
    } catch { /* ignore */ }
  }, []);

  useEffect(() => { loadConnections(); }, [loadConnections]);

  const handleRemove = async (id: string) => {
    try {
      await invoke('remove_mcp_connection', { id });
      setConnections(prev => prev.filter(c => c.id !== id));
      if (selectedId === id) setSelectedId(null);
    } catch { /* ignore */ }
  };

  const handleToggle = async (id: string, active: boolean) => {
    try {
      await invoke('toggle_mcp_connection', { id, active: !active });
      setConnections(prev => prev.map(c => c.id === id ? { ...c, active: !active } : c));
    } catch { /* ignore */ }
  };

  const selectedConn = connections.find(c => c.id === selectedId) ?? null;

  return (
    <div className="mcp-workspace">
      <div className="mcp-header">
        <div className="mcp-header-icon">🔌</div>
        <div className="mcp-header-text">
          <h2>{t('mcp.mcpServers', 'MCP Servers')}</h2>
          <p>{t('mcp.mcpDescription', 'Model Context Protocol — connect your agents to external tools and data sources')}</p>
        </div>
      </div>

      <div className="mcp-body">
        {/* Left — connections */}
        <div className="mcp-connections-col">
          <div className="mcp-col-header">
            <h3>{t('mcp.connections', 'Connections')} ({connections.length})</h3>
            <button className="mcp-btn mcp-btn--sm mcp-btn--primary"
              onClick={() => setShowAdd(v => !v)}>
              {showAdd ? '✕' : t('mcp.addConnection', '+ Add')}
            </button>
          </div>

          <div className="mcp-connections-list">
            {showAdd && (
              <AddConnectionForm
                onSave={conn => {
                  setConnections(prev => [conn, ...prev]);
                  setShowAdd(false);
                  setSelectedId(conn.id);
                }}
                onCancel={() => setShowAdd(false)}
              />
            )}

            {connections.length === 0 && !showAdd && (
              <div className="mcp-empty-list">
                {t('mcp.noServersConfigured', 'No MCP servers configured.')}<br />
                {t('mcp.addServerHint', 'Add a server to browse its tools.')}
              </div>
            )}

            {connections.map(conn => (
              <ConnectionCard
                key={conn.id}
                conn={conn}
                selected={selectedId === conn.id}
                onSelect={() => setSelectedId(conn.id === selectedId ? null : conn.id)}
                onRemove={() => handleRemove(conn.id)}
                onToggle={() => handleToggle(conn.id, conn.active)}
              />
            ))}
          </div>

          <div style={{ padding: 'var(--space-3) var(--space-4)', borderTop: '1px solid var(--border-subtle)' }}>
            <p style={{ fontSize: 'var(--font-size-xs)', color: 'var(--text-tertiary)', margin: 0 }}>
              {t('mcp.footerNote', 'MCP (Model Context Protocol) connects AI agents to external tools — PostgreSQL, GitHub, Slack, filesystem, web search, and 2,000+ community servers. Credentials stored locally.')}
            </p>
          </div>
        </div>

        {/* Right — tool explorer */}
        <ToolExplorer conn={selectedConn} />
      </div>
    </div>
  );
}

