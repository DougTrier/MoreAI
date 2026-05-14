// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * IdeModuleLoader — Dynamic IDE Plugin System
 * ============================================
 * Loads agent-written JS modules from <workspace>/ide-modules/ at runtime.
 * No rebuild required. Hard-refresh picks up new modules.
 *
 * MODULE FORMAT (what agents write):
 *   // ide-modules/my-panel.js
 *   export const metadata = {
 *     id: 'my-panel',
 *     title: 'My Panel',
 *     icon: '🔧',
 *     panel: 'bottom_tab'   // 'bottom_tab' | 'right_tab'
 *   };
 *   export default function init(api) {
 *     const { React, useState, useEffect, invoke, workspacePath, activeFile } = api;
 *     return function MyPanel() {
 *       return React.createElement('div', null, 'Hello!');
 *     };
 *   }
 *
 * REGISTRY:  <workspace>/ide-modules/registry.json
 *   [{ "file": "my-panel.js", "active": true }]
 */

import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { invoke } from '@tauri-apps/api/core';
import './IdeModuleLoader.css';
import { useTranslation } from '../i18n';

export interface ModuleMetadata {
  id: string;
  title: string;
  icon: string;
  panel: 'bottom_tab' | 'right_tab';
}

export interface LoadedModule {
  metadata: ModuleMetadata;
  Component: React.FC<ModuleRuntimeProps>;
}

export interface ModuleRuntimeProps {
  workspacePath: string | null;
  activeFile: { name: string; path: string; is_dir: boolean; size: number | null } | null;
  fileContent: string;
  terminalRun: (cmd: string) => void;
}

interface RegistryEntry {
  file: string;
  active: boolean;
}

interface IdeModuleLoaderProps {
  workspacePath: string | null;
  onModulesChange: (modules: LoadedModule[]) => void;
}

async function loadModuleFromSource(jsSource: string): Promise<{ metadata: ModuleMetadata; init: (api: object) => React.FC<any> } | null> {
  try {
    // Wrap in an ESM-compatible blob
    const blob = new Blob([jsSource], { type: 'application/javascript' });
    const url = URL.createObjectURL(blob);
    try {
      const mod = await import(/* @vite-ignore */ url);
      if (!mod.metadata || !mod.default) return null;
      return { metadata: mod.metadata, init: mod.default };
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch (err) {
    console.error('[IdeModuleLoader] Failed to load module:', err);
    return null;
  }
}

// The API object passed to every module's init() function
function buildModuleApi() {
  return {
    React,
    useState,
    useEffect,
    useRef,
    useCallback,
    useMemo,
    invoke,
  };
}

export default function IdeModuleLoader({ workspacePath, onModulesChange }: IdeModuleLoaderProps) {
  const { t } = useTranslation();
  const [loadErrors, setLoadErrors] = useState<string[]>([]);
  const loadedRef = useRef(false);

  useEffect(() => {
    if (!workspacePath || loadedRef.current) return;

    const sep = workspacePath.includes('/') && !workspacePath.includes('\\') ? '/' : '\\';
    const modulesDir = workspacePath + sep + 'ide-modules';
    const registryPath = modulesDir + sep + 'registry.json';

    async function load() {
      // Read registry
      let registry: RegistryEntry[] = [];
      try {
        const raw = await invoke<string>('read_file_content', {
          workspacePath,
          targetPath: registryPath,
        });
        registry = JSON.parse(raw);
      } catch {
        // No registry yet — nothing to load
        return;
      }

      const active = registry.filter(e => e.active);
      const loaded: LoadedModule[] = [];
      const errors: string[] = [];

      for (const entry of active) {
        const filePath = modulesDir + sep + entry.file;
        try {
          const src = await invoke<string>('read_file_content', {
            workspacePath,
            targetPath: filePath,
          });
          const result = await loadModuleFromSource(src);
          if (!result) {
            errors.push(`${entry.file}: missing metadata or default export`);
            continue;
          }
          const api = buildModuleApi();
          const Component = result.init(api);
          loaded.push({ metadata: result.metadata, Component });
        } catch (err) {
          errors.push(`${entry.file}: ${String(err)}`);
        }
      }

      setLoadErrors(errors);
      onModulesChange(loaded);
      loadedRef.current = true;
    }

    load();
  }, [workspacePath]);

  if (loadErrors.length === 0) return null;

  return (
    <div className="ide-module-errors">
      <span className="ide-module-errors-title">⚠ {t('idemod.load_errors', 'Module load errors:')}</span>
      {loadErrors.map((e, i) => <div key={i} className="ide-module-error-line">{e}</div>)}
    </div>
  );
}

