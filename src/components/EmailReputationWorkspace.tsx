// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useEffect } from 'react';
import { useTranslation } from '../i18n';
import { invoke } from '@tauri-apps/api/core';
import { type ModelRecord } from '../types/models';
import ModelSelect from './ModelSelect';
import { BarChart, Bar, Tooltip, ResponsiveContainer, LineChart, Line, CartesianGrid, XAxis, YAxis } from 'recharts';
import './EmailReputationWorkspace.css';

interface DmarcDomain {
  id: string;
  domain: string;
  active: boolean;
}

interface DmarcDashboardStats {
  health_score: number;
  dmarc_pass_rate: number;
  spf_alignment_rate: number;
  dkim_alignment_rate: number;
  policy_p: string;
  known_senders: number;
  unknown_senders: number;
  suspicious_senders: number;
}

type TabType = 'overview' | 'reports' | 'senders' | 'auth' | 'dns' | 'recommendations' | 'alerts' | 'history';

export default function EmailReputationWorkspace() {
  const { t } = useTranslation();
  
  const [domains, setDomains] = useState<DmarcDomain[]>([]);
  const [activeDomainId, setActiveDomainId] = useState<string | null>(null);
  const [newDomain, setNewDomain] = useState('');
  
  const [activeTab, setActiveTab] = useState<TabType>('overview');
  const [stats, setStats] = useState<DmarcDashboardStats | null>(null);
  const [dnsResults, setDnsResults] = useState<any>(null);
  const [reports, setReports] = useState<any[]>([]);
  const [sources, setSources] = useState<any[]>([]);
  const [alerts, setAlerts] = useState<any[]>([]);
  const [dnsHistory, setDnsHistory] = useState<any[]>([]);
  const [summary, setSummary] = useState<any>(null);
  const [domainRecords, setDomainRecords] = useState<any[]>([]);
  const [summaries, setSummaries] = useState<any[]>([]);
  
  // New States
  const [senderFilter, setSenderFilter] = useState('All Statuses');
  const [vendorFilter, setVendorFilter] = useState('All Vendors');
  const [selectedSender, setSelectedSender] = useState<any>(null);
  const [showThresholdModal, setShowThresholdModal] = useState(false);
  const [thresholds, setThresholds] = useState({ passRate: 90, alertOnNew: true });
  const [historyChartPeriod, setHistoryChartPeriod] = useState('30');
  const [authDateRange, setAuthDateRange] = useState('Last 30 Days');
  
  const [showImapModal, setShowImapModal] = useState(false);
  const [imapConfig, setImapConfig] = useState({ host: '', port: 993, user: '', password: '', folder: 'INBOX' });
  const [isFetchingImap, setIsFetchingImap] = useState(false);
  const [showRuaHelp, setShowRuaHelp] = useState(false);
  const [seedingDemo, setSeedingDemo] = useState(false);
  const [generatedDnsRecord, setGeneratedDnsRecord] = useState<string>('');
  const [showInfoPanel, setShowInfoPanel] = useState(false);
  const [models, setModels] = useState<ModelRecord[]>([]);
  const [analysisModelId, setAnalysisModelId] = useState('');

  useEffect(() => {
    // Ensure server is running when tab opens
    invoke('ensure_dmarc_server').catch(console.error);
    fetchDomains();
    invoke<ModelRecord[]>('list_models').catch(() => []).then(all => {
      const chat = all.filter(m => m.enabled && !['local_image','local_video'].includes(m.source_class));
      setModels(chat);
      if (chat.length > 0) setAnalysisModelId(chat[0].id);
    });
    
    return () => {
      // Optional: stop server on unmount if we wanted
    };
  }, []);

  useEffect(() => {
    if (activeDomainId) {
      fetchDashboard(activeDomainId);
      fetchDomainData(activeDomainId);
    }
  }, [activeDomainId]);

  const fetchDomainData = async (id: string) => {
    try {
      setReports(await invoke('get_domain_reports', { domainId: id }));
      setSources(await invoke('get_domain_sources', { domainId: id }));
      setAlerts(await invoke('get_domain_alerts', { domainId: id }));
      setDnsHistory(await invoke('get_domain_dns_history', { domainId: id }));
      
      const sums = await invoke<any[]>('get_domain_summaries', { domainId: id, limit: 100 }).catch(() => []);
      setSummaries(sums);
      if (sums && sums.length > 0) {
        setSummary(sums[0]);
      } else {
        setSummary(null);
      }
      
      const recs = await invoke<any[]>('get_domain_records', { domainId: id }).catch(() => []);
      setDomainRecords(recs);
    } catch(e) {
      console.error("Failed to fetch domain data", e);
    }
  };

  const fetchDomains = async () => {
    try {
      const list = await invoke<DmarcDomain[]>('list_domains');
      setDomains(list);
      if (list.length > 0 && !activeDomainId) {
        setActiveDomainId(list[0].id);
      }
    } catch (e) {
      console.error("Failed to list domains", e);
    }
  };

  const handleAddDomain = async () => {
    if (!newDomain.trim()) return;
    try {
      const id = await invoke<string>('add_domain', { domain: newDomain.trim() });
      setNewDomain('');
      await fetchDomains();
      setActiveDomainId(id);
    } catch (e) {
      console.error("Failed to add domain", e);
    }
  };

  const handleRemoveDomain = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!confirm(t('dmarc.removeDomainConfirm', 'Remove this domain? Data will be deleted.'))) return;
    try {
      await invoke('remove_domain', { domainId: id });
      if (activeDomainId === id) setActiveDomainId(null);
      fetchDomains();
    } catch (err) {
      console.error(err);
    }
  };

  const fetchDashboard = async (id: string) => {
    try {
      const data = await invoke<DmarcDashboardStats>('get_domain_dashboard', { domainId: id });
      setStats(data);
    } catch (e) {
      console.error(e);
    }
  };

  const handleInspectDns = async () => {
    if (!activeDomainId) return;
    try {
      const res = await invoke<any>('check_domain_dns', { domainId: activeDomainId });
      setDnsResults(res);
    } catch (e) {
      console.error(e);
      alert("Failed to inspect DNS: " + String(e));
    }
  };

  const getScoreClass = (score: number) => {
    if (score >= 80) return 'dmarc-score-green';
    if (score >= 50) return 'dmarc-score-yellow';
    return 'dmarc-score-red';
  };

  const getAuthTrendData = () => {
    const sorted = [...reports].sort((a, b) => new Date(a.begin_date).getTime() - new Date(b.begin_date).getTime());
    const grouped: Record<string, { pass: number, fail: number }> = {};
    for (const r of sorted) {
      const dateStr = (r.ingested_at?.split('T')[0] || r.begin_date).split(' ')[0];
      if (!grouped[dateStr]) grouped[dateStr] = { pass: 0, fail: 0 };
      
      const rRecords = domainRecords.filter(rec => rec.report_id === r.id);
      grouped[dateStr].pass += rRecords.reduce((sum, rec) => sum + (rec.dmarc_pass ? rec.count : 0), 0);
      grouped[dateStr].fail += rRecords.reduce((sum, rec) => sum + (!rec.dmarc_pass ? rec.count : 0), 0);
    }
    return Object.entries(grouped).map(([date, counts]) => ({ date, ...counts }));
  };

  const getHistoryChartData = () => {
    let days = parseInt(historyChartPeriod);
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - days);
    return [...summaries]
      .filter(s => new Date(s.created_at || new Date()).getTime() >= cutoff.getTime())
      .sort((a, b) => new Date(a.created_at || new Date()).getTime() - new Date(b.created_at || new Date()).getTime())
      .map(s => ({
        date: (s.created_at || new Date().toISOString()).split('T')[0],
        score: s.reputation_score || 0
      }));
  };

  const getEnforcementStage = () => {
    if (!stats) return 1;
    const highPassRate = stats.dmarc_pass_rate >= 0.95;
    const allAuthorized = stats.unknown_senders === 0 && stats.suspicious_senders === 0;
    
    if (highPassRate && allAuthorized) return 4;
    if (highPassRate) return 3;
    if (stats.dmarc_pass_rate >= 0.80) return 2;
    return 1;
  };

  const activeDomainName = domains.find(d => d.id === activeDomainId)?.domain || 'No Domain Selected';

  return (
    <div className="dmarc-workspace">
      <div className="dmarc-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
          <h1>{t('email_rep.title', 'Email Reputation')}</h1>
          <button
            className="dmarc-info-btn"
            onClick={() => setShowInfoPanel(v => !v)}
            title={t('dmarc.guideTitle', 'Feature guide & how-to')}
            aria-label={t('dmarc.guideAriaLabel', 'Open feature guide')}
          >
            i
          </button>
        </div>
        <p>{t('dmarc.subtitle', 'Local-first DMARC monitoring, domain reputation scoring, and email authentication analysis')}</p>
      </div>

      {/* ── Info / Guide Panel ── */}
      {showInfoPanel && (
        <div className="dmarc-info-panel">
          <div className="dmarc-info-panel-header">
            <h2>{t('dmarc.guideHeading', 'Email Reputation — Feature Guide')}</h2>
            <button className="btn-secondary" onClick={() => setShowInfoPanel(false)}>✕ {t('common.close', 'Close')}</button>
          </div>

          {/* What it is */}
          <div className="dmarc-info-section">
            <h3>{t('dmarc.guideWhatIs', 'What is this feature?')}</h3>
            <p>
              Email Reputation is a <strong>local-first DMARC intelligence hub</strong>. It monitors whether emails
              sent from your domain are authenticated correctly and helps you prevent spoofing, phishing, and
              deliverability problems — without sending any of your data to a third-party SaaS service.
            </p>
            <p>
              It replaces tools like PowerDMARC and DMARCIAN, running entirely on your machine. Your reports,
              your IP intelligence, and your AI summaries never leave your device.
            </p>
          </div>

          {/* Key concepts */}
          <div className="dmarc-info-section">
            <h3>{t('dmarc.guideKeyConcepts', 'Key Concepts')}</h3>
            <div className="dmarc-info-concepts">
              <div className="dmarc-info-concept">
                <div className="dmarc-info-concept-title">SPF</div>
                <div>Sender Policy Framework — a DNS record that lists which mail servers are allowed to send email for your domain. Prevents IP-level spoofing.</div>
              </div>
              <div className="dmarc-info-concept">
                <div className="dmarc-info-concept-title">DKIM</div>
                <div>DomainKeys Identified Mail — a cryptographic signature added to every outgoing email. Proves the message wasn't tampered with in transit.</div>
              </div>
              <div className="dmarc-info-concept">
                <div className="dmarc-info-concept-title">DMARC</div>
                <div>Domain-based Message Authentication — a policy that tells receivers what to do when SPF and/or DKIM fail: <code>none</code> (monitor only), <code>quarantine</code> (send to spam), or <code>reject</code> (block outright).</div>
              </div>
              <div className="dmarc-info-concept">
                <div className="dmarc-info-concept-title">RUA Reports</div>
                <div>Aggregate reports sent daily by Gmail, Outlook, Yahoo, and others to your designated email address. Each XML file contains pass/fail counts per sending IP for the previous 24 hours — the raw data this feature works from.</div>
              </div>
              <div className="dmarc-info-concept">
                <div className="dmarc-info-concept-title">Health Score (0–100)</div>
                <div>A deterministic score computed from DMARC pass rate (50%), SPF alignment (25%), and DKIM alignment (25%). Above 80 = green, 50–79 = yellow, below 50 = red.</div>
              </div>
            </div>
          </div>

          {/* Step-by-step */}
          <div className="dmarc-info-section">
            <h3>{t('dmarc.guideSetup', 'Step-by-Step Setup')}</h3>
            <ol className="dmarc-info-steps">
              <li>
                <strong>Add your domain</strong><br/>
                Type your domain (e.g. <code>yourcompany.com</code>) in the Domains panel on the left and press <kbd>+</kbd> or Enter.
              </li>
              <li>
                <strong>Add a DMARC DNS record</strong><br/>
                In your DNS provider (Cloudflare, Route 53, GoDaddy, etc.), add a TXT record on <code>_dmarc.yourcompany.com</code> with the value below.
                Start with <code>p=none</code> — this is monitor-only, no emails are blocked yet.
                <div className="dmarc-dns-code" style={{ margin: '0.5rem 0' }}>
                  v=DMARC1; p=none; rua=mailto:dmarc@yourcompany.com; pct=100
                </div>
                The <code>rua=</code> address is where the daily XML reports will be delivered. Use any inbox you control.
              </li>
              <li>
                <strong>Wait 24–48 hours</strong><br/>
                Google, Microsoft, and Yahoo send one aggregate report per day. Nothing will appear in reports until at least one report period has passed.
              </li>
              <li>
                <strong>Bring in your RUA reports</strong> (choose one method):<br/>
                <ul style={{ marginTop: '0.4rem', paddingLeft: '1.2rem' }}>
                  <li><strong>IMAP auto-fetch</strong> — go to the Reports tab → Connect IMAP Mailbox → enter credentials for your <code>rua=</code> inbox. More AI will fetch and parse attachments automatically.</li>
                  <li><strong>Manual upload</strong> — download the XML, .gz, or .zip attachments from your inbox and drag-drop them onto the Reports tab upload zone.</li>
                  <li><strong>Demo data</strong> — click "Load Demo Data" on the Reports tab to instantly populate the dashboard with realistic sample data for exploration.</li>
                </ul>
              </li>
              <li>
                <strong>Review your Overview dashboard</strong><br/>
                After reports are loaded, your health score, DMARC pass rate, policy level, and sender breakdown will all populate from real data. Click each card to navigate to the relevant tab.
              </li>
              <li>
                <strong>Inspect your DNS records</strong><br/>
                Go to the <strong>DNS</strong> tab → click <strong>Inspect Live DNS</strong>. This performs a live lookup of your SPF, DKIM, DMARC, BIMI, MTA-STS, and TLS-RPT records and saves a timestamped snapshot. Run it regularly to detect unexpected changes.
              </li>
              <li>
                <strong>Review your senders</strong><br/>
                The <strong>Senders</strong> tab shows every IP that has sent email claiming to be from your domain. Authorize your known senders (Google Workspace, SendGrid, etc.) and investigate any unknown or suspicious IPs before moving to a stricter policy.
              </li>
              <li>
                <strong>Generate an AI summary</strong><br/>
                Go to <strong>Recommendations</strong> → click <strong>Generate New Summary</strong>. The AI will analyze your records and produce an executive summary and ordered remediation plan.
              </li>
              <li>
                <strong>Follow the Enforcement Planner</strong><br/>
                The planner shows your current phase based on your actual pass rates. Once you hit ≥95% DMARC pass rate with all senders authorized, it will indicate you're ready to move to <code>p=quarantine</code>. Use the <strong>Generate DNS Record</strong> button to get an exact copy-ready TXT record for each step.
              </li>
              <li>
                <strong>Monitor alerts</strong><br/>
                The Alerts tab surfaces automatic warnings: new unknown senders, pass rate drops, SPF lookup limit risks, and DNS record changes. Dismiss alerts after you've reviewed them.
              </li>
            </ol>
          </div>

          {/* Tab guide */}
          <div className="dmarc-info-section">
            <h3>{t('dmarc.guideTabsTitle', 'What Each Tab Does')}</h3>
            <table className="dmarc-table">
              <thead><tr><th>Tab</th><th>Purpose</th></tr></thead>
              <tbody>
                <tr><td><strong>Overview</strong></td><td>Health score, pass rates, policy level, sender counts, and latest AI executive summary at a glance.</td></tr>
                <tr><td><strong>Reports</strong></td><td>Upload or connect RUA files. View the history of every ingested aggregate report with volume and pass rates.</td></tr>
                <tr><td><strong>Senders</strong></td><td>Per-IP sender intelligence — authorize known vendors, label sources, and investigate suspicious IPs.</td></tr>
                <tr><td><strong>Auth</strong></td><td>Authentication breakdown: DMARC / SPF / DKIM pass rates, trend chart, and top failing sources.</td></tr>
                <tr><td><strong>DNS</strong></td><td>Live DNS inspection for SPF, DKIM, DMARC, BIMI, MTA-STS and TLS-RPT. Snapshots saved for history comparison.</td></tr>
                <tr><td><strong>Recommendations</strong></td><td>AI remediation plan, 4-phase enforcement planner, and ready-to-copy DNS records for each policy level.</td></tr>
                <tr><td><strong>Alerts</strong></td><td>Auto-generated alerts for new unknown senders, pass rate drops, SPF limit risks, and DNS changes.</td></tr>
                <tr><td><strong>History</strong></td><td>Reputation score trend chart, past AI summaries, and data export (CSV / PDF).</td></tr>
              </tbody>
            </table>
          </div>

          {/* Privacy note */}
          <div className="dmarc-info-section" style={{ borderLeft: '3px solid var(--accent-color)', paddingLeft: '1rem' }}>
            <h3>{t('dmarc.guidePrivacy', 'Privacy')}</h3>
            <p>
              All RUA data — every IP address, pass/fail count, and report — is stored only in the local SQLite database on your machine.
              AI summaries are generated by calling your configured model (Anthropic, OpenAI, or local) with only the aggregate statistics, not raw email content.
              No data is sent to any DMARC SaaS platform. You own your domain's email intelligence.
            </p>
          </div>
        </div>
      )}

      <div className="dmarc-layout">
        <div className="dmarc-sidebar">
          <div className="dmarc-sidebar-header">
            <h3>{t('dmarc.domains', 'Domains')}</h3>
            <div className="dmarc-domain-input">
              <input 
                type="text" 
                placeholder="example.com" 
                value={newDomain}
                onChange={e => setNewDomain(e.target.value)}
                onKeyDown={e => e.key === 'Enter' && handleAddDomain()}
              />
              <button className="btn-primary" onClick={handleAddDomain}>+</button>
            </div>
          </div>
          <div className="dmarc-domain-list">
            {domains.map(d => (
              <div 
                key={d.id} 
                className={`dmarc-domain-item ${activeDomainId === d.id ? 'active' : ''}`}
                onClick={() => setActiveDomainId(d.id)}
              >
                <div className="dmarc-domain-name">{d.domain}</div>
                <div className="dmarc-domain-actions">
                  <button onClick={(e) => handleRemoveDomain(d.id, e)}>✕</button>
                </div>
              </div>
            ))}
            {domains.length === 0 && (
              <div style={{ padding: '1rem', color: 'var(--text-secondary)', fontSize: '0.85rem', textAlign: 'center' }}>
                {t('dmarc.addDomainHint', 'Add a domain to begin monitoring.')}
              </div>
            )}
          </div>
        </div>

        <div className="dmarc-main">
          {activeDomainId ? (
            <>
              <div className="dmarc-tabs">
                {(['overview', 'reports', 'senders', 'auth', 'dns', 'recommendations', 'alerts', 'history'] as TabType[]).map(tab => (
                  <button 
                    key={tab}
                    className={`dmarc-tab ${activeTab === tab ? 'active' : ''}`}
                    onClick={() => setActiveTab(tab)}
                  >
                    {t(`dmarc.tab.${tab}`, tab.charAt(0).toUpperCase() + tab.slice(1))}
                  </button>
                ))}
              </div>

              <div className="dmarc-content">
                {activeTab === 'overview' && stats && (
                  <div>
                    <div className="dmarc-grid">
                      <div className="dmarc-card">
                        <div className="dmarc-card-title">{t('dmarc.healthScore', 'Health Score')}</div>
                        <div className={`dmarc-card-value ${getScoreClass(stats.health_score)}`}>{stats.health_score}</div>
                        <div className="dmarc-card-sub">{t('dmarc.outOf100', 'Out of 100')}</div>
                      </div>
                      <div className="dmarc-card">
                        <div className="dmarc-card-title">{t('dmarc.dmarcPassRate', 'DMARC Pass Rate')}</div>
                        <div className={`dmarc-card-value ${getScoreClass(stats.dmarc_pass_rate * 100)}`}>{Math.round(stats.dmarc_pass_rate * 100)}%</div>
                        <div className="dmarc-card-sub">{t('dmarc.last30Days', 'Last 30 Days')}</div>
                      </div>
                      <div className="dmarc-card">
                        <div className="dmarc-card-title">{t('dmarc.policy', 'Policy')}</div>
                        <div className="dmarc-card-value" style={{ fontSize: '1.4rem' }}>p={stats.policy_p}</div>
                        <div className="dmarc-card-sub">{t('dmarc.enforcementLevel', 'Enforcement Level')}</div>
                      </div>
                      <div className="dmarc-card">
                        <div className="dmarc-card-title">{t('dmarc.senders', 'Senders')}</div>
                        <div className="dmarc-card-value" style={{ fontSize: '1.2rem' }}>
                          <span style={{color: '#10b981'}}>{stats.known_senders}</span> / <span style={{color: '#f59e0b'}}>{stats.unknown_senders}</span> / <span style={{color: '#ef4444'}}>{stats.suspicious_senders}</span>
                        </div>
                        <div className="dmarc-card-sub">{t('dmarc.knownUnknownSuspicious', 'Known / Unknown / Suspicious')}</div>
                      </div>
                    </div>
                    
                    <div className="dmarc-panel">
                      <h3>{t('dmarc.executiveSummary', 'Executive Summary')}</h3>
                      {summary && summary.ai_summary ? (
                        <p style={{ lineHeight: '1.6', color: 'var(--text-secondary)' }}>{summary.ai_summary}</p>
                      ) : (
                        <p style={{ color: 'var(--text-secondary)' }}>{t('dmarc.noSummaryHint', "Run 'Generate New Summary' in the Recommendations tab to analyze {{domain}}.").replace('{{domain}}', activeDomainName)}</p>
                      )}
                    </div>
                  </div>
                )}

                {activeTab === 'reports' && (
                  <div>
                    {/* RUA How-To Help Panel */}
                    <div className="dmarc-panel" style={{ marginBottom: '1.5rem', borderLeft: '4px solid var(--accent-color)' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <h3 style={{ margin: 0 }}>{t('dmarc.howToGetRua', 'How to get RUA Reports')}</h3>
                        <button className="btn-secondary" onClick={() => setShowRuaHelp(v => !v)}>
                          {showRuaHelp ? t('common.hide', 'Hide') : t('dmarc.showInstructions', 'Show instructions')}
                        </button>
                      </div>
                      {showRuaHelp && (
                        <div style={{ marginTop: '1rem', fontSize: '0.9rem', lineHeight: '1.8', color: 'var(--text-primary)' }}>
                          <p><strong>Step 1 — Add a DMARC record to your DNS.</strong><br/>
                          In your DNS provider (Cloudflare, Route53, GoDaddy, etc.) add a TXT record on <code>_dmarc.yourdomain.com</code>:</p>
                          <div className="dmarc-dns-code" style={{ marginBottom: '1rem' }}>
                            {`v=DMARC1; p=none; rua=mailto:dmarc@${activeDomainName}; ruf=mailto:dmarc@${activeDomainName}; pct=100`}
                          </div>
                          <p>The <code>rua=</code> address is where Google, Microsoft, Yahoo, etc. will send daily XML reports. It can be any inbox you control — a dedicated mailbox like <code>dmarc@yourdomain.com</code> is recommended.</p>

                          <p><strong>Step 2 — Wait 24–48 hours.</strong><br/>
                          Major email receivers (Gmail, Outlook, Yahoo) send reports once per day covering the previous 24-hour window. You won't see reports immediately.</p>

                          <p><strong>Step 3 — Collect reports (3 options):</strong></p>
                          <ol style={{ paddingLeft: '1.5rem' }}>
                            <li><strong>IMAP auto-fetch</strong> — Click "Connect IMAP Mailbox" and enter the credentials for the inbox at your <code>rua=</code> address. More AI will fetch XML attachments automatically.</li>
                            <li><strong>Manual download</strong> — Open the <code>rua=</code> inbox in your email client, save the attachments (.xml, .xml.gz, or .zip), then drag-drop or browse them here.</li>
                            <li><strong>Folder import</strong> — Save all attachments into one folder and use "Import from Folder".</li>
                          </ol>

                          <p style={{ marginTop: '0.5rem', color: 'var(--text-secondary)' }}>
                            Reports are compressed XML files. More AI handles .xml, .xml.gz, and .zip automatically — no manual extraction needed.
                          </p>
                        </div>
                      )}
                    </div>

                    {/* Demo Data Seeder */}
                    {reports.length === 0 && (
                      <div className="dmarc-panel" style={{ marginBottom: '1.5rem', background: 'var(--bg-hover)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <div>
                          <strong>{t('dmarc.noReportsYet', 'No reports yet?')}</strong>
                          <span style={{ color: 'var(--text-secondary)', marginLeft: '0.75rem', fontSize: '0.9rem' }}>
                            {t('dmarc.demoDataHint', 'Load realistic demo data to explore the dashboard while waiting for real reports.')}
                          </span>
                        </div>
                        <button className="btn-primary" disabled={seedingDemo} onClick={async () => {
                          setSeedingDemo(true);
                          try {
                            await invoke('seed_demo_data', { domainId: activeDomainId, domainName: activeDomainName });
                            await fetchDashboard(activeDomainId);
                            await fetchDomainData(activeDomainId);
                          } catch (e) { alert('Seed failed: ' + e); }
                          finally { setSeedingDemo(false); }
                        }}>
                          {seedingDemo ? t('common.loading', 'Loading...') : t('dmarc.loadDemoData', 'Load Demo Data')}
                        </button>
                      </div>
                    )}

                    <div style={{ display: 'flex', gap: '1rem', marginBottom: '1.5rem' }}>
                      <div className="dmarc-upload-zone" style={{ flex: 2, padding: '1.5rem' }}>
                        {t('dmarc.dragDropRua', 'Drag & Drop RUA files here (.xml, .gz, .zip)')}
                        <div style={{ marginTop: '0.5rem' }}>
                          <button className="btn-secondary" onClick={async () => {
                            try {
                              const { open } = await import('@tauri-apps/plugin-dialog');
                              const selected = await open({ multiple: true, filters: [{ name: 'RUA', extensions: ['xml', 'zip', 'gz'] }] });
                              if (selected) {
                                await invoke('upload_rua_files', { domainId: activeDomainId, filePaths: Array.isArray(selected) ? selected : [selected] });
                                fetchDomainData(activeDomainId);
                              }
                            } catch (e) { alert(e); }
                          }}>{t('dmarc.orBrowseFiles', 'Or Browse Files')}</button>
                        </div>
                      </div>
                      <div className="dmarc-upload-zone" style={{ flex: 1, padding: '1.5rem', display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
                        <button className="btn-secondary" style={{ marginBottom: '0.5rem' }} onClick={async () => {
                          try {
                            const { open } = await import('@tauri-apps/plugin-dialog');
                            const selected = await open({ directory: true });
                            if (selected) {
                              await invoke('upload_rua_files', { domainId: activeDomainId, filePaths: [selected] });
                              fetchDomainData(activeDomainId);
                            }
                          } catch (e) { alert(e); }
                        }}>{t('dmarc.importFromFolder', 'Import from Folder')}</button>
                        <button className="btn-primary" onClick={() => setShowImapModal(true)}>{t('dmarc.connectImap', 'Connect IMAP Mailbox')}</button>
                      </div>
                    </div>
                    
                    <div className="dmarc-panel">
                      <h3>{t('dmarc.recentReports', 'Recent Reports')}</h3>
                      <table className="dmarc-table">
                        <thead>
                          <tr>
                            <th>{t('common.date', 'Date')}</th>
                            <th>{t('dmarc.reporter', 'Reporter')}</th>
                            <th>{t('dmarc.reportId', 'Report ID')}</th>
                            <th>{t('dmarc.volume', 'Volume')}</th>
                            <th>{t('dmarc.passRate', 'Pass Rate')}</th>
                            <th>{t('common.actions', 'Actions')}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {reports.length === 0 ? (
                            <tr><td colSpan={6} style={{textAlign: 'center', color: 'var(--text-secondary)'}}>{t('dmarc.noReportsUploaded', 'No reports uploaded yet.')}</td></tr>
                          ) : (
                            reports.map(r => {
                              const rRecords = domainRecords.filter(rec => rec.report_id === r.id);
                              const vol = rRecords.reduce((sum, rec) => sum + rec.count, 0);
                              const passVol = rRecords.reduce((sum, rec) => sum + (rec.dmarc_pass ? rec.count : 0), 0);
                              const passRate = vol > 0 ? Math.round((passVol / vol) * 100) : 0;
                              return (
                                <tr key={r.id}>
                                  <td>{r.ingested_at?.split('T')[0] || r.begin_date}</td>
                                  <td>{r.report_org}</td>
                                  <td>{r.report_id}</td>
                                  <td>{vol > 0 ? vol : '-'}</td>
                                  <td>{vol > 0 ? <span className={getScoreClass(passRate)}>{passRate}%</span> : <span className="dmarc-score-green">-</span>}</td>
                                  <td></td>
                                </tr>
                              );
                            })
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {activeTab === 'dns' && (
                  <div>
                    <div style={{ marginBottom: '1rem' }}>
                      <button className="btn-primary" onClick={handleInspectDns}>{t('dmarc.inspectLiveDns', 'Inspect Live DNS')}</button>
                    </div>
                    
                    {dnsResults && (
                      <div className="dmarc-panel">
                        <h3>{t('dmarc.dnsResultsFor', 'DNS Inspection Results for {{domain}}').replace('{{domain}}', activeDomainName)}</h3>
                        
                        <div className="dmarc-dns-row">
                          <div style={{ width: '80px', fontWeight: 'bold' }}>DMARC</div>
                          <div className="dmarc-dns-code">{dnsResults.dmarc_record || t('dmarc.missing', 'Missing')}</div>
                          <div className={`dmarc-badge ${dnsResults.dmarc_record ? 'success' : 'error'}`}>
                            {dnsResults.dmarc_record ? t('dmarc.valid', 'Valid') : t('dmarc.missing', 'Missing')}
                          </div>
                        </div>

                        <div className="dmarc-dns-row">
                          <div style={{ width: '80px', fontWeight: 'bold' }}>SPF</div>
                          <div className="dmarc-dns-code">{dnsResults.spf_record || t('dmarc.missing', 'Missing')}</div>
                          <div className={`dmarc-badge ${dnsResults.spf_record ? 'success' : 'error'}`}>
                            {dnsResults.spf_record ? t('dmarc.valid', 'Valid') : t('dmarc.missing', 'Missing')}
                          </div>
                        </div>

                        <div style={{ marginLeft: '100px', fontSize: '0.85rem', color: 'var(--text-secondary)', marginBottom: '1rem' }}>
                          {t('dmarc.lookupDepth', 'Lookup Depth')}: {dnsResults.spf_lookup_depth} / 10
                          {dnsResults.spf_lookup_depth >= 10 ? <span style={{color: 'red'}}> ({t('dmarc.limitExceeded', 'Limit Exceeded!')})</span> : ''}
                        </div>

                        <div className="dmarc-dns-row">
                          <div style={{ width: '80px', fontWeight: 'bold' }}>BIMI</div>
                          <div className="dmarc-dns-code">{dnsResults.bimi_record || t('dmarc.missing', 'Missing')}</div>
                          <div className={`dmarc-badge ${dnsResults.bimi_record ? 'success' : 'warning'}`}>
                            {dnsResults.bimi_record ? t('dmarc.valid', 'Valid') : t('dmarc.missing', 'Missing')}
                          </div>
                        </div>

                        <div className="dmarc-dns-row">
                          <div style={{ width: '80px', fontWeight: 'bold' }}>MTA-STS</div>
                          <div className="dmarc-dns-code">{dnsResults.mta_sts_policy || t('dmarc.missing', 'Missing')}</div>
                          <div className={`dmarc-badge ${dnsResults.mta_sts_policy ? 'success' : 'warning'}`}>
                            {dnsResults.mta_sts_policy ? t('dmarc.valid', 'Valid') : t('dmarc.missing', 'Missing')}
                          </div>
                        </div>
                      </div>
                    )}

                    <div className="dmarc-panel" style={{ marginTop: '1.5rem' }}>
                      <h3>{t('dmarc.dnsHistorySnapshots', 'DNS History Snapshots')}</h3>
                      <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem' }}>{t('dmarc.dnsHistoryDesc', 'Compare current DNS records vs. last week')}</p>
                      <table className="dmarc-table">
                        <thead>
                          <tr>
                            <th>{t('dmarc.snapshotDate', 'Snapshot Date')}</th>
                            <th>{t('dmarc.dmarcPolicy', 'DMARC Policy')}</th>
                            <th>{t('dmarc.spfRecord', 'SPF Record')}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {dnsHistory.length === 0 ? (
                            <tr><td colSpan={3} style={{textAlign: 'center', color: 'var(--text-secondary)'}}>{t('dmarc.noHistorySnapshots', 'No history snapshots available.')}</td></tr>
                          ) : (
                            dnsHistory.map(h => (
                              <tr key={h.id}>
                                <td>{h.snapshot_at}</td>
                                <td>{h.dmarc_record || t('common.none', 'None')}</td>
                                <td>{h.spf_record || t('common.none', 'None')}</td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
                
                {activeTab === 'senders' && (
                  <div className="dmarc-panel">
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '1rem' }}>
                      <h3>{t('dmarc.sendersAndSources', 'Senders & Sources')}</h3>
                      <div style={{ display: 'flex', gap: '0.5rem' }}>
                        <select className="btn-secondary" value={vendorFilter} onChange={e => setVendorFilter(e.target.value)}>
                          <option value="All Vendors">{t('dmarc.allVendors', 'All Vendors')}</option>
                          {Array.from(new Set(sources.map(s => s.vendor_name || s.asn_org).filter(Boolean))).map((v: any) => (
                            <option key={v} value={v}>{v}</option>
                          ))}
                        </select>
                        <select className="btn-secondary" value={senderFilter} onChange={e => setSenderFilter(e.target.value)}>
                          <option value="All Statuses">{t('dmarc.allStatuses', 'All Statuses')}</option>
                          <option value="Known">{t('dmarc.known', 'Known')}</option>
                          <option value="Unknown">{t('dmarc.unknown', 'Unknown')}</option>
                          <option value="Suspicious">{t('dmarc.suspicious', 'Suspicious')}</option>
                          <option value="Failing">{t('dmarc.failing', 'Failing')}</option>
                        </select>
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: '1rem' }}>
                      <div style={{ flex: selectedSender ? 2 : 1 }}>
                        <table className="dmarc-table">
                      <thead>
                        <tr>
                          <th>{t('dmarc.ipAddress', 'IP Address')}</th>
                          <th>{t('dmarc.reverseDns', 'Reverse DNS')}</th>
                          <th>{t('dmarc.vendorAsn', 'Vendor / ASN')}</th>
                          <th>{t('common.status', 'Status')}</th>
                          <th>{t('common.action', 'Action')}</th>
                        </tr>
                      </thead>
                      <tbody>
                          {sources
                            .filter(s => {
                              if (vendorFilter !== 'All Vendors' && (s.vendor_name || s.asn_org) !== vendorFilter) return false;
                              if (senderFilter === 'Known' && !s.is_authorized) return false;
                              if (senderFilter === 'Unknown' && s.is_authorized) return false;
                              if (senderFilter === 'Suspicious' && (s.is_authorized || s.pass_count > 0)) return false;
                              if (senderFilter === 'Failing' && s.fail_count === 0) return false;
                              return true;
                            })
                            .map(s => (
                              <tr key={s.id}>
                                <td style={{cursor: 'pointer', color: 'var(--accent-color)'}} onClick={() => setSelectedSender(s)}>{s.source_ip}</td>
                                <td>{s.reverse_dns || t('dmarc.unknown', 'Unknown')}</td>
                                <td>{s.vendor_name || s.asn_org || t('dmarc.unknown', 'Unknown')}</td>
                                <td>
                                  <span className={`dmarc-badge ${s.is_authorized ? 'success' : 'error'}`}>
                                    {s.is_authorized ? t('dmarc.known', 'Known') : t('dmarc.suspicious', 'Suspicious')}
                                  </span>
                                </td>
                                <td>
                                  <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                                    <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.8rem' }}>
                                      <input type="checkbox" checked={s.is_authorized} onChange={async (e) => {
                                        try {
                                          if (e.target.checked) {
                                            await invoke('authorize_source', { domainId: activeDomainId, sourceIp: s.source_ip });
                                          } else {
                                            await invoke('label_source', { domainId: activeDomainId, sourceIp: s.source_ip, label: '' });
                                          }
                                          fetchDomainData(activeDomainId);
                                        } catch (e) {
                                          console.error('authorize_source failed:', e);
                                        }
                                      }} /> {t('dmarc.authorized', 'Authorized')}
                                    </label>
                                    <button className="btn-secondary" style={{ padding: '0.1rem 0.4rem', fontSize: '0.7rem' }} onClick={async () => {
                                      const lbl = prompt(t('dmarc.vendorLabelPrompt', 'Vendor label:'), s.vendor_name || '');
                                      if (lbl !== null) {
                                        try {
                                          await invoke('label_source', { domainId: activeDomainId, sourceIp: s.source_ip, label: lbl });
                                          fetchDomainData(activeDomainId);
                                        } catch (e) {
                                          console.error('label_source failed:', e);
                                        }
                                      }
                                    }}>{t('dmarc.label', 'Label')}</button>
                                  </div>
                                </td>
                              </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    {selectedSender && (
                      <div className="dmarc-panel" style={{ flex: 1, backgroundColor: 'var(--bg-secondary)', marginTop: 0 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
                          <h4>{t('dmarc.sourceDetails', 'Source Details')}</h4>
                          <button className="btn-secondary" onClick={() => setSelectedSender(null)}>{t('common.close', 'Close')}</button>
                        </div>
                        <p><strong>{t('dmarc.ipAddress', 'IP')}:</strong> {selectedSender.source_ip}</p>
                        <p><strong>{t('dmarc.reverseDns', 'Reverse DNS')}:</strong> {selectedSender.reverse_dns || t('common.na', 'N/A')}</p>
                        <p><strong>ASN:</strong> {selectedSender.asn || t('common.na', 'N/A')}</p>
                        <p><strong>{t('dmarc.vendor', 'Vendor')}:</strong> {selectedSender.vendor_name || t('common.na', 'N/A')}</p>
                        <p><strong>{t('dmarc.totalMessages', 'Total Messages')}:</strong> {selectedSender.total_count}</p>
                        <p><strong>{t('dmarc.passCount', 'Pass Count')}:</strong> {selectedSender.pass_count}</p>
                        <p><strong>{t('dmarc.failCount', 'Fail Count')}:</strong> {selectedSender.fail_count}</p>
                        <p><strong>{t('common.status', 'Status')}:</strong> {selectedSender.is_authorized ? t('dmarc.authorized', 'Authorized') : t('dmarc.unknownSuspicious', 'Unknown / Suspicious')}</p>
                      </div>
                    )}
                  </div>
                </div>
              )}

                {activeTab === 'auth' && (
                  <div>
                    <div className="dmarc-grid">
                      <div className="dmarc-card">
                        <div className="dmarc-card-title">{t('dmarc.authBreakdown', 'Auth Breakdown')}</div>
                        <div style={{ fontSize: '0.9rem', lineHeight: '1.8' }}>
                          {stats ? (
                            <>
                              <div>{t('dmarc.dmarcPass', 'DMARC Pass')}: <strong className={getScoreClass(stats.dmarc_pass_rate * 100)}>{Math.round(stats.dmarc_pass_rate * 100)}%</strong></div>
                              <div>{t('dmarc.spfAligned', 'SPF Aligned')}: <strong>{Math.round(stats.spf_alignment_rate * 100)}%</strong></div>
                              <div>{t('dmarc.dkimAligned', 'DKIM Aligned')}: <strong>{Math.round(stats.dkim_alignment_rate * 100)}%</strong></div>
                            </>
                          ) : (
                            <div style={{ color: 'var(--text-secondary)' }}>{t('dmarc.noDataUpload', 'No data — upload RUA reports to populate.')}</div>
                          )}
                        </div>
                      </div>
                      <div className="dmarc-card" style={{ gridColumn: 'span 2' }}>
                        <div className="dmarc-card-title">{t('dmarc.trend', 'Trend')}</div>
                        <div style={{ height: '80px', marginTop: '1rem' }}>
                          {getAuthTrendData().length > 0 ? (
                            <ResponsiveContainer width="100%" height="100%">
                              <BarChart data={getAuthTrendData()} margin={{ top: 0, right: 0, left: 0, bottom: 0 }}>
                                <Tooltip contentStyle={{ backgroundColor: 'var(--bg-tertiary)', border: '1px solid var(--border-color)' }} />
                                <Bar dataKey="pass" stackId="a" fill="#10b981" radius={[0, 0, 2, 2]} />
                                <Bar dataKey="fail" stackId="a" fill="#ef4444" radius={[2, 2, 0, 0]} />
                              </BarChart>
                            </ResponsiveContainer>
                          ) : (
                            <div style={{ display: 'flex', height: '100%', alignItems: 'center', color: 'var(--text-secondary)' }}>{t('dmarc.noTrendData', 'No trend data.')}</div>
                          )}
                        </div>
                      </div>
                    </div>
                    
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
                      <h3>{t('dmarc.authFailures', 'Authentication Failures')}</h3>
                      <select className="btn-secondary" value={authDateRange} onChange={e => setAuthDateRange(e.target.value)}>
                        <option value="Last 30 Days">{t('dmarc.last30Days', 'Last 30 Days')}</option>
                        <option value="Last 7 Days">{t('dmarc.last7Days', 'Last 7 Days')}</option>
                        <option value="All Time">{t('dmarc.allTime', 'All Time')}</option>
                      </select>
                    </div>

                    <div className="dmarc-panel">
                      <h4>{t('dmarc.topFailingSources', 'Top Failing Sources')}</h4>
                      <table className="dmarc-table">
                        <thead><tr><th>{t('dmarc.sourceIp', 'Source IP')}</th><th>{t('dmarc.failVolume', 'Fail Volume')}</th><th>{t('dmarc.failureReason', 'Failure Reason')}</th></tr></thead>
                        <tbody>
                          {sources.filter(s => s.fail_count > 0).sort((a, b) => b.fail_count - a.fail_count).length === 0 ? (
                            <tr><td colSpan={3} style={{ textAlign: 'center', color: 'var(--text-secondary)' }}>{t('dmarc.noFailures', 'No failures detected.')}</td></tr>
                          ) : (
                            sources.filter(s => s.fail_count > 0).sort((a, b) => b.fail_count - a.fail_count).slice(0, 10).map(s => {
                              const records = domainRecords.filter(r => r.source_ip === s.source_ip && !r.dmarc_pass);
                              const reasons = Array.from(new Set(records.map(r => [r.spf_result !== 'pass' ? 'SPF fail' : null, r.dkim_result !== 'pass' ? 'DKIM fail' : null].filter(Boolean)).flat())).join(', ') || 'Auth failure';
                              return (
                                <tr key={s.id}>
                                  <td>{s.source_ip}</td>
                                  <td>{s.fail_count}</td>
                                  <td>{reasons}</td>
                                </tr>
                              );
                            })
                          )}
                        </tbody>
                      </table>
                    </div>

                    <div className="dmarc-panel">
                      <h4>{t('dmarc.forwardingFailures', 'Forwarding-Related Failures (Likely Legitimate)')}</h4>
                      <p style={{ fontSize: '0.9rem', color: 'var(--text-secondary)' }}>{t('dmarc.forwardingDesc', 'Emails where SPF failed but DKIM passed — typically safe forwarding scenarios.')}</p>
                      <table className="dmarc-table">
                        <thead><tr><th>{t('dmarc.sourceIp', 'Source IP')}</th><th>{t('dmarc.volume', 'Volume')}</th><th>{t('dmarc.vendor', 'Vendor')}</th></tr></thead>
                        <tbody>
                          {(() => {
                            const fwd = domainRecords.filter(r => r.spf_result !== 'pass' && r.dkim_result === 'pass');
                            if (fwd.length === 0) return <tr><td colSpan={3} style={{ textAlign: 'center', color: 'var(--text-secondary)' }}>{t('dmarc.noneDetected', 'None detected.')}</td></tr>;
                            const grouped: Record<string, number> = {};
                            fwd.forEach(r => { grouped[r.source_ip] = (grouped[r.source_ip] || 0) + r.count; });
                            return Object.entries(grouped).sort(([,a],[,b]) => b - a).slice(0, 5).map(([ip, count]) => {
                              const src = sources.find(s => s.source_ip === ip);
                              return <tr key={ip}><td>{ip}</td><td>{count}</td><td>{src?.vendor_name || src?.asn_org || t('dmarc.unknown', 'Unknown')}</td></tr>;
                            });
                          })()}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {activeTab === 'recommendations' && (
                  <div>
                    <div className="dmarc-panel" style={{ borderLeft: '4px solid var(--accent-color)' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                        <div>
                          <h3>{t('dmarc.aiRemediationPlan', 'AI-Generated Remediation Plan')}</h3>
                          {summary ? (
                            <ol style={{ paddingLeft: '1.5rem', color: 'var(--text-primary)', lineHeight: '1.6', fontSize: '0.9rem' }}>
                              {(summary.ai_summary || '').split('\n').map((line: string, i: number) => line.trim() && <li key={i}>{line.replace(/^\d+\.\s*/, '')}</li>)}
                            </ol>
                          ) : (
                            <p style={{ color: 'var(--text-secondary)' }}>{t('dmarc.noSummaryYet', 'No summary generated yet.')}</p>
                          )}
                        </div>
                        <div style={{ display: 'flex', gap: '0.5rem', flexDirection: 'column', minWidth: 220 }}>
                          <ModelSelect
                            models={models}
                            value={analysisModelId}
                            onChange={setAnalysisModelId}
                            filterKinds={['chat', 'reasoning']}
                            placeholder="Select AI model…"
                          />
                          <button className="btn-primary" disabled={!analysisModelId} onClick={async () => {
                            try {
                              const now = new Date();
                              const past = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
                              await invoke('generate_domain_summary', {
                                domainId: activeDomainId,
                                periodStart: past.toISOString().split('T')[0],
                                periodEnd: now.toISOString().split('T')[0],
                                modelConfig: { model_id: analysisModelId },
                              });
                              fetchDomainData(activeDomainId);
                            } catch(e) { alert(e); }
                          }}>{t('dmarc.generateSummary', 'Generate New Summary')}</button>
                          {summary && (
                            <button className="btn-secondary" onClick={async () => {
                              try {
                                const path = await invoke<string>('save_writing_document', {
                                  content: summary.ai_summary,
                                  title: `DMARC Remediation - ${activeDomainName}`,
                                  format: 'md',
                                });
                                await invoke('ingest_document', { filePath: path });
                                alert(t('dmarc.savedToKb', 'Saved and indexed in Knowledge Base!'));
                              } catch(e) { alert(t('dmarc.saveToKbFailed', 'Failed to save to KB: ') + e); }
                            }}>{t('dmarc.saveToKb', 'Save to Knowledge Base')}</button>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="dmarc-panel">
                      <h3>{t('dmarc.enforcementPlanner', 'Enforcement Planner')}</h3>
                      <div style={{ display: 'flex', gap: '1rem', marginTop: '1rem' }}>
                        <div style={{ flex: 1, padding: '1rem', background: getEnforcementStage() === 1 ? 'var(--bg-hover)' : 'var(--bg-secondary)', borderRadius: '8px', border: getEnforcementStage() === 1 ? '1px solid var(--accent-color)' : '1px solid transparent' }}>{t('dmarc.phase1Monitor', 'Phase 1: Monitor')}<br/><strong>p=none</strong></div>
                        <div style={{ flex: 1, padding: '1rem', background: getEnforcementStage() === 2 ? 'var(--bg-hover)' : 'var(--bg-secondary)', borderRadius: '8px', border: getEnforcementStage() === 2 ? '1px solid var(--accent-color)' : '1px solid transparent' }}>{t('dmarc.phase2Gradual', 'Phase 2: Gradual')}<br/><strong>p=quarantine (pct=25)</strong></div>
                        <div style={{ flex: 1, padding: '1rem', background: getEnforcementStage() === 3 ? 'var(--bg-hover)' : 'var(--bg-secondary)', borderRadius: '8px', border: getEnforcementStage() === 3 ? '1px solid var(--accent-color)' : '1px solid transparent' }}>{t('dmarc.phase3Strict', 'Phase 3: Strict')}<br/><strong>p=quarantine (pct=100)</strong></div>
                        <div style={{ flex: 1, padding: '1rem', background: getEnforcementStage() === 4 ? 'var(--bg-hover)' : 'var(--bg-secondary)', borderRadius: '8px', border: getEnforcementStage() === 4 ? '1px solid var(--accent-color)' : '1px solid transparent' }}>{t('dmarc.phase4Reject', 'Phase 4: Reject')}<br/><strong>p=reject</strong></div>
                      </div>
                    </div>

                    <div className="dmarc-panel">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <h3>{t('dmarc.generateDnsRecord', 'Generate DNS Record')}</h3>
                        <div style={{ display: 'flex', gap: '0.5rem' }}>
                          <button className="btn-secondary" onClick={async () => {
                            try {
                              const rec = await invoke<string>('generate_dns_recommendation', { domainId: activeDomainId, targetPolicy: 'quarantine', targetPct: 100 });
                              setGeneratedDnsRecord(rec);
                            } catch(e) {
                              alert(e);
                            }
                          }}>{t('dmarc.genQuarantineRecord', 'Generate p=quarantine Record')}</button>
                          <button className="btn-primary" onClick={async () => {
                            if (confirm(t('dmarc.rejectWarning', 'Safety Warning: Rejecting emails can cause mail loss. Ensure all senders are authenticated. Continue?'))) {
                              try {
                                const rec = await invoke<string>('generate_dns_recommendation', { domainId: activeDomainId, targetPolicy: 'reject', targetPct: 100 });
                                setGeneratedDnsRecord(rec);
                              } catch(e) {
                                alert(e);
                              }
                            }
                          }}>{t('dmarc.genRejectRecord', 'Generate p=reject Record')}</button>
                        </div>
                      </div>
                      <div className="dmarc-dns-row" style={{ marginTop: '1rem' }}>
                        <div className="dmarc-dns-code">{generatedDnsRecord || `v=DMARC1; p=none; rua=mailto:dmarc@${activeDomainName}; ruf=mailto:dmarc@${activeDomainName};`}</div>
                        <button className="btn-secondary" onClick={() => {
                          navigator.clipboard.writeText(generatedDnsRecord || `v=DMARC1; p=none; rua=mailto:dmarc@${activeDomainName}; ruf=mailto:dmarc@${activeDomainName};`);
                        }}>{t('common.copy', 'Copy')}</button>
                      </div>
                    </div>
                  </div>
                )}

                {activeTab === 'alerts' && (
                  <div className="dmarc-panel">
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '1rem' }}>
                      <h3>{t('dmarc.alertFeed', 'Alert Feed')}</h3>
                      <div style={{ display: 'flex', gap: '0.5rem' }}>
                        <button className="btn-secondary" onClick={() => setShowThresholdModal(true)}>{t('dmarc.configureThresholds', 'Configure Thresholds')}</button>
                        <button className="btn-secondary" onClick={async () => {
                          try {
                            for (const a of alerts) {
                              await invoke('dismiss_alert', { alertId: a.id });
                            }
                            fetchDomainData(activeDomainId);
                          } catch (e) {
                            console.error('dismiss_alert failed:', e);
                          }
                        }}>{t('dmarc.dismissAll', 'Dismiss All')}</button>
                      </div>
                    </div>
                    
                    {alerts.length === 0 ? (
                      <div style={{ textAlign: 'center', color: 'var(--text-secondary)', padding: '2rem' }}>{t('dmarc.noAlerts', 'No active alerts.')}</div>
                    ) : (
                      alerts.map(a => (
                        <div key={a.id} style={{ border: '1px solid var(--border-color)', borderRadius: '8px', padding: '1rem', marginBottom: '0.5rem', display: 'flex', justifyContent: 'space-between' }}>
                          <div>
                            <span className={`dmarc-badge ${a.severity === 'critical' ? 'error' : 'warning'}`} style={{ marginRight: '0.5rem' }}>{a.severity}</span>
                            <strong>{a.alert_type}</strong>
                            <div style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', marginTop: '0.25rem' }}>{a.message}</div>
                          </div>
                          <button className="btn-secondary" style={{ height: 'fit-content' }} onClick={async () => {
                            try {
                              await invoke('dismiss_alert', { alertId: a.id });
                              fetchDomainData(activeDomainId);
                            } catch (e) {
                              console.error('dismiss_alert failed:', e);
                            }
                          }}>{t('dmarc.dismiss', 'Dismiss')}</button>
                        </div>
                      ))
                    )}

                    {showThresholdModal && (
                      <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.7)', zIndex: 1000, display: 'flex', justifyContent: 'center', alignItems: 'center' }}>
                        <div className="dmarc-panel" style={{ width: '400px' }}>
                          <h3 style={{ marginTop: 0 }}>{t('dmarc.configureAlerts', 'Configure Alerts')}</h3>
                          <div className="dmarc-input-group">
                            <label>{t('dmarc.passRateThreshold', 'Pass Rate Drop Threshold (%)')}</label>
                            <input type="number" value={thresholds.passRate} onChange={e => setThresholds({...thresholds, passRate: parseInt(e.target.value)})} />
                          </div>
                          <div className="dmarc-input-group">
                            <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                              <input type="checkbox" checked={thresholds.alertOnNew} onChange={e => setThresholds({...thresholds, alertOnNew: e.target.checked})} />
                              {t('dmarc.alertOnNew', 'Alert on new unknown sources')}
                            </label>
                          </div>
                          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', marginTop: '1.5rem' }}>
                            <button className="btn-secondary" onClick={() => setShowThresholdModal(false)}>{t('common.cancel', 'Cancel')}</button>
                            <button className="btn-primary" onClick={() => setShowThresholdModal(false)}>{t('common.saveSettings', 'Save Settings')}</button>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {activeTab === 'history' && (
                  <div>
                    <div className="dmarc-panel" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <h3>{t('dmarc.exportData', 'Export Data')}</h3>
                    </div>
                    
                    <div className="dmarc-panel">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
                        <h3>{t('dmarc.reputationScoreHistory', 'Reputation Score History')}</h3>
                        <select className="btn-secondary" value={historyChartPeriod} onChange={e => setHistoryChartPeriod(e.target.value)}>
                          <option value="30">{t('dmarc.last30Days', 'Last 30 Days')}</option>
                          <option value="90">{t('dmarc.last90Days', 'Last 90 Days')}</option>
                          <option value="365">{t('dmarc.last365Days', 'Last 365 Days')}</option>
                        </select>
                      </div>
                      <div style={{ height: '200px', background: 'var(--bg-secondary)', borderRadius: '8px', padding: '1rem' }}>
                        {getHistoryChartData().length > 0 ? (
                          <ResponsiveContainer width="100%" height="100%">
                            <LineChart data={getHistoryChartData()} margin={{ top: 5, right: 5, left: -20, bottom: 5 }}>
                              <CartesianGrid strokeDasharray="3 3" stroke="var(--border-color)" />
                              <XAxis dataKey="date" stroke="var(--text-secondary)" tick={{fontSize: 12}} />
                              <YAxis domain={[0, 100]} stroke="var(--text-secondary)" tick={{fontSize: 12}} />
                              <Tooltip contentStyle={{ backgroundColor: 'var(--bg-tertiary)', border: '1px solid var(--border-color)', borderRadius: '4px' }} />
                              <Line type="monotone" dataKey="score" stroke="var(--accent-color)" strokeWidth={2} dot={{ r: 4 }} activeDot={{ r: 6 }} />
                            </LineChart>
                          </ResponsiveContainer>
                        ) : (
                          <div style={{ display: 'flex', height: '100%', alignItems: 'center', justifyContent: 'center', color: 'var(--text-secondary)' }}>
                            {t('dmarc.noHistoryData', 'No history data for this period.')}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="dmarc-panel">
                      <h3>{t('dmarc.summaryArchive', 'Summary Archive')}</h3>
                      <table className="dmarc-table">
                        <thead><tr><th>{t('common.date', 'Date')}</th><th>{t('dmarc.summarySnippet', 'Summary Snippet')}</th></tr></thead>
                        <tbody>
                          {summaries.length === 0 ? (
                            <tr><td colSpan={2} style={{ textAlign: 'center', color: 'var(--text-secondary)' }}>{t('dmarc.noSummariesYet', 'No summaries generated yet.')}</td></tr>
                          ) : (
                            summaries.map(s => (
                              <tr key={s.id}>
                                <td style={{ whiteSpace: 'nowrap' }}>{(s.created_at || '').split('T')[0]}</td>
                                <td style={{ color: 'var(--text-secondary)', fontSize: '0.85rem' }}>
                                  {(s.ai_summary || t('dmarc.noSummaryText', 'No summary text.')).slice(0, 120)}{(s.ai_summary || '').length > 120 ? '…' : ''}
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {/* IMAP Config Modal */}
                {showImapModal && (
                  <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.7)', zIndex: 1000, display: 'flex', justifyContent: 'center', alignItems: 'center' }}>
                    <div className="dmarc-panel" style={{ width: '400px' }}>
                      <h3 style={{ marginTop: 0 }}>{t('dmarc.connectImap', 'Connect IMAP Mailbox')}</h3>
                      <p style={{ fontSize: '0.9rem', color: 'var(--text-secondary)' }}>{t('dmarc.imapDesc', 'Automatically fetch DMARC XML attachments daily.')}</p>
                      <div className="dmarc-input-group">
                        <label>{t('dmarc.imapHost', 'IMAP Host (e.g., imap.gmail.com)')}</label>
                        <input type="text" value={imapConfig.host} onChange={e => setImapConfig({...imapConfig, host: e.target.value})} />
                      </div>
                      <div className="dmarc-input-group">
                        <label>{t('dmarc.imapPort', 'Port')}</label>
                        <input type="number" value={imapConfig.port} onChange={e => setImapConfig({...imapConfig, port: parseInt(e.target.value)})} />
                      </div>
                      <div className="dmarc-input-group">
                        <label>{t('dmarc.imapUser', 'Email / User')}</label>
                        <input type="text" value={imapConfig.user} onChange={e => setImapConfig({...imapConfig, user: e.target.value})} />
                      </div>
                      <div className="dmarc-input-group">
                        <label>{t('dmarc.imapPassword', 'Password (App Password recommended)')}</label>
                        <input type="password" value={imapConfig.password} onChange={e => setImapConfig({...imapConfig, password: e.target.value})} />
                      </div>
                      <div className="dmarc-input-group">
                        <label>{t('dmarc.imapFolder', 'Folder to scan')}</label>
                        <input type="text" value={imapConfig.folder} onChange={e => setImapConfig({...imapConfig, folder: e.target.value})} />
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', marginTop: '1.5rem' }}>
                        <button className="btn-secondary" onClick={() => setShowImapModal(false)} disabled={isFetchingImap}>{t('common.cancel', 'Cancel')}</button>
                        <button className="btn-primary" disabled={isFetchingImap} onClick={async () => {
                          setIsFetchingImap(true);
                          try {
                            await invoke('fetch_rua_from_imap', { domainId: activeDomainId, imapConfig });
                            alert(t('dmarc.imapConnected', 'IMAP connected and initial sync triggered successfully.'));
                            setShowImapModal(false);
                          } catch (e) {
                            alert(t('dmarc.imapFailed', 'Failed to connect: ') + String(e));
                          } finally {
                            setIsFetchingImap(false);
                          }
                        }}>
                          {isFetchingImap ? t('dmarc.connecting', 'Connecting...') : t('dmarc.connectSync', 'Connect & Sync')}
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </>
          ) : (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', color: 'var(--text-secondary)' }}>
              {t('dmarc.selectDomainHint', 'Select or add a domain to view reputation stats.')}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
