// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen, UnlistenFn } from '../lib/tauriEvents';
import {
  LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip as RechartsTooltip, ResponsiveContainer,
  PieChart, Pie, Cell, Legend
} from 'recharts';
import { Activity, CheckCircle2, Clock, Coins, TerminalSquare, RefreshCw, Printer, Download, Network, Lightbulb, X } from 'lucide-react';
import { useTranslation } from '../i18n';
import './MetricsWorkspace.css';

interface TimeBucket {
  time_label: string;
  total: number;
  success: number;
  error: number;
  blocked: number;
}

interface SourceBreakdown {
  source_class: string;
  count: number;
}

interface LatencyStats {
  p50: number;
  p95: number;
  p99: number;
  max: number;
  history: number[];
}

interface ModelStat {
  model_id: string;
  executions: number;
  success_rate: number;
  avg_latency: number;
}

interface StatusStat {
  status: string;
  count: number;
  percentage: number;
}

interface ExecutionRow {
  id: string;
  time: string;
  session_id: string;
  model_id: string;
  source_class: string;
  status: string;
  latency_ms: number | null;
  tokens_in: number;
  tokens_out: number;
  context_bytes: number;
  retries: number;
  boundary_decision: string | null;
}

interface P2pPeerStat {
  peer_id: string;
  peer_name: string;
  requests: number;
  tokens_est: number;
  blocked_attempts: number;
  rate_limit_hits: number;
  revocations: number;
  last_success_ts: string | null;
  last_failure_reason: string | null;
  cost_tier: string;
  shareable: boolean;
}

interface MetricsDashboardData {
  total_executions: number;
  success_rate: number;
  avg_latency_ms: number;
  total_tokens_est: number;

  executions_over_time: TimeBucket[];
  source_class_breakdown: SourceBreakdown[];
  latency_stats: LatencyStats;
  top_models: ModelStat[];
  status_breakdown: StatusStat[];
  recent_executions: ExecutionRow[];
  p2p_usage: P2pPeerStat[];
}

interface ModelIntelligence {
  model_id: string;
  model_name: string;
  source_class: string;
  health_status: string | null;
  last_latency_ms: number | null;
  total_executions: number;
  success_rate: number;
  error_rate: number;
  blocked_rate: number;
  retry_rate: number;
  avg_latency_ms: number;
  throughput_tokens_sec: number;
  performance_score: number;
  reliability_score: number;
  locality_score: number;
  cost_score: number;
  total_score: number;
}

interface ModelThroughput {
  model_id: string;
  display_name: string;
  tokens_per_sec: number;
}

interface TelemetryEvent {
  cpu_usage: number;
  memory_used_mb: number;
  memory_total_mb: number;
  active_tasks: number;
  active_streams: number;
  model_throughputs: ModelThroughput[];
  cpu_temp: number | null;
  gpu_temp: number | null;
  recommendations: string[];
}

interface BridgeNodeRow {
  id: string; name: string; url: string;
  status: string; latency_ms: number | null; last_checked_at: string | null;
}

interface ModelSuggestion {
  id: string; category: string; current: string | null;
  suggested: string; reason: string; created_at: string;
}

interface DigestEntry {
  model_id: string; display_name: string; category: string;
  description: string; added_at: string;
}

interface CalibrationScoreRow {
  pack_name: string;
  role_category: string;
  decay_weighted_score: number;
  raw_avg_score: number;
  pass_rate: number;
  run_count: number;
  confidence_level: string;
}

const SOURCE_COLORS: Record<string, string> = {
  'local_llm': '#4ade80',    // Green
  'online_api': '#3b82f6',   // Blue
  'bridge': '#f59e0b',
  'local_api': '#a855f7',    // Purple
  'headless_agent': '#eab308', // Yellow
  'p2p_share': '#94a3b8'     // Gray
};

const STATUS_COLORS: Record<string, string> = {
  'success': '#4ade80',
  'error': '#f87171',
  'blocked': '#fb923c',
  'cancelled': '#94a3b8'
};

export default function MetricsWorkspace() {
  const { t } = useTranslation();
  const [data, setData] = useState<MetricsDashboardData | null>(null);
  const [intelData, setIntelData] = useState<ModelIntelligence[]>([]);
  const [telemetry, setTelemetry] = useState<TelemetryEvent | null>(null);
  const [dismissedRecs, setDismissedRecs] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  // 22A — Connected Nodes
  const [nodes, setNodes] = useState<BridgeNodeRow[]>([]);
  // 22B — Intelligence Feed
  const [suggestions, setSuggestions] = useState<ModelSuggestion[]>([]);
  const [digest, setDigest] = useState<DigestEntry[]>([]);
  const [scanning, setScanning] = useState(false);

  // Calibration State
  const [calibrationScores, setCalibrationScores] = useState<Record<string, CalibrationScoreRow[]>>({});
  const [totalCalibrationCost, setTotalCalibrationCost] = useState(0.0);

  const fetchMetrics = async () => {
    try {
      setLoading(true);
      const [res, intel, cost] = await Promise.all([
        invoke<MetricsDashboardData>('get_metrics_dashboard'),
        invoke<ModelIntelligence[]>('get_model_intelligence'),
        invoke<number>('get_total_calibration_cost').catch(() => 0.0)
      ]);
      setData(res);
      setIntelData(intel);
      setTotalCalibrationCost(cost);
      
      const scoresMap: Record<string, CalibrationScoreRow[]> = {};
      for (const m of intel) {
        try {
          const scores = await invoke<CalibrationScoreRow[]>('get_calibration_scores', { modelId: m.model_id });
          scoresMap[m.model_id] = scores;
        } catch (_e) {
          console.warn("Failed to fetch scores for", m.model_id);
        }
      }
      setCalibrationScores(scoresMap);

    } catch (err) {
      console.error("Failed to fetch metrics:", err);
    } finally {
      setLoading(false);
    }
  };

  const fetchNodes = async () => {
    try { setNodes(await invoke<BridgeNodeRow[]>('list_bridge_nodes')); } catch {}
  };

  const fetchFeed = async () => {
    try {
      const [s, d] = await Promise.all([
        invoke<ModelSuggestion[]>('get_model_suggestions'),
        invoke<DigestEntry[]>('get_ai_digest'),
      ]);
      setSuggestions(s); setDigest(d);
    } catch {}
  };

  const handleScan = async () => {
    setScanning(true);
    try { setSuggestions(await invoke<ModelSuggestion[]>('scan_for_model_upgrades')); }
    catch {} finally { setScanning(false); }
  };

  const handleDismiss = async (id: string) => {
    try {
      await invoke('dismiss_suggestion', { id });
      setSuggestions(s => s.filter(x => x.id !== id));
    } catch {}
  };

  useEffect(() => {
    fetchMetrics();
    fetchNodes();
    fetchFeed();

    let unlistenMetrics: UnlistenFn | null = null;
    let unlistenTelemetry: UnlistenFn | null = null;
    const setupListeners = async () => {
      unlistenMetrics = await listen('metrics:end', () => {
        fetchMetrics();
      });
      unlistenTelemetry = await listen('telemetry:update', (event) => {
        setTelemetry(event.payload as TelemetryEvent);
      });
    };
    setupListeners();

    return () => {
      if (unlistenMetrics) unlistenMetrics();
      if (unlistenTelemetry) unlistenTelemetry();
    };
  }, []);

  const formatTokens = (num: number) => {
    if (num >= 1000000) return (num / 1000000).toFixed(2) + 'M';
    if (num >= 1000) return (num / 1000).toFixed(1) + 'K';
    return num.toString();
  };

  const handlePrint = () => window.print();

  const handleExportCSV = () => {
    if (!data) return;
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

    // Summary block
    const lines: string[] = [
      'More AI — Metrics Export',
      `Generated: ${new Date().toLocaleString()}`,
      '',
      '--- SUMMARY ---',
      `Total Executions,${data.total_executions}`,
      `Success Rate,${data.success_rate.toFixed(1)}%`,
      `Avg Latency (ms),${data.avg_latency_ms.toFixed(0)}`,
      `Total Tokens (Est.),${data.total_tokens_est}`,
      '',
      '--- MODEL PERFORMANCE ---',
      'Model,Executions,Success Rate,Avg Latency (ms)',
      ...data.top_models.map(m =>
        `${m.model_id},${m.executions},${m.success_rate.toFixed(1)}%,${m.avg_latency.toFixed(0)}`
      ),
      '',
      '--- STATUS BREAKDOWN ---',
      'Status,Count,Percentage',
      ...data.status_breakdown.map(s =>
        `${s.status},${s.count},${s.percentage.toFixed(1)}%`
      ),
      '',
      '--- RECENT EXECUTIONS ---',
      'Time,Session,Model,Source,Status,Latency (ms),Tokens In,Tokens Out,Retries',
      ...data.recent_executions.map(e =>
        `${e.time},${e.session_id},${e.model_id},${e.source_class},${e.status},${e.latency_ms ?? ''},${e.tokens_in},${e.tokens_out},${e.retries}`
      ),
    ];

    const csv = lines.join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `more-ai-metrics-${timestamp}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const parseLabel = (label: any) => {
    if (typeof label !== 'string' || label.length < 13) return label || '';
    // label is YYYY-MM-DDTHH
    const hour = parseInt(label.slice(11, 13), 10);
    const ampm = hour >= 12 ? 'PM' : 'AM';
    const h = hour % 12 || 12;
    return `${h} ${ampm}`;
  };

  const renderConfidence = (level: string) => {
    switch(level) {
      case 'high': return '●';
      case 'medium': return '◑';
      case 'low': default: return '○';
    }
  };

  const renderScoreCell = (scores: CalibrationScoreRow[], role: string) => {
    const row = scores.find(s => s.role_category === role);
    if (!row) return <td className="text-muted text-center">—</td>;
    
    const isGood = row.decay_weighted_score >= 80;
    const isWarn = row.decay_weighted_score >= 60 && !isGood;
    const color = isGood ? '#4ade80' : (isWarn ? '#fb923c' : '#f87171');
    
    return (
      <td className="text-center" style={{ color }} title={`Avg: ${row.raw_avg_score.toFixed(1)} | Runs: ${row.run_count} | Pass: ${row.pass_rate.toFixed(1)}%`}>
        {row.decay_weighted_score.toFixed(1)} <span style={{ color: '#94a3b8', fontSize: '10px' }}>{renderConfidence(row.confidence_level)}</span>
      </td>
    );
  };

  if (!data) {
    return <div className="metrics-workspace" data-testid="metrics-workspace"><div className="metrics-loading">{t('metrics.loading', 'Loading metrics...')}</div></div>;
  }

  // Derived data for charts
  const pieData = data.source_class_breakdown.map(item => ({
    name: item.source_class,
    value: item.count,
    color: SOURCE_COLORS[item.source_class] || '#64748b'
  }));

  return (
    <div className="metrics-workspace" data-testid="metrics-workspace">
      <div className="metrics-header" data-print-time={new Date().toLocaleString()}>
        <div>
          <h2><Activity size={24} className="mr-2 inline" /> {t('metrics.title', 'Metrics Dashboard')}</h2>
          <p className="metrics-subtitle">{t('metrics.subtitle', 'Real-time and historical execution metrics across all models and sources.')}</p>
        </div>
        <div className="metrics-actions">
          <button className="metrics-btn" onClick={handleExportCSV} title={t('metrics.exportCsvTitle', 'Export metrics as CSV')}>
            <Download size={16} /> {t('metrics.exportCsv', 'Export CSV')}
          </button>
          <button className="metrics-btn" onClick={handlePrint} title={t('metrics.printTitle', 'Print metrics report')}>
            <Printer size={16} /> {t('metrics.print', 'Print')}
          </button>
          <button className="metrics-btn" onClick={fetchMetrics}>
            <RefreshCw size={16} className={loading ? 'spin' : ''} /> {t('metrics.refresh', 'Refresh')}
          </button>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="metrics-kpis">
        <div className="kpi-card">
          <div className="kpi-header">
            <span className="kpi-title">{t('metrics.totalExec', 'Total Executions')}</span>
            <TerminalSquare size={20} className="kpi-icon text-purple" />
          </div>
          <div className="kpi-value">{data.total_executions}</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-header">
            <span className="kpi-title">{t('metrics.successRate', 'Success Rate')}</span>
            <CheckCircle2 size={20} className="kpi-icon text-green" />
          </div>
          <div className="kpi-value">{data.success_rate.toFixed(1)}%</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-header">
            <span className="kpi-title">{t('metrics.avgLatency', 'Avg Latency')}</span>
            <Clock size={20} className="kpi-icon text-blue" />
          </div>
          <div className="kpi-value">{(data.avg_latency_ms / 1000).toFixed(2)}s</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-header">
            <span className="kpi-title">{t('metrics.totalTokens', 'Total Tokens (Est.)')}</span>
            <Coins size={20} className="kpi-icon text-orange" />
          </div>
          <div className="kpi-value">{formatTokens(data.total_tokens_est)}</div>
        </div>

        {/* Cost Intelligence — Savings Display (Phase 3 ROADMAP) */}
        <div className="kpi-card savings-card">
          <div className="kpi-header">
            <span className="kpi-title">{t('metrics.costSavings', 'Cost Savings')}</span>
            <div className="kpi-icon text-green" style={{ fontWeight: 'bold' }}>$</div>
          </div>
          <div className="kpi-value text-green">
            ${(() => {
              const localExecs = data.source_class_breakdown
                .filter(s => s.source_class !== 'online_api')
                .reduce((a, b) => a + b.count, 0);
              const totalExecs = data.total_executions || 1;
              const localRatio = localExecs / totalExecs;
              const onlineRatio = 1 - localRatio;

              const onlineTokens = data.total_tokens_est * onlineRatio;

              // Blended avg: Opus $30/1M, Typical API $3/1M
              const costIncurred = (onlineTokens / 1_000_000) * 3.00;
              const opusEquivalent = (data.total_tokens_est / 1_000_000) * 30.00;
              return (opusEquivalent - costIncurred).toFixed(2);
            })()}
          </div>
          <div className="kpi-subtext" style={{ fontSize: '11px', color: 'var(--color-text-secondary)', marginTop: '4px' }}>
            {t('metrics.vsCloud', 'vs. 100% cloud routing')}
          </div>
        </div>
      </div>

      {/* Runtime Performance Monitor */}
      {telemetry && (
        <div className="telemetry-panel" data-testid="resource-advisor-panel">
          <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center'}}>
            <h3>{t('metrics.runtimeMonitor', 'Runtime Performance Monitor')}</h3>
          </div>

          {telemetry.recommendations && telemetry.recommendations.filter(r => !dismissedRecs.has(r)).length > 0 && (
            <div className="telemetry-recommendations">
              {telemetry.recommendations.filter(r => !dismissedRecs.has(r)).map((rec, idx) => (
                <div key={idx} className="telemetry-rec-banner">
                  <span><Activity size={14} className="mr-2 inline text-orange" /> {rec}</span>
                  <button className="dismiss-btn" onClick={() => {
                    const newSet = new Set(dismissedRecs);
                    newSet.add(rec);
                    setDismissedRecs(newSet);
                  }}>{t('metrics.dismiss', 'Dismiss')}</button>
                </div>
              ))}
            </div>
          )}

          <div className="telemetry-grid">
            <div className="telemetry-card">
              <span className="telemetry-label">{t('metrics.cpuUsage', 'CPU Usage')}</span>
              <span className="telemetry-value">{telemetry.cpu_usage.toFixed(1)}%</span>
              {telemetry.cpu_temp !== null && (
                <span className="telemetry-sub">Temp: {telemetry.cpu_temp.toFixed(1)}°C</span>
              )}
            </div>
            <div className="telemetry-card">
              <span className="telemetry-label">{t('metrics.memory', 'Memory')}</span>
              <span className="telemetry-value">{telemetry.memory_used_mb} MB</span>
              <span className="telemetry-sub">/ {telemetry.memory_total_mb} MB</span>
            </div>
            <div className="telemetry-card">
              <span className="telemetry-label">{t('metrics.activeWork', 'Active Work')}</span>
              <span className="telemetry-value">{telemetry.active_streams}</span>
              <span className="telemetry-sub">{t('metrics.streams', 'Streams')}</span>
            </div>
            <div className="telemetry-card">
              <span className="telemetry-label">{t('metrics.liveThrough', 'Live Throughput')}</span>
              <div className="telemetry-throughputs">
                {telemetry.model_throughputs.length === 0 ? (
                  <span className="telemetry-sub">{t('metrics.noActiveStreams', 'No active streams')}</span>
                ) : (
                  telemetry.model_throughputs.map(m => (
                    <div key={m.model_id} className="telemetry-throughput-item">
                      <span className="t-name" title={m.display_name}>{m.display_name.substring(0, 15)}</span>
                      <span className="t-val">{m.tokens_per_sec.toFixed(1)} t/s</span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Main Charts */}
      <div className="metrics-charts-row">
        <div className="chart-card flex-2">
          <h3>{t('metrics.execOverTime', 'Executions Over Time')}</h3>
          <div className="chart-container">
            <ResponsiveContainer width="100%" height={250}>
              <LineChart data={data.executions_over_time} margin={{ top: 10, right: 30, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#334155" vertical={false} />
                <XAxis dataKey="time_label" stroke="#94a3b8" tickFormatter={parseLabel} tick={{fontSize: 12}} />
                <YAxis stroke="#94a3b8" tick={{fontSize: 12}} />
                <RechartsTooltip
                  contentStyle={{ backgroundColor: '#1e293b', border: '1px solid #334155', borderRadius: '6px' }}
                  labelFormatter={parseLabel}
                />
                <Legend iconType="circle" wrapperStyle={{ fontSize: '12px' }}/>
                <Line type="monotone" dataKey="total" name={t('metrics.seriesTotal', 'Total')} stroke="#3b82f6" strokeWidth={2} dot={false} />
                <Line type="monotone" dataKey="success" name={t('metrics.seriesSuccess', 'Success')} stroke="#4ade80" strokeWidth={2} dot={false} />
                <Line type="monotone" dataKey="error" name={t('metrics.seriesErrors', 'Errors')} stroke="#f87171" strokeWidth={2} dot={false} />
                <Line type="monotone" dataKey="blocked" name={t('metrics.seriesBlocked', 'Blocked')} stroke="#fb923c" strokeWidth={2} dot={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="chart-card flex-1">
          <h3>{t('metrics.execBySource', 'Executions by Source Class')}</h3>
          <div className="chart-container flex-center">
            <ResponsiveContainer width="100%" height={250}>
              <PieChart>
                <Pie
                  data={pieData}
                  cx="50%"
                  cy="50%"
                  innerRadius={60}
                  outerRadius={80}
                  paddingAngle={5}
                  dataKey="value"
                >
                  {pieData.map((entry, index) => (
                    <Cell key={`cell-${index}`} fill={entry.color} />
                  ))}
                </Pie>
                <RechartsTooltip contentStyle={{ backgroundColor: '#1e293b', border: '1px solid #334155', borderRadius: '6px' }} />
                <Legend layout="vertical" verticalAlign="middle" align="right" iconType="circle" wrapperStyle={{ fontSize: '12px' }}/>
              </PieChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Secondary Row */}
      <div className="metrics-charts-row">

        <div className="chart-card flex-1">
          <h3>{t('metrics.topModels', 'Top Models by Executions')}</h3>
          <div className="model-list">
            {data.top_models.map(m => (
              <div key={m.model_id} className="model-stat-row">
                <div className="msr-left">
                  <div className="msr-name" title={m.model_id}>{m.model_id}</div>
                </div>
                <div className="msr-right">
                  <div className="msr-val">{m.executions}</div>
                  <div className="msr-val" style={{color: m.success_rate > 90 ? '#4ade80' : '#f87171'}}>{m.success_rate.toFixed(1)}%</div>
                  <div className="msr-val text-muted">{(m.avg_latency / 1000).toFixed(2)}s</div>
                </div>
              </div>
            ))}
            {data.top_models.length === 0 && <div className="text-muted">{t('metrics.noExec', 'No executions yet.')}</div>}
          </div>
        </div>

        <div className="chart-card flex-1">
          <h3>{t('metrics.statusBreakdown', 'Status Breakdown')}</h3>
          <div className="status-breakdown">
            {data.status_breakdown.map(s => (
              <div key={s.status} className="status-bar-row">
                <div className="sbr-label">
                  <span className="sbr-dot" style={{ backgroundColor: STATUS_COLORS[s.status] || '#94a3b8' }}></span>
                  {s.status}
                </div>
                <div className="sbr-track">
                  <div className="sbr-fill" style={{ width: `${s.percentage}%`, backgroundColor: STATUS_COLORS[s.status] || '#94a3b8' }}></div>
                </div>
                <div className="sbr-val">{s.count} <span className="text-muted">({s.percentage.toFixed(1)}%)</span></div>
              </div>
            ))}
            {data.status_breakdown.length === 0 && <div className="text-muted">{t('metrics.noExec', 'No executions yet.')}</div>}
          </div>
        </div>
      </div>

      {/* Recent Executions Table */}
      <div className="metrics-table-card">
        <h3>{t('metrics.recentExec', 'Recent Executions')}</h3>
        <div className="table-responsive">
          <table className="metrics-table">
            <thead>
              <tr>
                <th>{t('metrics.colTime', 'Time')}</th>
                <th>{t('metrics.colModel', 'Model')}</th>
                <th>{t('metrics.colSource', 'Source')}</th>
                <th>{t('metrics.colStatus', 'Status')}</th>
                <th>{t('metrics.colLatency', 'Latency')}</th>
                <th>{t('metrics.colTokens', 'Tokens (In/Out)')}</th>
                <th>{t('metrics.colRetries', 'Retries')}</th>
              </tr>
            </thead>
            <tbody>
              {data.recent_executions.map(r => (
                <tr key={r.id}>
                  <td>{new Date(r.time).toLocaleString()}</td>
                  <td title={r.model_id}>{r.model_id.length > 20 ? r.model_id.substring(0, 20) + '...' : r.model_id}</td>
                  <td>{r.source_class}</td>
                  <td>
                    <span className={`status-badge status-${r.status}`}>{r.status}</span>
                  </td>
                  <td>{r.latency_ms ? (r.latency_ms / 1000).toFixed(2) + 's' : '-'}</td>
                  <td>{r.tokens_in} / {r.tokens_out}</td>
                  <td>{r.retries}</td>
                </tr>
              ))}
              {data.recent_executions.length === 0 && (
                <tr><td colSpan={7} className="text-center text-muted">{t('metrics.noRecentExec', 'No recent executions.')}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* P2P / Bridge Usage Table */}
      <div className="metrics-table-card mt-24">
        <h3>{t('metrics.p2pTitle', 'P2P / Bridge Usage Audit')}</h3>
        <p className="text-muted" style={{fontSize: '13px', marginBottom: '16px'}}>{t('metrics.p2pDesc', 'Audit log and usage statistics for imported friend bridges and P2P nodes. No prompt/response content is displayed.')}</p>
        <div className="table-responsive">
          <table className="metrics-table">
            <thead>
              <tr>
                <th>{t('metrics.colPeer', 'Peer Name')}</th>
                <th>{t('metrics.colAccess', 'Access/Cost')}</th>
                <th>{t('metrics.colRequests', 'Requests')}</th>
                <th>{t('metrics.colTokensEst', 'Tokens')}</th>
                <th>{t('metrics.colBlocked', 'Blocked / Rate Limits')}</th>
                <th>{t('metrics.colRevoked', 'Revoked')}</th>
                <th>{t('metrics.colLastSuccess', 'Last Success')}</th>
                <th>{t('metrics.colLastFailure', 'Last Failure')}</th>
              </tr>
            </thead>
            <tbody>
              {data.p2p_usage.map(p => (
                <tr key={p.peer_id}>
                  <td title={p.peer_id}>{p.peer_name}</td>
                  <td>
                    <span className="status-badge" style={{backgroundColor: p.shareable ? '#22c55e' : '#f59e0b'}}>{p.shareable ? t('metrics.sharedLabel', 'Shared') : t('metrics.privateLabel', 'Private')}</span>
                    <span className="status-badge ml-8">{p.cost_tier}</span>
                  </td>
                  <td>{p.requests}</td>
                  <td>{p.tokens_est}</td>
                  <td>
                    <span style={{color: p.blocked_attempts > 0 ? '#f87171' : 'inherit'}}>{p.blocked_attempts}</span> /
                    <span style={{color: p.rate_limit_hits > 0 ? '#fb923c' : 'inherit'}}> {p.rate_limit_hits}</span>
                  </td>
                  <td>{p.revocations > 0 ? <span style={{color: '#f87171'}}>Yes</span> : 'No'}</td>
                  <td>{p.last_success_ts ? new Date(p.last_success_ts).toLocaleString() : '-'}</td>
                  <td style={{color: p.last_failure_reason ? '#f87171' : 'inherit'}}>{p.last_failure_reason || '-'}</td>
                </tr>
              ))}
              {data.p2p_usage.length === 0 && (
                <tr><td colSpan={8} className="text-center text-muted">{t('metrics.noP2p', 'No P2P bridge nodes imported yet.')}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Intelligence Debug View */}
      <div className="metrics-table-card mt-24">
        <h3>{t('metrics.intelligenceTitle', 'Smart Router Intelligence (Debug)')}</h3>
        <p className="text-muted" style={{fontSize: '13px', marginBottom: '16px'}}>{t('metrics.intelligenceDesc', 'Computed model scores based on historical execution metrics. Used to evaluate routing decisions. (Automation is currently disabled).')}</p>
        <div className="table-responsive">
          <table className="metrics-table">
            <thead>
              <tr>
                <th>{t('metrics.colModel', 'Model')}</th>
                <th>{t('metrics.colSource', 'Source')}</th>
                <th>{t('metrics.colPerformance', 'Performance')}</th>
                <th>{t('metrics.colReliability', 'Reliability')}</th>
                <th>{t('metrics.colLocality', 'Locality')}</th>
                <th>{t('metrics.colCost', 'Cost')}</th>
                <th>{t('metrics.colTotalScore', 'Total Score')}</th>
              </tr>
            </thead>
            <tbody>
              {intelData.map(intel => (
                <tr key={intel.model_id}>
                  <td title={intel.model_id}>{intel.model_name.length > 20 ? intel.model_name.substring(0, 20) + '...' : intel.model_name}</td>
                  <td>{intel.source_class}</td>
                  <td>{intel.performance_score.toFixed(1)}</td>
                  <td>{intel.reliability_score.toFixed(1)}</td>
                  <td>{intel.locality_score.toFixed(1)}</td>
                  <td>{intel.cost_score.toFixed(1)}</td>
                  <td style={{fontWeight: 'bold', color: '#4ade80'}}>{intel.total_score.toFixed(1)}</td>
                </tr>
              ))}
              {intelData.length === 0 && (
                <tr><td colSpan={7} className="text-center text-muted">{t('metrics.noIntelData', 'No intelligence data yet.')}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Calibration Scorecard (Phase 9) */}
      <div className="metrics-table-card mt-24">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 16 }}>
          <div>
            <h3>{t('metrics.calibrationTitle', 'Calibration Scorecard')}</h3>
            <p className="text-muted" style={{fontSize: '13px'}}>{t('metrics.calibrationDesc', 'Measured deterministic capability scores for your local and connected models.')}</p>
          </div>
          <div style={{ textAlign: 'right' }}>
            <div style={{ fontSize: '13px', color: '#94a3b8' }}>Total Calibration Spend: <strong style={{ color: '#fb923c' }}>${totalCalibrationCost.toFixed(4)}</strong></div>
            <a href="#settings/calibration" style={{ fontSize: '12px', color: '#3b82f6', textDecoration: 'none' }}>Full calibration report →</a>
          </div>
        </div>
        
        <div className="table-responsive">
          <table className="metrics-table">
            <thead>
              <tr>
                <th>{t('metrics.colModel', 'Model')}</th>
                <th>{t('metrics.colTrustLabel', 'Trust Label')}</th>
                <th className="text-center">JSON</th>
                <th className="text-center">Format</th>
                <th className="text-center">Reasoning</th>
                <th className="text-center">Safety</th>
              </tr>
            </thead>
            <tbody>
              {intelData.map(intel => {
                const scores = calibrationScores[intel.model_id] || [];
                const hasScores = scores.length > 0;
                const hasFull = hasScores && scores[0].run_count >= 25; // release threshold for "Measured"
                const trustLabel = !hasScores ? "Catalog priors only" : (hasFull ? "Measured ●" : "Smoke calibrated ◑");
                const trustColor = !hasScores ? '#94a3b8' : (hasFull ? '#4ade80' : '#fb923c');

                return (
                  <tr key={intel.model_id}>
                    <td title={intel.model_id} style={{ fontWeight: '500' }}>{intel.model_name.length > 25 ? intel.model_name.substring(0, 25) + '...' : intel.model_name}</td>
                    <td><span className="status-badge" style={{ backgroundColor: trustColor, color: '#1e293b', fontWeight: 'bold' }}>{trustLabel}</span></td>
                    {renderScoreCell(scores, 'json')}
                    {renderScoreCell(scores, 'format')}
                    {renderScoreCell(scores, 'reasoning')}
                    {renderScoreCell(scores, 'safety')}
                  </tr>
                );
              })}
              {intelData.length === 0 && (
                <tr><td colSpan={6} className="text-center text-muted">{t('metrics.noIntelData', 'No models found.')}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* 22A — Connected Nodes Health */}
      <div className="metrics-table-card mt-24">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
          <h3><Network size={18} className="mr-2 inline" /> {t('metrics.connectedNodes', 'Connected Nodes')}</h3>
          <button className="metrics-btn" onClick={fetchNodes}><RefreshCw size={14} /> {t('metrics.refresh', 'Refresh')}</button>
        </div>
        {nodes.length === 0 ? (
          <p className="text-muted" style={{ fontSize: 13 }}>{t('metrics.noBridgeNodes', 'No bridge nodes configured. Add nodes in Platform → Bridge Agent.')}</p>
        ) : (
          <div className="table-responsive">
            <table className="metrics-table">
              <thead><tr>
                <th>{t('metrics.colNode', 'Node')}</th><th>{t('metrics.colNodeStatus', 'Status')}</th><th>{t('metrics.colNodeLatency', 'Latency')}</th><th>{t('metrics.colLastChecked', 'Last Checked')}</th><th>{t('metrics.colUrl', 'URL')}</th>
              </tr></thead>
              <tbody>
                {nodes.map(n => {
                  const isOnline   = n.status === 'online';
                  const isHighLat  = (n.latency_ms ?? 0) > 300;
                  const statusColor = isOnline ? (isHighLat ? '#fb923c' : '#4ade80') : '#f87171';
                  const statusLabel = isOnline ? (isHighLat ? t('metrics.nodeHighLatency', 'High Latency') : t('metrics.nodeOnline', 'Online')) : t('metrics.nodeOffline', 'Offline');
                  return (
                    <tr key={n.id}>
                      <td style={{ fontWeight: 600 }}>{n.name}</td>
                      <td><span className="status-badge" style={{ backgroundColor: statusColor }}>{statusLabel}</span></td>
                      <td>{n.latency_ms != null ? `${n.latency_ms} ms` : '—'}</td>
                      <td className="text-muted">{n.last_checked_at ? new Date(n.last_checked_at).toLocaleString() : '—'}</td>
                      <td><code style={{ fontSize: 11 }}>{n.url}</code></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* 22B — Tool Intelligence Feed */}
      <div className="metrics-table-card mt-24">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
          <h3><Lightbulb size={18} className="mr-2 inline" /> {t('metrics.intelligenceFeed', 'Tool Intelligence Feed')}</h3>
          <button className="metrics-btn" onClick={handleScan} disabled={scanning}>
            {scanning ? t('metrics.scanning', 'Scanning…') : t('metrics.scanUpgrades', 'Scan for Upgrades')}
          </button>
        </div>
        <p className="text-muted" style={{ fontSize: 12, marginBottom: 16 }}>
          {t('metrics.feedDesc', 'Models from your local OpenRouter catalog not yet added as workers. All analysis runs locally.')}
        </p>

        {suggestions.length > 0 && (
          <div style={{ marginBottom: 20 }}>
            <h4 style={{ fontSize: 13, marginBottom: 10, color: '#a5b4fc' }}>{t('metrics.suggestions', 'Suggestions')}</h4>
            {suggestions.map(s => (
              <div key={s.id} style={{ display: 'flex', gap: 12, alignItems: 'flex-start', padding: '10px 0', borderBottom: '1px solid var(--color-border)' }}>
                <div style={{ flex: 1 }}>
                  <div style={{ fontWeight: 600, fontSize: 13 }}>{s.suggested}</div>
                  <div style={{ fontSize: 12, color: 'var(--color-text-secondary)', marginTop: 3 }}>{s.reason}</div>
                  <div style={{ fontSize: 11, color: 'var(--color-text-dim)', marginTop: 2 }}>{t('metrics.providerLabel', 'Provider:')} {s.category}</div>
                </div>
                <button
                  style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--color-text-dim)', padding: 4 }}
                  title={t('metrics.dismiss', 'Dismiss')}
                  onClick={() => handleDismiss(s.id)}
                ><X size={14} /></button>
              </div>
            ))}
          </div>
        )}

        {digest.length > 0 && (
          <>
            <h4 style={{ fontSize: 13, marginBottom: 10, color: '#94a3b8' }}>{t('metrics.recentCatalog', 'Recent Catalog Entries')}</h4>
            <div className="table-responsive">
              <table className="metrics-table">
                <thead><tr><th>{t('metrics.colModel', 'Model')}</th><th>{t('metrics.colProvider', 'Provider')}</th><th>{t('metrics.colDesc', 'Description')}</th><th>{t('metrics.colSynced', 'Synced')}</th></tr></thead>
                <tbody>
                  {digest.map(d => (
                    <tr key={d.model_id}>
                      <td style={{ fontWeight: 600 }}>{d.display_name}</td>
                      <td className="text-muted">{d.category || '—'}</td>
                      <td style={{ fontSize: 12 }}>{d.description ? d.description.slice(0, 80) + (d.description.length > 80 ? '…' : '') : '—'}</td>
                      <td className="text-muted">{d.added_at ? new Date(d.added_at).toLocaleDateString() : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}

        {suggestions.length === 0 && digest.length === 0 && (
          <p className="text-muted" style={{ fontSize: 13 }}>{t('metrics.noCatalog', 'No catalog data yet. Sync OpenRouter from Platform → Browse Models, then click Scan for Upgrades.')}</p>
        )}
      </div>

    </div>
  );
}
