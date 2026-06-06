// Intentionally retained: dormant component pending future phase.
// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useRef, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from '../i18n';
import './ExecutionModePicker.css';

interface ExecMode {
  id: string;
  label: string;
  icon: string;
  desc: string;
}

export default function ExecutionModePicker() {
  const { t } = useTranslation();
  const [activeModeId, setActiveModeId] = useState<string>('private');

  const MODES: ExecMode[] = [
    { id: 'private', label: t('execMode.private.label', 'Private Mode'), icon: '??', desc: t('execMode.private.desc', 'All execution forced local. No network calls permitted.') },
    { id: 'hybrid', label: t('execMode.hybrid.label', 'Hybrid Mode'), icon: '??', desc: t('execMode.hybrid.desc', 'Local for sensitive data. Cloud for standard data.') },
    { id: 'performance', label: t('execMode.performance.label', 'Performance Mode'), icon: '?', desc: t('execMode.performance.desc', 'Best available model (cloud or local) for fastest speed.') },
    { id: 'governed', label: t('execMode.governed.label', 'Governed Mode'), icon: '???', desc: t('execMode.governed.desc', 'Every call logged, hash-traced, and budgeted strictly.') },
  ];
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    invoke<string>('get_execution_mode').then(setActiveModeId).catch(console.error);

    const handler = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  const handleSelect = async (id: string) => {
    try {
      await invoke('set_execution_mode', { mode: id });
      setActiveModeId(id);
    } catch (e) {
      console.error(e);
    } finally {
      setIsOpen(false);
    }
  };

  const activeMode = MODES.find(m => m.id === activeModeId) || MODES[0];

  return (
    <div className="exec-mode-picker-container" ref={containerRef}>
      <button className="exec-mode-picker-btn" onClick={() => setIsOpen(!isOpen)}>
        <span className="exec-mode-picker-btn-icon">{activeMode.icon}</span>
        <span className="exec-mode-picker-btn-label">{activeMode.label}</span>
        <span className="exec-mode-picker-btn-chevron">?</span>
      </button>

      {isOpen && (
        <div className="exec-mode-dropdown">
          {MODES.map(m => (
            <button
              key={m.id}
              className={`exec-mode-item ${m.id === activeModeId ? 'exec-mode-item--active' : ''}`}
              onClick={() => handleSelect(m.id)}
            >
              <div className="exec-mode-item-name">
                <span>{m.icon}</span> {m.label}
              </div>
              <div className="exec-mode-item-desc">{m.desc}</div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
