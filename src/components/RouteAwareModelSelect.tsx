// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//
// RouteAwareModelSelect — Codex API Standards Phase 9
// =====================================================
// Replaces the flat LLM list with grouped sections by provider account
// and route. Every model offering shows its route badge, vendor,
// health status, capabilities, and pricing provenance.
//
// Sections: Direct APIs, OpenRouter, Local Runtimes, Studio/Media.

import { useState, useRef, useEffect, useMemo } from 'react';
import type { ModelOffering, ProviderAccount, RouteRecord, VendorRecord, SelectorSection, StatusBadge } from '../types/apiStandards';
import { SECTION_LABELS, groupOfferings } from '../types/apiStandards';
import './RouteAwareModelSelect.css';

// ── Status badge helpers ────────────────────────────────────────

function badgeForCredentialStatus(s: string | undefined): StatusBadge {
  switch (s) {
    case 'Valid': return { label: '✓', status: 'valid', tooltip: 'API key is valid' };
    case 'Invalid': return { label: '✗', status: 'invalid', tooltip: 'API key is invalid' };
    case 'Missing': return { label: '⚠', status: 'missing', tooltip: 'No API key configured' };
    case 'Unknown': return { label: '?', status: 'unknown', tooltip: 'Key not verified' };
    default: return { label: '○', status: 'unknown', tooltip: 'Status unknown' };
  }
}

function badgeForLiveness(s: string | undefined): StatusBadge {
  switch (s) {
    case 'Healthy': return { label: '●', status: 'healthy', tooltip: 'Endpoint is reachable' };
    case 'Timeout': return { label: '⏱', status: 'timeout', tooltip: 'Request timed out' };
    case 'Error': return { label: '✗', status: 'error', tooltip: 'Endpoint returned an error' };
    case 'Offline': return { label: '○', status: 'offline', tooltip: 'Endpoint unreachable' };
    default: return { label: '○', status: 'unknown', tooltip: 'Not checked' };
  }
}

function badgeForAvailability(s: string | undefined): StatusBadge | null {
  switch (s) {
    case 'deprecated': return { label: 'DEPR', status: 'deprecated', tooltip: 'Model is deprecated' };
    case 'preview': return { label: 'PREVIEW', status: 'preview', tooltip: 'Preview model' };
    case 'unavailable': return { label: 'N/A', status: 'blocked', tooltip: 'Model unavailable' };
    default: return null;
  }
}

const ROUTE_BADGE_COLORS: Record<string, string> = {
  direct_vendor: '#3b82f6',
  marketplace: '#8b5cf6',
  local_runtime: '#10b981',
  remote_runtime: '#f59e0b',
  studio_service: '#ef4444',
};

const ROUTE_BADGE_LABELS: Record<string, string> = {
  direct_vendor: 'Direct',
  marketplace: 'Market',
  local_runtime: 'Local',
  remote_runtime: 'Remote',
  studio_service: 'Studio',
};

const BILLING_LABELS: Record<string, string> = {
  free_local: 'Free',
  vendor_metered: 'Metered',
  marketplace_metered: 'Metered',
  unknown: '?',
};

function formatPrice(inputCost: number | undefined, outputCost: number | undefined): string {
  if (inputCost === undefined && outputCost === undefined) return '—';
  const inn = inputCost ?? 0;
  const out = outputCost ?? 0;
  if (inn === 0 && out === 0) return 'Free';
  return `$${inn.toFixed(2)}/$M → $${out.toFixed(2)}/$M`;
}

// ── Main component ─────────────────────────────────────────────

export interface RouteAwareModelSelectProps {
  offerings: ModelOffering[];
  accounts: ProviderAccount[];
  routes: RouteRecord[];
  vendors: VendorRecord[];
  value: string;
  onChange: (offeringId: string) => void;
  placeholder?: string;
  allowNone?: boolean;
  noneLabel?: string;
  filterCapabilities?: string[];
  className?: string;
  disabled?: boolean;
}

export default function RouteAwareModelSelect({
  offerings, accounts, routes, vendors,
  value, onChange,
  placeholder = '— select model —',
  allowNone = false, noneLabel = '— default —',
  filterCapabilities, className = '', disabled = false,
}: RouteAwareModelSelectProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [expandedSections, setExpandedSections] = useState<Set<SelectorSection>>(
    new Set(['direct_apis', 'openrouter', 'local_runtimes'])
  );
  const [expandedAccounts, setExpandedAccounts] = useState<Set<string>>(new Set());
  const ref = useRef<HTMLDivElement>(null);

  const { sections, groups } = useMemo(
    () => groupOfferings(offerings, accounts, routes, vendors),
    [offerings, accounts, routes, vendors]
  );

  // Close on outside click
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    const onMouse = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onMouse);
    return () => { document.removeEventListener('keydown', onKey); document.removeEventListener('mousedown', onMouse); };
  }, [open]);

  const selected = offerings.find(o => o.offering_id === value);

  const toggleSection = (s: SelectorSection) => {
    setExpandedSections(prev => {
      const next = new Set(prev);
      if (next.has(s)) next.delete(s); else next.add(s);
      return next;
    });
  };

  const toggleAccount = (id: string) => {
    setExpandedAccounts(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const pick = (id: string) => { onChange(id); setOpen(false); setSearch(''); };

  const filteredSections = useMemo(() => {
    if (!search.trim() && !filterCapabilities?.length) return sections;
    return sections.filter(s => {
      const sectionGroups = groups[s] || [];
      return sectionGroups.some(g =>
        g.offerings.some(o => {
          const q = search.toLowerCase();
          const matchesSearch = !q || o.display_name.toLowerCase().includes(q) || o.upstream_model_id.toLowerCase().includes(q);
          const matchesCaps = !filterCapabilities?.length || filterCapabilities.every(c => o.capabilities?.includes(c));
          return matchesSearch && matchesCaps;
        })
      );
    });
  }, [sections, groups, search, filterCapabilities]);

  return (
    <div ref={ref} className={`rams-root${open ? ' rams-open' : ''}${disabled ? ' rams-disabled' : ''} ${className}`}>
      <button
        type="button"
        className="rams-trigger"
        onClick={() => !disabled && setOpen(o => !o)}
        disabled={disabled}
      >
        <span className="rams-trigger-name">
          {selected
            ? `${selected.display_name} (${ROUTE_BADGE_LABELS[selected.route_kind || 'direct_vendor']})`
            : placeholder}
        </span>
        <span className="rams-trigger-arrow">{open ? '▲' : '▼'}</span>
      </button>

      {open && (
        <div className="rams-dropdown">
          {/* Search */}
          <div className="rams-search">
            <input
              type="text"
              placeholder="Filter models..."
              value={search}
              onChange={e => setSearch(e.target.value)}
              autoFocus
            />
          </div>

          {/* None option */}
          {allowNone && (
            <button className="rams-item rams-none" onClick={() => pick('')}>
              {noneLabel}
            </button>
          )}

          {/* Sections */}
          <div className="rams-list">
            {filteredSections.map(section => {
              const sectionGroups = groups[section] || [];
              const isExpanded = expandedSections.has(section);
              const totalOfferings = sectionGroups.reduce((n, g) => n + g.offerings.length, 0);
              if (totalOfferings === 0) return null;

              return (
                <div key={section} className="rams-section">
                  <button
                    className="rams-section-header"
                    onClick={() => toggleSection(section)}
                  >
                    <span className="rams-section-caret">{isExpanded ? '▼' : '▶'}</span>
                    <span className="rams-section-label">{SECTION_LABELS[section]}</span>
                    <span className="rams-section-count">{totalOfferings}</span>
                  </button>

                  {isExpanded && sectionGroups.map(group => {
                    const accountExpanded = expandedAccounts.has(group.account.account_id);
                    return (
                      <div key={group.account.account_id} className="rams-account">
                        <button
                          className="rams-account-header"
                          onClick={() => toggleAccount(group.account.account_id)}
                        >
                          <span className="rams-account-caret">{accountExpanded ? '▼' : '▶'}</span>
                          <span className="rams-account-icon">
                            {group.account.account_type === 'local_runtime' ? '🖥' : '☁'}
                          </span>
                          <span className="rams-account-name">
                            {group.vendor?.vendor_name || group.account.account_label}
                          </span>
                          <span className="rams-account-label">{group.account.account_label}</span>
                          <span className="rams-account-badge" style={{
                            background: ROUTE_BADGE_COLORS[group.account.account_type] || '#999',
                          }}>
                            {ROUTE_BADGE_LABELS[group.account.account_type] || 'API'}
                          </span>
                          <span className="rams-account-count">{group.offerings.length}</span>
                        </button>

                        {accountExpanded && (
                          <div className="rams-offerings">
                            {group.offerings.map(o => {
                              const credBadge = badgeForCredentialStatus(o.credential_status);
                              const liveBadge = badgeForLiveness(o.liveness_status);
                              const availBadge = badgeForAvailability(o.availability_status);
                              const isSelected = o.offering_id === value;
                              const isDisabled = o.selection_status && o.selection_status !== 'selectable';

                              return (
                                <button
                                  key={o.offering_id}
                                  className={`rams-offering${isSelected ? ' rams-selected' : ''}${isDisabled ? ' rams-blocked' : ''}`}
                                  onClick={() => !isDisabled && pick(o.offering_id)}
                                  disabled={isDisabled}
                                  title={o.description || o.upstream_model_id}
                                >
                                  <span className="rams-offering-name">{o.display_name}</span>
                                  <span className="rams-offering-id">{o.upstream_model_id}</span>

                                  {/* Route badge */}
                                  <span className="rams-route-badge" style={{
                                    background: ROUTE_BADGE_COLORS[o.route_kind || 'direct_vendor'] || '#999',
                                  }}>
                                    {ROUTE_BADGE_LABELS[o.route_kind || 'direct_vendor'] || 'API'}
                                  </span>

                                  {/* Status badges */}
                                  <span className="rams-status-badges">
                                    {credBadge.status !== 'valid' && (
                                      <span className={`rams-badge rams-badge-${credBadge.status}`} title={credBadge.tooltip}>
                                        {credBadge.label}
                                      </span>
                                    )}
                                    {liveBadge.status !== 'healthy' && (
                                      <span className={`rams-badge rams-badge-${liveBadge.status}`} title={liveBadge.tooltip}>
                                        {liveBadge.label}
                                      </span>
                                    )}
                                    {availBadge && (
                                      <span className={`rams-badge rams-badge-${availBadge.status}`} title={availBadge.tooltip}>
                                        {availBadge.label}
                                      </span>
                                    )}
                                  </span>

                                  {/* Price */}
                                  <span className="rams-price">
                                    <span className={`rams-billing rams-billing-${o.billing_class || 'unknown'}`}>
                                      {BILLING_LABELS[o.billing_class || 'unknown']}
                                    </span>
                                    {' '}
                                    {formatPrice(o.input_price_per_mtok, o.output_price_per_mtok)}
                                  </span>

                                  {/* Capabilities */}
                                  <span className="rams-caps">
                                    {o.capabilities?.slice(0, 4).map(c => (
                                      <span key={c} className="rams-cap-tag">{c.replace(/_/g, ' ')}</span>
                                    ))}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            })}

            {filteredSections.length === 0 && (
              <div className="rams-empty">No models match your filters</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}