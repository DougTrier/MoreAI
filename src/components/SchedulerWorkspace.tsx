// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Calendar } from 'lucide-react';
import { useTranslation } from '../i18n';
import './SchedulerWorkspace.css';

// ─── Types ────────────────────────────────────────────────────────────────────

interface ScheduledJob {
  id: string;
  name: string;
  workflow_id: string | null;
  system_template_id: string | null;
  cron_expr: string;
  next_run_at: string | null;
  last_run_at: string | null;
  last_status: string | null;
  status: string;
  execution_profile: string;
  model_update_policy: string;
  budget_cap_cents: number;
  approval_required: boolean;
  run_count: number;
  confidence_avg: number | null;
  suspension_reason: string | null;
  created_at: string;
  updated_at: string | null;
}

interface ScheduledRunSummary {
  id: string;
  job_id: string;
  workflow_run_id: string | null;
  status: string;
  triggered_at: string;
  completed_at: string | null;
  cost_cents: number | null;
  confidence_score: number | null;
  version_drift: string | null;
  notes: string | null;
}

type Tab = 'calendar' | 'schedules' | 'new';

// ─── Helpers ──────────────────────────────────────────────────────────────────

const CRON_PRESETS: { label: string; value: string; human: string }[] = [
  { label: 'Hourly',       value: '0 0 * * * *',   human: 'Every hour' },
  { label: 'Daily 9am',    value: '0 0 9 * * *',    human: 'Every day at 9:00 AM' },
  { label: 'Daily 7am',    value: '0 0 7 * * *',    human: 'Every day at 7:00 AM' },
  { label: 'Mon 9am',      value: '0 0 9 * * Mon',  human: 'Every Monday at 9:00 AM' },
  { label: 'Weekly Sun',   value: '0 0 0 * * Sun',  human: 'Every Sunday at midnight' },
  { label: 'Monthly 1st',  value: '0 0 9 1 * *',    human: 'First of every month at 9:00 AM' },
  { label: 'Nightly',      value: '0 0 2 * * *',    human: 'Every night at 2:00 AM' },
];

function fmtDate(iso: string | null): string {
  if (!iso) return '—';
  try { return new Date(iso).toLocaleString(); } catch { return iso; }
}

function statusBadge(status: string) {
  const cls: Record<string, string> = {
    active: 'badge--active', paused: 'badge--paused', suspended: 'badge--suspended',
    success: 'badge--success', failed: 'badge--failed',
    pending: 'badge--pending', approved: 'badge--approved',
    pending_approval: 'badge--pending',
  };
  return <span className={`badge ${cls[status] ?? 'badge--paused'}`}>{status.replace('_', ' ')}</span>;
}

// ─── Calendar ─────────────────────────────────────────────────────────────────

interface CalendarEvent {
  date: string; // YYYY-MM-DD
  jobName: string;
  type: 'scheduled' | 'ran-ok' | 'ran-fail' | 'pending' | 'suspended';
}

function buildCalendarEvents(jobs: ScheduledJob[]): CalendarEvent[] {
  const events: CalendarEvent[] = [];
  for (const job of jobs) {
    if (job.next_run_at) {
      events.push({
        date: job.next_run_at.slice(0, 10),
        jobName: job.name,
        type: job.status === 'suspended' ? 'suspended' : job.approval_required ? 'pending' : 'scheduled',
      });
    }
    if (job.last_run_at) {
      events.push({
        date: job.last_run_at.slice(0, 10),
        jobName: job.name,
        type: job.last_status === 'success' ? 'ran-ok' : job.last_status === 'failed' ? 'ran-fail' : 'ran-ok',
      });
    }
  }
  return events;
}

function CalendarView({ jobs }: { jobs: ScheduledJob[] }) {
  const { t } = useTranslation();
  const [cursor, setCursor] = useState(() => {
    const d = new Date();
    return { year: d.getFullYear(), month: d.getMonth() };
  });

  const events = buildCalendarEvents(jobs);
  const evMap: Record<string, CalendarEvent[]> = {};
  for (const ev of events) {
    evMap[ev.date] = [...(evMap[ev.date] ?? []), ev];
  }

  const { year, month } = cursor;
  const firstDay = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const today = new Date().toISOString().slice(0, 10);
  const monthLabel = new Date(year, month, 1).toLocaleString(undefined, { month: 'long', year: 'numeric' });

  const DAYS_OF_WEEK = [
    t('sched.sunAbbr', 'Sun'), t('sched.monAbbr', 'Mon'), t('sched.tueAbbr', 'Tue'),
    t('sched.wedAbbr', 'Wed'), t('sched.thuAbbr', 'Thu'), t('sched.friAbbr', 'Fri'), t('sched.satAbbr', 'Sat')
  ];

  const cells: { date: string; day: number; otherMonth: boolean }[] = [];
  // leading blanks
  for (let i = 0; i < firstDay; i++) {
    const d = new Date(year, month, -firstDay + i + 1);
    cells.push({ date: d.toISOString().slice(0, 10), day: d.getDate(), otherMonth: true });
  }
  for (let d = 1; d <= daysInMonth; d++) {
    const iso = `${year}-${String(month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    cells.push({ date: iso, day: d, otherMonth: false });
  }
  // trailing blanks to fill 6 rows
  while (cells.length < 42) {
    const n = cells.length - firstDay - daysInMonth + 1;
    const d = new Date(year, month + 1, n);
    cells.push({ date: d.toISOString().slice(0, 10), day: d.getDate(), otherMonth: true });
  }

  const prev = () => setCursor(c => {
    const m = c.month - 1;
    return m < 0 ? { year: c.year - 1, month: 11 } : { ...c, month: m };
  });
  const next = () => setCursor(c => {
    const m = c.month + 1;
    return m > 11 ? { year: c.year + 1, month: 0 } : { ...c, month: m };
  });

  return (
    <div>
      <div className="cal-header">
        <button className="cal-nav-btn" onClick={prev}>‹</button>
        <h3>{monthLabel}</h3>
        <button className="cal-nav-btn" onClick={next}>›</button>
      </div>
      <div className="cal-dow-row">
        {DAYS_OF_WEEK.map(d => (
          <div key={d} className="cal-dow">{d}</div>
        ))}
      </div>
      <div className="cal-grid">
        {cells.map(cell => (
          <div
            key={cell.date}
            className={`cal-cell${cell.date === today ? ' cal-cell--today' : ''}${cell.otherMonth ? ' cal-cell--other-month' : ''}`}
          >
            <div className="cal-cell__day">{cell.day}</div>
            {(evMap[cell.date] ?? []).slice(0, 3).map((ev, i) => (
              <span key={i} className={`cal-event cal-event--${ev.type}`} title={ev.jobName}>
                {ev.jobName}
              </span>
            ))}
            {(evMap[cell.date]?.length ?? 0) > 3 && (
              <span style={{ fontSize: '0.65rem', color: '#475569' }}>
                +{(evMap[cell.date]?.length ?? 0) - 3} more
              </span>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

// ─── Schedules List ───────────────────────────────────────────────────────────

function SchedulesList({ jobs, onRefresh }: { jobs: ScheduledJob[]; onRefresh: () => void }) {
  const { t } = useTranslation();
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [runs, setRuns] = useState<ScheduledRunSummary[]>([]);
  const [err, setErr] = useState('');

  async function loadRuns(jobId: string) {
    try {
      const r = await invoke<ScheduledRunSummary[]>('list_scheduled_runs', { jobId, limit: 10 });
      setRuns(r);
    } catch (e) { setErr(String(e)); }
  }

  async function handleExpand(id: string) {
    if (expandedId === id) { setExpandedId(null); return; }
    setExpandedId(id);
    await loadRuns(id);
  }

  async function handlePause(id: string) {
    try { await invoke('pause_scheduled_job', { jobId: id }); onRefresh(); }
    catch (e) { setErr(String(e)); }
  }

  async function handleResume(id: string) {
    try { await invoke('resume_scheduled_job', { jobId: id }); onRefresh(); }
    catch (e) { setErr(String(e)); }
  }

  async function handleDelete(id: string, name: string) {
    if (!confirm(`Delete schedule "${name}"?`)) return;
    try { await invoke('delete_scheduled_job', { jobId: id }); onRefresh(); }
    catch (e) { setErr(String(e)); }
  }

  async function handleApprove(runId: string, jobId: string) {
    try {
      await invoke('approve_pending_run', { scheduledRunId: runId });
      await loadRuns(jobId);
    } catch (e) { setErr(String(e)); }
  }

  if (jobs.length === 0) {
    return <div className="sched-empty">{t('sched.noSchedules', 'No schedules yet. Create one in the "New Schedule" tab.')}</div>;
  }

  return (
    <div>
      {err && <p style={{ color: '#f87171', fontSize: '0.8rem', marginBottom: 10 }}>{err}</p>}

      {/* Suspension alerts */}
      {jobs.filter(j => j.status === 'suspended').map(j => (
        <div key={j.id} className="circuit-alert">
          <span className="circuit-alert__icon">⚠️</span>
          <div className="circuit-alert__body">
            <div className="circuit-alert__title">{t('sched.suspendedTitle', 'Schedule Suspended —')} {j.name}</div>
            <div className="circuit-alert__detail">{j.suspension_reason}</div>
            <div className="circuit-alert__actions">
              <button className="btn-sm btn-sm--primary" onClick={() => handleResume(j.id)}>
                {t('sched.reEnable', 'Re-enable')}
              </button>
            </div>
          </div>
        </div>
      ))}

      <table className="sched-table">
        <thead>
          <tr>
            <th>{t('sched.colName', 'Name')}</th>
            <th>{t('sched.colCron', 'Cron')}</th>
            <th>{t('sched.colNextRun', 'Next Run')}</th>
            <th>{t('sched.colLastRun', 'Last Run')}</th>
            <th>{t('sched.colRuns', 'Runs')}</th>
            <th>{t('sched.colAvgScore', 'Avg Score')}</th>
            <th>{t('sched.colStatus', 'Status')}</th>
            <th>{t('sched.colPolicy', 'Policy')}</th>
            <th>{t('sched.colActions', 'Actions')}</th>
          </tr>
        </thead>
        <tbody>
          {jobs.map(job => (
            <>
              <tr key={job.id} style={{ cursor: 'pointer' }} onClick={() => handleExpand(job.id)}>
                <td>{job.name}</td>
                <td><code style={{ fontSize: '0.72rem', color: '#7dd3fc' }}>{job.cron_expr}</code></td>
                <td style={{ fontSize: '0.75rem' }}>{fmtDate(job.next_run_at)}</td>
                <td style={{ fontSize: '0.75rem' }}>{fmtDate(job.last_run_at)}</td>
                <td>{job.run_count}</td>
                <td>{job.confidence_avg != null ? job.confidence_avg.toFixed(1) : '—'}</td>
                <td>{statusBadge(job.status)}</td>
                <td style={{ fontSize: '0.72rem', color: '#94a3b8' }}>{job.model_update_policy}</td>
                <td>
                  <div className="action-bar" onClick={e => e.stopPropagation()}>
                    {job.status === 'active' && (
                      <button className="btn-sm" onClick={() => handlePause(job.id)}>{t('sched.pauseBtn', 'Pause')}</button>
                    )}
                    {(job.status === 'paused' || job.status === 'suspended') && (
                      <button className="btn-sm btn-sm--primary" onClick={() => handleResume(job.id)}>{t('sched.resumeBtn', 'Resume')}</button>
                    )}
                    <button className="btn-sm btn-sm--danger" onClick={() => handleDelete(job.id, job.name)}>
                      {t('sched.deleteBtn', 'Delete')}
                    </button>
                  </div>
                </td>
              </tr>
              {expandedId === job.id && (
                <tr key={`${job.id}-detail`}>
                  <td colSpan={9} style={{ padding: '10px 14px', background: '#0f1117' }}>
                    <div className="run-history">
                      <h4>{t('sched.runHistory', 'Run History (last 10)')}</h4>
                      {runs.length === 0 ? (
                        <p style={{ color: '#475569', fontSize: '0.78rem' }}>{t('sched.noRunsYet', 'No runs yet.')}</p>
                      ) : (
                        <table className="sched-table">
                          <thead>
                            <tr>
                              <th>{t('sched.colTriggered', 'Triggered')}</th>
                              <th>{t('sched.colStatus', 'Status')}</th>
                              <th>{t('sched.colCost', 'Cost')}</th>
                              <th>{t('sched.colConfidence', 'Confidence')}</th>
                              <th>{t('sched.colNotes', 'Notes')}</th>
                              <th></th>
                            </tr>
                          </thead>
                          <tbody>
                            {runs.map(r => (
                              <tr key={r.id}>
                                <td style={{ fontSize: '0.72rem' }}>{fmtDate(r.triggered_at)}</td>
                                <td>{statusBadge(r.status)}</td>
                                <td>{r.cost_cents != null ? `${r.cost_cents}¢` : '—'}</td>
                                <td>{r.confidence_score != null ? r.confidence_score.toFixed(1) : '—'}</td>
                                <td style={{ fontSize: '0.72rem', color: '#94a3b8' }}>{r.notes ?? '—'}</td>
                                <td>
                                  {r.status === 'pending_approval' && (
                                    <button
                                      className="btn-sm btn-sm--primary"
                                      onClick={() => handleApprove(r.id, job.id)}
                                    >
                                      {t('sched.approveBtn', 'Approve')}
                                    </button>
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )}
                    </div>
                  </td>
                </tr>
              )}
            </>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ─── New Schedule Form ────────────────────────────────────────────────────────

function NewScheduleForm({ onCreated }: { onCreated: () => void }) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [workflowId, setWorkflowId] = useState('');
  const [cronExpr, setCronExpr] = useState('0 0 9 * * Mon');
  const [mup, setMup] = useState('require_approval');
  const [budgetCap, setBudgetCap] = useState('0');
  const [profile, setProfile] = useState('balanced');
  const [approvalRequired, setApprovalRequired] = useState(false);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const [success, setSuccess] = useState('');

  async function handleCreate() {
    if (!name.trim()) { setErr('Name is required.'); return; }
    if (!cronExpr.trim()) { setErr('Cron expression is required.'); return; }
    setLoading(true); setErr(''); setSuccess('');
    try {
      const id = await invoke<string>('create_scheduled_job', {
        name: name.trim(),
        workflowId: workflowId.trim() || null,
        systemTemplateId: null,
        cronExpr: cronExpr.trim(),
        executionProfile: profile,
        modelUpdatePolicy: mup,
        budgetCapCents: parseInt(budgetCap, 10) || 0,
        approvalRequired,
      });
      setSuccess(`Schedule created — ID: ${id}`);
      setName(''); setWorkflowId('');
      onCreated();
    } catch (e) { setErr(String(e)); }
    finally { setLoading(false); }
  }

  return (
    <div className="sched-form">
      <div style={{ marginBottom: '1.5rem', display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
        <button className="btn-secondary" style={{ fontSize: '0.8rem' }} onClick={() => {
          setName('Daily DMARC Digest');
          setWorkflowId('dmarc_daily_fetch');
          setCronExpr('0 0 7 * * *');
          setApprovalRequired(false);
          setMup('auto_upgrade');
        }}>{t('sched.templateDmarc', 'Template: Daily DMARC Digest')}</button>
      </div>

      <div className="sched-form-row">
        <label>{t('sched.schedNameLabel', 'Schedule Name')}</label>
        <input
          className="sched-input"
          placeholder={t('sched.schedNamePlaceholder', 'e.g. YouTube Growth — Monday')}
          value={name}
          onChange={e => setName(e.target.value)}
        />
      </div>

      <div className="sched-form-row">
        <label>{t('sched.workflowIdLabel', 'Workflow ID (optional — leave blank for manual trigger)')}</label>
        <input
          className="sched-input"
          placeholder={t('sched.workflowIdPlaceholder', 'workflow UUID')}
          value={workflowId}
          onChange={e => setWorkflowId(e.target.value)}
        />
      </div>

      <div className="sched-form-row">
        <label>{t('sched.cronLabel', 'Cron Expression (6-field: sec min hour dom month dow)')}</label>
        <input
          className="sched-input"
          placeholder={t('sched.cronPlaceholder', '0 0 9 * * Mon')}
          value={cronExpr}
          onChange={e => setCronExpr(e.target.value)}
        />
        <div className="cron-presets">
          {CRON_PRESETS.map(p => (
            <button
              key={p.value}
              className="cron-preset"
              title={p.human}
              onClick={() => setCronExpr(p.value)}
            >
              {p.label}
            </button>
          ))}
        </div>
        {cronExpr && (
          <p style={{ fontSize: '0.72rem', color: '#34d399', marginTop: 4 }}>
            {CRON_PRESETS.find(p => p.value === cronExpr)?.human ?? t('sched.customSchedule', 'Custom schedule')}
          </p>
        )}
      </div>

      <div className="sched-row-2">
        <div className="sched-form-row">
          <label>{t('sched.modelUpdateLabel', 'Model Update Policy')}</label>
          <select className="sched-select" value={mup} onChange={e => setMup(e.target.value)}>
            <option value="require_approval">{t('sched.mupApproval', 'require_approval (default — safest)')}</option>
            <option value="auto_upgrade">{t('sched.mupAuto', 'auto_upgrade (+ circuit breaker)')}</option>
            <option value="pin">{t('sched.mupPin', 'pin (exact versions only)')}</option>
          </select>
        </div>
        <div className="sched-form-row">
          <label>{t('sched.execProfileLabel', 'Execution Profile')}</label>
          <select className="sched-select" value={profile} onChange={e => setProfile(e.target.value)}>
            <option value="balanced">{t('sched.profileBalanced', 'Balanced')}</option>
            <option value="performance">{t('sched.profilePerformance', 'Performance')}</option>
            <option value="economy">{t('sched.profileEconomy', 'Economy')}</option>
          </select>
        </div>
      </div>

      <div className="sched-row-2">
        <div className="sched-form-row">
          <label>{t('sched.budgetCapLabel', 'Budget Cap (cents, 0 = unlimited)')}</label>
          <input
            className="sched-input"
            type="number"
            min={0}
            value={budgetCap}
            onChange={e => setBudgetCap(e.target.value)}
          />
        </div>
        <div className="sched-form-row">
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={approvalRequired}
              onChange={e => setApprovalRequired(e.target.checked)}
            />
            {t('sched.approvalLabel', 'Require approval before each run')}
          </label>
          <p style={{ fontSize: '0.72rem', color: '#64748b', margin: 0 }}>
            {t('sched.approvalHint', 'Schedule generates → holds for user review → then executes. Recommended for high-value or external-effect workflows.')}
          </p>
        </div>
      </div>

      {err && <p style={{ color: '#f87171', fontSize: '0.8rem', marginBottom: 10 }}>{err}</p>}
      {success && <p style={{ color: '#34d399', fontSize: '0.8rem', marginBottom: 10 }}>{success}</p>}

      <button className="sched-submit" onClick={handleCreate} disabled={loading}>
        {loading ? t('sched.creating', 'Creating…') : t('sched.createSchedule', 'Create Schedule')}
      </button>
    </div>
  );
}

// ─── Root ─────────────────────────────────────────────────────────────────────

export default function SchedulerWorkspace() {
  const { t } = useTranslation();
  const [tab, setTab] = useState<Tab>('calendar');
  const [jobs, setJobs] = useState<ScheduledJob[]>([]);

  const fetchJobs = useCallback(async () => {
    try {
      const j = await invoke<ScheduledJob[]>('list_scheduled_jobs');
      setJobs(j);
    } catch { /* DB may not be ready yet */ }
  }, []);

  useEffect(() => { fetchJobs(); }, [fetchJobs]);

  const TABS: { id: Tab; label: string }[] = [
    { id: 'calendar',  label: t('sched.tabCalendar', 'Calendar') },
    { id: 'schedules', label: `${t('sched.tabSchedules', 'Schedules')}${jobs.length > 0 ? ` (${jobs.length})` : ''}` },
    { id: 'new',       label: t('sched.tabNew', '+ New Schedule') },
  ];

  return (
    <div className="scheduler">
      <div className="scheduler__header">
        <Calendar className="scheduler__icon" />
        <h2>{t('sched.title', 'Workflow Scheduler')}</h2>
        <span style={{ fontSize: '0.75rem', color: '#475569', marginLeft: 'auto' }}>Phase 25</span>
      </div>

      <div className="scheduler__tabs">
        {TABS.map(tabItem => (
          <button
            key={tabItem.id}
            className={`scheduler__tab${tab === tabItem.id ? ' scheduler__tab--active' : ''}`}
            onClick={() => setTab(tabItem.id)}
          >
            {tabItem.label}
          </button>
        ))}
      </div>

      <div className="scheduler__body">
        {tab === 'calendar'  && <CalendarView jobs={jobs} />}
        {tab === 'schedules' && <SchedulesList jobs={jobs} onRefresh={fetchJobs} />}
        {tab === 'new'       && <NewScheduleForm onCreated={() => { fetchJobs(); setTab('schedules'); }} />}
      </div>
    </div>
  );
}
