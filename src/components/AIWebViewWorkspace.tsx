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
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { useTranslation } from '../i18n';
import './AIWebViewWorkspace.css';

type ActionTier = 'read_only' | 'interactive' | 'form_fill' | 'transactional';
type ControlState = 'user_control' | 'agent_queued' | 'agent_executing' | 'transferring';

interface WebviewStatus {
  current_url: string;
  title: string;
  is_loading: boolean;
  is_https: boolean;
  permission_ceiling: ActionTier;
  control_state: ControlState;
  browser_window_created: boolean;
}

interface WebviewNavigationEvent {
  url: string;
  title: string;
  is_https: boolean;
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
  const [feed, setFeed] = useState<FeedItem[]>([
    {
      id: 'welcome',
      kind: 'info',
      text: 'AI WebView ready. First-contact domains start at read-only observation.',
      at: new Date().toLocaleTimeString(),
    },
  ]);
  const addressRef = useRef<HTMLInputElement>(null);

  const activeTab = tabs.find(tab => tab.id === activeTabId) ?? tabs[0];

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
  }, []);

  const updateActiveTab = useCallback((patch: Partial<BrowserTab>) => {
    setTabs(prev => prev.map(tab => tab.id === activeTabId ? { ...tab, ...patch, lastActiveAt: Date.now() } : tab));
  }, [activeTabId]);

  const navigate = useCallback(async (target: string) => {
    const trimmed = target.trim();
    if (!trimmed) return;
    setLoading(true);
    pushFeed('info', `Navigate requested: ${trimmed}`);
    try {
      const status = await invoke<WebviewStatus>('webview_navigate', { url: trimmed });
      applyStatus(status);
      updateActiveTab({ url: status.current_url || trimmed, title: status.title || trimmed });
    } catch (err) {
      setLoading(false);
      pushFeed('error', err instanceof Error ? err.message : String(err));
    }
  }, [applyStatus, pushFeed, updateActiveTab]);

  const goBack = useCallback(async () => {
    setLoading(true);
    try {
      const status = await invoke<WebviewStatus>('webview_go_back');
      applyStatus(status);
      pushFeed('info', 'Back navigation requested.');
    } catch (err) {
      setLoading(false);
      pushFeed('error', err instanceof Error ? err.message : String(err));
    }
  }, [applyStatus, pushFeed]);

  const goForward = useCallback(async () => {
    setLoading(true);
    try {
      const status = await invoke<WebviewStatus>('webview_go_forward');
      applyStatus(status);
      pushFeed('info', 'Forward navigation requested.');
    } catch (err) {
      setLoading(false);
      pushFeed('error', err instanceof Error ? err.message : String(err));
    }
  }, [applyStatus, pushFeed]);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const status = await invoke<WebviewStatus>('webview_reload');
      applyStatus(status);
      pushFeed('info', 'Reload requested.');
    } catch (err) {
      setLoading(false);
      pushFeed('error', err instanceof Error ? err.message : String(err));
    }
  }, [applyStatus, pushFeed]);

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
      pushFeed('info', 'Opened a new AI WebView tab.');
      return capped;
    });
  }, [pushFeed]);

  const closeTab = useCallback((id: string) => {
    setTabs(prev => {
      if (prev.length === 1) return prev;
      const idx = prev.findIndex(t => t.id === id);
      const next = prev.filter(t => t.id !== id);
      if (activeTabId === id) {
        const replacement = next[Math.max(0, idx - 1)] ?? next[0];
        setActiveTabId(replacement.id);
        setAddressDraft(replacement.url);
        setCurrentUrl(replacement.url);
        setTitle(replacement.title || 'AI WebView Home');
        setIsHttps(replacement.url.startsWith('https://'));
        if (replacement.url) void navigate(replacement.url);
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
    if (tab.url) void navigate(tab.url);
  }, [navigate]);

  useEffect(() => {
    let disposed = false;
    const unlisteners: UnlistenFn[] = [];

    invoke<WebviewStatus>('webview_get_status')
      .then(status => { if (!disposed) applyStatus(status); })
      .catch(err => pushFeed('warning', `AI WebView status unavailable: ${String(err)}`));

    Promise.all([
      listen<WebviewNavigationEvent>('webview:navigation_committed', event => {
        const payload = event.payload;
        setCurrentUrl(payload.url);
        setAddressDraft(payload.url);
        setTitle(payload.title || payload.url);
        setIsHttps(payload.is_https);
        setLoading(true);
        updateActiveTab({ url: payload.url, title: payload.title || payload.url });
      }),
      listen<WebviewNavigationEvent>('webview:page_loaded', event => {
        const payload = event.payload;
        setCurrentUrl(payload.url);
        setAddressDraft(payload.url);
        setTitle(payload.title || payload.url);
        setIsHttps(payload.is_https);
        setLoading(false);
        updateActiveTab({ url: payload.url, title: payload.title || payload.url });
        pushFeed('success', `Loaded: ${payload.title || payload.url}`);
        // COE-6-3: announce page load to DugBee
        if (localStorage.getItem('coe_active') === 'true') {
          window.dispatchEvent(new CustomEvent('coe:web_navigated', {
            detail: { url: payload.url, title: payload.title || '' }
          }));
        }
      }),
      listen<{ title: string }>('webview:title_changed', event => {
        setTitle(event.payload.title || 'Untitled page');
        updateActiveTab({ title: event.payload.title || 'Untitled page' });
      }),
      listen<WebviewNavigationEvent>('webview:navigation_blocked', event => {
        setLoading(false);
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
  }, [applyStatus, pushFeed, updateActiveTab]);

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
