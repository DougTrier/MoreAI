// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * AIWebViewWorkspace.tsx — AI-native shared WebView workspace
 * ===========================================================
 * W1 browser chrome, tab state, permission indicators, and governed Tauri
 * command wiring for the AI WebView roadmap. The real browsing surface is the
 * Rust-managed WebView2 window; this workspace renders the shared control deck,
 * action feed, and always-visible governance state.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '../lib/tauriEvents';
import { useTranslation } from '../i18n';
import { registerCoeSurfaceAdapter } from '../lib/coeSurfaceContract';
import {
  AI_WEBVIEW_OPEN_EVENT,
  clearQueuedAiWebViewOpen,
  consumeQueuedAiWebViewOpen,
  type AiWebViewOpenDetail,
} from '../lib/aiWebViewOpenBridge';
import {
  COE_WEBVIEW_ACTIONS,
  COE_WEBVIEW_POP_OUT_CONTRACT,
  buildCoeWebViewDraftFormPrompt,
  buildCoeWebViewNoPermissionMessage,
  buildCoeWebViewSafeSummary,
  buildCoeWebViewSummaryPrompt,
  canCoeActOnWebView,
  canCoeInspectWebView,
  classifyCoeWebViewSensitivity,
  sanitizeCoeWebViewSelectedText,
  type CoeWebViewPermissionState,
  type CoeWebViewSnapshot,
} from '../lib/coeWebViewContract';
import './AIWebViewWorkspace.css';

type ActionTier = 'read_only' | 'interactive' | 'form_fill' | 'transactional';
type ControlState = 'user_control' | 'agent_queued' | 'agent_executing' | 'transferring';

interface WebviewStatus {
  tab_id?: string | null;
  current_url: string;
  title: string;
  is_loading: boolean;
  is_https: boolean;
  permission_ceiling: ActionTier;
  control_state: ControlState;
  browser_window_created: boolean;
}

interface WebviewNavigationEvent {
  tab_id?: string | null;
  url: string;
  title: string;
  is_https: boolean;
}

interface WebviewTitleEvent {
  tab_id?: string | null;
  title: string;
}

interface BrowserTab {
  id: string;
  title: string;
  url: string;
  lastActiveAt: number;
}

interface FeedItem {
  id: string;
  kind: 'info' | 'success' | 'warning' | 'error';
  text: string;
  at: string;
}

interface PageTextResult {
  url: string;
  title: string;
  text: string;
  word_count: number;
}

const HOME_URL = '';
const MAX_TABS = 8;

function newTab(): BrowserTab {
  const now = Date.now();
  return {
    id: `tab-${now}-${Math.random().toString(16).slice(2)}`,
    title: 'Home',
    url: HOME_URL,
    lastActiveAt: now,
  };
}

function tierLabel(tier: ActionTier): string {
  switch (tier) {
    case 'read_only': return 'READ ONLY';
    case 'interactive': return 'INTERACTIVE';
    case 'form_fill': return 'FORM FILL';
    case 'transactional': return 'TRANSACTIONAL';
  }
}

function controlLabel(state: ControlState): string {
  switch (state) {
    case 'user_control': return 'You are in control';
    case 'agent_queued': return 'Agent queued';
    case 'agent_executing': return 'Agent is browsing';
    case 'transferring': return 'Transferring control';
  }
}

function securityLabel(url: string, isHttps: boolean): string {
  if (!url) return 'Local home';
  return isHttps ? '🔒 HTTPS' : '⚠ HTTP';
}

export default function AIWebViewWorkspace() {
  const { t } = useTranslation();
  const initialTab = useMemo(() => newTab(), []);
  const [tabs, setTabs] = useState<BrowserTab[]>([initialTab]);
  const [activeTabId, setActiveTabId] = useState(initialTab.id);
  const [addressDraft, setAddressDraft] = useState('');
  const [loading, setLoading] = useState(false);
  const [title, setTitle] = useState('AI WebView Home');
  const [currentUrl, setCurrentUrl] = useState('');
  const [isHttps, setIsHttps] = useState(false);
  const [permissionCeiling, setPermissionCeiling] = useState<ActionTier>('read_only');
  const [controlState, setControlState] = useState<ControlState>('user_control');
  const [feedCollapsed, setFeedCollapsed] = useState(false);
  const [inspectPermission, setInspectPermission] = useState<CoeWebViewPermissionState>('not_requested');
  const [actionPermission, setActionPermission] = useState<CoeWebViewPermissionState>('not_requested');
  const [selectedTextDraft, setSelectedTextDraft] = useState('');
  const [approvedSelectedText, setApprovedSelectedText] = useState('');
  const [selectedTextUpdatedAt, setSelectedTextUpdatedAt] = useState<string | null>(null);
  const [browserWindowCreated, setBrowserWindowCreated] = useState(false);
  const [coeWebNotice, setCoeWebNotice] = useState<string | null>(null);
  const [coePageSummary, setCoePageSummary] = useState<string | null>(null);
  const [coeDraftFormText, setCoeDraftFormText] = useState('');
  const [coeBusy, setCoeBusy] = useState(false);
  const [feed, setFeed] = useState<FeedItem[]>([
    {
      id: 'welcome',
      kind: 'info',
      text: 'AI WebView ready. First-contact domains start at read-only observation.',
      at: new Date().toLocaleTimeString(),
    },
  ]);
  const addressRef = useRef<HTMLInputElement>(null);
  const lastExternalOpenRef = useRef<{ url: string; at: number } | null>(null);

  const activeTab = tabs.find(tab => tab.id === activeTabId) ?? tabs[0];
  const sensitiveState = useMemo(
    () => classifyCoeWebViewSensitivity(currentUrl || addressDraft, title),
    [addressDraft, currentUrl, title],
  );
  const coeWebSnapshot = useMemo<CoeWebViewSnapshot>(() => ({
    url: currentUrl,
    title,
    isLoading: loading,
    isHttps,
    permissionCeiling,
    controlState,
    browserWindowCreated,
    inspectPermission,
    actionPermission,
    selectedTextApproved: Boolean(approvedSelectedText.trim()),
    selectedText: approvedSelectedText,
    selectedTextUpdatedAt,
    sensitivePage: sensitiveState.sensitive,
    sensitiveReason: sensitiveState.reason,
    lastSummary: coePageSummary,
    lastNotice: coeWebNotice,
  }), [
    actionPermission,
    approvedSelectedText,
    browserWindowCreated,
    coePageSummary,
    coeWebNotice,
    controlState,
    currentUrl,
    inspectPermission,
    isHttps,
    loading,
    permissionCeiling,
    selectedTextUpdatedAt,
    sensitiveState.reason,
    sensitiveState.sensitive,
    title,
  ]);

  const pushFeed = useCallback((kind: FeedItem['kind'], text: string) => {
    setFeed(prev => [{ id: `${Date.now()}-${Math.random()}`, kind, text, at: new Date().toLocaleTimeString() }, ...prev].slice(0, 80));
  }, []);

  const applyStatus = useCallback((status: WebviewStatus) => {
    setCurrentUrl(status.current_url);
    setAddressDraft(status.current_url);
    setTitle(status.title || 'Untitled page');
    setLoading(status.is_loading);
    setIsHttps(status.is_https);
    setPermissionCeiling(status.permission_ceiling);
    setControlState(status.control_state);
    setBrowserWindowCreated(status.browser_window_created);
  }, []);

  const updateTabById = useCallback((id: string, patch: Partial<BrowserTab>) => {
    setTabs(prev => prev.map(tab => tab.id === id ? { ...tab, ...patch, lastActiveAt: Date.now() } : tab));
  }, []);

  const resetPageScopedCoePermissions = useCallback((reason: string) => {
    setInspectPermission('not_requested');
    setActionPermission('not_requested');
    setApprovedSelectedText('');
    setSelectedTextUpdatedAt(null);
    setCoePageSummary(null);
    setCoeDraftFormText('');
    setCoeWebNotice(reason);
  }, []);

  const approveInspect = useCallback(() => {
    setInspectPermission('approved');
    const message = 'COE inspect permission approved for this page. COE may read visible page text only; hidden DOM and private form fields remain excluded.';
    setCoeWebNotice(message);
    pushFeed('success', message);
  }, [pushFeed]);

  const revokeInspect = useCallback(() => {
    setInspectPermission('revoked');
    setCoePageSummary(null);
    const message = 'COE inspect permission revoked. COE is back to URL, title, and browser chrome only.';
    setCoeWebNotice(message);
    pushFeed('warning', message);
  }, [pushFeed]);

  const approveAction = useCallback(() => {
    setActionPermission('approved');
    const message = sensitiveState.sensitive
      ? `COE action permission approved, but sensitive-page exact-action confirmation is still required. ${sensitiveState.reason ?? ''}`.trim()
      : 'COE action permission approved for this page. COE still previews actions before execution.';
    setCoeWebNotice(message);
    pushFeed(sensitiveState.sensitive ? 'warning' : 'success', message);
  }, [pushFeed, sensitiveState.reason, sensitiveState.sensitive]);

  const revokeAction = useCallback(() => {
    setActionPermission('revoked');
    const message = 'COE action permission revoked. COE cannot click, type, submit, or navigate for the user.';
    setCoeWebNotice(message);
    pushFeed('warning', message);
  }, [pushFeed]);

  const approveSelectedText = useCallback(() => {
    const approved = sanitizeCoeWebViewSelectedText(selectedTextDraft, true) ?? '';
    setApprovedSelectedText(approved);
    setSelectedTextUpdatedAt(new Date().toISOString());
    const message = approved
      ? 'User-approved selected text is now available to COE for this page.'
      : 'No selected text was approved for COE.';
    setCoeWebNotice(message);
    pushFeed(approved ? 'success' : 'warning', message);
  }, [pushFeed, selectedTextDraft]);

  const summarizeVisiblePage = useCallback(async (intent = 'Summarize the visible page.') => {
    const inspectPolicy = canCoeInspectWebView(coeWebSnapshot);
    if (!inspectPolicy.allowed) {
      const message = inspectPolicy.blockedReason ?? buildCoeWebViewNoPermissionMessage('inspect');
      setCoeWebNotice(message);
      pushFeed('warning', message);
      return message;
    }

    setCoeBusy(true);
    try {
      const page = await invoke<PageTextResult>('webview_get_page_text', { tabId: activeTabId });
      const prompt = buildCoeWebViewSummaryPrompt(intent, coeWebSnapshot, page.text);
      const summary = [
        `Prepared COE page-summary prompt from ${page.word_count} approved visible words.`,
        `Title: ${page.title || coeWebSnapshot.title || 'Untitled page'}.`,
        `URL: ${page.url || coeWebSnapshot.url || 'unknown'}.`,
        'Hidden DOM, password fields, payment fields, private form fields, and form values were excluded before text was returned.',
      ].join(' ');
      setCoePageSummary(summary);
      setCoeWebNotice(summary);
      pushFeed('success', summary);
      window.dispatchEvent(new CustomEvent('coe:web_summary_ready', {
        detail: { prompt, url: page.url, title: page.title, wordCount: page.word_count },
      }));
      return prompt;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setCoeWebNotice(message);
      pushFeed('error', message);
      return message;
    } finally {
      setCoeBusy(false);
    }
  }, [activeTabId, coeWebSnapshot, pushFeed]);

  const showWebViewGuideOverlay = useCallback(async () => {
    const inspectPolicy = canCoeInspectWebView(coeWebSnapshot);
    if (!inspectPolicy.allowed) {
      const message = inspectPolicy.blockedReason ?? buildCoeWebViewNoPermissionMessage('inspect');
      setCoeWebNotice(message);
      pushFeed('warning', message);
      return;
    }
    const script = `(function(){
      var id='more-ai-coe-webview-guide-overlay';
      var old=document.getElementById(id);
      if(old) old.remove();
      var box=document.createElement('div');
      box.id=id;
      box.textContent='COE guide: look here first. No clicks or typing were performed.';
      box.style.cssText='position:fixed;top:18px;left:50%;transform:translateX(-50%);z-index:2147483647;background:rgba(30,27,75,.96);color:#fff;border:2px solid #f59e0b;border-radius:999px;padding:10px 16px;font:700 13px system-ui,Segoe UI,sans-serif;box-shadow:0 0 0 4px rgba(245,158,11,.18),0 16px 42px rgba(0,0,0,.45);pointer-events:none;';
      document.documentElement.appendChild(box);
      setTimeout(function(){ var el=document.getElementById(id); if(el) el.remove(); }, 6500);
      return 'COE guide overlay shown';
    })()`;
    try {
      await invoke<string>('webview_execute_script', { script, developerMode: true, tabId: activeTabId });
      const message = 'COE guide overlay shown in the pop-out WebView. No page action was performed.';
      setCoeWebNotice(message);
      pushFeed('success', message);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setCoeWebNotice(message);
      pushFeed('error', message);
    }
  }, [activeTabId, coeWebSnapshot, pushFeed]);

  const prepareFormDraft = useCallback((intent = 'Draft form text for the current page.') => {
    const actionPolicy = canCoeActOnWebView(coeWebSnapshot);
    const prompt = buildCoeWebViewDraftFormPrompt(intent, coeWebSnapshot);
    const message = actionPolicy.allowed
      ? 'COE prepared draft form text in More AI. Review it before any copy/paste or page action.'
      : `COE prepared draft text only. ${actionPolicy.blockedReason ?? 'No page action permission is available.'}`;
    setCoeDraftFormText(prompt);
    setCoeWebNotice(message);
    pushFeed(actionPolicy.allowed ? 'success' : 'warning', message);
    return prompt;
  }, [coeWebSnapshot, pushFeed]);

  const navigate = useCallback(async (target: string, targetTabId = activeTabId) => {
    const trimmed = target.trim();
    if (!trimmed) return;
    resetPageScopedCoePermissions('COE WebView page permissions reset for the new navigation.');
    setLoading(true);
    pushFeed('info', `Navigate requested: ${trimmed}`);
    try {
      const status = await invoke<WebviewStatus>('webview_navigate', { url: trimmed, tabId: targetTabId });
      applyStatus(status);
      updateTabById(targetTabId, { url: status.current_url || trimmed, title: status.title || trimmed });
    } catch (err) {
      setLoading(false);
      pushFeed('error', err instanceof Error ? err.message : String(err));
    }
  }, [activeTabId, applyStatus, pushFeed, resetPageScopedCoePermissions, updateTabById]);

  const openExternalRequest = useCallback((detail: AiWebViewOpenDetail) => {
    const target = detail.url?.trim();
    if (!target) return;
    const now = Date.now();
    const last = lastExternalOpenRef.current;
    if (last?.url === target && now - last.at < 1000) return;
    lastExternalOpenRef.current = { url: target, at: now };
    clearQueuedAiWebViewOpen();
    pushFeed('info', `DugBee requested ${detail.label ?? target}.`);
    void navigate(target);
  }, [navigate, pushFeed]);

  useEffect(() => {
    const queued = consumeQueuedAiWebViewOpen();
    if (queued) openExternalRequest(queued);

    const handleOpenUrl = (event: Event) => {
      const detail = (event as CustomEvent<AiWebViewOpenDetail>).detail;
      if (detail?.url) openExternalRequest(detail);
    };

    window.addEventListener(AI_WEBVIEW_OPEN_EVENT, handleOpenUrl);
    return () => window.removeEventListener(AI_WEBVIEW_OPEN_EVENT, handleOpenUrl);
  }, [openExternalRequest]);

  const goBack = useCallback(async () => {
    setLoading(true);
    try {
      const status = await invoke<WebviewStatus>('webview_go_back', { tabId: activeTabId });
      applyStatus(status);
      pushFeed('info', 'Back navigation requested.');
    } catch (err) {
      setLoading(false);
      pushFeed('error', err instanceof Error ? err.message : String(err));
    }
  }, [activeTabId, applyStatus, pushFeed]);

  const goForward = useCallback(async () => {
    setLoading(true);
    try {
      const status = await invoke<WebviewStatus>('webview_go_forward', { tabId: activeTabId });
      applyStatus(status);
      pushFeed('info', 'Forward navigation requested.');
    } catch (err) {
      setLoading(false);
      pushFeed('error', err instanceof Error ? err.message : String(err));
    }
  }, [activeTabId, applyStatus, pushFeed]);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const status = await invoke<WebviewStatus>('webview_reload', { tabId: activeTabId });
      applyStatus(status);
      pushFeed('info', 'Reload requested.');
    } catch (err) {
      setLoading(false);
      pushFeed('error', err instanceof Error ? err.message : String(err));
    }
  }, [activeTabId, applyStatus, pushFeed]);

  const createTab = useCallback(() => {
    setTabs(prev => {
      const tab = newTab();
      const withNew = [...prev, tab];
      const capped = withNew.length <= MAX_TABS
        ? withNew
        : withNew.filter(t => t.id !== [...withNew].filter(t => t.id !== tab.id).sort((a, b) => a.lastActiveAt - b.lastActiveAt)[0]?.id);
      setActiveTabId(tab.id);
      setAddressDraft('');
      setCurrentUrl('');
      setTitle('AI WebView Home');
      setIsHttps(false);
      setLoading(false);
      void invoke('webview_hide_browser', { tabId: null }).catch(() => undefined);
      pushFeed('info', 'Opened a new AI WebView tab.');
      return capped;
    });
  }, [pushFeed]);

  const closeTab = useCallback((id: string) => {
    setTabs(prev => {
      if (prev.length === 1) return prev;
      void invoke('webview_hide_browser', { tabId: id }).catch(() => undefined);
      const idx = prev.findIndex(t => t.id === id);
      const next = prev.filter(t => t.id !== id);
      if (activeTabId === id) {
        const replacement = next[Math.max(0, idx - 1)] ?? next[0];
        setActiveTabId(replacement.id);
        setAddressDraft(replacement.url);
        setCurrentUrl(replacement.url);
        setTitle(replacement.title || 'AI WebView Home');
        setIsHttps(replacement.url.startsWith('https://'));
        if (replacement.url) {
          void invoke('webview_show_browser', { tabId: replacement.id })
            .catch(() => navigate(replacement.url, replacement.id));
        } else {
          void invoke('webview_hide_browser', { tabId: null }).catch(() => undefined);
        }
      }
      return next;
    });
  }, [activeTabId, navigate]);

  const selectTab = useCallback((tab: BrowserTab) => {
    setActiveTabId(tab.id);
    setTabs(prev => prev.map(t => t.id === tab.id ? { ...t, lastActiveAt: Date.now() } : t));
    setAddressDraft(tab.url);
    setCurrentUrl(tab.url);
    setTitle(tab.title || 'AI WebView Home');
    setIsHttps(tab.url.startsWith('https://'));
    if (tab.url) {
      void invoke('webview_show_browser', { tabId: tab.id })
        .catch(() => navigate(tab.url, tab.id));
    } else {
      void invoke('webview_hide_browser', { tabId: null }).catch(() => undefined);
    }
  }, [navigate]);

  useEffect(() => {
    const unregister = registerCoeSurfaceAdapter({
      surfaceId: 'webview',
      actions: COE_WEBVIEW_ACTIONS,
      contextProvider: (base) => ({
        ...base,
        selectedItem: {
          kind: 'web_page',
          id: coeWebSnapshot.url || 'ai-webview-home',
          label: coeWebSnapshot.title || coeWebSnapshot.url || 'AI WebView Home',
          text: coeWebSnapshot.url,
          metadata: {
            bridgeContext: COE_WEBVIEW_POP_OUT_CONTRACT.context,
            isHttps: coeWebSnapshot.isHttps,
            isLoading: coeWebSnapshot.isLoading,
          },
        },
        userSelection: sanitizeCoeWebViewSelectedText(coeWebSnapshot.selectedText, coeWebSnapshot.selectedTextApproved),
        safeSummary: buildCoeWebViewSafeSummary(coeWebSnapshot),
        availableActions: COE_WEBVIEW_ACTIONS,
        lastError: null,
        metadata: {
          ...base.metadata,
          popOutContract: COE_WEBVIEW_POP_OUT_CONTRACT,
          webView: coeWebSnapshot,
        },
      }),
      actionHandlers: {
        'webview.ask_state': (_request, context) => ({
          status: 'success',
          actionId: 'webview.ask_state',
          surfaceId: context.surfaceId,
          message: context.safeSummary,
          output: { snapshot: coeWebSnapshot },
        }),
        'webview.request_inspect_permission': (_request, context) => ({
          status: 'needs_approval',
          actionId: 'webview.request_inspect_permission',
          surfaceId: context.surfaceId,
          message: 'Let COE inspect this page?',
          needsApprovalReason: 'COE can read approved visible page text only after the user grants inspect permission.',
          nextSteps: ['Press "Let COE inspect this page?" in the AI WebView COE dock.'],
        }),
        'webview.request_action_permission': (_request, context) => ({
          status: 'needs_approval',
          actionId: 'webview.request_action_permission',
          surfaceId: context.surfaceId,
          message: 'Let COE act on this page?',
          needsApprovalReason: 'COE needs separate action permission before clicking, typing, submitting, or navigating for the user.',
          nextSteps: ['Press "Let COE act on this page?" in the AI WebView COE dock, then confirm each sensitive action.'],
        }),
        'webview.summarize_visible_page': async (request, context) => {
          const policy = canCoeInspectWebView(coeWebSnapshot);
          if (!policy.allowed) {
            return {
              status: 'blocked',
              actionId: request.actionId,
              surfaceId: context.surfaceId,
              message: policy.blockedReason ?? buildCoeWebViewNoPermissionMessage('inspect'),
              nextSteps: ['Approve inspection before asking COE to summarize the visible page.'],
            };
          }
          const prompt = await summarizeVisiblePage(request.intent ?? 'Summarize the visible page.');
          return {
            status: 'success',
            actionId: request.actionId,
            surfaceId: context.surfaceId,
            message: 'COE prepared a visible-page summary prompt from approved page text.',
            output: { prompt },
          };
        },
        'webview.guide_visible_page': async (request, context) => {
          const policy = canCoeInspectWebView(coeWebSnapshot);
          if (!policy.allowed) {
            return {
              status: 'blocked',
              actionId: request.actionId,
              surfaceId: context.surfaceId,
              message: policy.blockedReason ?? buildCoeWebViewNoPermissionMessage('inspect'),
              nextSteps: ['Approve inspection before asking COE to guide visually on the page.'],
            };
          }
          await showWebViewGuideOverlay();
          return {
            status: 'success',
            actionId: request.actionId,
            surfaceId: context.surfaceId,
            message: 'COE showed a non-clicking visual guide overlay in the pop-out WebView.',
          };
        },
        'webview.draft_form_text': (request, context) => {
          const prompt = prepareFormDraft(request.intent ?? 'Draft form text for this page.');
          return {
            status: 'success',
            actionId: request.actionId,
            surfaceId: context.surfaceId,
            message: 'COE prepared form text as a draft in More AI only. Nothing was typed into the web page.',
            output: { prompt },
          };
        },
      },
    });
    return unregister;
  }, [coeWebSnapshot, prepareFormDraft, showWebViewGuideOverlay, summarizeVisiblePage]);

  useEffect(() => {
    if (localStorage.getItem('coe_active') !== 'true') return;
    window.dispatchEvent(new CustomEvent('coe:web_context', {
      detail: {
        safeSummary: buildCoeWebViewSafeSummary(coeWebSnapshot),
        snapshot: coeWebSnapshot,
        popOutContract: COE_WEBVIEW_POP_OUT_CONTRACT,
      },
    }));
  }, [coeWebSnapshot]);

  useEffect(() => {
    const handleCoeCapabilityHandoff = (event: Event) => {
      const detail = (event as CustomEvent<{
        primarySurfaceId?: string;
        capabilityName?: string;
        originalUserIntent?: string;
        safeUserMessage?: string;
      }>).detail;
      if (detail?.primarySurfaceId !== 'webview') return;
      const message = `${detail.capabilityName ?? 'COE'} is ready to help in AI WebView. Approve inspect before page reading, and approve action separately before any clicking or typing.`;
      setCoeWebNotice(message);
      pushFeed('info', detail.safeUserMessage ?? message);
      if (/summarize|read|inspect|what.*page|visible page/i.test(detail.originalUserIntent ?? '')) {
        void summarizeVisiblePage(detail.originalUserIntent);
      }
      if (/form|reply|message|draft|write/i.test(detail.originalUserIntent ?? '')) {
        prepareFormDraft(detail.originalUserIntent);
      }
    };
    window.addEventListener('coe:capability-handoff', handleCoeCapabilityHandoff);
    return () => window.removeEventListener('coe:capability-handoff', handleCoeCapabilityHandoff);
  }, [prepareFormDraft, pushFeed, summarizeVisiblePage]);

  useEffect(() => {
    let disposed = false;
    const unlisteners: UnlistenFn[] = [];

    invoke<WebviewStatus>('webview_get_status')
      .then(status => { if (!disposed) applyStatus(status); })
      .catch(err => pushFeed('warning', `AI WebView status unavailable: ${String(err)}`));

    Promise.all([
      listen<WebviewNavigationEvent>('webview:navigation_committed', event => {
        const payload = event.payload;
        const eventTabId = payload.tab_id ?? activeTabId;
        const nextTitle = payload.title || payload.url;
        updateTabById(eventTabId, { url: payload.url, title: nextTitle });
        if (!payload.tab_id || eventTabId === activeTabId) {
          setCurrentUrl(payload.url);
          setAddressDraft(payload.url);
          setTitle(nextTitle);
          setIsHttps(payload.is_https);
          setLoading(true);
          setBrowserWindowCreated(true);
        }
      }),
      listen<WebviewNavigationEvent>('webview:page_loaded', event => {
        const payload = event.payload;
        const eventTabId = payload.tab_id ?? activeTabId;
        const nextTitle = payload.title || payload.url;
        updateTabById(eventTabId, { url: payload.url, title: nextTitle });
        if (!payload.tab_id || eventTabId === activeTabId) {
          resetPageScopedCoePermissions('COE WebView page permissions reset because the pop-out loaded a page.');
          setCurrentUrl(payload.url);
          setAddressDraft(payload.url);
          setTitle(nextTitle);
          setIsHttps(payload.is_https);
          setLoading(false);
          setBrowserWindowCreated(true);
          pushFeed('success', `Loaded: ${nextTitle}`);
        }
        // COE-6-3: announce page load to DugBee
        if ((!payload.tab_id || eventTabId === activeTabId) && localStorage.getItem('coe_active') === 'true') {
          window.dispatchEvent(new CustomEvent('coe:web_navigated', {
            detail: { url: payload.url, title: payload.title || '', bridgeContext: COE_WEBVIEW_POP_OUT_CONTRACT.context }
          }));
        }
      }),
      listen<WebviewTitleEvent>('webview:title_changed', event => {
        const eventTabId = event.payload.tab_id ?? activeTabId;
        const nextTitle = event.payload.title || 'Untitled page';
        updateTabById(eventTabId, { title: nextTitle });
        if (!event.payload.tab_id || eventTabId === activeTabId) {
          setTitle(nextTitle);
        }
      }),
      listen<WebviewNavigationEvent>('webview:navigation_blocked', event => {
        const eventTabId = event.payload.tab_id ?? activeTabId;
        if (!event.payload.tab_id || eventTabId === activeTabId) {
          setLoading(false);
        }
        pushFeed('warning', `Blocked navigation: ${event.payload.url}`);
      }),
    ]).then(listeners => {
      if (disposed) listeners.forEach(fn => fn());
      else unlisteners.push(...listeners);
    });

    return () => {
      disposed = true;
      unlisteners.forEach(fn => fn());
    };
  }, [activeTabId, applyStatus, pushFeed, resetPageScopedCoePermissions, updateTabById]);

  const inspectPolicy = canCoeInspectWebView(coeWebSnapshot);
  const actionPolicy = canCoeActOnWebView(coeWebSnapshot);
  const approvedSelection = sanitizeCoeWebViewSelectedText(approvedSelectedText, Boolean(approvedSelectedText.trim()));

  return (
    <section className="ai-webview-workspace" aria-label={t('webview.title', 'AI WebView')}>
      <div className="ai-webview-topbar">
        <div className="ai-webview-title-block">
          <span className="ai-webview-kicker">{t('webview.kicker', 'Shared operational browser')}</span>
          <h2>{t('webview.title', 'AI WebView')}</h2>
        </div>
        <div className="ai-webview-status-strip">
          <span className={`ai-webview-tier ai-webview-tier--${permissionCeiling}`} title="Read Only — the AI can observe but cannot click or navigate">{tierLabel(permissionCeiling)}</span>
          <span className={`ai-webview-control ai-webview-control--${controlState}`} title="You are in control — you drive navigation; the AI observes and assists">{controlLabel(controlState)}</span>
          <span className="ai-webview-security" title="Local home — return to the AI WebView home page with quick-start links">{securityLabel(currentUrl, isHttps)}</span>
        </div>
      </div>

      <div className="ai-webview-tabs" role="tablist" aria-label="AI WebView browser tabs">
        {tabs.map(tab => (
          <button
            key={tab.id}
            className={`ai-webview-tab${tab.id === activeTabId ? ' ai-webview-tab--active' : ''}`}
            onClick={() => selectTab(tab)}
            title={tab.url || 'AI WebView Home'}
          >
            <span>{tab.title || 'Home'}</span>
            {tabs.length > 1 && (
              <span
                className="ai-webview-tab-close"
                role="button"
                tabIndex={0}
                aria-label="Close tab"
                onClick={(e) => { e.stopPropagation(); closeTab(tab.id); }}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); closeTab(tab.id); } }}
              >×</span>
            )}
          </button>
        ))}
        <button className="ai-webview-new-tab" onClick={createTab} title="New tab — open an additional browser tab">＋</button>
      </div>

      <div className="ai-webview-chrome">
        <button onClick={goBack} title="Back — navigate to the previous page">←</button>
        <button onClick={goForward} title="Forward — navigate to the next page">→</button>
        <button onClick={reload} title="Refresh — reload the current page">⟳</button>
        <form
          className="ai-webview-address-form"
          onSubmit={(e) => {
            e.preventDefault();
            void navigate(addressDraft);
          }}
        >
          <span className="ai-webview-address-security">{securityLabel(addressDraft || currentUrl, (addressDraft || currentUrl).startsWith('https://'))}</span>
          <input
            ref={addressRef}
            value={addressDraft}
            onChange={(e) => setAddressDraft(e.target.value)}
            placeholder={t('webview.addressPlaceholder', 'Enter URL or search phrase')}
            aria-label="AI WebView address bar"
            title="Address bar — enter a URL or search phrase. The AI can also navigate here."
          />
        </form>
        <button className="ai-webview-open-btn" onClick={() => void navigate(addressDraft || activeTab.url || 'https://www.bing.com')} title="Pop-out — open this page in a separate floating window">Open in Pop-out ↗</button>
      </div>

      <div className="ai-webview-coe-dock" data-testid="webview-coe-dock">
        <div className="ai-webview-coe-dock-head">
          <div>
            <span className="ai-webview-coe-kicker">COE Web Bridge</span>
            <strong>Pop-out runs as a separate Tauri WebView2 bridge context</strong>
            <p>{COE_WEBVIEW_POP_OUT_CONTRACT.description}</p>
          </div>
          <span className={`ai-webview-coe-sensitive${sensitiveState.sensitive ? ' ai-webview-coe-sensitive--active' : ''}`}>
            {sensitiveState.sensitive ? 'Sensitive page guard active' : 'Standard page guard'}
          </span>
        </div>

        <div className="ai-webview-coe-permissions">
          <div className="ai-webview-coe-permission-card">
            <strong>Let COE inspect this page?</strong>
            <p>Allows COE to read approved visible page text only. Password fields, payment fields, private form fields, hidden DOM, and form values stay excluded.</p>
            <div className="ai-webview-coe-actions">
              <button onClick={approveInspect} disabled={inspectPermission === 'approved'}>Approve Inspect</button>
              <button onClick={revokeInspect}>Revoke Inspect</button>
            </div>
            <span className={`ai-webview-coe-state ai-webview-coe-state--${inspectPermission}`}>Inspect: {inspectPermission.replace('_', ' ')}</span>
          </div>

          <div className="ai-webview-coe-permission-card">
            <strong>Let COE act on this page?</strong>
            <p>Separate approval for clicks, typing, navigation, or submits. Sensitive pages still require exact-action confirmation before anything changes.</p>
            <div className="ai-webview-coe-actions">
              <button onClick={approveAction} disabled={actionPermission === 'approved'}>Approve Action</button>
              <button onClick={revokeAction}>Revoke Action</button>
            </div>
            <span className={`ai-webview-coe-state ai-webview-coe-state--${actionPermission}`}>Action: {actionPermission.replace('_', ' ')}</span>
          </div>

          <div className="ai-webview-coe-permission-card">
            <strong>User-approved selected text</strong>
            <p>Paste text you selected in the pop-out, then approve it before COE can use it.</p>
            <textarea
              value={selectedTextDraft}
              onChange={(e) => setSelectedTextDraft(e.target.value)}
              placeholder="Paste selected page text here..."
              aria-label="User-approved selected text for COE"
            />
            <div className="ai-webview-coe-actions">
              <button onClick={approveSelectedText}>Approve Selected Text</button>
              <button onClick={() => { setSelectedTextDraft(''); setApprovedSelectedText(''); setSelectedTextUpdatedAt(null); }}>Clear</button>
            </div>
          </div>
        </div>

        {sensitiveState.sensitive && (
          <div className="ai-webview-coe-warning" role="alert">
            {sensitiveState.reason} COE action is blocked here unless you approve the exact action after reviewing it.
          </div>
        )}

        <div className="ai-webview-coe-toolbar">
          <button onClick={() => void summarizeVisiblePage()} disabled={coeBusy || !inspectPolicy.allowed}>
            {coeBusy ? 'Preparing summary...' : 'Summarize Visible Page'}
          </button>
          <button onClick={() => void showWebViewGuideOverlay()} disabled={!inspectPolicy.allowed}>Show COE Guide Overlay</button>
          <button onClick={() => prepareFormDraft()}>Draft Form Text Only</button>
          <span>{inspectPolicy.allowed ? 'Inspect approved' : inspectPolicy.blockedReason}</span>
          <span>{actionPolicy.allowed ? 'Action path available' : actionPolicy.blockedReason}</span>
        </div>

        {(coeWebNotice || coePageSummary || approvedSelection || coeDraftFormText) && (
          <div className="ai-webview-coe-output" data-testid="webview-coe-output">
            {coeWebNotice && <p><strong>COE:</strong> {coeWebNotice}</p>}
            {coePageSummary && <p><strong>Summary state:</strong> {coePageSummary}</p>}
            {approvedSelection && <p><strong>Approved selected text:</strong> {approvedSelection}</p>}
            {coeDraftFormText && (
              <details open>
                <summary>Draft-only form prompt</summary>
                <pre>{coeDraftFormText}</pre>
              </details>
            )}
          </div>
        )}
      </div>

      {loading && <div className="ai-webview-progress"><span /></div>}

      <div className={`ai-webview-main${feedCollapsed ? ' ai-webview-main--feed-collapsed' : ''}`}>
        <main className="ai-webview-browser-panel">
          <div className="ai-webview-page-card">
            <div className="ai-webview-page-title-row">
              <span className="ai-webview-page-icon">🌐</span>
              <div>
                <h3>{title || activeTab.title}</h3>
                <p>{currentUrl || t('webview.homeSubtitle', 'Enter a URL above or pick a shortcut, then click "Open in Pop-out ↗" — the browser opens as a separate window beside the main app.')}</p>
              </div>
            </div>
            {!currentUrl && (
              <div className="ai-webview-home-grid">
                {['https://www.bing.com', 'https://github.com', 'https://docs.rs', 'https://developer.mozilla.org'].map(url => (
                  <button key={url} onClick={() => void navigate(url)}>{url.replace('https://', '')}</button>
                ))}
              </div>
            )}
            <div className="ai-webview-invariant-box">
              <strong>Visible co-navigation invariant:</strong> agent actions must be previewed, tier-classified, and visible before execution. W1 enables human browsing and the governed command/event surface only.
            </div>
          </div>
        </main>

        <aside className="ai-webview-feed" aria-label="AI WebView action feed">
          <div className="ai-webview-feed-header">
            <div>
              <strong>{t('webview.actionFeed', 'Agent Action Feed')}</strong>
              <span>{feed.length} events</span>
            </div>
            <button onClick={() => setFeedCollapsed(v => !v)} title="Agent Action Feed — log of AI navigation actions and observations on this page">{feedCollapsed ? 'Show' : 'Hide'}</button>
          </div>
          {!feedCollapsed && (
            <div className="ai-webview-feed-list">
              {feed.map(item => (
                <div key={item.id} className={`ai-webview-feed-item ai-webview-feed-item--${item.kind}`}>
                  <span>{item.at}</span>
                  <p>{item.text}</p>
                </div>
              ))}
            </div>
          )}
        </aside>
      </div>
    </section>
  );
}
