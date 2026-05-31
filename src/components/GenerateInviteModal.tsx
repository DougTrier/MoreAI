// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Copy, CheckCircle2 } from 'lucide-react';
import './AddEditModelModal.css';
import { useTranslation } from '../i18n';

interface Props {
  onClose: () => void;
}

export default function GenerateInviteModal({ onClose }: Props) {
  const { t } = useTranslation();
  const generateRandomToken = () => 'sk-bridge-' + Math.random().toString(36).substring(2, 15) + Math.random().toString(36).substring(2, 15);
  
  const [connectionMode, setConnectionMode] = useState<'local' | 'remote'>('local');
  const [endpoint, setEndpoint] = useState('https://localhost:8443');
  const [fingerprint] = useState('a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6q7r8s9t0u1v2w3x4y5z6a7b8c9d0e1f2');
  const [displayName, setDisplayName] = useState('');
  const [token, setToken] = useState(generateRandomToken());
  const [allowedModels, setAllowedModels] = useState('local_llm');
  const [inviteUri, setInviteUri] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const maskString = (str: string) => {
    if (str.length <= 8) return '****';
    return `${str.substring(0, 4)}...${str.substring(str.length - 4)}`;
  };

  // Close on Escape
  useEffect(() => {
    const handler = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [onClose]);

  const handleGenerate = async () => {
    setError(null);
    if (!endpoint.trim()) return setError(t('geninvite.err_endpoint', 'Endpoint URL is required.'));
    if (!fingerprint.trim()) return setError(t('geninvite.err_fingerprint', 'TLS Fingerprint is required.'));
    if (!displayName.trim()) return setError(t('geninvite.err_display_name', 'Display name is required.'));
    if (!token.trim()) return setError(t('geninvite.err_token', 'Bearer token is required.'));

    try {
      const modelsList = allowedModels.split(',').map(s => s.trim()).filter(s => s.length > 0);
      const uri = await invoke<string>('generate_bridge_invite', {
        endpoint: endpoint.trim(),
        fingerprint: fingerprint.trim(),
        displayName: displayName.trim(),
        token: token.trim(),
        allowedModels: modelsList.length > 0 ? modelsList : null,
      });
      setInviteUri(uri);
    } catch (e) {
      setError(String(e));
    }
  };

  const handleRotate = () => {
    setToken(generateRandomToken());
    setInviteUri(null); // Require regenerating the invite
  };

  const copyToClipboard = async () => {
    if (!inviteUri) return;
    try {
      await navigator.clipboard.writeText(inviteUri);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (_err) {
      setError(t('geninvite.err_clipboard', 'Failed to copy to clipboard'));
    }
  };

  return (
    <div className="modal-overlay">
      <div className="modal-card">
        <div className="modal-header">
          <h3>{t('geninvite.title', 'Generate Bridge Invite')}</h3>
          <button className="modal-close" onClick={onClose} aria-label={t('geninvite.close', 'Close modal')}>×</button>
        </div>

        <div className="modal-body">
          <div className="modal-message info-message" style={{marginBottom: '1rem', padding: '0.75rem', backgroundColor: 'rgba(59, 130, 246, 0.1)', border: '1px solid #3b82f6', borderRadius: '4px'}}>
            <p style={{margin: 0, fontSize: '0.85rem'}}>
              <strong>{t('geninvite.p2p_title', 'P2P Friend Share:')}</strong> {t('geninvite.p2p_desc', 'Create an invite to share your local compute. Only models allowed here can be used by your friend. Your raw API keys are never shared.')}
            </p>
          </div>

          {error && <div className="modal-message error-message">{error}</div>}

          {!inviteUri ? (
            <div className="form-grid">
              <div style={{display: 'flex', flexDirection: 'column', gap: '0.5rem', marginBottom: '1rem'}}>
                <label style={{marginBottom: 0}}>{t('geninvite.connection_mode', 'Connection Mode')}</label>
                <label style={{display: 'flex', alignItems: 'center', gap: '0.5rem', fontWeight: 'normal'}}>
                  <input 
                    type="radio" 
                    name="connectionMode" 
                    checked={connectionMode === 'local'} 
                    onChange={() => {
                      setConnectionMode('local');
                      setEndpoint('https://localhost:8443');
                    }}
                  />
                  {t('geninvite.local_lan', 'Local / LAN')}
                  <input type="text" readOnly value="https://localhost:8443" style={{flex: 1, backgroundColor: 'var(--bg-secondary)', color: 'var(--text-muted)'}} />
                </label>
                <label style={{display: 'flex', alignItems: 'center', gap: '0.5rem', fontWeight: 'normal'}}>
                  <input
                    type="radio"
                    name="connectionMode"
                    checked={connectionMode === 'remote'}
                    onChange={() => {
                      setConnectionMode('remote');
                      setEndpoint('');
                    }}
                  />
                  {t('geninvite.remote_internet', 'Remote / Internet')}
                  <input
                    type="text"
                    value={connectionMode === 'remote' ? endpoint : ''}
                    onChange={e => setEndpoint(e.target.value)}
                    placeholder={t('geninvite.remote_placeholder', 'https://<enter-public-endpoint>:8443')}
                    disabled={connectionMode === 'local'}
                    style={{flex: 1}}
                  />
                </label>

                {connectionMode === 'remote' && (
                  <div className="modal-message warning-message" style={{marginTop: '0.5rem', padding: '0.75rem', backgroundColor: 'rgba(245, 158, 11, 0.1)', border: '1px solid #f59e0b', borderRadius: '4px'}}>
                    <p style={{margin: 0, fontSize: '0.85rem', color: '#b45309'}}>
                      <strong>{t('geninvite.internet_warning_title', '⚠️ Internet sharing requires:')}</strong>
                      <ul style={{margin: '0.5rem 0 0 0', paddingLeft: '1.5rem'}}>
                        <li>{t('geninvite.req_port_forward', 'Manual port forwarding')}</li>
                        <li>{t('geninvite.req_public_ip', 'Public IP or DNS')}</li>
                        <li>{t('geninvite.req_tls', 'TLS certificate trust')}</li>
                      </ul>
                      <span style={{display: 'block', marginTop: '0.5rem'}}>{t('geninvite.no_auto_exposure', 'No automatic exposure is performed by More AI.')}</span>
                    </p>
                  </div>
                )}
              </div>

              <label>
                {t('geninvite.tls_fingerprint', 'TLS Cert Fingerprint')}
                <div style={{display: 'flex', gap: '0.5rem', alignItems: 'center'}}>
                  <input type="text" readOnly value={maskString(fingerprint)} style={{flex: 1, backgroundColor: 'var(--bg-secondary)', color: 'var(--text-muted)'}} />
                </div>
              </label>

              <label>
                {t('geninvite.friends_display_name', "Friend's Display Name")}
                <input type="text" value={displayName} onChange={e => setDisplayName(e.target.value)} placeholder={t('geninvite.friends_display_name_placeholder', "E.g., Alice's Access")} />
              </label>

              <label>
                {t('geninvite.bearer_token', 'Bearer Token')}
                <div style={{display: 'flex', gap: '0.5rem', alignItems: 'center'}}>
                  <input type="text" readOnly value={maskString(token)} style={{flex: 1, backgroundColor: 'var(--bg-secondary)', color: 'var(--text-muted)'}} />
                  <button className="btn-secondary" onClick={handleRotate} title={t('geninvite.rotate_title', 'Rotate Token (Revokes previous if used)')}>
                    {t('geninvite.rotate', 'Rotate')}
                  </button>
                </div>
              </label>

              <label>
                {t('geninvite.allowed_models', 'Allowed Models (comma separated)')}
                <input type="text" value={allowedModels} onChange={e => setAllowedModels(e.target.value)} placeholder={t('geninvite.allowed_models_placeholder', 'local_llm')} />
              </label>
            </div>
          ) : (
            <div className="invite-result" style={{display: 'flex', flexDirection: 'column', gap: '1rem'}}>
              <p style={{margin: 0, fontSize: '0.9rem'}}>{t('geninvite.share_link', 'Share this link securely with your friend:')}</p>
              <div style={{display: 'flex', gap: '0.5rem'}}>
                <input type="text" readOnly value={inviteUri} style={{flex: 1, fontFamily: 'monospace', fontSize: '0.8rem'}} />
                <button className="btn-primary" onClick={copyToClipboard} style={{display: 'flex', alignItems: 'center', gap: '0.5rem'}}>
                  {copied ? <CheckCircle2 size={16} /> : <Copy size={16} />}
                  {copied ? t('geninvite.copied', 'Copied!') : t('geninvite.copy', 'Copy')}
                </button>
              </div>
              <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center'}}>
                <span style={{fontSize: '0.8rem', color: 'var(--text-muted)'}}>{t('geninvite.expires', '⏳ Expires in 24h')}</span>
                <button className="btn-secondary" onClick={handleRotate} style={{fontSize: '0.8rem', padding: '0.2rem 0.5rem'}}>
                  {t('geninvite.rotate_token', 'Rotate Token')}
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="modal-footer">
          <button className="btn-secondary" onClick={onClose}>
            {inviteUri ? t('geninvite.close', 'Close') : t('geninvite.cancel', 'Cancel')}
          </button>
          {!inviteUri && (
            <button className="btn-primary" onClick={handleGenerate}>
              {t('geninvite.generate', 'Generate Invite')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
