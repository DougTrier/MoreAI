// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import React, { useState, useEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useTranslation } from '../i18n';
import './P2PSharedDocumentEditor.css';

interface P2PDocument {
  doc_id: string;
  session_id: string;
  title: string;
  content: string;
  version: number;
  created_at: string;
  updated_at: string;
}

interface EditorProps {
  sessionId: string;
  docId: string | null;
  onClose: () => void;
}

export const P2PSharedDocumentEditor: React.FC<EditorProps> = ({ sessionId, docId, onClose }) => {
  const { t: _t } = useTranslation();
  const [content, setContent] = useState('');
  const [title, setTitle] = useState('');
  const contentRef = useRef(content);

  useEffect(() => {
    if (docId) {
      // Load document history and get the latest
      invoke<P2PDocument[]>('get_document_versions', { docId })
        .then(versions => {
          if (versions && versions.length > 0) {
            setContent(versions[0].content as string);
            contentRef.current = versions[0].content as string;
            setTitle(versions[0].title as string);
          }
        })
        .catch(console.error);
    }
  }, [docId]);

  useEffect(() => {
    const unlisten = listen<{ session_id: string; file_path: string; changes: number[][] }>('p2p:doc_crdt', async e => {
      if (e.payload.session_id === sessionId && e.payload.file_path === `doc_${docId}`) {
        try {
          await invoke('apply_crdt_change', {
            app: undefined,
            sessionId,
            filePath: e.payload.file_path,
            changes: e.payload.changes
          });
          const newText = await invoke<string>('get_crdt_text', { sessionId, filePath: e.payload.file_path });
          setContent(newText);
          contentRef.current = newText;
        } catch (err) {
          console.error('Failed to sync document crdt', err);
        }
      }
    });
    return () => { unlisten.then(f => f()); };
  }, [sessionId, docId]);

  const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const newVal = e.target.value;
    setContent(newVal);
    contentRef.current = newVal;
    if (docId) {
      invoke<number[][]>('set_crdt_text', { sessionId, filePath: `doc_${docId}`, newText: newVal })
        .then(changes => {
          if (changes.length > 0) {
            invoke('sync_document_change', { docId, sessionId, changes }).catch(console.error);
          }
        })
        .catch(console.error);
    }
  };

  const handleAiAssist = async () => {
    // Generate AI assist text and insert at cursor (or end)
    const assistText = `\n[AI Assist (Local Machine)]: Added automatically synced content.`;
    const newVal = contentRef.current + assistText;
    handleChange({ target: { value: newVal } } as React.ChangeEvent<HTMLTextAreaElement>);
  };

  const handleExportHtml = async () => {
    try {
      const path = await invoke<string>('export_shared_document_html', { docId });
      alert(`Exported HTML to: ${path}`);
    } catch (e) {
      console.error(e);
      alert(`Export failed: ${e}`);
    }
  };

  const handleExportPdf = async () => {
    try {
      const path = await invoke<string>('export_shared_document_pdf', { docId });
      alert(`Exported PDF to: ${path}`);
    } catch (e) {
      console.error(e);
      alert(`Export failed: ${e}`);
    }
  };

  if (!docId) return null;

  return (
    <div className="p2p-shared-doc">
      <div className="doc-header">
        <h3>{title || 'Untitled Document'}</h3>
        <button onClick={onClose} className="close-btn">×</button>
      </div>
      <div className="doc-toolbar">
        <button onClick={handleAiAssist}>✨ AI Assist</button>
        <button onClick={handleExportHtml}>Export HTML</button>
        <button onClick={handleExportPdf}>Export PDF</button>
      </div>
      <textarea
        className="doc-editor"
        value={content}
        onChange={handleChange}
        placeholder="Start co-authoring..."
      />
    </div>
  );
};
