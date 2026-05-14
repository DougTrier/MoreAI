// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { ModelRecord } from '../types/models';
import './AddEditModelModal.css';
import { useTranslation } from '../i18n';

interface Props {
  onSave: (record: ModelRecord) => void;
  onClose: () => void;
}

export default function ImportInviteModal({ onSave, onClose }: Props) {
  const { t } = useTranslation();
  const [uri, setUri] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Close on Escape
  useEffect(() => {
    const handler = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [onClose]);

  const handleImport = async () => {
    setError(null);
    if (!uri.trim()) return setError(t('importinv.err_empty_uri', 'Please paste a bridge:// URI.'));
    if (!uri.startsWith('bridge://')) return setError(t('importinv.err_invalid_scheme', 'Invalid URI scheme. Must start with bridge://'));

    setSaving(true);
    try {
      const record = await invoke<ModelRecord>('import_bridge_invite', { uri: uri.trim() });
      
      // Auto-test connection on import
      try {
        const testResult = await invoke<{valid_config: boolean, reachable: boolean, error?: string}>('test_model_connection', { id: record.id });
        if (!testResult.reachable) {
          setError(`Import successful, but connection failed: ${testResult.error || 'Unknown error'}`);
          setSaving(false);
          // Wait briefly before saving/closing so user can see the error, or just return and not close?
          // The acceptance criteria says "surface clear error if auth/cert fails"
          // We can delete the model if they want, but let's just show the error and keep the modal open?
          // Or let it succeed but they see the error on the modal.
          // Let's keep the modal open so they can read it, but they can manually close it.
          // Wait, if it's imported, `record` is in DB. We should just pass it to onSave, but maybe let's use a toast or just show error.
          // To be safe, let's just show error, but wait, the prompt says "On import: immediately run test_model_connection, surface clear error if auth/cert fails".
          // If I call onSave(record), the modal closes.
          // I will show the error and NOT close immediately, change button to "Close".
          return; 
        }
      } catch(testErr) {
        setError(`Import successful, but test failed: ${testErr}`);
        setSaving(false);
        return;
      }

      onSave(record);
    } catch (e) {
      setError(String(e));
      setSaving(false);
    }
  };

  return (
    <div className="modal-overlay" data-testid="import-invite-modal">
      <div className="modal-card">
        <div className="modal-header">
          <h3>{t('importinv.title', 'Import Bridge Invite')}</h3>
          <button className="modal-close" onClick={onClose} aria-label={t('importinv.close_modal', 'Close modal')}>×</button>
        </div>

        <div className="modal-body">
          <div className="modal-message info-message" style={{marginBottom: '1rem', padding: '0.75rem', backgroundColor: 'rgba(59, 130, 246, 0.1)', border: '1px solid #3b82f6', borderRadius: '4px'}}>
            <p style={{margin: 0, fontSize: '0.85rem'}}>
              <strong>{t('importinv.safety_note_title', 'Token Safety Note:')}</strong> {t('importinv.safety_note_desc', "You are importing a connection to a friend's bridge. You will only access local or free models they have explicitly authorized. You will never receive their raw API keys, and your prompts are not logged by their Bridge Node.")}
            </p>
          </div>

          {error && <div className="modal-message error-message">{error}</div>}

          <div className="form-grid">
            <label>
              {t('importinv.uri_label', 'Bridge Invite URI')}
              <textarea
                value={uri}
                onChange={e => setUri(e.target.value)}
                placeholder={t('importinv.uri_placeholder', 'bridge://import?endpoint=...')} 
                rows={4}
                style={{resize: 'vertical', fontFamily: 'monospace'}}
              />
            </label>
          </div>
        </div>

        <div className="modal-footer">
          <button className="btn-secondary" onClick={onClose} disabled={saving}>
            {error && error.includes('Import successful') ? t('importinv.close', 'Close') : t('importinv.cancel', 'Cancel')}
          </button>
          {(!error || !error.includes('Import successful')) && (
            <button className="btn-primary" onClick={handleImport} disabled={saving}>
              {saving ? t('importinv.importing', 'Importing...') : t('importinv.import_connect', 'Import Connect')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
