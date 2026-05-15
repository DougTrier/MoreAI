// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * IdeWorkspace.tsx — IDE Mode Workspace
 * ======================================
 * File explorer, read-only code viewer, and AI prompt for code assistance.
 *
 * -- PROPS --
 *   onNavigateToSettings — callback to switch App to the Settings tab;
 *                          used by "Add model..." in the IDE model bar (10B/10E)
 */

import { useState, useEffect, useRef, useCallback, useLayoutEffect } from 'react';
import { createPortal } from 'react-dom';
import { invoke, convertFileSrc } from '@tauri-apps/api/core';
import { parseQuant } from '../utils/quantUtils';
import { listen } from '@tauri-apps/api/event';
import { open, save as dialogSave } from '@tauri-apps/plugin-dialog';
import type { ModelRecord } from '../types/models';
import { modelMatchesCategory } from '../lib/ollamaCategories';
import { useBrain } from '../lib/brainContext';
import ErrorBanner, { parseTrierError } from './ErrorBanner';
import ProjectContextPanel from './ProjectContextPanel';
import type { ProjectContextRecord } from './ProjectContextPanel';
import DebugContextButton from './DebugContextButton';
import { buildUIAwarenessBlock } from '../lib/uiMap';
import IdeEditor, { detectLanguage } from './IdeEditor';
import IdeModuleLoader, { type LoadedModule, type ModuleRuntimeProps } from './IdeModuleLoader';
import './IdeWorkspace.css';
import { useTranslation } from '../i18n';

interface ContextFile {
  name: string;
  path: string;
  size: number;
  content: string;
}

/** Context scope modes for IDE context injection (ROADMAP Phase 2). */
type ContextScope = 'current_file' | 'entire_project' | 'custom' | 'none';

interface FileEntry {
  name: string;
  path: string;
  is_dir: boolean;
  size: number | null;
}

interface TerminalEntry {
  type: 'command' | 'output' | 'error';
  text: string;
}

interface BoundaryEvaluation {
  is_valid: boolean;
  errors: string[];
  offending_files: string[];
}

interface ParsedFileWrite {
  path: string;
  content: string;
  applied: boolean;
}

interface IdeMessage {
  id: string;
  role: 'user' | 'assistant';
  modelId?: string;
  modelName?: string;
  content: string;
  streaming: boolean;
  error?: string;
  fileWrites?: ParsedFileWrite[];
}

function parseFileWrites(text: string): Omit<ParsedFileWrite, 'applied'>[] {
  const results: Omit<ParsedFileWrite, 'applied'>[] = [];
  const regex = /\[FILE:\s*([^\]\n]+)\]\s*\n```\w*\n([\s\S]*?)```/g;
  let match;
  while ((match = regex.exec(text)) !== null) {
    const path = match[1].trim();
    const content = match[2].replace(/\n$/, '');
    if (path) results.push({ path, content });
  }
  return results;
}

function stripFileBlocks(text: string): string {
  return text.replace(/\[FILE:\s*[^\]\n]+\]\s*\n```\w*\n[\s\S]*?```\n?/g, '').trim();
}

function FileTreeNode({
  entry, workspacePath, depth, activeFilePath, onFileSelect, onContextMenu
}: {
  entry: FileEntry; workspacePath: string; depth: number;
  activeFilePath: string | null;
  onFileSelect: (entry: FileEntry) => void;
  onContextMenu: (e: React.MouseEvent, entry: FileEntry) => void;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [children, setChildren] = useState<FileEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleClick = async () => {
    if (entry.is_dir) {
      if (!isOpen && children === null) {
        try {
          const res = await invoke<FileEntry[]>('read_dir', { workspacePath, targetPath: entry.path });
          setChildren(res);
        } catch (e: any) { setError(e.toString()); }
      }
      setIsOpen(!isOpen);
    } else {
      onFileSelect(entry);
    }
  };

  const isSelected = !entry.is_dir && entry.path === activeFilePath;

  return (
    <div>
      <div
        className={`ide-tree-item ${entry.is_dir ? 'folder' : 'file'} ${isSelected ? 'active' : ''}`}
        style={{ paddingLeft: `${depth * 1 + 0.5}rem` }}
        onClick={handleClick}
        onContextMenu={e => { e.preventDefault(); onContextMenu(e, entry); }}
        title={error || entry.path}
      >
        {entry.is_dir ? (
          <>
            <span className="ide-tree-arrow">{isOpen ? '▼' : '▶'}</span>
            <span className="ide-file-icon">📁</span>
            <span className="ide-folder-name" style={{ color: error ? 'var(--error-color)' : 'inherit' }}>{entry.name}</span>
          </>
        ) : (
          <>
            <span className="ide-tree-arrow" style={{ visibility: 'hidden' }}>▶</span>
            <span className="ide-file-icon">📄</span>
            <span className="ide-file-name">{entry.name}</span>
          </>
        )}
      </div>
      {isOpen && children && (
        <div>
          {children.map(child => (
            <FileTreeNode
              key={child.path} entry={child} workspacePath={workspacePath}
              depth={depth + 1} activeFilePath={activeFilePath}
              onFileSelect={onFileSelect} onContextMenu={onContextMenu}
            />
          ))}
        </div>
      )}
    </div>
  );
}

interface IdeWorkspaceProps {
  onNavigateToSettings?: () => void;
}

export default function IdeWorkspace({ onNavigateToSettings }: IdeWorkspaceProps) {
  const { t } = useTranslation();
  const { reportTabContext } = useBrain();
  const [workspacePath, setWorkspacePath] = useState<string | null>(() => localStorage.getItem('ide_workspace_path'));
  const [rootEntries, setRootEntries] = useState<FileEntry[]>([]);

  const [govValid, setGovValid] = useState<boolean | null>(null);

  // ── IDE Model Bar state (persisted across restarts) ──
  const [selectedCodingModelId, setSelectedCodingModelId] = useState<string>(() => localStorage.getItem('ide_coding_model_id') ?? '');
  const [selectedIdeOnlineIds, setSelectedIdeOnlineIds] = useState<Set<string>>(() => {
    try { return new Set<string>(JSON.parse(localStorage.getItem('ide_online_model_ids') ?? '[]')); }
    catch { return new Set<string>(); }
  });

  // ── Local coding model instance count ──
  const [localCodingInstanceCount, setLocalCodingInstanceCount] = useState<number>(() => {
    const v = parseInt(localStorage.getItem('ide_local_instance_count') ?? '1', 10);
    return isNaN(v) ? 1 : Math.max(1, Math.min(8, v));
  });

  useEffect(() => {
    localStorage.setItem('ide_local_instance_count', String(localCodingInstanceCount));
  }, [localCodingInstanceCount]);

  const adjustLocalInstanceCount = (delta: number) => {
    setLocalCodingInstanceCount(prev => Math.max(1, Math.min(8, prev + delta)));
  };

  // ── Per-model instance counts for online API + local models (feature = 'ide') ──
  const [ideInstanceCounts, setIdeInstanceCounts] = useState<Record<string, number>>({});

  useEffect(() => {
    if (selectedIdeOnlineIds.size === 0) return;
    const ids = [...selectedIdeOnlineIds];
    Promise.all(
      ids.map(id =>
        invoke<number>('get_model_instance_count', { feature: 'ide', modelId: id })
          .then(count => ({ id, count }))
          .catch(() => ({ id, count: 1 }))
      )
    ).then(results => {
      setIdeInstanceCounts(prev => {
        const next = { ...prev };
        results.forEach(({ id, count }) => { next[id] = count; });
        return next;
      });
    });
  }, [selectedIdeOnlineIds]);

  const adjustIdeInstanceCount = async (modelId: string, delta: number) => {
    const current = ideInstanceCounts[modelId] ?? 1;
    const next = Math.max(1, Math.min(8, current + delta));
    if (next === current) return;
    setIdeInstanceCounts(prev => ({ ...prev, [modelId]: next }));
    await invoke('set_model_instance_count', { feature: 'ide', modelId, count: next }).catch(() => {});
  };
  const [selectedIdePeerId, setSelectedIdePeerId] = useState<string | null>(() => localStorage.getItem('ide_peer_model_id'));
  const [ideOnlinePopoverOpen, setIdeOnlinePopoverOpen] = useState(false);
  const [idePeerPopoverOpen, setIdePeerPopoverOpen] = useState(false);
  const [idePeerPopoverPos, setIdePeerPopoverPos] = useState<{ top: number; left: number } | null>(null);
  type OnlineSortCol = 'name' | 'context' | 'cost' | 'latency';
  type OnlineSortDir = 'asc' | 'desc';
  const [onlineSortCol, setOnlineSortCol] = useState<OnlineSortCol>('name');
  const [onlineSortDir, setOnlineSortDir] = useState<OnlineSortDir>('asc');
  const handleOnlineSort = (col: OnlineSortCol) => {
    setOnlineSortDir(prev => (onlineSortCol === col ? (prev === 'asc' ? 'desc' : 'asc') : 'asc'));
    setOnlineSortCol(col);
  };
  const ideBarRef = useRef<HTMLDivElement>(null);
  const ideOnlineBtnRef = useRef<HTMLButtonElement>(null);
  const idePeerBtnRef = useRef<HTMLButtonElement>(null);

  // ── Project Context Panel (Phase 27) ──
  const [projectContextPanelOpen, setProjectContextPanelOpen] = useState(false);
  const [activeProjectContext, setActiveProjectContext] = useState<ProjectContextRecord | null>(null);

  // ── Digital Twin (Phase 35) ──
  const [digitalTwinBlock, setDigitalTwinBlock] = useState<string | null>(null);
  useEffect(() => {
    invoke<{ ide_context_block: string } | null>('get_active_digital_twin')
      .then(r => setDigitalTwinBlock(r?.ide_context_block ?? null))
      .catch(() => {});
    // Re-poll every 10s in case user activates/deactivates from Settings
    const id = setInterval(() => {
      invoke<{ ide_context_block: string } | null>('get_active_digital_twin')
        .then(r => setDigitalTwinBlock(r?.ide_context_block ?? null))
        .catch(() => {});
    }, 10000);
    return () => clearInterval(id);
  }, []);

  // ── Debug Context ──
  const [debugContextAttached, setDebugContextAttached] = useState(false);

  // Close popovers on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ideBarRef.current && !ideBarRef.current.contains(e.target as Node)) {
        setIdeOnlinePopoverOpen(false);
        setIdePeerPopoverOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  // ── Resizable panel widths + terminal height (persisted) ──
  const [sidebarWidth, setSidebarWidth] = useState(() => Number(localStorage.getItem('ide_sidebar_width')) || 250);
  const [promptWidth, setPromptWidth] = useState(() => Number(localStorage.getItem('ide_prompt_width')) || 350);
  const [terminalHeight, setTerminalHeight] = useState(() => Number(localStorage.getItem('ide_terminal_height')) || 200);
  const draggingPanel = useRef<'left' | 'right' | null>(null);
  const draggingTerminal = useRef(false);
  const dragStartX = useRef(0);
  const dragStartY = useRef(0);
  const dragStartWidth = useRef(0);
  const dragStartTerminalHeight = useRef(0);

  const handleDividerMouseDown = useCallback((panel: 'left' | 'right') => (e: React.MouseEvent) => {
    e.preventDefault();
    draggingPanel.current = panel;
    dragStartX.current = e.clientX;
    dragStartWidth.current = panel === 'left' ? sidebarWidth : promptWidth;
  }, [sidebarWidth, promptWidth]);

  const handleTerminalHandleMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    draggingTerminal.current = true;
    dragStartY.current = e.clientY;
    dragStartTerminalHeight.current = terminalHeight;
  }, [terminalHeight]);

  useLayoutEffect(() => {
    const onMouseMove = (e: MouseEvent) => {
      if (draggingPanel.current) {
        const delta = e.clientX - dragStartX.current;
        if (draggingPanel.current === 'left') {
          setSidebarWidth(Math.max(140, Math.min(500, dragStartWidth.current + delta)));
        } else {
          setPromptWidth(Math.max(200, Math.min(600, dragStartWidth.current - delta)));
        }
      }
      if (draggingTerminal.current) {
        // dragging up (negative delta) = taller terminal
        const delta = dragStartY.current - e.clientY;
        setTerminalHeight(Math.max(80, Math.min(600, dragStartTerminalHeight.current + delta)));
      }
    };
    const onMouseUp = () => {
      draggingPanel.current = null;
      draggingTerminal.current = false;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
    const onMouseDown = () => {
      if (draggingPanel.current) {
        document.body.style.cursor = 'col-resize';
        document.body.style.userSelect = 'none';
      }
      if (draggingTerminal.current) {
        document.body.style.cursor = 'row-resize';
        document.body.style.userSelect = 'none';
      }
    };
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
    document.addEventListener('mousedown', onMouseDown);
    return () => {
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
      document.removeEventListener('mousedown', onMouseDown);
    };
  }, []);

  useEffect(() => {
    invoke<any>('get_governance_state').then(state => setGovValid(state.is_valid)).catch(() => setGovValid(false));
  }, []);
  
  const [activeFile, setActiveFile] = useState<FileEntry | null>(null);
  const [fileContent, setFileContent] = useState<string>('');
  const [fileError, setFileError] = useState<string | null>(null);
  const [imagePreviewUrl, setImagePreviewUrl] = useState<string | null>(null);
  const [isLoadingFile, setIsLoadingFile] = useState(false);
  const [isLoadingFolder, setIsLoadingFolder] = useState(false);

  const IMAGE_EXTENSIONS = new Set(['png','jpg','jpeg','gif','webp','bmp','svg','ico','tiff','tif','avif']);
  const isImageFile = (name: string) => IMAGE_EXTENSIONS.has(name.split('.').pop()?.toLowerCase() ?? '');

  const handleOpenFolder = async () => {
    try {
      const selected = await open({
        directory: true,
        multiple: false,
      });
      
      if (selected && typeof selected === 'string') {
        setWorkspacePath(selected);
        setActiveFile(null);
        setFileContent('');
        setIsLoadingFolder(true);
        // Load any existing project context for this workspace
        invoke<ProjectContextRecord | null>('get_active_project_context', { projectPath: selected })
          .then(ctx => setActiveProjectContext(ctx))
          .catch(() => {});
        
        try {
          const entries = await invoke<FileEntry[]>('read_dir', {
            workspacePath: selected,
            targetPath: selected
          });
          setRootEntries(entries);
        } catch (dirErr) {
          console.error(dirErr);
          alert("Failed to read directory contents: " + dirErr);
        } finally {
          setIsLoadingFolder(false);
        }
      }
    } catch (e) {
      console.error(e);
      alert("Failed to open folder dialog: " + e);
    }
  };

  const handleFileSelect = async (entry: FileEntry) => {
    if (!workspacePath) return;
    setActiveFile(entry);
    setIsLoadingFile(true);
    setFileError(null);
    setFileContent('');
    setImagePreviewUrl(null);
    setIsDirty(false);
    editedContentRef.current = '';

    if (isImageFile(entry.name)) {
      setImagePreviewUrl(convertFileSrc(entry.path));
      setIsLoadingFile(false);
      return;
    }

    try {
      const content = await invoke<string>('read_file_content', { workspacePath, targetPath: entry.path });
      setFileContent(content);
      editedContentRef.current = content;
    } catch (e: any) {
      const errStr = e.toString();
      if (errStr.toLowerCase().includes('binary') || errStr.toLowerCase().includes('large') || errStr.toLowerCase().includes('size') || errStr.toLowerCase().includes('encoding')) {
        setImagePreviewUrl(convertFileSrc(entry.path));
        setFileError(null);
      } else {
        setFileError(errStr);
      }
    } finally {
      setIsLoadingFile(false);
    }
  };

  const handleEditorChange = (value: string) => {
    editedContentRef.current = value;
    setIsDirty(value !== fileContent);
  };

  const handleSaveFile = async () => {
    if (!workspacePath || !activeFile || !isDirty) return;
    const workspace = workspacePath.replace(/\\/g, '/');
    const filePath = activeFile.path.replace(/\\/g, '/');
    const relativePath = filePath.toLowerCase().startsWith(workspace.toLowerCase() + '/')
      ? filePath.slice(workspace.length + 1)
      : activeFile.path;
    try {
      await invoke('write_file_content', { workspacePath, relativePath, content: editedContentRef.current });
      setFileContent(editedContentRef.current);
      setIsDirty(false);
    } catch (e) {
      alert('Save failed: ' + e);
    }
  };

  const handleDeleteEntry = async (entry: FileEntry) => {
    if (!workspacePath) return;
    const msg = entry.is_dir
      ? `Delete folder "${entry.name}" and all its contents?`
      : `Delete "${entry.name}"?`;
    if (!window.confirm(msg)) return;
    try {
      await invoke('delete_file', { workspacePath, targetPath: entry.path });
      if (activeFile?.path === entry.path) { setActiveFile(null); setFileContent(''); setIsDirty(false); }
      const entries = await invoke<FileEntry[]>('read_dir', { workspacePath, targetPath: workspacePath });
      setRootEntries(entries);
    } catch (e) { alert('Delete failed: ' + e); }
    setContextMenu(null);
  };

  const handleRenameConfirm = async () => {
    if (!workspacePath || !renaming || !renaming.value.trim()) return;
    try {
      const newPath = await invoke<string>('rename_file', { workspacePath, fromPath: renaming.entry.path, newName: renaming.value.trim() });
      if (activeFile?.path === renaming.entry.path) {
        setActiveFile({ ...renaming.entry, name: renaming.value.trim(), path: newPath });
      }
      const entries = await invoke<FileEntry[]>('read_dir', { workspacePath, targetPath: workspacePath });
      setRootEntries(entries);
    } catch (e) { alert('Rename failed: ' + e); }
    setRenaming(null);
    setContextMenu(null);
  };

  const handleCreateFile = async (parentPath: string, name: string) => {
    if (!workspacePath || !name.trim()) return;
    const workspace = workspacePath.replace(/\\/g, '/');
    const parent = parentPath.replace(/\\/g, '/');
    const relative = (parent.toLowerCase().startsWith(workspace.toLowerCase() + '/')
      ? parent.slice(workspace.length + 1) + '/' + name.trim()
      : name.trim());
    try {
      await invoke('write_file_content', { workspacePath, relativePath: relative, content: '' });
      const entries = await invoke<FileEntry[]>('read_dir', { workspacePath, targetPath: workspacePath });
      setRootEntries(entries);
    } catch (e) { alert('Create failed: ' + e); }
    setNewFileParent(null);
    setNewFileName('');
    setContextMenu(null);
  };

  const [promptText, setPromptText] = useState('');
  const [contextFiles, setContextFiles] = useState<ContextFile[]>([]);
  const [isSending, setIsSending] = useState(false);
  const [isExecuting, setIsExecuting] = useState(false);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const activeSessionIdRef = useRef<string | null>(null);
  const [allModels, setAllModels] = useState<ModelRecord[]>([]);
  const [ideMessages, setIdeMessages] = useState<IdeMessage[]>([]);
  const activeSessionModelIds = useRef<string[]>([]);
  const ideScrollRef = useRef<HTMLDivElement>(null);
  const [boundaryEval, setBoundaryEval] = useState<BoundaryEvaluation | null>(null);
  const [ideCopied, setIdeCopied] = useState(false);

  // ── Context Scope Controls (Phase 2 — ROADMAP) ──
  const [contextScope, setContextScope] = useState<ContextScope>('custom');
  const [isLoadingProject, setIsLoadingProject] = useState(false);
  const [projectFileCount, setProjectFileCount] = useState(0);
  const [ideSaved, setIdeSaved] = useState(false);

  // Conversation history for multi-turn context
  const ideHistoryRef = useRef<{ role: string; content: string }[]>([]);
  // Accumulated response text per model for the current turn (keyed by modelId)
  const ideCurrentResponsesRef = useRef<Map<string, string>>(new Map());

  // Auto-continue state
  const [autoContinue, setAutoContinue] = useState(false);
  const autoContinueRef = useRef(false);
  const toggleAutoContinue = () => {
    const next = !autoContinueRef.current;
    autoContinueRef.current = next;
    setAutoContinue(next);
  };

  // Auto-apply state — when on, every file write is saved to disk immediately without clicking Apply
  const [autoApply, setAutoApply] = useState(false);
  const autoApplyRef = useRef(false);
  const toggleAutoApply = () => {
    const next = !autoApplyRef.current;
    autoApplyRef.current = next;
    setAutoApply(next);
  };

  // Always-fresh workspace path ref for use inside stream effect closures
  const workspacePathRef = useRef<string | null>(null);
  workspacePathRef.current = workspacePath;

  useEffect(() => {
    const load = () => invoke<ModelRecord[]>('list_models')
      .then(models => setAllModels(models.filter(m => m.enabled)))
      .catch(console.error);
    load();
    const unlisten = listen('models:updated', load);
    return () => { unlisten.then(f => f()); };
  }, []);

  // ── Persistence: save model selections to localStorage ──
  useEffect(() => {
    localStorage.setItem('ide_coding_model_id', selectedCodingModelId);
  }, [selectedCodingModelId]);

  useEffect(() => {
    localStorage.setItem('ide_online_model_ids', JSON.stringify([...selectedIdeOnlineIds]));
  }, [selectedIdeOnlineIds]);

  useEffect(() => {
    if (selectedIdePeerId) localStorage.setItem('ide_peer_model_id', selectedIdePeerId);
    else localStorage.removeItem('ide_peer_model_id');
  }, [selectedIdePeerId]);

  useEffect(() => {
    if (workspacePath) localStorage.setItem('ide_workspace_path', workspacePath);
    else localStorage.removeItem('ide_workspace_path');
  }, [workspacePath]);

  useEffect(() => { localStorage.setItem('ide_sidebar_width', String(sidebarWidth)); }, [sidebarWidth]);
  useEffect(() => { localStorage.setItem('ide_prompt_width', String(promptWidth)); }, [promptWidth]);
  useEffect(() => { localStorage.setItem('ide_terminal_height', String(terminalHeight)); }, [terminalHeight]);

  // ── Persistence: validate stored model IDs once the model list arrives ──
  useEffect(() => {
    if (allModels.length === 0) return;
    const validIds = new Set(allModels.map(m => m.id));
    if (selectedCodingModelId && !validIds.has(selectedCodingModelId)) setSelectedCodingModelId('');
    const validOnline = new Set([...selectedIdeOnlineIds].filter(id => validIds.has(id)));
    if (validOnline.size !== selectedIdeOnlineIds.size) setSelectedIdeOnlineIds(validOnline);
    if (selectedIdePeerId && !validIds.has(selectedIdePeerId)) setSelectedIdePeerId(null);
  }, [allModels]);

  // ── Persistence: auto-restore last workspace folder on mount ──
  useEffect(() => {
    const saved = localStorage.getItem('ide_workspace_path');
    if (!saved) return;
    setIsLoadingFolder(true);
    invoke<FileEntry[]>('read_dir', { workspacePath: saved, targetPath: saved })
      .then(entries => {
        setRootEntries(entries);
        invoke<ProjectContextRecord | null>('get_active_project_context', { projectPath: saved })
          .then(ctx => setActiveProjectContext(ctx))
          .catch(() => {});
      })
      .catch(() => {
        // Folder moved or deleted — silently clear the stored path
        localStorage.removeItem('ide_workspace_path');
        setWorkspacePath(null);
      })
      .finally(() => setIsLoadingFolder(false));
  }, []); // mount-only

  // Derived model groups for the IDE model bar
  const localModels = allModels.filter(m => m.source_class === 'local_llm');
  const codeModels = localModels.filter(m => modelMatchesCategory(m.model_name, 'code'));
  const onlineModels = allModels.filter(m => m.source_class === 'online_api');
  const COST_ORDER: Record<string, number> = { free: 0, cheap: 1, mid: 2, premium: 3 };
  const sortedOnlineModels = [...onlineModels].sort((a, b) => {
    let cmp = 0;
    if (onlineSortCol === 'name') cmp = a.display_name.localeCompare(b.display_name);
    else if (onlineSortCol === 'context') cmp = (a.max_context_tokens ?? 0) - (b.max_context_tokens ?? 0);
    else if (onlineSortCol === 'cost') cmp = (COST_ORDER[a.cost_tier] ?? 99) - (COST_ORDER[b.cost_tier] ?? 99);
    else if (onlineSortCol === 'latency') cmp = (a.last_latency_ms ?? 99999) - (b.last_latency_ms ?? 99999);
    return onlineSortDir === 'asc' ? cmp : -cmp;
  });
  const peerModels = allModels.filter(m => ['bridge', 'p2p_friend_share'].includes(m.source_class));

  // Fallback: if no code-specific models, show all local models
  const codingDropdownModels = codeModels.length > 0 ? codeModels : localModels;

  // Active model IDs for IDE execution
  const activeIdeModelIds: string[] = (() => {
    const ids: string[] = [];
    if (selectedCodingModelId) ids.push(selectedCodingModelId);
    ids.push(...selectedIdeOnlineIds);
    if (selectedIdePeerId) ids.push(selectedIdePeerId);
    // Fallback: if nothing selected in model bar but models exist, use all enabled models
    if (ids.length === 0) return allModels.map(m => m.id);
    return [...new Set(ids)];
  })();

  // Report state to Central Brain (must be after activeIdeModelIds is declared)
  useEffect(() => {
    const modelNames = allModels.filter(m => activeIdeModelIds.includes(m.id)).map(m => m.display_name).join(', ') || 'none';
    const fileInfo = activeFile ? `File: ${activeFile.name}` : 'No file open';
    const folder = workspacePath ? workspacePath.split(/[\\/]/).pop() : 'No folder';
    reportTabContext('IDE', `${fileInfo}. Folder: ${folder}. Models: ${modelNames}`);
  }, [activeFile?.path, workspacePath, activeIdeModelIds.join(',')]);

  useEffect(() => {
    if (activeIdeModelIds.length === 0) {
      setBoundaryEval(null);
      return;
    }
    invoke<BoundaryEvaluation>('evaluate_boundaries', {
      input: {
        model_ids: activeIdeModelIds,
        context_files: contextFiles.length > 0 ? contextFiles.map(f => ({ name: f.name, path: f.path, size: f.size })) : null
      }
    }).then(setBoundaryEval).catch(console.error);
  }, [activeIdeModelIds.join(','), contextFiles]);

  const handleAddContext = () => {
    if (!activeFile || fileError || !fileContent) return;
    
    // Prevent duplicates
    if (!contextFiles.some(f => f.name === activeFile.name)) {
      setContextFiles([...contextFiles, { 
        name: activeFile.name, 
        path: activeFile.path,
        size: activeFile.size || fileContent.length,
        content: fileContent 
      }]);
    }
  };

  // ── Context Scope Handlers (Phase 2 — ROADMAP) ──

  /** Switch context scope mode. Manages context files accordingly. */
  const handleScopeChange = async (scope: ContextScope) => {
    setContextScope(scope);

    if (scope === 'none') {
      setContextFiles([]);
      setProjectFileCount(0);
      return;
    }

    if (scope === 'current_file') {
      // Auto-inject the currently active file
      if (activeFile && fileContent && !fileError) {
        setContextFiles([{
          name: activeFile.name,
          path: activeFile.path,
          size: activeFile.size || fileContent.length,
          content: fileContent,
        }]);
      } else {
        setContextFiles([]);
      }
      setProjectFileCount(0);
      return;
    }

    if (scope === 'entire_project') {
      if (!workspacePath) {
        setContextFiles([]);
        return;
      }
      setIsLoadingProject(true);
      try {
        const files = await invoke<ContextFile[]>('collect_workspace_context', {
          workspacePath,
        });
        setContextFiles(files);
        setProjectFileCount(files.length);
      } catch (err) {
        console.error('Failed to collect project context:', err);
        setContextFiles([]);
      } finally {
        setIsLoadingProject(false);
      }
      return;
    }

    // 'custom' — keep whatever the user has manually added
    setProjectFileCount(0);
  };

  // When active file changes and scope is 'current_file', auto-update context
  useEffect(() => {
    if (contextScope === 'current_file' && activeFile && fileContent && !fileError) {
      setContextFiles([{
        name: activeFile.name,
        path: activeFile.path,
        size: activeFile.size || fileContent.length,
        content: fileContent,
      }]);
    } else if (contextScope === 'current_file') {
      setContextFiles([]);
    }
  }, [contextScope, activeFile?.path, fileContent]);

  const [sendError, setSendError] = useState<string | null>(null);

  // ── Terminal state ──
  const [terminalOpen, setTerminalOpen] = useState(true);
  const [terminalInput, setTerminalInput] = useState('');
  const [terminalHistory, setTerminalHistory] = useState<TerminalEntry[]>([
    { type: 'output', text: 'Terminal ready. Open a folder to set working directory.' }
  ]);
  const [isTerminalRunning, setIsTerminalRunning] = useState(false);
  const terminalOutputRef = useRef<HTMLDivElement>(null);
  const [cmdHistory, setCmdHistory] = useState<string[]>([]);
  const [cmdHistoryIdx, setCmdHistoryIdx] = useState(-1);

  // ── Terminal tabs: TERMINAL | INBOX | <module ids> ──
  const [terminalTab, setTerminalTab] = useState<string>('terminal');
  const [directiveText, setDirectiveText] = useState('');
  const [directivesSent, setDirectivesSent] = useState(false);

  // ── Right panel tabs: 'ai' | <module ids> ──
  const [rightTab, setRightTab] = useState<string>('ai');

  // ── File editing (Monaco) ──
  const [isDirty, setIsDirty] = useState(false);
  const [cursorLine, setCursorLine] = useState(1);
  const [cursorCol, setCursorCol] = useState(1);
  const editedContentRef = useRef<string>('');

  // ── IDE Modules ──
  const [loadedModules, setLoadedModules] = useState<LoadedModule[]>([]);

  // ── File tree context menu ──
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; entry: FileEntry } | null>(null);
  const [renaming, setRenaming] = useState<{ entry: FileEntry; value: string } | null>(null);
  const [newFileParent, setNewFileParent] = useState<string | null>(null);
  const [newFileName, setNewFileName] = useState('');

  const handleRemoveContext = (name: string) => {
    setContextFiles(contextFiles.filter(f => f.name !== name));
  };

  // Auto-scroll IDE conversation to bottom when messages update
  useEffect(() => {
    if (ideScrollRef.current) {
      ideScrollRef.current.scrollTop = ideScrollRef.current.scrollHeight;
    }
  }, [ideMessages]);

  // Listen for stream events and render responses directly in the IDE panel
  useEffect(() => {
    if (!activeSessionId || !isExecuting) return;
    const sid = activeSessionId;
    const modelIds = activeSessionModelIds.current;
    let remaining = modelIds.length;
    if (remaining === 0) { setIsExecuting(false); return; }

    const markDone = (mid: string) => {
      const responseText = ideCurrentResponsesRef.current.get(mid) ?? '';
      const parsed = parseFileWrites(responseText);
      const wp = workspacePathRef.current;

      if (parsed.length > 0 && autoApplyRef.current && wp) {
        // Auto-apply: write all files to disk immediately, no clicking needed
        Promise.all(
          parsed.map(fw =>
            invoke('write_file_content', { workspacePath: wp, relativePath: fw.path, content: fw.content })
              .catch(e => console.error('Auto-apply failed:', fw.path, e))
          )
        ).then(() => invoke<FileEntry[]>('read_dir', { workspacePath: wp, targetPath: wp }))
          .then(entries => setRootEntries(entries))
          .catch(console.error);
        setIdeMessages(prev => prev.map(m =>
          m.id === `${sid}:${mid}`
            ? { ...m, streaming: false, fileWrites: parsed.map(fw => ({ ...fw, applied: true })) }
            : m
        ));
      } else {
        setIdeMessages(prev => prev.map(m =>
          m.id === `${sid}:${mid}`
            ? { ...m, streaming: false, ...(parsed.length > 0 ? { fileWrites: parsed.map(fw => ({ ...fw, applied: false })) } : {}) }
            : m
        ));
      }
      remaining -= 1;
      if (remaining <= 0) {
        // Build combined history entry from all model responses
        const totalModels = modelIds.length;
        if (totalModels === 1) {
          const text = ideCurrentResponsesRef.current.get(modelIds[0])?.trim();
          if (text) ideHistoryRef.current.push({ role: 'assistant', content: text });
        } else {
          const combined = modelIds
            .map(id => {
              const name = allModels.find(m => m.id === id)?.display_name ?? id;
              const text = ideCurrentResponsesRef.current.get(id)?.trim();
              return text ? `[${name}]: ${text}` : null;
            })
            .filter((t): t is string => t !== null)
            .join('\n\n---\n\n');
          if (combined) ideHistoryRef.current.push({ role: 'assistant', content: combined });
        }
        setIsExecuting(false);
        setActiveSessionId(null);
        activeSessionIdRef.current = null;
        // Auto-continue if toggled on and multi-model
        if (autoContinueRef.current && modelIds.length > 1) {
          setTimeout(() => handleContinueIde(), 800);
        }
      }
    };

    const unlisteners = modelIds.flatMap(mid => [
      listen(`stream:chunk:${sid}:${mid}`, (event: any) => {
        const chunk: string = event.payload?.chunk ?? '';
        ideCurrentResponsesRef.current.set(mid, (ideCurrentResponsesRef.current.get(mid) ?? '') + chunk);
        setIdeMessages(prev => prev.map(m =>
          m.id === `${sid}:${mid}` ? { ...m, content: m.content + chunk } : m
        ));
      }),
      listen(`stream:done:${sid}:${mid}`, () => markDone(mid)),
      listen(`stream:error:${sid}:${mid}`, (event: any) => {
        const err: string = event.payload?.error ?? 'Unknown error';
        setIdeMessages(prev => prev.map(m =>
          m.id === `${sid}:${mid}` ? { ...m, streaming: false, error: err } : m
        ));
        markDone(mid);
      }),
    ]);

    return () => { unlisteners.forEach(p => p.then(f => f())); };
  }, [activeSessionId, isExecuting]);

  // Escape key cancels executing session
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && activeSessionIdRef.current) handleCancelIde();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  const handleCancelIde = async () => {
    autoContinueRef.current = false;
    setAutoContinue(false);
    const sid = activeSessionIdRef.current;
    if (!sid) return;
    try { await invoke('cancel_prompt', { sessionId: sid }); } catch {}
    setIsExecuting(false);
    setActiveSessionId(null);
    activeSessionIdRef.current = null;
  };

  const handleContinueIde = () => handleSendIdePrompt('__CONTINUE__');

  const handleSendPrompt = async () => handleSendIdePrompt(promptText);

  const handleApplyFile = async (msgId: string, fileIdx: number, filePath: string, content: string) => {
    if (!workspacePath) return;
    try {
      // If the agent gave an absolute path inside the workspace, make it relative
      let relativePath = filePath;
      const normalizedWorkspace = workspacePath.replace(/\\/g, '/').replace(/\/$/, '');
      const normalizedFile = filePath.replace(/\\/g, '/');
      if (normalizedFile.toLowerCase().startsWith(normalizedWorkspace.toLowerCase() + '/')) {
        relativePath = normalizedFile.slice(normalizedWorkspace.length + 1);
      }
      await invoke('write_file_content', { workspacePath, relativePath, content });
      setIdeMessages(prev => prev.map(m => {
        if (m.id !== msgId || !m.fileWrites) return m;
        const updated = [...m.fileWrites];
        updated[fileIdx] = { ...updated[fileIdx], applied: true };
        return { ...m, fileWrites: updated };
      }));
      const entries = await invoke<FileEntry[]>('read_dir', { workspacePath, targetPath: workspacePath });
      setRootEntries(entries);
      if (activeFile && activeFile.path.replace(/\\/g, '/').endsWith(filePath.replace(/\\/g, '/'))) {
        handleFileSelect(activeFile);
      }
    } catch (e) {
      alert('Failed to write file: ' + e);
    }
  };

  const handleApplyAllPending = async () => {
    const pending = ideMessages.flatMap(m =>
      (m.fileWrites ?? []).map((fw, i) => ({ msgId: m.id, fileIdx: i, ...fw }))
    ).filter(fw => !fw.applied);
    for (const fw of pending) {
      await handleApplyFile(fw.msgId, fw.fileIdx, fw.path, fw.content);
    }
  };

  const buildWorkspaceSystemPrompt = async (): Promise<string | null> => {
    if (!workspacePath) return null;
    let treeText = '(failed to list)';
    try { treeText = await invoke<string>('list_workspace_tree', { workspacePath }); } catch {}
    const activeSection = activeFile && fileContent
      ? `\nCURRENTLY OPEN FILE: ${activeFile.path}\n\`\`\`\n${fileContent.slice(0, 10000)}${fileContent.length > 10000 ? '\n… (truncated)' : ''}\n\`\`\`\n`
      : '';
    const recentTerminal = terminalHistory.slice(-8).map(e => e.text).join('\n');
    const terminalSection = recentTerminal.trim()
      ? `\nRECENT TERMINAL OUTPUT:\n${recentTerminal}\n`
      : '';
    let projectContextSection = '';
    if (activeProjectContext) {
      const filesSummary = activeProjectContext.files
        .map(f => `=== ${f.relative_path} ===\n${f.content}`)
        .join('\n\n');
      const header = activeProjectContext.summary
        ? `PROJECT CONTEXT (v${activeProjectContext.version}): ${activeProjectContext.summary}`
        : `PROJECT CONTEXT (v${activeProjectContext.version}):`;
      const fileList = activeProjectContext.files.map(f => f.relative_path).join(', ');
      projectContextSection = `\n\n${header}\nScanned files: ${fileList}\n\n${filesSummary}`;
    }

    // 28B: Live feedback — migration state so AI never proposes a conflicting number
    let migrationSection = '';
    try {
      const ms = await invoke<{ next_prefix: string; latest_name: string; all_files: string[] }>(
        'get_migration_state', { projectPath: workspacePath }
      );
      migrationSection = `\nMIGRATION STATE: latest=${ms.latest_name}, next prefix=${ms.next_prefix}, total=${ms.all_files.length} files\n`;
    } catch { /* migrations dir not present in this project */ }

    // 28B: Live feedback — performance snapshot
    let perfSection = '';
    try {
      const perf = await invoke<{ cpu_percent: number; ram_used_mb: number; ram_total_mb: number }>(
        'get_runtime_metrics'
      );
      perfSection = `\nPERFORMANCE: CPU ${perf.cpu_percent.toFixed(1)}% | RAM ${(perf.ram_used_mb/1024).toFixed(1)}/${(perf.ram_total_mb/1024).toFixed(1)} GB\n`;
    } catch {}

    // 28D: UI awareness
    const uiAwareness = buildUIAwarenessBlock('ide');

    const twinSection = digitalTwinBlock ? `\n\n${digitalTwinBlock}\n` : '';

    return `You are an expert software developer running inside More AI by Trier OS — a local-first AI desktop application. You are in the IDE (Write Code) tab. If asked what application you are in, the answer is "More AI by Trier OS".

WORKSPACE: ${workspacePath}
FILE TREE:
${treeText}${activeSection}${terminalSection}${migrationSection}${perfSection}${projectContextSection}${twinSection}${uiAwareness}
---
You have FULL access to create and modify files. To write a file, use this exact format in your response:

[FILE: relative/path/from/workspace/root.ext]
\`\`\`language
complete file content here
\`\`\`

Rules:
- Paths are relative to the workspace root shown above
- Always output COMPLETE file contents — never use "..." or truncate
- You may write multiple files in one response
- The user clicks "Apply File" next to each file to save it to disk
- You CAN see the existing file structure above — use it to understand the project layout`;
  };

  const handleSendIdePrompt = async (overridePrompt: string) => {
    const isContinue = overridePrompt === '__CONTINUE__';
    if (!isContinue && !overridePrompt.trim()) return;

    setIsSending(true);
    setSendError(null);
    try {
      if (activeIdeModelIds.length === 0) {
        setSendError('No AI models selected. Choose a model in the bar above or enable models in the AI tab.');
        setIsSending(false);
        return;
      }

      let [executionPrompt, workspaceSysPrompt] = await Promise.all([
        Promise.resolve(isContinue
          ? 'Continue your conversation with each other. Build on what was just discussed and keep writing code.'
          : overridePrompt.trim()),
        buildWorkspaceSystemPrompt(),
      ]);

      if (debugContextAttached && !isContinue) {
        const { buildDebugContext } = await import('../lib/consoleCapture');
        executionPrompt = `${executionPrompt}\n\n${buildDebugContext()}`;
        setDebugContextAttached(false);
      }

      const sessionId = 'ide_' + crypto.randomUUID();
      const challenge = await invoke<{ nonce: string; antigravity_hash: string; expires_at: string }>(
        'issue_antigravity_challenge', { sessionId }
      );
      const complianceBlock = 'ANTIGRAVITY_COMPLIANCE:' + JSON.stringify({
        acknowledged: true,
        nonce: challenge.nonce,
        antigravity_hash: challenge.antigravity_hash,
        session_id: sessionId,
        timestamp: new Date().toISOString(),
      });

      // Snapshot history before this turn
      const historySnapshot = ideHistoryRef.current.slice(-10);
      // Record user turn in history
      ideHistoryRef.current.push({ role: 'user', content: executionPrompt });
      // Reset response accumulators for this turn
      ideCurrentResponsesRef.current = new Map();

      // Build model_instances — covers online API models and local coding model (when count > 1)
      const ideOnlineSelected = [...selectedIdeOnlineIds];
      const allInstanceEntries: { id: string; count: number }[] = [
        ...ideOnlineSelected.map(id => ({ id, count: ideInstanceCounts[id] ?? 1 })),
        ...(selectedCodingModelId && localCodingInstanceCount > 1
          ? [{ id: selectedCodingModelId, count: localCodingInstanceCount }]
          : []),
      ];
      const modelInstances = allInstanceEntries.length > 0 ? allInstanceEntries : null;

      // Unified instance count lookup covering all model types
      const allInstanceCountsMap: Record<string, number> = {
        ...ideInstanceCounts,
        ...(selectedCodingModelId ? { [selectedCodingModelId]: localCodingInstanceCount } : {}),
      };

      // Expand active model IDs to include per-instance effective IDs for placeholders
      const expandedIdeModelIds: { effectiveId: string; displayName: string }[] = activeIdeModelIds.flatMap(mid => {
        const count = allInstanceCountsMap[mid] ?? 1;
        const base = allModels.find(m => m.id === mid);
        if (count > 1) {
          return Array.from({ length: count }, (_, i) => ({
            effectiveId: `${mid}:${i + 1}`,
            displayName: `${base?.display_name ?? mid} #${i + 1}`,
          }));
        }
        return [{ effectiveId: mid, displayName: base?.display_name ?? mid }];
      });

      // Capture model IDs for stream subscription before invoke
      activeSessionModelIds.current = expandedIdeModelIds.map(e => e.effectiveId);

      // Add user message and AI placeholders to IDE conversation
      const userMsg: IdeMessage = {
        id: `${sessionId}:user`,
        role: 'user',
        content: isContinue ? '↩ continuing…' : executionPrompt,
        streaming: false,
      };
      const aiPlaceholders: IdeMessage[] = expandedIdeModelIds.map(({ effectiveId, displayName }) => ({
        id: `${sessionId}:${effectiveId}`,
        role: 'assistant',
        modelId: effectiveId,
        modelName: displayName,
        content: '',
        streaming: true,
      }));
      setIdeMessages(prev => [...prev, userMsg, ...aiPlaceholders]);

      await invoke('execute_prompt', {
        input: {
          prompt: executionPrompt,
          model_ids: activeIdeModelIds,
          model_instances: modelInstances,
          context_files: contextFiles.length > 0 ? contextFiles : null,
          images: null,
          session_id: sessionId,
          compliance_block: complianceBlock,
          history: historySnapshot.length > 0 ? historySnapshot : null,
          conversation_id: null,
          system_prompt_override: workspaceSysPrompt ?? null,
        }
      });

      // invoke returns after spawning tasks — execution continues in background
      setActiveSessionId(sessionId);
      activeSessionIdRef.current = sessionId;
      setIsExecuting(true);
      if (!isContinue) { setPromptText(''); setContextFiles([]); }
      setSendError(null);
    } catch (e) {
      ideHistoryRef.current.pop(); // roll back on failure
      console.error(e);
      setSendError(String(e));
    } finally {
      setIsSending(false);
    }
  };
  
  // Auto-scroll terminal to bottom
  useEffect(() => {
    if (terminalOutputRef.current) {
      terminalOutputRef.current.scrollTop = terminalOutputRef.current.scrollHeight;
    }
  }, [terminalHistory]);

  const handleTerminalRun = useCallback(async () => {
    const cmd = terminalInput.trim();
    if (!cmd || isTerminalRunning) return;
    const wd = workspacePath || '.';
    setTerminalInput('');
    setCmdHistory(prev => [cmd, ...prev.slice(0, 49)]);
    setCmdHistoryIdx(-1);
    setTerminalHistory(prev => [...prev, { type: 'command', text: `${wd}> ${cmd}` }]);
    setIsTerminalRunning(true);
    try {
      const output = await invoke<string>('execute_terminal_command', { workingDir: wd, command: cmd });
      if (output) setTerminalHistory(prev => [...prev, { type: 'output', text: output }]);
    } catch (e: any) {
      setTerminalHistory(prev => [...prev, { type: 'error', text: String(e) }]);
    } finally {
      setIsTerminalRunning(false);
    }
  }, [terminalInput, isTerminalRunning, workspacePath]);

  const handleTerminalKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') { e.preventDefault(); handleTerminalRun(); }
    else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const idx = Math.min(cmdHistoryIdx + 1, cmdHistory.length - 1);
      setCmdHistoryIdx(idx);
      if (cmdHistory[idx]) setTerminalInput(cmdHistory[idx]);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      const idx = Math.max(cmdHistoryIdx - 1, -1);
      setCmdHistoryIdx(idx);
      setTerminalInput(idx === -1 ? '' : (cmdHistory[idx] ?? ''));
    }
  };

  const handleSendDirective = async () => {
    const text = directiveText.trim();
    if (!text || !workspacePath) return;
    const now = new Date().toISOString().replace('T', ' ').substring(0, 16);
    const line = `[ ] ${now} — ${text}`;
    const sep = workspacePath.includes('/') && !workspacePath.includes('\\') ? '/' : '\\';
    const dirPath = workspacePath + sep + 'DIRECTIVES.md';
    let existing = '';
    try {
      existing = await invoke<string>('read_file_content', { workspacePath, targetPath: dirPath });
    } catch {
      existing = `# Agent Directives\n\nMessages queued while agents are building. Check between each commit and mark \`[x]\` when done.\n`;
    }
    try {
      await invoke('write_file_content', { workspacePath, relativePath: 'DIRECTIVES.md', content: existing.trimEnd() + '\n' + line + '\n' });
    } catch (e) {
      console.error('write_file_content failed:', e);
    }
    setDirectiveText('');
    setDirectivesSent(true);
    setTimeout(() => setDirectivesSent(false), 2500);
    try {
      const entries = await invoke<FileEntry[]>('read_dir', { workspacePath, targetPath: workspacePath });
      setRootEntries(entries);
    } catch {}
  };

  const handleBootIso = async () => {
    try {
      const selected = await open({ title: 'Select ISO image', filters: [{ name: 'Disk Image', extensions: ['iso', 'img'] }], multiple: false });
      if (!selected || typeof selected !== 'string') return;
      const cmd = `qemu-system-i386 -cdrom "${selected}" -m 256M -nographic -serial stdio`;
      setTerminalInput(cmd);
      setTerminalTab('terminal');
      if (!terminalOpen) setTerminalOpen(true);
    } catch (e) { console.error(e); }
  };

  const toggleIdeOnline = (id: string) => {
    setSelectedIdeOnlineIds(prev => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  };

  const buildIdeChatMd = (): string => {
    const date = new Date().toISOString().replace('T', ' ').substring(0, 19);
    const lines: string[] = [`# IDE Chat\n\n_Exported: ${date}_\n`];
    for (const msg of ideMessages) {
      const name = msg.role === 'user' ? 'You' : (msg.modelName ?? msg.modelId ?? 'AI');
      lines.push(`\n**${name}:**\n\n${stripFileBlocks(msg.content)}\n\n---`);
    }
    return lines.join('\n');
  };

  const copyIdeChat = async () => {
    const lines: string[] = [];
    for (const msg of ideMessages) {
      const name = msg.role === 'user' ? 'You' : (msg.modelName ?? msg.modelId ?? 'AI');
      lines.push(`${name}:\n${stripFileBlocks(msg.content)}`);
      lines.push('---');
    }
    await navigator.clipboard.writeText(lines.join('\n'));
    setIdeCopied(true);
    setTimeout(() => setIdeCopied(false), 2000);
  };

  const saveIdeChat = async () => {
    const dateStr = new Date().toISOString().substring(0, 10);
    const filePath = await dialogSave({
      title: 'Save IDE Chat',
      defaultPath: `ide-chat-${dateStr}.md`,
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    });
    if (!filePath) return;
    try {
      await invoke('save_text_file', { path: filePath, content: buildIdeChatMd() });
    } catch (e) {
      console.error('save_text_file failed:', e);
    }
    setIdeSaved(true);
    setTimeout(() => setIdeSaved(false), 2000);
  };

  return (
    <div className="ide-container" data-testid="ide-workspace">
      {govValid === false && (
        <div className="ide-gov-banner">
          ⚠️ {t('idews.govInvalid', 'Governance invalid — execution blocked')}
        </div>
      )}

      {/* ── IDE Model Bar ── */}
      <div className="ide-model-bar" ref={ideBarRef}>
        <span className="ide-model-bar-label" title={t('idews.selectLlmTitle', 'Select the primary local LLM used for code generation and file writes')}>{t('idews.llmCodingModel', 'LLM Coding Model')}</span>

        <select
          className="ide-model-bar-select"
          title={t('idews.llmSelectTitle', 'Primary local LLM for code generation — runs on your machine via Ollama')}
          value={selectedCodingModelId}
          onChange={async e => {
            if (e.target.value === '__add__') { onNavigateToSettings?.(); return; }
            if (e.target.value === '__ollama__') {
              try {
                const { openUrl } = await import('@tauri-apps/plugin-opener');
                await openUrl('https://ollama.com/download');
              } catch { window.open('https://ollama.com/download', '_blank'); }
              return;
            }
            setSelectedCodingModelId(e.target.value);
          }}
        >
          <option value="">{t('idews.selectModelPlaceholder', '— select model —')}</option>
          {codingDropdownModels.map(m => {
            const quant = parseQuant(m.model_name);
            return (
              <option key={m.id} value={m.id}>
                {m.display_name}{quant ? ` · ${quant.label}` : ''}
              </option>
            );
          })}
          {codingDropdownModels.length === 0 && (
            <option value="" disabled>{t('idews.noLocalModels', 'No local models — install Ollama first')}</option>
          )}
          <option value="__add__">{t('idews.addModel', '+ Add model...')}</option>
          <option value="__ollama__">{t('idews.downloadOllama', '⬇ Download Ollama...')}</option>
        </select>

        {/* Local model instance counter — visible when a local model is selected */}
        {selectedCodingModelId && (
          <span className="model-pill-instances ide-local-instance-counter" title={t('idews.instanceCountTitle', 'Run multiple parallel instances of this local model')}>
            <button
              className="model-pill-inst-btn"
              onClick={() => adjustLocalInstanceCount(-1)}
              disabled={localCodingInstanceCount <= 1}
            >▼</button>
            <span className="model-pill-inst-count">{localCodingInstanceCount}</span>
            <button
              className="model-pill-inst-btn"
              onClick={() => adjustLocalInstanceCount(1)}
              disabled={localCodingInstanceCount >= 8}
            >▲</button>
          </span>
        )}

        {/* Online API popover */}
        <div className="ide-model-bar-popover-wrap">
          <button
            ref={ideOnlineBtnRef}
            className={`ide-model-bar-btn${selectedIdeOnlineIds.size > 0 ? ' active' : ''}`}
            title={t('idews.onlineApiTitle', 'Select cloud API models (Anthropic, OpenAI, DeepSeek, etc.) to run alongside the local coding model')}
            onClick={() => {
              setIdeOnlinePopoverOpen(v => !v);
              setIdePeerPopoverOpen(false);
            }}
          >
            {t('idews.onlineApi', 'Online API')}{selectedIdeOnlineIds.size > 0 && <span className="ide-model-bar-count">{selectedIdeOnlineIds.size}</span>}
          </button>
          {ideOnlinePopoverOpen && createPortal(
            <>
              <div
                style={{ position: 'fixed', inset: 0, zIndex: 9998, background: 'rgba(0,0,0,0.75)' }}
                onClick={() => setIdeOnlinePopoverOpen(false)}
              />
            <div
              className="ide-model-bar-popover ide-model-bar-popover--fixed ide-model-bar-popover--online"
              style={{ background: '#000', backgroundColor: '#000' }}
            >
              <div className="ide-online-popover-header">
                <span className="ide-model-bar-popover-title" style={{ border: 'none', margin: 0, padding: 0 }}>{t('idews.onlineApiModels', 'Online API Models')}</span>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                  <button className="ide-model-bar-popover-link" onClick={() => { onNavigateToSettings?.(); setIdeOnlinePopoverOpen(false); }}>{t('idews.settings', 'Add / Settings')}</button>
                  <button className="model-select-panel-close" onClick={() => setIdeOnlinePopoverOpen(false)}>✕</button>
                </div>
              </div>
              {onlineModels.length === 0 ? (
                <div className="ide-model-bar-popover-empty">
                  {t('idews.noApiModels', 'No API models.')}{' '}
                </div>
              ) : (
                <div className="ide-online-table-wrap">
                  <table className="ide-online-table">
                    <colgroup>
                      <col /><col /><col /><col /><col />
                    </colgroup>
                    <thead>
                      <tr>
                        <th className={`ide-online-th ide-online-th--sortable${onlineSortCol === 'name' ? ' ide-online-th--sorted' : ''}`} onClick={() => handleOnlineSort('name')}>
                          Model {onlineSortCol === 'name' ? (onlineSortDir === 'asc' ? '↑' : '↓') : '↕'}
                        </th>
                        <th className={`ide-online-th ide-online-th--sortable${onlineSortCol === 'context' ? ' ide-online-th--sorted' : ''}`} onClick={() => handleOnlineSort('context')}>
                          Context {onlineSortCol === 'context' ? (onlineSortDir === 'asc' ? '↑' : '↓') : '↕'}
                        </th>
                        <th className={`ide-online-th ide-online-th--sortable${onlineSortCol === 'cost' ? ' ide-online-th--sorted' : ''}`} onClick={() => handleOnlineSort('cost')}>
                          Cost /1M {onlineSortCol === 'cost' ? (onlineSortDir === 'asc' ? '↑' : '↓') : '↕'}
                        </th>
                        <th className={`ide-online-th ide-online-th--sortable${onlineSortCol === 'latency' ? ' ide-online-th--sorted' : ''}`} onClick={() => handleOnlineSort('latency')}>
                          Latency {onlineSortCol === 'latency' ? (onlineSortDir === 'asc' ? '↑' : '↓') : '↕'}
                        </th>
                        <th className="ide-online-th">Inst</th>
                      </tr>
                    </thead>
                    <tbody>
                      {sortedOnlineModels.map(m => {
                        const sel = selectedIdeOnlineIds.has(m.id);
                        const ctxK = m.max_context_tokens ? (m.max_context_tokens >= 1000 ? `${Math.round(m.max_context_tokens / 1000)}K` : `${m.max_context_tokens}`) : '—';
                        const knownTiers = ['free', 'cheap', 'mid', 'premium'];
                        const tier = knownTiers.includes(m.cost_tier) ? m.cost_tier : '';
                        const costClass = tier === 'free' ? 'ide-online-badge--free' : tier === 'cheap' ? 'ide-online-badge--cheap' : tier === 'mid' ? 'ide-online-badge--mid' : tier === 'premium' ? 'ide-online-badge--premium' : 'ide-online-badge--unknown';
                        const costLabel = tier || '?';
                        const latencyLabel = m.last_latency_ms != null ? `${m.last_latency_ms}ms` : '—';
                        return (
                          <tr key={m.id} className={`ide-online-row${sel ? ' ide-online-row--sel' : ''}`} onClick={() => toggleIdeOnline(m.id)}>
                            <td className="ide-online-td ide-online-td--name">
                              <div className="ide-online-td--name-inner">
                                <input type="checkbox" checked={sel} onChange={() => toggleIdeOnline(m.id)} onClick={e => e.stopPropagation()} />
                                <div>
                                  <div className="ide-online-model-name">{m.display_name}</div>
                                  <div className="ide-online-model-id">{m.model_name}</div>
                                </div>
                              </div>
                            </td>
                            <td className="ide-online-td ide-online-td--num">{ctxK}</td>
                            <td className="ide-online-td">
                              <span className={`ide-online-badge ${costClass}`}>{costLabel}</span>
                            </td>
                            <td className="ide-online-td ide-online-td--num">{latencyLabel}</td>
                            <td className="ide-online-td ide-online-td--inst" onClick={e => e.stopPropagation()}>
                              {sel && (
                                <span className="model-pill-instances">
                                  <button className="model-pill-inst-btn" onClick={e => { e.stopPropagation(); adjustIdeInstanceCount(m.id, -1); }} disabled={(ideInstanceCounts[m.id] ?? 1) <= 1}>▼</button>
                                  <span className="model-pill-inst-count">{ideInstanceCounts[m.id] ?? 1}</span>
                                  <button className="model-pill-inst-btn" onClick={e => { e.stopPropagation(); adjustIdeInstanceCount(m.id, 1); }} disabled={(ideInstanceCounts[m.id] ?? 1) >= 8}>▲</button>
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
            </>
          , document.body)}
        </div>

        {/* Peer API popover (only if peers exist) */}
        {(peerModels.length > 0 || true) && (
          <div className="ide-model-bar-popover-wrap">
            <button
              ref={idePeerBtnRef}
              className={`ide-model-bar-btn${selectedIdePeerId ? ' active' : ''}`}
              title={t('idews.peerApiTitle', 'Select a peer/bridge model — another More AI instance shared via invite code')}
              onClick={() => {
                const rect = idePeerBtnRef.current?.getBoundingClientRect();
                if (rect) setIdePeerPopoverPos({ top: rect.bottom + 6, left: rect.left });
                setIdePeerPopoverOpen(v => !v);
                setIdeOnlinePopoverOpen(false);
              }}
            >
              {t('idews.peerApi', 'Peer API')}{selectedIdePeerId && <span className="ide-model-bar-count">1</span>}
            </button>
            {idePeerPopoverOpen && (
              <div
                className="ide-model-bar-popover ide-model-bar-popover--fixed"
                style={idePeerPopoverPos ? { top: idePeerPopoverPos.top, left: idePeerPopoverPos.left } : undefined}
              >
                <div className="ide-model-bar-popover-title">{t('idews.peerBridge', 'Peer / Bridge')}</div>
                {peerModels.length === 0 ? (
                  <div className="ide-model-bar-popover-empty">{t('idews.noPeerModels', 'No peer models configured.')}</div>
                ) : (
                  <ul className="ide-model-bar-popover-list">
                    {peerModels.map(m => (
                      <li key={m.id}>
                        <label className="ide-model-bar-popover-item">
                          <input
                            type="radio"
                            name="ide-peer-model"
                            checked={selectedIdePeerId === m.id}
                            onChange={() => { setSelectedIdePeerId(m.id); setIdePeerPopoverOpen(false); }}
                          />
                          {m.display_name}
                        </label>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        )}

        {/* Project Context button */}
        <button
          className={`ide-model-bar-btn${activeProjectContext ? ' active' : ''}`}
          title={t('idews.contextBtnTitle', 'Scan and inject project context (README, ROADMAP, config files) into every IDE prompt')}
          onClick={() => setProjectContextPanelOpen(true)}
        >
          🧠{activeProjectContext ? ` v${activeProjectContext.version}` : ' Context'}
        </button>

        {/* Active model count badge */}
        {activeIdeModelIds.length > 0 && (
          <span className="ide-model-bar-active-count">{activeIdeModelIds.length} {activeIdeModelIds.length > 1 ? t('idews.modelsActive', 'models active') : t('idews.modelActive', 'model active')}</span>
        )}
      </div>

      {/* ── Main IDE Content (sidebar + editor + prompt) ── */}
      <div className="ide-main-content">
      {/* 📁 Far-Left File Explorer 📁 */}
      <aside className="ide-sidebar" style={{ width: sidebarWidth, minWidth: sidebarWidth, maxWidth: sidebarWidth }}>
        <div className="ide-sidebar-header" style={{ justifyContent: 'space-between' }}>
          <span className="ide-sidebar-title">{t('idews.explorer', 'EXPLORER')}</span>
          <div style={{ display: 'flex', gap: '4px' }}>
            {workspacePath && (
              <button
                className="ide-btn-secondary"
                style={{ padding: '0.2rem 0.5rem', fontSize: '0.7rem' }}
                title={t('idews.newFileTitle', 'New file at workspace root')}
                onClick={() => { setNewFileParent(workspacePath); setNewFileName(''); }}
              >{t('idews.newFile', '+ File')}</button>
            )}
            <button className="ide-btn-secondary" style={{ padding: '0.2rem 0.5rem', fontSize: '0.7rem' }} onClick={handleOpenFolder} title={t('idews.openFolderTitle', 'Open a local folder as your workspace')}>
              {t('idews.openFolder', 'Open Folder')}
            </button>
          </div>
        </div>

        <div className="ide-sidebar-content">
          {!workspacePath ? (
            <div style={{ padding: '2rem 1rem', textAlign: 'center', color: 'var(--text-muted)', fontSize: '0.85rem' }}>
              <div style={{ fontSize: '2.5rem', marginBottom: '1rem', opacity: 0.4 }}>📂</div>
              <p style={{ marginBottom: '1rem' }}>{t('idews.noFolderOpened', 'No folder opened.')}</p>
              <button className="ide-btn-secondary" onClick={handleOpenFolder}>
                {t('idews.openFolder', 'Open Folder')}
              </button>
            </div>
          ) : isLoadingFolder ? (
            <div style={{ padding: '2rem 1rem', textAlign: 'center', color: 'var(--text-muted)', fontSize: '0.85rem' }}>
              <div className="indicator-pulse" style={{ fontSize: '1.5rem', opacity: 0.5, margin: '0 auto 1rem' }} />
              <p>{t('idews.loadingWorkspace', 'Loading workspace...')}</p>
            </div>
          ) : rootEntries.length === 0 ? (
            <div style={{ padding: '2rem 1rem', textAlign: 'center', color: 'var(--text-muted)', fontSize: '0.85rem' }}>
              <div style={{ fontSize: '2.5rem', marginBottom: '1rem', opacity: 0.4 }}>📭</div>
              <p>{t('idews.folderEmpty', 'Folder is empty.')}</p>
            </div>
          ) : (
            <div className="ide-tree">
              {rootEntries.map(entry => (
                <FileTreeNode
                  key={entry.path}
                  entry={entry}
                  workspacePath={workspacePath}
                  depth={0}
                  activeFilePath={activeFile?.path || null}
                  onFileSelect={handleFileSelect}
                  onContextMenu={(e, ent) => setContextMenu({ x: e.clientX, y: e.clientY, entry: ent })}
                />
              ))}
            </div>
          )}
        </div>

        {/* ── Terminal Panel ── */}
        <div
          className={`ide-terminal-section${terminalOpen ? ' open' : ''}`}
          style={terminalOpen ? { height: terminalHeight } : undefined}
        >
          {terminalOpen && (
            <div
              className="ide-terminal-resize-handle"
              onMouseDown={handleTerminalHandleMouseDown}
              title={t('idews.dragResizeTerminal', 'Drag to resize terminal')}
            />
          )}
          <div className="ide-terminal-header">
            <div className="ide-terminal-tabs">
              <button
                className={`ide-terminal-tab${terminalTab === 'terminal' ? ' active' : ''}`}
                onClick={() => { setTerminalTab('terminal'); if (!terminalOpen) setTerminalOpen(true); }}
              >⬛ {t('idews.terminal', 'TERMINAL')}</button>
              <button
                className={`ide-terminal-tab${terminalTab === 'inbox' ? ' active' : ''}`}
                onClick={() => { setTerminalTab('inbox'); if (!terminalOpen) setTerminalOpen(true); }}
                title={t('idews.inboxTitle', 'Send a directive to agents without stopping them')}
              >📬 {t('idews.inbox', 'INBOX')}</button>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
              {terminalTab === 'terminal' && (
                <button
                  className="ide-terminal-boot-btn"
                  onClick={handleBootIso}
                  disabled={isTerminalRunning}
                  title={t('idews.bootIsoTitle', 'Select an ISO and load the QEMU boot command (requires QEMU installed)')}
                >⚡ {t('idews.bootIso', 'Boot ISO')}</button>
              )}
              <span className="ide-terminal-toggle" style={{ cursor: 'pointer', padding: '0 4px' }} onClick={() => setTerminalOpen(v => !v)}>
                {terminalOpen ? '▼' : '▲'}
              </span>
            </div>
          </div>
          {terminalOpen && terminalTab === 'terminal' && (
            <>
              <div className="ide-terminal-log" ref={terminalOutputRef}>
                {terminalHistory.map((entry, i) => (
                  <div key={i} className={`ide-terminal-line ide-terminal-${entry.type}`}>
                    {entry.text}
                  </div>
                ))}
                {isTerminalRunning && (
                  <div className="ide-terminal-line ide-terminal-output">{t('idews.terminalRunning', 'running…')}</div>
                )}
              </div>
              <div className="ide-terminal-input-row">
                <span className="ide-terminal-prompt">›</span>
                <input
                  className="ide-terminal-input"
                  type="text"
                  value={terminalInput}
                  onChange={e => setTerminalInput(e.target.value)}
                  onKeyDown={handleTerminalKeyDown}
                  placeholder={workspacePath ? t('idews.enterCommand', 'enter command…') : t('idews.openFolderFirst', 'open a folder first')}
                  disabled={isTerminalRunning}
                  spellCheck={false}
                  autoCorrect="off"
                  autoCapitalize="off"
                />
                <button
                  className="ide-terminal-run-btn"
                  onClick={handleTerminalRun}
                  disabled={isTerminalRunning || !terminalInput.trim()}
                  title={t('idews.runEnter', 'Run (Enter)')}
                >
                  ▶
                </button>
              </div>
            </>
          )}
          {terminalOpen && terminalTab === 'inbox' && (
            <div className="ide-inbox">
              <p className="ide-inbox-hint">
                {t('idews.inboxHint', 'Agents read')} <code>DIRECTIVES.md</code> {t('idews.inboxHint2', 'between commits. Send a message without stopping them.')}
              </p>
              <textarea
                className="ide-inbox-textarea"
                placeholder="e.g. When STP-004 is done, immediately start STP-023 (timer→preemption wiring)"
                value={directiveText}
                onChange={e => setDirectiveText(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); handleSendDirective(); } }}
                disabled={!workspacePath}
              />
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <button
                  className="ide-inbox-send-btn"
                  onClick={handleSendDirective}
                  disabled={!directiveText.trim() || !workspacePath}
                  title={t('idews.sendDirectiveTitle', 'Append to DIRECTIVES.md (Ctrl+Enter)')}
                >
                  {directivesSent ? t('idews.sent', '✓ Sent!') : `📬 ${t('idews.send', 'Send')}`}
                </button>
                {!workspacePath && (
                  <span style={{ fontSize: '10px', color: 'var(--color-text-dim)' }}>{t('idews.openFolderFirst', 'open a folder first')}</span>
                )}
              </div>
            </div>
          )}
        </div>
      </aside>

      <div
        className="ide-resize-divider"
        onMouseDown={handleDividerMouseDown('left')}
        title={t('idews.dragToResize', 'Drag to resize')}
      />

      {/* ── Center Editor Area ── */}
      <main className="ide-editor">
        {activeFile ? (
          <>
            <div className="ide-editor-tabs">
              <div className="ide-editor-tab active">
                <span className="ide-file-icon">📄</span>
                {isDirty && <span className="ide-tab-dirty" title={t('idews.unsavedChanges', 'Unsaved changes')}>●</span>}
                {activeFile.name}
                <button className="ide-tab-close" onClick={(e) => { e.stopPropagation(); setActiveFile(null); setFileContent(''); setImagePreviewUrl(null); setIsDirty(false); }} title={t('idews.closeFile', 'Close File')}>✕</button>
              </div>
              {isDirty && (
                <button className="ide-save-btn" onClick={handleSaveFile} title={t('idews.saveFileTitle', 'Save file (Ctrl+S)')}>
                  💾 {t('idews.save', 'Save')}
                </button>
              )}
            </div>

            <div className="ide-editor-content">
              {isLoadingFile ? (
                <div style={{ padding: '2rem', color: 'var(--text-muted)' }}>{t('idews.loading', 'Loading...')}</div>
              ) : imagePreviewUrl ? (
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100%', padding: '2rem', gap: '1rem', backgroundColor: 'var(--bg-surface)' }}>
                  {isImageFile(activeFile.name) ? (
                    <img
                      src={imagePreviewUrl}
                      alt={activeFile.name}
                      style={{ maxWidth: '100%', maxHeight: 'calc(100% - 3rem)', objectFit: 'contain', borderRadius: 'var(--radius-md)', boxShadow: '0 4px 24px rgba(0,0,0,0.4)' }}
                    />
                  ) : (
                    <iframe
                      src={imagePreviewUrl}
                      title={activeFile.name}
                      style={{ width: '100%', height: 'calc(100% - 3rem)', border: 'none', backgroundColor: '#fff', borderRadius: 'var(--radius-md)' }}
                    />
                  )}
                  <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', opacity: 0.6 }}>{activeFile.path}</span>
                </div>
              ) : fileError ? (
                <div style={{ padding: '2rem', color: 'var(--error-color)' }}>
                  <h4>{t('idews.failedToLoadFile', 'Failed to load file')}</h4>
                  <p>{fileError}</p>
                </div>
              ) : (
                <IdeEditor
                  filename={activeFile.name}
                  value={fileContent}
                  onChange={handleEditorChange}
                  onSave={handleSaveFile}
                  onCursorChange={(l, c) => { setCursorLine(l); setCursorCol(c); }}
                />
              )}
            </div>

            {/* ── Status Bar ── */}
            <div className="ide-status-bar">
              <span className="ide-status-item">{imagePreviewUrl ? 'Image' : detectLanguage(activeFile.name)}</span>
              <span className="ide-status-sep">|</span>
              <span className="ide-status-item">Ln {cursorLine}, Col {cursorCol}</span>
              {isDirty && <><span className="ide-status-sep">|</span><span className="ide-status-item ide-status-dirty">● {t('idews.unsaved', 'Unsaved')}</span></>}
              <span style={{ marginLeft: 'auto' }} />
              <span className="ide-status-item" style={{ opacity: 0.5 }}>UTF-8</span>
            </div>
          </>
        ) : (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', color: 'var(--text-muted)', backgroundColor: 'var(--bg-surface)' }}>
            <div style={{ textAlign: 'center' }}>
              <div style={{ fontSize: '3.5rem', marginBottom: '1rem', opacity: 0.15 }}>⚡</div>
              <h3 style={{ margin: '0 0 0.5rem 0', fontWeight: 500, color: 'var(--text-color)' }}>{t('idews.noFileActive', 'No File Active')}</h3>
              <p style={{ margin: 0, opacity: 0.8 }}>{t('idews.selectFileHint', 'Select a file from the explorer, or right-click to create one.')}</p>
              <p style={{ fontSize: '0.75rem', opacity: 0.5, marginTop: '1rem' }}>{t('idews.editHint', 'Edit directly or ask AI to write code — Ctrl+S to save.')}</p>
            </div>
          </div>
        )}
      </main>

      <div
        className="ide-resize-divider"
        onMouseDown={handleDividerMouseDown('right')}
        title={t('idews.dragToResize', 'Drag to resize')}
      />

      {/* ── Right Prompt Panel ── */}
      <aside className="ide-prompt-panel" style={{ width: promptWidth, minWidth: promptWidth, maxWidth: promptWidth }}>
        {/* Right panel tab bar */}
        <div className="ide-prompt-header">
          <div className="ide-terminal-tabs">
            <button
              className={`ide-terminal-tab${rightTab === 'ai' ? ' active' : ''}`}
              onClick={() => setRightTab('ai')}
            >🤖 AI</button>
            {loadedModules.filter(m => m.metadata.panel === 'right_tab').map(m => (
              <button
                key={m.metadata.id}
                className={`ide-terminal-tab${rightTab === m.metadata.id ? ' active' : ''}`}
                onClick={() => setRightTab(m.metadata.id)}
              >{m.metadata.icon} {m.metadata.title}</button>
            ))}
          </div>
          {rightTab === 'ai' && ideMessages.length > 0 && (
            <div className="ide-chat-export-btns">
              <button className="ide-chat-export-btn" onClick={copyIdeChat} title={t('idews.copyConversationTitle', 'Copy conversation to clipboard')}>
                {ideCopied ? t('idews.copied', 'Copied!') : t('idews.copy', 'Copy')}
              </button>
              <button className="ide-chat-export-btn ide-chat-export-btn--save" onClick={saveIdeChat} title={t('idews.saveConversationTitle', 'Save conversation as Markdown')}>
                {ideSaved ? t('idews.savedMd', 'Saved!') : t('idews.saveMd', 'Save MD')}
              </button>
            </div>
          )}
        </div>

        {/* Right-tab modules */}
        {rightTab !== 'ai' && (() => {
          const mod = loadedModules.find(m => m.metadata.id === rightTab);
          if (!mod) return null;
          const runtimeProps: ModuleRuntimeProps = {
            workspacePath,
            activeFile,
            fileContent: editedContentRef.current || fileContent,
            terminalRun: (cmd: string) => {
              setTerminalInput(cmd);
              setTerminalTab('terminal');
              if (!terminalOpen) setTerminalOpen(true);
            },
          };
          return <div className="ide-module-panel"><mod.Component {...runtimeProps} /></div>;
        })()}

        {/* AI assistant panel */}
        {rightTab === 'ai' && <div className="ide-prompt-history" ref={ideScrollRef}>
          {ideMessages.length === 0 ? (
            <>
              <div className="ide-message ai-message">
                <div className="ai-model-badge">SYSTEM</div>
                <p>{t('idews.assistantReady', 'IDE Assistant ready.')}</p>
                <ul>
                  <li>{t('idews.assistantHint1', 'Open a file and click "Add Context".')}</li>
                  <li>{t('idews.assistantHint2', 'Type your prompt and click Send.')}</li>
                </ul>
              </div>
              <div className="ide-message ai-message" style={{ marginTop: '0.5rem', borderLeft: '3px solid var(--accent-color)' }}>
                <div className="ai-model-badge" style={{ backgroundColor: 'rgba(var(--accent-color-rgb), 0.2)', color: 'var(--accent-color)' }}>🛡️ GOVERNANCE</div>
                <p style={{ margin: '0.5rem 0 0 0', fontSize: '0.85rem' }}>{t('idews.governanceActive', 'Governance injection is active and enforced on all workspace requests.')}</p>
              </div>
            </>
          ) : (
            ideMessages.map(msg => (
              <div key={msg.id} className={`ide-message ${msg.role === 'user' ? 'user-message' : 'ai-message'}`}>
                {msg.role === 'user' ? (
                  <div className="ai-model-badge ide-user-badge">YOU</div>
                ) : (
                  <div className="ai-model-badge">{msg.modelName ?? msg.modelId ?? 'AI'}</div>
                )}
                <p style={{ margin: '0.5rem 0 0 0', whiteSpace: 'pre-wrap', fontSize: '0.85rem' }}>
                  {msg.streaming ? msg.content : stripFileBlocks(msg.content)}
                  {msg.streaming && !msg.content && <span className="ide-typing-cursor">▌</span>}
                </p>
                {msg.error && (
                  <p style={{ margin: '0.25rem 0 0 0', color: 'var(--error-color)', fontSize: '0.8rem' }}>Error: {msg.error}</p>
                )}
                {!msg.streaming && msg.fileWrites && msg.fileWrites.length > 0 && (
                  <div style={{ marginTop: '0.4rem', fontSize: '0.72rem', color: '#6b7280' }}>
                    📝 {msg.fileWrites.length} file{msg.fileWrites.length > 1 ? 's' : ''} queued below ↓
                  </div>
                )}
              </div>
            ))
          )}
        </div>} {/* end ide-prompt-history / rightTab=ai */}

        {rightTab === 'ai' && <div className="ide-prompt-input-area" style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
          
          {/* ── Context Scope Controls (Phase 2 — ROADMAP) ── */}
          <div className="ide-context-scope-bar">
            <span className="ide-context-scope-label">{t('idews.context', 'Context:')}</span>
            <button
              className={`ide-scope-btn${contextScope === 'current_file' ? ' active' : ''}`}
              onClick={() => handleScopeChange('current_file')}
              title={t('idews.currentFileTitle', 'Automatically include the currently open file as context')}
            >
              📄 {t('idews.currentFile', 'Current File')}
            </button>
            <button
              className={`ide-scope-btn${contextScope === 'entire_project' ? ' active' : ''}`}
              onClick={() => handleScopeChange('entire_project')}
              disabled={!workspacePath || isLoadingProject}
              title={workspacePath ? t('idews.entireProjectTitle', 'Include all source files in the workspace as context') : t('idews.openFolderFirst', 'open a folder first')}
            >
              {isLoadingProject ? '⏳' : '📁'} {t('idews.entireProject', 'Entire Project')}{projectFileCount > 0 ? ` (${projectFileCount})` : ''}
            </button>
            <button
              className={`ide-scope-btn${contextScope === 'custom' ? ' active' : ''}`}
              onClick={() => handleScopeChange('custom')}
              title={t('idews.customTitle', 'Manually add specific files to context using the Add Context button')}
            >
              🎯 {t('idews.custom', 'Custom')}
            </button>
            <button
              className={`ide-scope-btn${contextScope === 'none' ? ' active' : ''}`}
              onClick={() => handleScopeChange('none')}
              title={t('idews.noneTitle', 'Send prompt with no file context attached')}
            >
              ∅ {t('idews.none', 'None')}
            </button>
          </div>

          {/* Context Pills Area */}
          {contextFiles.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.5rem' }}>
              {contextScope === 'entire_project' && contextFiles.length > 10 ? (
                <div data-testid="context-pill" className="ide-context-summary-pill">
                  📁 {contextFiles.length} files · {Math.round(contextFiles.reduce((a, f) => a + f.size, 0) / 1024)} KB total
                </div>
              ) : (
                contextFiles.map(cf => {
                  const isOffending = boundaryEval?.offending_files?.includes(cf.name);
                  return (
                    <div key={cf.name} data-testid="context-pill" style={{ display: 'flex', alignItems: 'center', backgroundColor: isOffending ? 'rgba(var(--error-color-rgb), 0.2)' : 'rgba(var(--accent-color-rgb), 0.2)', border: isOffending ? '1px solid var(--error-color)' : '1px solid var(--accent-color)', borderRadius: '4px', padding: '0.2rem 0.5rem', fontSize: '0.75rem', color: isOffending ? 'var(--error-color)' : 'var(--text-color)' }}>
                      <span>{isOffending ? '⛔ ' : ''}[File: {cf.name} ({Math.round(cf.size / 1024)} KB)]</span>
                      {contextScope === 'custom' && (
                        <button 
                          onClick={() => handleRemoveContext(cf.name)}
                          style={{ background: 'transparent', border: 'none', color: isOffending ? 'var(--error-color)' : 'var(--text-color)', marginLeft: '0.5rem', cursor: 'pointer', padding: 0 }}
                        >
                          ✕
                        </button>
                      )}
                    </div>
                  );
                })
              )}
              
              {(() => {
                const totalTokens = Math.round(contextFiles.reduce((acc, f) => acc + f.size, 0) / 4);
                const activeModelObjs = allModels.filter(m => activeIdeModelIds.includes(m.id));
                const hasCloud = activeModelObjs.some(m => m.source_class !== 'local_llm' && m.source_class !== 'local_api');
                return (
                  <div style={{ fontSize: '0.7rem', marginTop: '0.2rem', width: '100%' }}>
                    <span style={{ color: 'var(--text-muted)' }}>Est. ~{totalTokens.toLocaleString()} tokens context. </span>
                    {hasCloud ? (
                      <span style={{ color: 'var(--error-color)' }}>⚠️ {t('idews.cloudWarning', 'Warning: File contents will be sent to external cloud APIs.')}</span>
                    ) : (
                      <span style={{ color: 'var(--success-color)' }}>🔒 {t('idews.localSafe', 'Safe: Only local models selected.')}</span>
                    )}
                  </div>
                );
              })()}
            </div>
          )}

          <textarea 
            className="ide-prompt-textarea"
            placeholder={t('idews.askAboutCode', 'Ask about the code...')}
            rows={4}
            value={promptText}
            onChange={(e) => setPromptText(e.target.value)}
            style={{ marginBottom: 0 }}
          />

          {boundaryEval && !boundaryEval.is_valid && (
            <div style={{ color: 'var(--error-color)', fontSize: '0.8rem', padding: '0.5rem', backgroundColor: 'rgba(var(--error-color-rgb), 0.1)', borderRadius: '4px', border: '1px solid var(--error-color)' }}>
              <strong>⛔ {t('idews.blockedByPolicy', 'Blocked by Policy')}</strong>
              <ul style={{ margin: '0.2rem 0 0 1rem', padding: 0 }}>
                {boundaryEval.errors.map((err, i) => (
                  <li key={i}>{err}</li>
                ))}
              </ul>
            </div>
          )}

          {sendError && (
            <div style={{ marginTop: '0.5rem' }}>
              <ErrorBanner error={parseTrierError(sendError)} onDismiss={() => setSendError(null)} />
            </div>
          )}

          {/* ── Pending File Writes ── */}
          {(() => {
            const pending = ideMessages.flatMap(m =>
              (m.fileWrites ?? []).map((fw, i) => ({ msgId: m.id, fileIdx: i, ...fw }))
            );
            const unapplied = pending.filter(fw => !fw.applied);
            if (pending.length === 0) return null;
            return (
              <div className="ide-pending-writes">
                <div className="ide-pending-writes-header">
                  <span>📝 {t('idews.filesToApply', 'Files to Apply')}</span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    {autoApply && <span style={{ fontSize: '0.68rem', color: '#6ee7b7', fontWeight: 700 }}>AUTO ✓</span>}
                    {unapplied.length > 1 && !autoApply && (
                      <button className="ide-btn-apply-all" onClick={handleApplyAllPending} disabled={!workspacePath} title={t('idews.applyAllTitle', `Write all ${unapplied.length} pending files to disk at once`)}>
                        {t('idews.applyAll', 'Apply All')} ({unapplied.length})
                      </button>
                    )}
                  </div>
                </div>
                <div className="ide-pending-writes-list">
                  {pending.map((fw, idx) => (
                    <div key={idx} className={`ide-pending-write-row${fw.applied ? ' applied' : ''}`}>
                      <span className="ide-pending-write-path" title={fw.path}>
                        {fw.applied ? '✓ ' : ''}{fw.path}
                      </span>
                      <button
                        className="ide-btn-apply-file"
                        onClick={() => handleApplyFile(fw.msgId, fw.fileIdx, fw.path, fw.content)}
                        disabled={fw.applied || !workspacePath}
                        title={fw.applied ? 'Already written to disk' : `Write ${fw.path} to disk`}
                      >
                        {fw.applied ? t('idews.applied', 'Applied') : t('idews.apply', 'Apply')}
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            );
          })()}

          <div className="ide-prompt-actions" style={{ marginTop: '0.5rem' }}>
            {contextScope === 'custom' && (
              <button
                className="ide-btn-secondary"
                onClick={handleAddContext}
                disabled={!activeFile || !!fileError || !fileContent}
                style={{ opacity: (!activeFile || !!fileError || !fileContent) ? 0.5 : 1 }}
                title={t('idews.addFileTitle', "Add the currently open file to the AI's context window so it can read and modify it")}
              >
                {t('idews.addFile', '+ Add File')}
              </button>
            )}
            {isExecuting ? (
              <button className="ide-btn-cancel" onClick={handleCancelIde} title={t('idews.stopTitle', 'Stop generation (Esc)')}>■ {t('idews.stop', 'Stop')}</button>
            ) : (
              <>
                {ideMessages.length > 0 && activeIdeModelIds.length >= 2 && (
                  <>
                    <button className="ide-btn-continue" onClick={handleContinueIde} title={t('idews.continueTitle', 'Have the models continue building together')}>{t('idews.continue', 'Continue →')}</button>
                    <button className={`ide-btn-auto${autoContinue ? ' ide-btn-auto--on' : ''}`} onClick={toggleAutoContinue} title={autoContinue ? t('idews.autoContinueOn', 'Auto-continue ON — click to stop') : t('idews.autoContinueOff', 'Auto: keep building automatically')}>
                      <span className={`ide-auto-dot${autoContinue ? ' ide-auto-dot--on' : ''}`} />
                      {t('idews.auto', 'Auto')} {autoContinue ? t('idews.on', 'ON') : t('idews.off', 'OFF')}
                    </button>
                  </>
                )}
                <button className={`ide-btn-auto${autoApply ? ' ide-btn-auto--on' : ''}`} onClick={toggleAutoApply} title={autoApply ? t('idews.autoApplyOnTitle', 'Auto Apply ON') : t('idews.autoApplyTitle', 'Auto Apply: save files automatically')}>
                  <span className={`ide-auto-dot${autoApply ? ' ide-auto-dot--on' : ''}`} />
                  {autoApply ? `💾 ${t('idews.autoApplyOn', 'Auto Apply ON')}` : `💾 ${t('idews.autoApply', 'Auto Apply')}`}
                </button>
                <DebugContextButton attached={debugContextAttached} onAttach={() => setDebugContextAttached(true)} onDetach={() => setDebugContextAttached(false)} />
                <button
                  className="ide-btn-primary"
                  onClick={handleSendPrompt}
                  disabled={isSending || !promptText.trim() || (boundaryEval?.is_valid === false)}
                  style={{ opacity: (isSending || !promptText.trim() || boundaryEval?.is_valid === false) ? 0.5 : 1 }}
                  title={t('idews.sendPromptTitle', 'Send your prompt to the selected AI models (Enter)')}
                >
                  {isSending ? t('idews.sending', 'Sending...') : t('idews.sendBtn', 'Send')}
                </button>
              </>
            )}
          </div>
        </div>} {/* end ide-prompt-input-area / rightTab=ai */}
      </aside>
      </div> {/* end ide-main-content */}

      {/* ── File Tree Context Menu ── */}
      {contextMenu && (
        <div
          className="ide-context-menu"
          style={{ top: contextMenu.y, left: contextMenu.x }}
          onMouseLeave={() => setContextMenu(null)}
        >
          {contextMenu.entry.is_dir && (
            <button className="ide-context-menu-item" onClick={() => { setNewFileParent(contextMenu.entry.path); setNewFileName(''); setContextMenu(null); }}>
              📄 {t('idews.newFileHere', 'New File Here')}
            </button>
          )}
          <button className="ide-context-menu-item" onClick={() => { setRenaming({ entry: contextMenu.entry, value: contextMenu.entry.name }); setContextMenu(null); }}>
            ✏️ {t('idews.rename', 'Rename')}
          </button>
          <button className="ide-context-menu-item ide-context-menu-item--danger" onClick={() => handleDeleteEntry(contextMenu.entry)}>
            🗑️ {t('idews.delete', 'Delete')}
          </button>
        </div>
      )}

      {/* ── New File Input Overlay ── */}
      {newFileParent !== null && (
        <div className="ide-overlay" onClick={() => setNewFileParent(null)}>
          <div className="ide-overlay-dialog" onClick={e => e.stopPropagation()}>
            <div className="ide-overlay-title">New file in {newFileParent.split(/[\\/]/).pop()}/</div>
            <input
              className="ide-overlay-input"
              autoFocus
              placeholder={t('idews.filenamePlaceholder', 'filename.ext')}
              value={newFileName}
              onChange={e => setNewFileName(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') handleCreateFile(newFileParent, newFileName);
                if (e.key === 'Escape') setNewFileParent(null);
              }}
            />
            <div className="ide-overlay-actions">
              <button className="ide-btn-primary" onClick={() => handleCreateFile(newFileParent, newFileName)} disabled={!newFileName.trim()}>{t('idews.create', 'Create')}</button>
              <button className="ide-btn-secondary" onClick={() => setNewFileParent(null)}>{t('idews.cancel', 'Cancel')}</button>
            </div>
          </div>
        </div>
      )}

      {/* ── Rename Input Overlay ── */}
      {renaming && (
        <div className="ide-overlay" onClick={() => setRenaming(null)}>
          <div className="ide-overlay-dialog" onClick={e => e.stopPropagation()}>
            <div className="ide-overlay-title">Rename "{renaming.entry.name}"</div>
            <input
              className="ide-overlay-input"
              autoFocus
              value={renaming.value}
              onChange={e => setRenaming({ ...renaming, value: e.target.value })}
              onKeyDown={e => {
                if (e.key === 'Enter') handleRenameConfirm();
                if (e.key === 'Escape') setRenaming(null);
              }}
            />
            <div className="ide-overlay-actions">
              <button className="ide-btn-primary" onClick={handleRenameConfirm} disabled={!renaming.value.trim()}>{t('idews.rename', 'Rename')}</button>
              <button className="ide-btn-secondary" onClick={() => setRenaming(null)}>{t('idews.cancel', 'Cancel')}</button>
            </div>
          </div>
        </div>
      )}

      {/* ── Module Loader (reads registry, loads modules, runs silently) ── */}
      <IdeModuleLoader workspacePath={workspacePath} onModulesChange={setLoadedModules} />

      <ProjectContextPanel
        isOpen={projectContextPanelOpen}
        onClose={() => setProjectContextPanelOpen(false)}
        workspacePath={workspacePath}
        onContextChanged={ctx => setActiveProjectContext(ctx)}
      />
    </div>
  );
}

