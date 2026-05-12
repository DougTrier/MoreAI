// Copyright © 2026 Doug Trier / Trier OS. MIT License.

import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from '../i18n';

export interface Connector {
  id: string;
  name: string;
  base_url: string;
  auth_type: string;
  credential_key_ref: string;
  headers_json: string;
  created_at: string;
}

export interface ConnectorCallResult {
  id: string;
  connector_id: string;
  method: string;
  path: string;
  payload_json: string;
  response_status: number;
  response_json: string;
  called_at: string;
}

export default function ConnectorWorkspace() {
  const { t } = useTranslation();
  const [connectors, setConnectors] = useState<Connector[]>([]);

  // Create form
  const [name, setName] = useState('');
  const [baseUrl, setBaseUrl] = useState('https://');
  const [authType, setAuthType] = useState('bearer');
  const [credRef, setCredRef] = useState('');
  const [headersJson, setHeadersJson] = useState('{}');

  // Test form
  const [testConnectorId, setTestConnectorId] = useState('');
  const [method, setMethod] = useState('GET');
  const [path, setPath] = useState('');
  const [payloadJson, setPayloadJson] = useState('');
  const [testResult, setTestResult] = useState<ConnectorCallResult | null>(null);

  useEffect(() => {
    loadConnectors();
  }, []);

  const loadConnectors = async () => {
    try {
      const data = await invoke<Connector[]>('list_connectors');
      setConnectors(data);
      if (data.length > 0 && !testConnectorId) {
        setTestConnectorId(data[0].id);
      }
    } catch (e) {
      console.error(e);
    }
  };

  const handleCreate = async () => {
    try {
      await invoke('create_connector', {
        name,
        baseUrl,
        authType,
        credentialKeyRef: credRef,
        headersJson
      });
      setName('');
      setBaseUrl('https://');
      setCredRef('');
      setHeadersJson('{}');
      loadConnectors();
    } catch (e) {
      alert(`Failed to create connector: ${e}`);
    }
  };

  const handleDelete = async (id: string) => {
    if (!confirm('Are you sure?')) return;
    try {
      await invoke('delete_connector', { connectorId: id });
      if (testConnectorId === id) setTestConnectorId('');
      loadConnectors();
    } catch (e) {
      alert(`Failed to delete connector: ${e}`);
    }
  };

  const handleTest = async () => {
    if (!testConnectorId) return;
    setTestResult(null);
    try {
      const res = await invoke<ConnectorCallResult>('test_connector', {
        connectorId: testConnectorId,
        method,
        path,
        payloadJson
      });
      setTestResult(res);
    } catch (e) {
      alert(`Test failed: ${e}`);
    }
  };

  return (
    <div style={{ padding: '20px', color: 'var(--color-text-primary)' }}>
      <h2>{t('connector.title', 'Third-Party Connectors')}</h2>
      <p style={{ color: 'var(--color-text-secondary)', marginBottom: '20px' }}>
        {t('connector.desc', 'Configure and test outbound HTTPS connections. Credentials securely proxy via the OS Vault.')}
      </p>

      <div style={{ display: 'flex', gap: '20px' }}>
        {/* Left Col: Setup & List */}
        <div style={{ flex: 1 }}>
          <div style={{ background: 'var(--color-bg-elevated)', padding: '15px', borderRadius: '8px', marginBottom: '20px' }}>
            <h3>{t('connector.createTitle', 'Create Connector')}</h3>
            <div style={{ display: 'grid', gap: '10px' }}>
              <input value={name} onChange={e => setName(e.target.value)} placeholder={t('connector.namePlaceholder', 'Name (e.g. Jira API)')} style={inputStyle} />
              <input value={baseUrl} onChange={e => setBaseUrl(e.target.value)} placeholder={t('connector.urlPlaceholder', 'Base URL (must be https://)')} style={inputStyle} />
              <select value={authType} onChange={e => setAuthType(e.target.value)} style={inputStyle}>
                <option value="none">{t('connector.authNone', 'No Auth')}</option>
                <option value="bearer">{t('connector.authBearer', 'Bearer Token')}</option>
                <option value="basic">{t('connector.authBasic', 'Basic Auth')}</option>
                <option value="header">{t('connector.authHeader', 'Custom Header')}</option>
              </select>
              <input value={credRef} onChange={e => setCredRef(e.target.value)} placeholder={t('connector.credRefPlaceholder', 'Credential Key Ref (from keys.db)')} style={inputStyle} />
              <textarea value={headersJson} onChange={e => setHeadersJson(e.target.value)} placeholder={t('connector.headersPlaceholder', "Headers JSON (e.g. {'Content-Type':'application/json'})")} style={{ ...inputStyle, height: '60px' }} />
              <button onClick={handleCreate} style={btnStyle}>{t('connector.saveConnector', 'Save Connector')}</button>
            </div>
          </div>

          <div style={{ background: 'var(--color-bg-elevated)', padding: '15px', borderRadius: '8px' }}>
            <h3>{t('connector.listTitle', 'Configured Connectors')}</h3>
            {connectors.length === 0 ? <p style={{ color: 'var(--color-text-dim)' }}>{t('connector.noConnectors', 'No connectors found.')}</p> : (
              <ul style={{ listStyle: 'none', padding: 0 }}>
                {connectors.map(c => (
                  <li key={c.id} style={{ display: 'flex', justifyContent: 'space-between', padding: '10px', background: 'rgba(255,255,255,0.05)', marginBottom: '5px', borderRadius: '4px' }}>
                    <div>
                      <strong>{c.name}</strong> <span style={{ color: 'var(--color-text-dim)', fontSize: '0.8rem' }}>({c.auth_type})</span>
                      <div style={{ fontSize: '0.8rem', color: 'var(--color-text-secondary)' }}>{c.base_url}</div>
                    </div>
                    <button onClick={() => handleDelete(c.id)} style={{ background: 'red', color: 'white', border: 'none', borderRadius: '4px', cursor: 'pointer', padding: '4px 8px' }}>{t('connector.deleteBtn', 'Delete')}</button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        {/* Right Col: Testing */}
        <div style={{ flex: 1 }}>
          <div style={{ background: 'var(--color-bg-elevated)', padding: '15px', borderRadius: '8px', marginBottom: '20px' }}>
            <h3>{t('connector.testTitle', 'Test Connector')}</h3>
            <div style={{ display: 'grid', gap: '10px' }}>
              <select value={testConnectorId} onChange={e => setTestConnectorId(e.target.value)} style={inputStyle}>
                <option value="">{t('connector.selectConnector', '-- Select Connector --')}</option>
                {connectors.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
              <select value={method} onChange={e => setMethod(e.target.value)} style={inputStyle}>
                <option value="GET">GET</option>
                <option value="POST">POST</option>
                <option value="PUT">PUT</option>
                <option value="PATCH">PATCH</option>
                <option value="DELETE">DELETE</option>
              </select>
              <input value={path} onChange={e => setPath(e.target.value)} placeholder={t('connector.pathPlaceholder', 'Path (e.g. /api/v1/users)')} style={inputStyle} />
              {(method === 'POST' || method === 'PUT' || method === 'PATCH') && (
                <textarea value={payloadJson} onChange={e => setPayloadJson(e.target.value)} placeholder={t('connector.payloadPlaceholder', 'Payload JSON')} style={{ ...inputStyle, height: '80px' }} />
              )}
              <button onClick={handleTest} disabled={!testConnectorId} style={btnStyle}>{t('connector.runRequest', 'Run Request')}</button>
            </div>
          </div>

          {testResult && (
            <div style={{ background: 'var(--color-bg-elevated)', padding: '15px', borderRadius: '8px' }}>
              <h3>{t('connector.responseTitle', 'Response')}</h3>
              <div style={{ marginBottom: '10px' }}>
                <span style={{ padding: '4px 8px', borderRadius: '4px', background: testResult.response_status < 400 ? 'green' : 'red', color: 'white' }}>
                  {t('connector.statusLabel', 'Status:')} {testResult.response_status}
                </span>
              </div>
              <pre style={{ background: 'rgba(255,255,255,0.05)', padding: '10px', borderRadius: '4px', overflowX: 'auto', whiteSpace: 'pre-wrap', maxHeight: '300px' }}>
                {testResult.response_json}
              </pre>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

const inputStyle = {
  width: '100%',
  padding: '8px',
  background: 'var(--color-bg-input)',
  color: 'white',
  border: '1px solid var(--color-border)',
  borderRadius: '4px',
};

const btnStyle = {
  padding: '8px 16px',
  background: 'var(--color-accent)',
  color: 'white',
  border: 'none',
  borderRadius: '4px',
  cursor: 'pointer',
};
