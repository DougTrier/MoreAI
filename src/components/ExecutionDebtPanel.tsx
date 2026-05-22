// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * ExecutionDebtPanel.tsx — I7: Execution Debt Tracker
 * =====================================================
 * Scans execution history for unverified outputs, low-confidence runs,
 * excessive rework, and security-path commands. Surfaces them as actionable
 * debt items ordered by risk level.
 *
 * -- TAURI COMMANDS CONSUMED --
 *   scan_and_classify_debt()                    → ScanResult
 *   get_debt_summary()                          → DebtSummary
 *   get_debt_items(risk_level?, status?, limit?) → DebtItem[]
 *   resolve_debt_item(id, resolution, note?)    → void
 */

import { useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import './ExecutionDebtPanel.css';

// ─── Types ────────────────────────────────────────────────────────────────────

interface DebtItem {
  id: string;
  source_id: string;
  source_table: string;
  risk_level: 'low' | 'medium' | 'high' | 'critical';
  debt_type: 'unverified' | 'rework' | 'low_confidence_model' | 'security_path';
  description: string;
  model_id: string | null;
  task_type: string | null;
  status: 'open' | 'resolved' | 'dismissed';
  resolved_at: string | null;
  resolution_note: string | null;
  created_at: string;
}

interface DebtSummary {
  total_open: number;
  critical_count: number;
  high_count: number;
  medium_count: number;
  low_count: number;
  total_resolved: number;
  total_dismissed: number;
  last_scan: string | null;
}

interface ScanResult {
  new_items_created: number;
  already_tracked: number;
  scanned_traces: number;
  scanned_commands: number;
}

type RiskFilter = 'all' | 'critical' | 'high' | 'medium' | 'low';

// ─── Constants ────────────────────────────────────────────────────────────────

const DEBT_TYPE_LABELS: Record<string, string> = {
  unverified:           'Unverified',
  rework:               'Rework',
  low_confidence_model: 'Low Confidence',
  security_path:        'Security Path',
};

const DEBT_TYPE_DESC: Record<string, string> = {
  unverified:           'Output accepted with no quality signal',
  rework:               'Required excessive retries before acceptance',
  low_confidence_model: 'Accepted output had low confidence score',
  security_path:        'Completed command on high-risk permission path',
};

// ─── Sub-components ───────────────────────────────────────────────────────────

function RiskBadge({ level }: { level: string }) {
  return (
    <span className={`ed-risk-badge ed-risk-badge--${level}`}>
      {level.toUpperCase()}
    </span>
  );
}

function TypeBadge({ type }: { type: string }) {
  return (
    <span className={`ed-type-badge ed-type-badge--${type}`}>
      {DEBT_TYPE_LABELS[type] ?? type}
    </span>
  );
}

function fmtDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString('en-US', {
      month: 'short', day: 'numeric', year: 'numeric',
    });
  } catch { return iso; }
}

// ─── Main Component ───────────────────────────────────────────────────────────

export default function ExecutionDebtPanel() {
  const [summary, setSummary]     = useState<DebtSummary | null>(null);
  const [items, setItems]         = useState<DebtItem[]>([]);
  const [filter, setFilter]       = useState<RiskFilter>('all');
  const [scanning, setScanning]   = useState(false);
  const [scanMsg, setScanMsg]     = useState<string | null>(null);
  const [loading, setLoading]     = useState(false);
  const [resolvingId, setResolvingId] = useState<string | null>(null);

  const loadSummary = useCallback(async () => {
    try {
      const s = await invoke<DebtSummary>('get_debt_summary');
      setSummary(s);
    } catch { /* table may not exist yet — first run */ }
  }, []);

  const loadItems = useCallback(async (lvl: RiskFilter) => {
    setLoading(true);
    try {
      const data = await invoke<DebtItem[]>('get_debt_items', {
        riskLevel: lvl === 'all' ? null : lvl,
        status: 'open',
        limit: 200,
      });
      setItems(data);
    } catch { setItems([]); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => {
    loadSummary();
    loadItems('all');
  }, [loadSummary, loadItems]);

  useEffect(() => { loadItems(filter); }, [filter, loadItems]);

  const handleScan = async () => {
    setScanning(true);
    setScanMsg(null);
    try {
      const result = await invoke<ScanResult>('scan_and_classify_debt');
      setScanMsg(
        `Scan complete — ${result.new_items_created} new items found ` +
        `(${result.scanned_traces} traces + ${result.scanned_commands} commands checked)`
      );
      await loadSummary();
      await loadItems(filter);
    } catch (e) {
      setScanMsg(`Scan failed: ${e}`);
    } finally {
      setScanning(false);
    }
  };

  const handleResolve = async (id: string, resolution: 'resolved' | 'dismissed') => {
    setResolvingId(id);
    try {
      await invoke('resolve_debt_item', { id, resolution, note: null });
      setItems(prev => prev.filter(item => item.id !== id));
      await loadSummary();
    } catch { /* silently ignore */ }
    finally { setResolvingId(null); }
  };

  const FILTERS: { id: RiskFilter; label: string; count: number }[] = [
    { id: 'all',      label: 'All',      count: summary?.total_open ?? 0 },
    { id: 'high',     label: 'High',     count: (summary?.high_count ?? 0) + (summary?.critical_count ?? 0) },
    { id: 'medium',   label: 'Medium',   count: summary?.medium_count ?? 0 },
    { id: 'low',      label: 'Low',      count: summary?.low_count ?? 0 },
  ];

  return (
    <div className="ed">

      {/* ── Header ── */}
      <div className="ed__header">
        <div className="ed__header-left">
          <span className="ed__title">⚠ Execution Debt</span>
          {summary && (
            <span className="ed__subtitle">
              {summary.total_open} open items
              {summary.high_count + summary.critical_count > 0 && (
                <span className="ed__subtitle--urgent">
                  &nbsp;·&nbsp;{summary.high_count + summary.critical_count} HIGH
                </span>
              )}
              {summary.last_scan && (
                <span className="ed__subtitle--dim">
                  &nbsp;·&nbsp;Last scanned {fmtDate(summary.last_scan)}
                </span>
              )}
            </span>
          )}
        </div>
        <button
          className="ed__scan-btn"
          onClick={handleScan}
          disabled={scanning}
        >
          {scanning ? '⟳ Scanning…' : '⟳ Scan for Debt'}
        </button>
      </div>

      {/* ── Scan result message ── */}
      {scanMsg && (
        <div className="ed__scan-msg">{scanMsg}</div>
      )}

      {/* ── Summary stat row ── */}
      {summary && summary.total_open > 0 && (
        <div className="ed__stats">
          {summary.critical_count > 0 && (
            <div className="ed__stat ed__stat--critical">
              <span className="ed__stat-num">{summary.critical_count}</span>
              <span className="ed__stat-lbl">Critical</span>
            </div>
          )}
          {summary.high_count > 0 && (
            <div className="ed__stat ed__stat--high">
              <span className="ed__stat-num">{summary.high_count}</span>
              <span className="ed__stat-lbl">High</span>
            </div>
          )}
          {summary.medium_count > 0 && (
            <div className="ed__stat ed__stat--medium">
              <span className="ed__stat-num">{summary.medium_count}</span>
              <span className="ed__stat-lbl">Medium</span>
            </div>
          )}
          {summary.low_count > 0 && (
            <div className="ed__stat ed__stat--low">
              <span className="ed__stat-num">{summary.low_count}</span>
              <span className="ed__stat-lbl">Low</span>
            </div>
          )}
          {summary.total_resolved > 0 && (
            <div className="ed__stat ed__stat--resolved">
              <span className="ed__stat-num">{summary.total_resolved}</span>
              <span className="ed__stat-lbl">Resolved</span>
            </div>
          )}
        </div>
      )}

      {/* ── Filter tabs ── */}
      <div className="ed__filters">
        {FILTERS.map(f => (
          <button
            key={f.id}
            className={`ed__filter-btn${filter === f.id ? ' ed__filter-btn--active' : ''}`}
            onClick={() => setFilter(f.id)}
          >
            {f.label}
            {f.count > 0 && <span className="ed__filter-count">{f.count}</span>}
          </button>
        ))}
      </div>

      {/* ── Debt items list ── */}
      <div className="ed__list">
        {loading && <div className="ed__empty">Loading…</div>}

        {!loading && items.length === 0 && (
          <div className="ed__empty">
            {summary?.last_scan
              ? 'No open debt items for this filter. Run a scan to check for new items.'
              : 'No debt scanned yet. Click "Scan for Debt" to classify your run history.'}
          </div>
        )}

        {items.map(item => (
          <div key={item.id} className={`ed__item ed__item--${item.risk_level}`}>
            <div className="ed__item-top">
              <RiskBadge level={item.risk_level} />
              <TypeBadge type={item.debt_type} />
              {item.task_type && (
                <span className="ed__item-task">{item.task_type}</span>
              )}
              <span className="ed__item-date">{fmtDate(item.created_at)}</span>
            </div>

            <div className="ed__item-desc">{item.description}</div>

            {item.model_id && (
              <div className="ed__item-meta">
                Model: <code className="ed__item-model">{item.model_id}</code>
                &nbsp;·&nbsp;Source: {item.source_table}
              </div>
            )}

            <div className="ed__item-hint">
              {DEBT_TYPE_DESC[item.debt_type]}
            </div>

            <div className="ed__item-actions">
              <button
                className="ed__action-btn ed__action-btn--resolve"
                onClick={() => handleResolve(item.id, 'resolved')}
                disabled={resolvingId === item.id}
                title="Mark as manually reviewed and resolved"
              >
                ✓ Mark Resolved
              </button>
              <button
                className="ed__action-btn ed__action-btn--dismiss"
                onClick={() => handleResolve(item.id, 'dismissed')}
                disabled={resolvingId === item.id}
                title="Dismiss — won't appear again"
              >
                Dismiss
              </button>
            </div>
          </div>
        ))}
      </div>

      {/* ── Footer explanation ── */}
      <div className="ed__footer">
        Execution debt = agentic actions that carry unresolved risk.
        Scan regularly to keep your codebase auditable.
        Resolved items feed into I10 Patch Capsule repair memory.
      </div>
    </div>
  );
}
