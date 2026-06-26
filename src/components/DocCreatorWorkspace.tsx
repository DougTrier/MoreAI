// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * DocCreatorWorkspace.tsx — Doc / Schematic Creator (P2)
 * =======================================================
 * P2 adds: interview mode progress, refinement mode with text-selection bubble,
 * style controls panel, formatting toolbar, header/footer/watermark, table/chart
 * block support, version history, and export (HTML / Markdown / Plain Text / Print).
 */

import React, { useState, useEffect, useRef, useCallback, useLayoutEffect, useMemo } from 'react';
import DOMPurify from 'dompurify';
import { invoke } from '@tauri-apps/api/core';
import { type ModelRecord } from '../types/models';
import { filterSelectableModels } from '../lib/modelUtils';
import { open, save } from '@tauri-apps/plugin-dialog';
import { writeTextFile } from '@tauri-apps/plugin-fs';
import { SchematicCanvas, SchematicData } from './SchematicCanvas';
import type { CoeCapabilityDecisionSummary } from '../lib/coeCapabilityRegistry';
import { registerCoeSurfaceAdapter } from '../lib/coeSurfaceContract';
import {
  COE_DOCUMENT_ACTIONS,
  buildCoeDocumentPrompt,
  buildCoeDocumentSafeSummary,
  buildCoeDocumentSaveRequest,
  classifyCoeVoiceDocumentRequest,
  type CoeDocumentFormat,
  type CoeDocumentSaveRequest,
  type CoeDocumentSnapshot,
  type CoeVoiceDocumentIntent,
} from '../lib/coeVoiceDocumentContract';

const SCHEMATIC_TYPES = new Set([
  'Server Rack Diagram','Network Topology','Floor Plan / Site Map',
  'Electrical Panel','Cable Run Diagram','Process Flow / Plant Floor',
  'Org Chart','Schematic','Network Documentation',
]);
import {
  BarChart, Bar, LineChart, Line, PieChart, Pie, Cell,
  XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
} from 'recharts';

// ── Types ─────────────────────────────────────────────────────────────────────

interface ProfileTile {
  id: string; display_name: string; initials: string;
  avatar_color: string; avatar_path?: string;
  is_locked: boolean; completeness_score: number; created_at: string;
}

interface DocSummary {
  id: string; profile_id: string; doc_type: string;
  title: string; version: number; updated_at: string;
}

type BlockType = 'heading' | 'paragraph' | 'bullet_list' | 'numbered_list'
               | 'divider' | 'spacer' | 'table' | 'chart' | 'image' | 'signature' | 'mermaid';

interface DocBlock {
  id: string;
  type: BlockType;
  text?: string;
  items?: string[];
  level?: 1 | 2 | 3;
  // table
  table_headers?: string[];
  table_rows?: string[][];
  table_style?: 'plain' | 'striped' | 'bordered' | 'minimal';
  // chart
  chart_type?: 'bar' | 'line' | 'pie';
  chart_data?: { name: string; value: number }[];
  chart_title?: string;
  // image
  image_src?: string;
  image_caption?: string;
  image_align?: 'left' | 'center' | 'right' | 'full';
  // signature
  signature_b64?: string;
  signature_name?: string;
  signature_date?: string;
  // mermaid
  mermaid_code?: string;
  mermaid_title?: string;
}

interface PageSetup {
  header_text?: string;
  header_show?: 'all' | 'all_except_first' | 'first_only' | 'none';
  footer_text?: string;
  page_numbers?: 'none' | '1' | 'Page 1' | '1 of N' | 'Page 1 of N';
  page_number_pos?: 'bottom_center' | 'bottom_right' | 'bottom_left' | 'top_right';
  watermark_text?: string;
  watermark_opacity?: number;
  watermark_diagonal?: boolean;
}

interface DocStyle {
  font_family: string; font_size: number;
  heading_font: string; heading_size: number;
  line_spacing: number;
  margin_top: number; margin_bottom: number;
  margin_left: number; margin_right: number;
  page_size: string;
  accent_color: string;
  tone: string;
}

interface DocContent { blocks: DocBlock[]; style: DocStyle; page_setup: PageSetup; }

const DEFAULT_STYLE: DocStyle = {
  font_family: 'Georgia', font_size: 11,
  heading_font: 'Georgia', heading_size: 16,
  line_spacing: 1.5,
  margin_top: 72, margin_bottom: 72, margin_left: 72, margin_right: 72,
  page_size: 'letter', accent_color: '#1e40af', tone: 'Professional',
};

const DEFAULT_CONTENT: DocContent = { blocks: [], style: DEFAULT_STYLE, page_setup: {} };

const PAGE_SIZES: Record<string, { w: number; h: number; label: string }> = {
  letter:     { w: 816,  h: 1056, label: 'Letter (8.5×11)' },
  a4:         { w: 794,  h: 1123, label: 'A4' },
  legal:      { w: 816,  h: 1344, label: 'Legal (8.5×14)' },
  ledger:     { w: 1056, h: 816,  label: 'Ledger (11×17)' },
  half_letter:{ w: 528,  h: 816,  label: 'Half Letter (5.5×8.5)' },
  postcard:   { w: 384,  h: 576,  label: 'Postcard (4×6)' },
};

const DOC_TYPES = [
  { group: 'Professional', types: ['Resume / CV','Cover Letter','Reference Letter','Recommendation Letter','Professional Bio'] },
  { group: 'Business',     types: ['Business Proposal','Project Brief','Business Plan','Meeting Notes','Press Release','Invoice','NDA','Statement of Work','RFP Response'] },
  { group: 'Personal',     types: ['Personal Letter','Postcard','Flyer','Certificate','Guide / How-To','Report'] },
  { group: 'Technical / IT', types: ['SOP','Technical Report','Network Documentation','Schematic'] },
  { group: 'Schematics',   types: ['Server Rack Diagram','Network Topology','Floor Plan / Site Map','Electrical Panel','Cable Run Diagram','Process Flow / Plant Floor','Org Chart'] },
];

const TONES = ['Professional','Friendly','Formal','Persuasive','Technical','Conversational'];
const BODY_FONTS = ['Georgia','Arial','Times New Roman','Garamond','Calibri','Helvetica','Roboto'];
const HEADING_FONTS = [...BODY_FONTS,'Impact','Oswald'];
const ACCENT_COLORS = ['#1e40af','#7c3aed','#b91c1c','#065f46','#92400e','#1e3a5f','#374151'];

const INTERVIEW_OPENERS: Record<string, string> = {
  'Resume / CV':       "Let's build your resume. Tell me about your most recent position — what was your title and what did you accomplish there?",
  'Cover Letter':      "I'll write your cover letter. What position are you applying for, and what company?",
  'Business Proposal': "What problem does this proposal solve, and who is the client?",
  'SOP':               "What process are we documenting? Walk me through it step by step.",
  'Meeting Notes':     "What was the meeting about, and who attended?",
  'Invoice':           "Who is this invoice for, and what services or products are you billing?",
  'NDA':               "Who are the two parties in this NDA, and what information needs to be protected?",
  'Project Brief':     "What is the project, and what problem does it solve?",
  'default':           "What would you like to create? Tell me about this document and I'll help you build it.",
};

const AVATAR_COLORS = ['#3b82f6','#8b5cf6','#ec4899','#f59e0b','#10b981','#ef4444','#6366f1','#14b8a6'];

// ── Screen router ─────────────────────────────────────────────────────────────

type Screen = 'profiles' | 'create-profile' | 'pin-entry' | 'workspace';

export const DocCreatorWorkspace: React.FC = () => {
  const [screen, setScreen]       = useState<Screen>('profiles');
  const [profiles, setProfiles]   = useState<ProfileTile[]>([]);
  const [selected, setSelected]   = useState<ProfileTile | null>(null);
  const [unlocked, setUnlocked]   = useState<Record<string, string> | null>(null);
  const [error, setError]         = useState('');
  const [loading, setLoading]     = useState(false);

  useEffect(() => { loadProfiles(); }, []);

  const loadProfiles = async () => {
    try { setProfiles(await invoke<ProfileTile[]>('list_doc_profiles')); } catch {}
  };

  if (screen === 'profiles')
    return <ProfileSelectScreen profiles={profiles}
      onSelect={p => { setSelected(p); setScreen('pin-entry'); setError(''); }}
      onCreate={() => { setSelected(null); setScreen('create-profile'); setError(''); }} />;

  if (screen === 'create-profile')
    return <CreateProfileScreen onCreated={() => { loadProfiles(); setScreen('profiles'); }}
      onBack={() => setScreen('profiles')} />;

  if (screen === 'pin-entry' && selected)
    return <PinEntryScreen profile={selected} error={error} loading={loading}
      onSubmit={async pin => {
        setLoading(true); setError('');
        try { setUnlocked(await invoke('unlock_doc_profile', { profileId: selected.id, pin })); setScreen('workspace'); }
        catch (e: any) { setError(String(e)); }
        finally { setLoading(false); }
      }}
      onBack={() => { setScreen('profiles'); setError(''); }} />;

  if (screen === 'workspace' && selected && unlocked)
    return <WorkspaceScreen profile={selected} profileData={unlocked}
      onLock={() => { setUnlocked(null); setScreen('profiles'); }} />;

  return null;
};

// ── Profile Select ─────────────────────────────────────────────────────────────

const ProfileSelectScreen: React.FC<{ profiles: ProfileTile[]; onSelect(p: ProfileTile): void; onCreate(): void }> = ({ profiles, onSelect, onCreate }) => (
  <div style={{ display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center', height:'100%', gap:32, background:'var(--color-bg-primary)', color:'var(--color-text-primary)' }}>
    <div style={{ textAlign:'center' }}>
      <h2 style={{ margin:'0 0 4px 0', fontSize:24 }}>Doc / Schematic Creator</h2>
      <p style={{ margin:0, color:'var(--color-text-secondary)', fontSize:14 }}>{profiles.length === 0 ? 'Create your first profile to get started.' : 'Select your profile to continue.'}</p>
      {profiles.length === 0 && (
        <div style={{ display:'flex', gap:32, marginTop:8, flexWrap:'wrap', justifyContent:'center' }}>
          {[['1','Create Profile','Enter your name, contact info, and set a 6-digit PIN'],['2','Choose Document Type','Pick Resume, SOP, Network Diagram, and more'],['3','Start Talking','Answer the AI\'s questions — your document builds live']].map(([n, title, desc]) => (
            <div key={n} style={{ textAlign:'center', maxWidth:160 }}>
              <div style={{ width:36, height:36, borderRadius:'50%', background:'var(--color-accent)', display:'flex', alignItems:'center', justifyContent:'center', fontSize:16, fontWeight:700, color:'#fff', margin:'0 auto 8px' }}>{n}</div>
              <div style={{ fontSize:13, fontWeight:600, color:'var(--color-text-primary)', marginBottom:4 }}>{title}</div>
              <div style={{ fontSize:11, color:'var(--color-text-secondary)' }}>{desc}</div>
            </div>
          ))}
        </div>
      )}
    </div>
    <div style={{ display:'flex', flexWrap:'wrap', gap:16, justifyContent:'center', maxWidth:600 }}>
      {profiles.map(p => (
        <button key={p.id} onClick={() => onSelect(p)}
          style={{ width:130, padding:'20px 12px', background:'var(--color-bg-surface)', border:'2px solid var(--color-border)', borderRadius:12, cursor:'pointer', display:'flex', flexDirection:'column', alignItems:'center', gap:10, color:'var(--color-text-primary)' }}
          onMouseEnter={e => (e.currentTarget.style.borderColor = p.avatar_color)}
          onMouseLeave={e => (e.currentTarget.style.borderColor = 'var(--color-border)')}>
          {/* DCE-1-2: Colored completeness ring */}
          <div style={{ position:'relative', width:56, height:56 }}>
            <div style={{ position:'absolute', inset:-3, borderRadius:'50%', border:`3px solid ${completenessColor(p.completeness_score ?? 0)}`, opacity:0.8 }} />
            <div style={{ width:'100%', height:'100%', borderRadius:'50%', background:p.avatar_color, display:'flex', alignItems:'center', justifyContent:'center', fontSize:20, fontWeight:700, color:'#fff' }}>{p.initials}</div>
            <div style={{ position:'absolute', bottom:-4, right:-4, background:completenessColor(p.completeness_score ?? 0), color:'#fff', fontSize:8, fontWeight:700, borderRadius:8, padding:'1px 4px', minWidth:20, textAlign:'center' }}>{p.completeness_score ?? 0}%</div>
          </div>
          <div style={{ fontSize:13, fontWeight:600, textAlign:'center' }}>{p.display_name}</div>
          {p.is_locked && <div style={{ fontSize:10, color:'#f59e0b' }}>🔒 Locked</div>}
        </button>
      ))}
      <button onClick={onCreate}
        style={{ width:130, padding:'20px 12px', background:'transparent', border:'2px dashed var(--color-border)', borderRadius:12, cursor:'pointer', display:'flex', flexDirection:'column', alignItems:'center', gap:10, color:'var(--color-text-secondary)' }}>
        <div style={{ width:56, height:56, borderRadius:'50%', border:'2px dashed var(--color-border)', display:'flex', alignItems:'center', justifyContent:'center', fontSize:28 }}>+</div>
        <div style={{ fontSize:13 }}>Add Profile</div>
      </button>
    </div>
  </div>
);

// ── Create Profile ─────────────────────────────────────────────────────────────

const CreateProfileScreen: React.FC<{ onCreated(): void; onBack(): void }> = ({ onCreated, onBack }) => {
  const [step, setStep]   = useState(1);
  const [fields, setFields] = useState<Record<string,string>>({
    first_name:'', last_name:'', title:'', company:'', phone:'', email:'',
    address:'', city:'', state:'', zip:'', country:'United States',
    department:'', website:'', linkedin:'', bio:'',
  });
  const [avatarColor, setAvatarColor] = useState(AVATAR_COLORS[0]);
  const [pin, setPin]         = useState('');
  const [pinConfirm, setPinConfirm] = useState('');
  const [error, setError]     = useState('');
  const [saving, setSaving]   = useState(false);

  const f = (k: string) => fields[k] ?? '';
  const set = (k: string, v: string) => setFields(p => ({ ...p, [k]: v }));
  const inp: React.CSSProperties = { width:'100%', background:'var(--color-bg-input)', color:'var(--color-text-primary)', border:'1px solid var(--color-border)', borderRadius:4, padding:'7px 10px', fontSize:13, boxSizing:'border-box' };
  const lbl: React.CSSProperties = { fontSize:12, color:'var(--color-text-secondary)', marginBottom:3, display:'block' };

  const handleFinish = async () => {
    if (pin.length !== 6 || !/^\d{6}$/.test(pin)) { setError('PIN must be 6 digits.'); return; }
    if (pin !== pinConfirm) { setError('PINs do not match.'); return; }
    if (!f('first_name') && !f('last_name')) { setError('Enter a first or last name.'); return; }
    setSaving(true); setError('');
    try { await invoke('create_doc_profile', { profileData: fields, pin, avatarColor, avatarPath: null }); onCreated(); }
    catch (e: any) { setError(String(e)); }
    finally { setSaving(false); }
  };

  return (
    <div style={{ display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center', height:'100%', background:'var(--color-bg-primary)', color:'var(--color-text-primary)', padding:24 }}>
      <div style={{ width:'100%', maxWidth:480, background:'var(--color-bg-surface)', border:'1px solid var(--color-border)', borderRadius:12, padding:28 }}>
        <div style={{ display:'flex', alignItems:'center', gap:12, marginBottom:20 }}>
          <button onClick={onBack} style={{ background:'transparent', border:'none', color:'var(--color-text-secondary)', cursor:'pointer', fontSize:20 }}>←</button>
          <h3 style={{ margin:0, fontSize:18 }}>Create Profile — Step {step} of 3</h3>
        </div>
        <div style={{ display:'flex', gap:8, marginBottom:20 }}>
          {[1,2,3].map(s => <div key={s} style={{ flex:1, height:4, borderRadius:2, background:s<=step?'var(--color-accent)':'var(--color-border)' }} />)}
        </div>
        {error && <div style={{ background:'rgba(239,68,68,.15)', border:'1px solid #ef4444', borderRadius:6, padding:'8px 12px', fontSize:12, color:'#ef4444', marginBottom:14 }}>{error}</div>}

        {step === 1 && (
          <div style={{ display:'flex', flexDirection:'column', gap:10 }}>
            <div style={{ display:'flex', gap:10 }}>
              <div style={{ flex:1 }}><label style={lbl}>First Name *</label><input style={inp} value={f('first_name')} onChange={e => set('first_name', e.target.value)} /></div>
              <div style={{ flex:1 }}><label style={lbl}>Last Name *</label><input style={inp} value={f('last_name')} onChange={e => set('last_name', e.target.value)} /></div>
            </div>
            <div><label style={lbl}>Title / Role</label><input style={inp} placeholder="e.g. Senior Network Engineer" value={f('title')} onChange={e => set('title', e.target.value)} /></div>
            <div><label style={lbl}>Company</label><input style={inp} value={f('company')} onChange={e => set('company', e.target.value)} /></div>
            <div style={{ display:'flex', gap:10 }}>
              <div style={{ flex:1 }}><label style={lbl}>Phone</label><input style={inp} value={f('phone')} onChange={e => set('phone', e.target.value)} /></div>
              <div style={{ flex:1 }}><label style={lbl}>Email</label><input style={inp} type="email" value={f('email')} onChange={e => set('email', e.target.value)} /></div>
            </div>
            <div><label style={lbl}>Address</label><input style={inp} value={f('address')} onChange={e => set('address', e.target.value)} /></div>
            <div style={{ display:'flex', gap:8 }}>
              <div style={{ flex:2 }}><label style={lbl}>City</label><input style={inp} value={f('city')} onChange={e => set('city', e.target.value)} /></div>
              <div style={{ flex:1 }}><label style={lbl}>State</label><input style={inp} value={f('state')} onChange={e => set('state', e.target.value)} /></div>
              <div style={{ flex:1 }}><label style={lbl}>Zip</label><input style={inp} value={f('zip')} onChange={e => set('zip', e.target.value)} /></div>
            </div>
            <div><label style={lbl}>Country</label><input style={inp} value={f('country')} onChange={e => set('country', e.target.value)} /></div>
          </div>
        )}

        {step === 2 && (
          <div style={{ display:'flex', flexDirection:'column', gap:10 }}>
            <div><label style={lbl}>Department</label><input style={inp} value={f('department')} onChange={e => set('department', e.target.value)} /></div>
            <div><label style={lbl}>Website</label><input style={inp} placeholder="https://" value={f('website')} onChange={e => set('website', e.target.value)} /></div>
            <div><label style={lbl}>LinkedIn URL</label><input style={inp} placeholder="https://linkedin.com/in/..." value={f('linkedin')} onChange={e => set('linkedin', e.target.value)} /></div>
            <div><label style={lbl}>Professional Bio</label>
              <textarea style={{ ...inp, height:80, resize:'vertical' }} placeholder="Brief intro used in bios and cover letters…" value={f('bio')} onChange={e => set('bio', e.target.value)} /></div>
            <div><label style={lbl}>Avatar Color</label>
              <div style={{ display:'flex', gap:8, marginTop:4 }}>
                {AVATAR_COLORS.map(c => <button key={c} onClick={() => setAvatarColor(c)} style={{ width:32, height:32, borderRadius:'50%', background:c, border:c===avatarColor?'3px solid #fff':'3px solid transparent', cursor:'pointer', outline:c===avatarColor?`2px solid ${c}`:'none' }} />)}
              </div>
              <div style={{ marginTop:10, display:'flex', alignItems:'center', gap:10 }}>
                <div style={{ width:44, height:44, borderRadius:'50%', background:avatarColor, display:'flex', alignItems:'center', justifyContent:'center', fontSize:16, fontWeight:700, color:'#fff' }}>
                  {(f('first_name')[0]??'?').toUpperCase()}{(f('last_name')[0]??'').toUpperCase()}
                </div>
                <span style={{ fontSize:13 }}>{f('first_name')} {f('last_name')}</span>
              </div>
            </div>
          </div>
        )}

        {step === 3 && (
          <div style={{ display:'flex', flexDirection:'column', gap:14 }}>
            <p style={{ margin:0, fontSize:13, color:'var(--color-text-secondary)' }}>Set a 6-digit PIN to protect your profile.</p>
            <div><label style={lbl}>PIN (6 digits)</label><PinInput value={pin} onChange={setPin} /></div>
            <div><label style={lbl}>Confirm PIN</label><PinInput value={pinConfirm} onChange={setPinConfirm} /></div>
          </div>
        )}

        <div style={{ display:'flex', gap:10, marginTop:20 }}>
          {step > 1 && <button onClick={() => setStep(s => s-1)} style={{ flex:1, padding:'10px', background:'transparent', border:'1px solid var(--color-border)', color:'var(--color-text-primary)', borderRadius:6, cursor:'pointer', fontSize:13 }}>Back</button>}
          {step < 3
            ? <button onClick={() => setStep(s => s+1)} style={{ flex:1, padding:'10px', background:'var(--color-accent)', border:'none', color:'#fff', borderRadius:6, cursor:'pointer', fontSize:13 }}>Next →</button>
            : <button onClick={handleFinish} disabled={saving} style={{ flex:1, padding:'10px', background:'var(--color-accent)', border:'none', color:'#fff', borderRadius:6, cursor:'pointer', fontSize:13, opacity:saving?0.6:1 }}>{saving?'Creating…':'Create Profile'}</button>}
        </div>
      </div>
    </div>
  );
};

// ── PIN Input ─────────────────────────────────────────────────────────────────

const PinInput: React.FC<{ value: string; onChange(v: string): void }> = ({ value, onChange }) => {
  const refs = Array.from({ length: 6 }, () => useRef<HTMLInputElement>(null));
  const handleKey = (i: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace') {
      const a = value.split('');
      if (a[i]) { a[i]=''; onChange(a.join('')); }
      else if (i>0) { a[i-1]=''; onChange(a.join('')); refs[i-1].current?.focus(); }
    }
  };
  const handleChange = (i: number, v: string) => {
    const d = v.replace(/\D/g,'').slice(-1);
    const a = value.padEnd(6,' ').split('');
    a[i] = d;
    onChange(a.join('').trimEnd());
    if (d && i<5) refs[i+1].current?.focus();
  };
  return (
    <div style={{ display:'flex', gap:10, justifyContent:'center', marginTop:8 }}>
      {[0,1,2,3,4,5].map(i => (
        <input key={i} ref={refs[i]} type="password" maxLength={1} value={value[i]??''}
          onChange={e => handleChange(i, e.target.value)} onKeyDown={e => handleKey(i, e)}
          style={{ width:48, height:56, textAlign:'center', fontSize:24, background:'var(--color-bg-input)', border:'2px solid var(--color-border)', borderRadius:8, color:'var(--color-text-primary)', outline:'none' }}
          onFocus={e=>(e.currentTarget.style.borderColor='var(--color-accent)')}
          onBlur={e=>(e.currentTarget.style.borderColor='var(--color-border)')} />
      ))}
    </div>
  );
};

// ── PIN Entry Screen ──────────────────────────────────────────────────────────

const PinEntryScreen: React.FC<{ profile: ProfileTile; error: string; loading: boolean; onSubmit(pin: string): void; onBack(): void }> = ({ profile, error, loading, onSubmit, onBack }) => {
  const [pin, setPin] = useState('');
  useEffect(() => { if (pin.length===6) onSubmit(pin); }, [pin]);
  return (
    <div style={{ display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center', height:'100%', gap:24, background:'var(--color-bg-primary)', color:'var(--color-text-primary)' }}>
      <div style={{ width:72, height:72, borderRadius:'50%', background:profile.avatar_color, display:'flex', alignItems:'center', justifyContent:'center', fontSize:26, fontWeight:700, color:'#fff' }}>{profile.initials}</div>
      <div style={{ textAlign:'center' }}>
        <h3 style={{ margin:'0 0 4px 0', fontSize:20 }}>{profile.display_name}</h3>
        <p style={{ margin:0, fontSize:13, color:'var(--color-text-secondary)' }}>Enter your 6-digit PIN</p>
      </div>
      <PinInput value={pin} onChange={setPin} />
      {error && <div style={{ fontSize:12, color:'#ef4444', textAlign:'center', maxWidth:280 }}>{error}</div>}
      {loading && <div style={{ fontSize:12, color:'var(--color-text-secondary)' }}>Verifying…</div>}
      <button onClick={onBack} style={{ background:'transparent', border:'none', color:'var(--color-text-secondary)', cursor:'pointer', fontSize:13, textDecoration:'underline' }}>← Back to profiles</button>
    </div>
  );
};

// ── Workspace ─────────────────────────────────────────────────────────────────

// ── DCE-1-1: Profile completeness score ──────────────────────────────────────

function computeCompleteness(pd: Record<string, string>): { score: number; missing: string[] } {
  let score = 0;
  const missing: string[] = [];
  const check = (field: string, pts: number, label: string) => {
    if (pd[field] && pd[field].trim()) { score += pts; }
    else missing.push(label);
  };
  // Core fields (40%)
  check('first_name', 5,  'First name');
  check('last_name',  5,  'Last name');
  check('email',     10,  'Email address');
  check('phone',      5,  'Phone number');
  check('company',    5,  'Company name');
  check('address',    5,  'Address');
  check('city',       5,  'City');
  // Professional fields (30%)
  check('title',     10,  'Job title');
  check('website',    5,  'Website');
  check('linkedin',   5,  'LinkedIn URL');
  if (pd.bio && pd.bio.trim().length > 50) { score += 10; }
  else missing.push('Professional bio (50+ chars)');
  // Assets (20%)
  if ((pd as any).has_signature) { score += 20; }
  else missing.push('Digital signature');
  return { score: Math.min(100, score), missing };
}

function completenessColor(score: number): string {
  if (score >= 80) return '#16a34a';  // green
  if (score >= 50) return '#f59e0b';  // yellow
  return '#9ca3af';                   // gray
}

const WorkspaceScreen: React.FC<{
  profile: ProfileTile;
  profileData: Record<string, string>;
  onLock(): void;
}> = ({ profile, profileData, onLock }) => {

  const [docType, setDocType]       = useState('Resume / CV');
  // DCE-9: Document Intelligence Patterns
  const [detectedPatterns, setDetectedPatterns] = useState<{ pattern_type: string; description: string; value: string; confidence: number }[]>([]);

  // Model selection for Doc Creator
  const [docModels, setDocModels]   = useState<ModelRecord[]>([]);
  const [docModelId, setDocModelId] = useState('');

  useEffect(() => {
    invoke<ModelRecord[]>('list_models').catch(() => []).then(all => {
      const filtered = filterSelectableModels(all, { purpose: 'chat' });
      setDocModels(filtered);
      if (filtered.length > 0 && !docModelId) setDocModelId(filtered[0].id);
    });
  }, []);

  // DCE-9: Document Intelligence
  const [playbooks, setPlaybooks]         = useState<{ id: string; name: string; doc_type: string; style_json: string; section_structure_json: string; source_paths_json: string }[]>([]);
  const [showPlaybookPanel, setShowPlaybookPanel] = useState(false);

  const loadPlaybooks = async () => {
    try { setPlaybooks(await invoke<any[]>('list_doc_playbooks', { profileId: profile.id })); } catch {}
  };

  useEffect(() => { loadPlaybooks(); }, []);

  // DCE-5: Per-type Knowledge Sources
  const [typeSources, setTypeSources] = useState<Record<string, string[]>>({});
  const [typeSourcesPin, setTypeSourcesPin] = useState('');
  const [typeSourcesLoaded, setTypeSourcesLoaded] = useState(false);

  // DCE-4: Company profile
  const [companyProfile, setCompanyProfile] = useState<{ id: string; company_name: string; primary_color: string; secondary_color: string; header_text?: string; footer_text?: string; logo_path?: string } | null>(null);
  const [showCompanyPanel, setShowCompanyPanel] = useState(false);
  const [companyList, setCompanyList] = useState<typeof companyProfile[]>([]);

  const [schematicData, setSchematicData] = useState<SchematicData>({ subtype: '', elements:[], connections:[], header:{ company:'', site_name:'', site_code:'', drawing_title:'', drawing_number:'DWG-001', revision:'A', date: new Date().toISOString().slice(0,10), author:'', reviewed_by:'', classification:'Internal' }, view:{ x:40, y:40, zoom:1 } });
  const [docTitle, setDocTitle]     = useState('Untitled');
  const [activeDocId, setActiveDocId] = useState<string | null>(null);
  const [docs, setDocs]             = useState<DocSummary[]>([]);
  const [content, setContent]       = useState<DocContent>(DEFAULT_CONTENT);
  const [messages, setMessages]     = useState<{ role:'user'|'assistant'; text: string }[]>([]);
  const [input, setInput]           = useState('');
  const [sending, setSending]       = useState(false);
  const [mode, setMode]             = useState<'interview'|'refinement'>('interview');
  const [editingBlockId, setEditingBlockId] = useState<string | null>(null);
  const [highlightedText, setHighlightedText] = useState('');
  const [bubblePos, setBubblePos]   = useState<{ x: number; y: number } | null>(null);
  const [sources, setSources]       = useState<string[]>([]);
  const [urlInput, setUrlInput]     = useState('');
  const [_summarizingSource, setSummarizingSource] = useState(false);
  const [saving, setSaving]         = useState(false);
  const [statusMsg, setStatusMsg]   = useState('');
  const [showDocList, setShowDocList] = useState(false);
  const [showVersions, setShowVersions] = useState(false);
  const [fullscreen, setFullscreen]     = useState(false);
  const [isVoice, setIsVoice]           = useState(false);
  const isSavingRef                     = useRef(false);
  const voiceRecRef                     = useRef<SpeechRecognition | null>(null);
  const [interviewStep, setInterviewStep] = useState(0);
  const [versions, setVersions]     = useState<any[]>([]);
  const [showStylePanel, setShowStylePanel] = useState(false);
  const [showExportPanel, setShowExportPanel] = useState(false);
  const [coeDocNotice, setCoeDocNotice] = useState('');
  const [pendingCoeSave, setPendingCoeSave] = useState<CoeDocumentSaveRequest | null>(null);
  const [leftWidth, setLeftWidth]   = useState(310);
  const [dragging, setDragging]     = useState(false);
  const [polishing, setPolishing]   = useState(false);
  const [polishDiff, setPolishDiff] = useState<{ id: string; old: DocBlock; new: DocBlock; accepted: boolean | null }[]>([]);
  const [showPolishPanel, setShowPolishPanel] = useState(false);
  // Facts Vault (DCE-2)
  const [vaultFacts, setVaultFacts]   = useState<{ id: string; category: string; label: string; value: string }[]>([]);
  const [showVault, setShowVault]     = useState(false);
  const [vaultLoaded, setVaultLoaded] = useState(false);
  const [vaultPin, setVaultPin]       = useState('');
  const [newFact, setNewFact]         = useState({ category: 'Technical Skills', label: '', value: '' });
  const VAULT_CATEGORIES = ['Technical Skills','Certifications','Tools Used','Projects','Sites Managed','Clients','Other'];
  const [diffVersion, setDiffVersion] = useState<{ version_num: number; blocks: DocBlock[] } | null>(null);
  // DCE-3: Use Previous Document mode
  const [showPreviousPrompt, setShowPreviousPrompt] = useState(false);
  const [previousDocsOfType, setPreviousDocsOfType] = useState<DocSummary[]>([]);
  const [_keywordScore, setKeywordScore] = useState<{ score: number; matched: string[]; missing: string[] } | null>(null);
  const chatEndRef                  = useRef<HTMLDivElement>(null);
  const docPreviewRef               = useRef<HTMLDivElement>(null);

  const coeDocSnapshot = useMemo<CoeDocumentSnapshot>(() => ({
    docTitle,
    docType,
    activeDocId,
    blockCount: content.blocks.length,
    chatInput: input,
    highlightedText,
    messageCount: messages.length,
    mode,
    hasUnsavedContent: content.blocks.length > 0 || Boolean(input.trim()),
    exportFormats: ['docx', 'markdown', 'txt', 'html', 'print'],
  }), [
    activeDocId,
    content.blocks.length,
    docTitle,
    docType,
    highlightedText,
    input,
    messages.length,
    mode,
  ]);

  const prepareCoeDocumentFlow = useCallback((
    kind: CoeVoiceDocumentIntent,
    userIntent: string,
    sourceLabel = 'COE',
  ) => {
    const prompt = buildCoeDocumentPrompt(kind, userIntent, coeDocSnapshot);
    setMode(kind === 'cleanup_text' || kind === 'transcribe_text' || kind === 'dictate_text' ? 'refinement' : mode);
    setInput(prompt);
    setShowExportPanel(kind === 'save_document');
    setPendingCoeSave(kind === 'save_document' ? buildCoeDocumentSaveRequest(userIntent, coeDocSnapshot) : null);
    setCoeDocNotice(
      kind === 'save_document'
        ? `${sourceLabel} prepared a save/export request. Review the filename and format, then confirm before any file is written.`
        : `${sourceLabel} prepared a document draft prompt from the dictated text. Review it, then press the Doc Creator send button.`,
    );
    setTimeout(() => (document.querySelector('.doc-chat-input') as HTMLElement | null)?.focus(), 50);
  }, [coeDocSnapshot, mode]);

  useEffect(() => {
    loadDocs();
    // DCE-4-2/3: Load linked company profile and apply standards
    invoke<any>('get_linked_company', { profileId: profile.id }).then(cp => {
      if (cp) {
        setCompanyProfile(cp);
        // DCE-4-4: override accent color
        setContent(prev => ({ ...prev, style: { ...prev.style, accent_color: cp.primary_color ?? prev.style.accent_color } }));
        // DCE-4-3/5: apply header/footer
        if (cp.footer_text) setContent(prev => ({ ...prev, page_setup: { ...prev.page_setup, footer_text: cp.footer_text } }));
      }
    }).catch(() => {});
    invoke<any[]>('list_company_profiles').then(list => setCompanyList(list)).catch(() => {});
  }, []);
  // DCE-9-1/2/3: Detect patterns when doc type has enough history (≥3 docs)
  useEffect(() => {
    const priorOfType = docs.filter(d => d.doc_type === docType);
    if (priorOfType.length >= 3) {
      invoke<typeof detectedPatterns>('detect_document_patterns', { profileId: profile.id, docType })
        .then(p => setDetectedPatterns(p))
        .catch(() => {});
    } else {
      setDetectedPatterns([]);
    }
  }, [docType, docs]);

  // DCE-5-3: Auto-load type-specific sources when doc type changes
  useEffect(() => {
    if (typeSourcesLoaded && typeSources[docType]) {
      const typeSpecific = typeSources[docType].filter(s => !sources.includes(s));
      if (typeSpecific.length > 0) {
        typeSpecific.forEach(s => setSources(prev => [...prev, s]));
      }
    }
  }, [docType, typeSourcesLoaded]);

  useEffect(() => {
    if (messages.length === 0 && docType) {
      const opener = INTERVIEW_OPENERS[docType] ?? INTERVIEW_OPENERS['default'];
      const { score } = computeCompleteness(profileData);

      // DCE-8-1/8-3: Pre-analysis — estimate interview length based on profile completeness + vault + sources
      const knownFields = Object.values(profileData).filter(v => v && String(v).trim()).length;
      const vaultCount  = vaultFacts.length;
      const sourceCount = sources.length;
      const knowledgeScore = Math.min(100, knownFields * 4 + vaultCount * 5 + sourceCount * 8);
      const baseQuestions = 8; // typical interview length for this doc type
      const estimatedQ  = Math.max(2, Math.round(baseQuestions * (1 - knowledgeScore / 100)));

      // DCE-1-4: high-completeness message
      const profileNote = score >= 90
        ? `\n\n✓ Profile ${score}% complete — I'll use your stored information to minimize questions.`
        : '';

      // DCE-8-3: Length estimate
      const lengthNote = knowledgeScore >= 40
        ? `\n💡 Based on your profile, this will take approximately ${estimatedQ} question${estimatedQ !== 1 ? 's' : ''} (down from ${baseQuestions}).`
        : '';

      setMessages([{ role:'assistant', text: opener + profileNote + lengthNote }]);
    }
  }, [docType]);
  useEffect(() => { chatEndRef.current?.scrollIntoView({ behavior:'smooth' }); }, [messages]);

  const loadDocs = async () => {
    try { setDocs(await invoke<DocSummary[]>('list_doc_documents', { profileId: profile.id })); } catch {}
  };

  // ── Text selection → refinement bubble (DOC-5-B) ─────────────────────────

  const handleDocMouseUp = useCallback(() => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.toString().trim()) { setBubblePos(null); return; }
    const text = sel.toString().trim();
    const range = sel.getRangeAt(0);
    const rect  = range.getBoundingClientRect();
    const container = docPreviewRef.current;
    if (!container) return;
    const cr = container.getBoundingClientRect();
    setHighlightedText(text);
    // Block id tracking reserved for future per-block refinement
    void range;
    setBubblePos({ x: rect.left + rect.width/2 - cr.left, y: rect.top - cr.top - 36 });
  }, []);

  const handleBubbleClick = () => {
    setBubblePos(null);
    if (mode !== 'refinement') setMode('refinement');
    const context = highlightedText.length > 120 ? highlightedText.slice(0, 120) + '…' : highlightedText;
    setInput(`[Regarding: "${context}"] `);
    const chatInput = document.querySelector('.doc-chat-input') as HTMLTextAreaElement;
    chatInput?.focus();
  };

  // ── Pane drag ──────────────────────────────────────────────────────────────

  const startDrag = (e: React.MouseEvent) => {
    e.preventDefault(); setDragging(true);
    const startX = e.clientX, startW = leftWidth;
    const onMove = (ev: MouseEvent) => setLeftWidth(Math.max(240, Math.min(500, startW + (ev.clientX - startX))));
    const onUp   = () => { setDragging(false); window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); };
    window.addEventListener('mousemove', onMove); window.addEventListener('mouseup', onUp);
  };

  // ── AI send ────────────────────────────────────────────────────────────────

  const toggleVoice = () => {
    if (isVoice) {
      voiceRecRef.current?.stop();
      voiceRecRef.current = null;
      setIsVoice(false);
      return;
    }
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SR) { setStatusMsg('Speech recognition not available in this browser.'); return; }
    const rec: SpeechRecognition = new SR();
    rec.continuous = false;
    rec.interimResults = false;
    rec.lang = 'en-US';
    rec.onresult = (e: SpeechRecognitionEvent) => {
      const transcript = e.results[0]?.[0]?.transcript ?? '';
      if (transcript) setInput(prev => prev + (prev ? ' ' : '') + transcript);
    };
    rec.onend = () => { setIsVoice(false); voiceRecRef.current = null; };
    rec.onerror = () => { setIsVoice(false); voiceRecRef.current = null; };
    voiceRecRef.current = rec;
    rec.start();
    setIsVoice(true);
  };

  const handleSend = async () => {
    const text = input.trim();
    if (!text || sending) return;
    setInput('');

    // DCE-2-2: Handle "yes remember X" vault shortcut
    const rememberMatch = text.toLowerCase().match(/^yes remember (.+)/);
    if (rememberMatch && vaultLoaded) {
      const term = rememberMatch[1].trim();
      const fact = { id:`v${Date.now()}`, category:'Other', label:'Term', value:term };
      const updated = [...vaultFacts, fact];
      setVaultFacts(updated);
      await saveVault(updated);
      setMessages(prev => [...prev, { role:'user', text }, { role:'assistant', text: `✅ Got it — "${term}" is now in your Facts Vault. I'll use it in all future documents.` }]);
      return;
    }

    const newMsgs = [...messages, { role:'user' as const, text }];
    setMessages(newMsgs);
    setSending(true);

    const profileCtx = `Name: ${profileData.first_name} ${profileData.last_name}\nTitle: ${profileData.title??''}\nCompany: ${profileData.company??''}\nEmail: ${profileData.email??''}\nPhone: ${profileData.phone??''}\nCity/State: ${profileData.city??''}, ${profileData.state??''}\nBio: ${profileData.bio??''}`;
    const modeNote = mode === 'refinement'
      ? `You are in REFINEMENT mode. The user has highlighted: "${highlightedText.slice(0,200)}". Update ONLY the section related to this highlighted text. Keep all other blocks unchanged.`
      : `You are in INTERVIEW mode. Ask one focused question at a time. Build the document progressively.`;
    const toneLine = `Tone: ${content.style.tone}. Document type: ${docType}.`;

    // DCE-2-3: Inject vault facts into system prompt
    const vaultSection = vaultFacts.length > 0
      ? `\n\nKnown facts about this user (do NOT ask about these — use them directly):\n${vaultFacts.map(f => `- ${f.category} / ${f.label}: ${f.value}`).join('\n')}`
      : '';

    // DCE-6-2 + DCE-8-2: Interview transparency + pre-filled indicators
    const transparencyNote = mode === 'interview'
      ? `\n\nIMPORTANT:\n1. After each question you ask, add a line starting with "💡 Used for:" explaining where this data appears.\n2. If you already know the answer from the profile or vault above, instead of asking, say "✓ From profile: [value]" and use it directly.\n3. Only ask for genuinely missing information not available above.`
      : '';

    const systemPrompt = `You are a professional document writing assistant.\n${toneLine}\n${modeNote}${transparencyNote}\n\nProfile:\n${profileCtx}${vaultSection}\n\nSources: ${sources.join(', ') || 'none'}\n\nCurrent blocks (${content.blocks.length}): ${JSON.stringify(content.blocks.map(b=>({id:b.id,type:b.type,text:b.text?.slice(0,80)})))}\n\nWhen you update the document, include this tag in your response:\n<DOC_UPDATE>{"blocks":[...]}</DOC_UPDATE>\n\nBlock types: heading (level 1-3), paragraph, bullet_list (items:[]), numbered_list (items:[]), table (table_headers:[], table_rows:[[]], table_style), chart (chart_type: bar|line|pie, chart_data:[{name,value}], chart_title), mermaid (mermaid_code: "flowchart LR\\n  A-->B", mermaid_title), image (image_src, image_caption, image_align), signature (signature_name, signature_date), divider, spacer.\nCRITICAL: text fields must contain PLAIN TEXT only — never use HTML tags like <strong>, <em>, <b>, <br>, <p>, or any other HTML. Use the block type system for formatting instead. Bold = use a heading block. List items = bullet_list or numbered_list blocks. HTML tags will appear as literal characters in the final document.\nAlways return the FULL updated blocks array. Give each block a short unique id string.`;

    try {
      // CAT-12-002: Trim to last 10 turns to avoid sending the full history each call
      const trimmedMsgs = newMsgs.slice(-10);
      const response = await invoke<string>('doc_creator_ai_message', {
        systemPrompt,
        messages: trimmedMsgs.map(m => ({ role: m.role, content: m.text })),
        modelId: docModelId || null,
      });

      const match = response.match(/<DOC_UPDATE>([\s\S]*?)<\/DOC_UPDATE>/);
      const display = response.replace(/<DOC_UPDATE>[\s\S]*?<\/DOC_UPDATE>/g, '').trim();

      if (match) {
        try {
          const upd = JSON.parse(match[1]);
          if (Array.isArray(upd.blocks)) {
            setContent(prev => ({ ...prev, blocks: upd.blocks }));
          }
        } catch {}
      }

      setMessages(prev => [...prev, { role:'assistant', text: display }]);
      if (mode === 'interview') setInterviewStep(s => s + 1);

      // DCE-2-2: Detect new technical terms/projects in user's last message and offer to vault them
      if (vaultLoaded && mode === 'interview') {
        const userMsg = input.trim();
        // Simple heuristic: look for capitalized proper nouns not already in vault
        const vaultValues = new Set(vaultFacts.map(f => f.value.toLowerCase()));
        const words = userMsg.match(/\b[A-Z][a-zA-Z0-9.]+(?:\s[A-Z][a-zA-Z0-9.]+)*/g) ?? [];
        const newTerms = words.filter(w => w.length > 3 && !vaultValues.has(w.toLowerCase()) && !w.match(/^(The|This|That|When|What|How|Why|Where|I|We|My|Our|For|With|From|Into|Also|Just|Then|After|Before|During|About|Some|All|Any|Each)$/));
        if (newTerms.length > 0 && newTerms.length <= 3) {
          const term = newTerms[0];
          setMessages(prev => [...prev, {
            role: 'assistant',
            text: `💡 Want me to remember "${term}" in your Facts Vault for future documents? (Type "yes remember ${term}" or ignore this)`
          }]);
        }
      }
      // Auto-save after AI update
      if (activeDocId && match) {
        setTimeout(() => autoSave(activeDocId, docTitle, { ...content, blocks: JSON.parse(match![1]).blocks ?? content.blocks }), 500);
      }
    } catch (e: any) {
      setMessages(prev => [...prev, { role:'assistant', text: `Error: ${e}` }]);
    } finally {
      setSending(false);
      setBubblePos(null);
    }
  };

  // ── Save / Load ───────────────────────────────────────────────────────────

  const autoSave = async (docId: string, title: string, c: DocContent) => {
    if (isSavingRef.current) return;
    isSavingRef.current = true;
    try { await invoke('save_doc_document', { docId, title, contentJson: JSON.stringify(c), versionNotes: 'auto-save' }); }
    catch (e: any) { setStatusMsg('⚠️ Auto-save failed: ' + String(e)); setTimeout(() => setStatusMsg(''), 4000); }
    finally { isSavingRef.current = false; }
  };

  const handleSave = async () => {
    isSavingRef.current = true;
    setSaving(true);
    try {
      // Prompt for version notes (DOC-5-I-5)
      const versionNotes = window.prompt('Version notes (optional — describe what changed):') ?? null;
      if (!activeDocId) {
        const id = await invoke<string>('create_doc_document', { profileId: profile.id, docType, title: docTitle || 'Untitled' });
        setActiveDocId(id);
        await invoke('save_doc_document', { docId: id, title: docTitle, contentJson: JSON.stringify(content), versionNotes });
      } else {
        await invoke('save_doc_document', { docId: activeDocId, title: docTitle, contentJson: JSON.stringify(content), versionNotes });
      }
      setStatusMsg('Saved ✓'); setTimeout(() => setStatusMsg(''), 2000);
      await loadDocs();
    } catch (e: any) { setStatusMsg(String(e)); }
    finally { setSaving(false); isSavingRef.current = false; }
  };

  const loadVersions = async () => {
    if (!activeDocId) return;
    try { setVersions(await invoke<any[]>('list_doc_versions', { docId: activeDocId })); } catch {}
  };

  const handleRestoreVersion = async (versionId: string) => {
    if (!activeDocId) return;
    if (!window.confirm('Restore this version? Unsaved changes to the current document will be lost.')) return;
    try {
      const c = await invoke<DocContent>('restore_doc_version', { docId: activeDocId, versionId });
      const restored = c ?? DEFAULT_CONTENT;
      setContent(restored);
      // Immediately persist the restoration so quick app-close doesn't lose it
      await autoSave(activeDocId, docTitle, restored);
      setShowVersions(false);
      setStatusMsg('Version restored and saved.');
      setTimeout(() => setStatusMsg(''), 2000);
    } catch (e: any) { setStatusMsg('Restore failed: ' + String(e)); }
  };

  // ── Export (DOC-6) ────────────────────────────────────────────────────────

  const exportDocx = async () => {
    const lastPath = localStorage.getItem(`doc_export_path_${profile.id}`) || '';
    const savePath = await save({
      title: 'Export as Word',
      defaultPath: lastPath ? `${lastPath}/${docTitle}.docx` : `${docTitle}.docx`,
      filters: [{ name: 'Word Document', extensions: ['docx'] }],
    }) as string | null;
    if (!savePath) return;

    try {
      const { Document, Paragraph, TextRun, HeadingLevel, Packer } = await import('docx');
      const { writeFile } = await import('@tauri-apps/plugin-fs');

      const children: InstanceType<typeof Paragraph>[] = [];

      // Author header
      children.push(new Paragraph({
        text: `${profileData.first_name} ${profileData.last_name}${profileData.title ? ' — ' + profileData.title : ''}`,
        heading: HeadingLevel.HEADING_1,
      }));
      if (profileData.email || profileData.phone) {
        children.push(new Paragraph({ children: [new TextRun({ text: [profileData.email, profileData.phone].filter(Boolean).join(' | '), size: 20 })] }));
      }
      children.push(new Paragraph(''));

      for (const block of content.blocks) {
        switch (block.type) {
          case 'heading':
            children.push(new Paragraph({ text: block.text ?? '', heading: block.level === 1 ? HeadingLevel.HEADING_1 : block.level === 2 ? HeadingLevel.HEADING_2 : HeadingLevel.HEADING_3 }));
            break;
          case 'paragraph':
            children.push(new Paragraph({ children: [new TextRun({ text: block.text ?? '' })] }));
            break;
          case 'bullet_list':
            (block.items ?? []).forEach(item => children.push(new Paragraph({ text: item, bullet: { level: 0 } })));
            break;
          case 'numbered_list':
            (block.items ?? []).forEach((item, i) => children.push(new Paragraph({ children: [new TextRun({ text: `${i+1}. ${item}` })] })));
            break;
          case 'divider':
            children.push(new Paragraph({ children: [new TextRun({ text: '─'.repeat(60) })] }));
            break;
          case 'spacer':
            children.push(new Paragraph(''));
            break;
          default:
            if (block.text) children.push(new Paragraph({ children: [new TextRun({ text: block.text })] }));
        }
      }

      const doc = new Document({ sections: [{ properties: {}, children }] });
      const buffer = await Packer.toBuffer(doc);
      await writeFile(savePath, new Uint8Array(buffer));
      const dir = savePath.split(/[/\\]/).slice(0,-1).join('/');
      localStorage.setItem(`doc_export_path_${profile.id}`, dir);
      setStatusMsg(`Exported ${savePath.split(/[/\\]/).pop()}`);
      setTimeout(() => setStatusMsg(''), 3000);
    } catch (e: any) { setStatusMsg(`DOCX export failed: ${e}`); }
  };

  const exportDoc = async (fmt: 'html' | 'markdown' | 'txt' | 'print' | 'docx') => {
    const lastPath = localStorage.getItem(`doc_export_path_${profile.id}`) || '';
    setShowExportPanel(false);

    if (fmt === 'print') {
      // Inject document metadata for PDF (DOC-6-3)
      const existingTitle = document.title;
      document.title = `${docTitle} — ${profileData.first_name} ${profileData.last_name}`;
      // Add print-specific meta
      const metaAuthor = document.createElement('meta');
      metaAuthor.name = 'author'; metaAuthor.content = `${profileData.first_name} ${profileData.last_name}`;
      document.head.appendChild(metaAuthor);
      window.print();
      document.title = existingTitle;
      document.head.removeChild(metaAuthor);
      return;
    }

    if (fmt === 'docx') {
      await exportDocx();
      return;
    }

    const ext = fmt === 'html' ? 'html' : fmt === 'markdown' ? 'md' : 'txt';
    const savePath = await save({
      title: 'Export Document',
      defaultPath: lastPath ? `${lastPath}/${docTitle}.${ext}` : `${docTitle}.${ext}`,
      filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
    }) as string | null;
    if (!savePath) return;

    const dir = savePath.split(/[/\\]/).slice(0,-1).join('/');
    localStorage.setItem(`doc_export_path_${profile.id}`, dir);

    let fileContent = '';
    if (fmt === 'html') {
      fileContent = buildHtmlExport(content, docTitle, profileData, profile.avatar_color);
    } else if (fmt === 'markdown') {
      fileContent = buildMarkdownExport(content, docTitle);
    } else {
      fileContent = buildPlainTextExport(content, docTitle);
    }

    try {
      await writeTextFile(savePath, fileContent);
      setStatusMsg(`Exported to ${savePath.split(/[/\\]/).pop()}`);
      setTimeout(() => setStatusMsg(''), 3000);
    } catch (e: any) { setStatusMsg(String(e)); }
  };

  // ── AI Polish ─────────────────────────────────────────────────────────────

  useEffect(() => {
    return registerCoeSurfaceAdapter({
      surfaceId: 'doccreator',
      actions: COE_DOCUMENT_ACTIONS,
      contextProvider: (base) => ({
        ...base,
        surfaceLabel: 'Doc Creator',
        selectedItem: {
          kind: 'document',
          id: activeDocId ?? undefined,
          label: docTitle || 'Untitled',
          metadata: { docType },
        },
        activeFile: activeDocId,
        userSelection: highlightedText.trim() || input.trim() || null,
        safeSummary: buildCoeDocumentSafeSummary(coeDocSnapshot),
        availableActions: COE_DOCUMENT_ACTIONS,
        metadata: {
          ...base.metadata,
          docCreator: coeDocSnapshot,
          pendingCoeSave: pendingCoeSave
            ? { filename: pendingCoeSave.filename, format: pendingCoeSave.format }
            : null,
        },
      }),
      actionHandlers: {
        'doccreator.ask_state': (request, context) => ({
          status: 'success',
          actionId: request.actionId,
          surfaceId: context.surfaceId,
          message: buildCoeDocumentSafeSummary(coeDocSnapshot),
        }),
        'doccreator.cleanup_dictation': (request, context) => {
          prepareCoeDocumentFlow('cleanup_text', request.intent ?? 'Clean up dictated text.', 'COE');
          return {
            status: 'success',
            actionId: request.actionId,
            surfaceId: context.surfaceId,
            message: 'COE prepared a cleanup prompt in Doc Creator.',
          };
        },
        'doccreator.prepare_transcript': (request, context) => {
          prepareCoeDocumentFlow('transcribe_text', request.intent ?? 'Prepare a transcript document.', 'COE');
          return {
            status: 'success',
            actionId: request.actionId,
            surfaceId: context.surfaceId,
            message: 'COE prepared a transcript/document prompt in Doc Creator.',
          };
        },
        'doccreator.prepare_save_document': (request, context) => {
          prepareCoeDocumentFlow('save_document', request.intent ?? 'Save as document.', 'COE');
          return {
            status: request.confirmed === true ? 'success' : 'needs_approval',
            actionId: request.actionId,
            surfaceId: context.surfaceId,
            message: request.confirmed === true
              ? 'COE staged the save/export request. The Doc Creator confirmation button still controls the actual file write.'
              : 'COE needs confirmation before saving or exporting a document.',
            needsApprovalReason: 'Saving or exporting writes a file to disk.',
          };
        },
      },
    });
  }, [
    activeDocId,
    coeDocSnapshot,
    docTitle,
    docType,
    highlightedText,
    input,
    pendingCoeSave,
    prepareCoeDocumentFlow,
  ]);

  useEffect(() => {
    const handleCoeCapabilityHandoff = (event: Event) => {
      const detail = (event as CustomEvent<CoeCapabilityDecisionSummary>).detail;
      if (!detail || detail.path !== 'delegate' || detail.primarySurfaceId !== 'doccreator') return;

      const match = classifyCoeVoiceDocumentRequest(detail.originalUserIntent);
      let kind = match.intent;
      if (detail.taskType === 'transcription' && kind === 'unknown') kind = 'transcribe_text';
      if (detail.taskType === 'document_creation' && kind === 'unknown') kind = 'cleanup_text';
      if (kind === 'read_slowly' || kind === 'spell_text' || kind === 'set_speech_mode') kind = 'cleanup_text';
      prepareCoeDocumentFlow(kind, detail.originalUserIntent, detail.capabilityName ?? 'COE');
    };

    window.addEventListener('coe:capability-handoff', handleCoeCapabilityHandoff);
    return () => window.removeEventListener('coe:capability-handoff', handleCoeCapabilityHandoff);
  }, [prepareCoeDocumentFlow]);

  const handlePolish = async () => {
    if (!content.blocks.length || polishing) return;
    setPolishing(true);
    const systemPrompt = `You are an expert editor reviewing a ${docType} document.
Review the document and suggest improvements:
1. Replace weak language ("responsible for" → "led", "helped with" → "delivered")
2. Make passive voice active
3. Add quantification where missing ("increased sales" → "increased sales by 23%")
4. Ensure consistent formatting

Return the improved document as:
<DOC_UPDATE>{"blocks":[...]}</DOC_UPDATE>
Then briefly explain the key changes made (2-3 sentences).`;

    try {
      const response = await invoke<string>('doc_creator_ai_message', {
        systemPrompt,
        messages: [{ role: 'user', content: `Here is the document to polish:\n${JSON.stringify(content.blocks)}` }],
        modelId: docModelId || null,
      });
      const match = response.match(/<DOC_UPDATE>([\s\S]*?)<\/DOC_UPDATE>/);
      const display = response.replace(/<DOC_UPDATE>[\s\S]*?<\/DOC_UPDATE>/g, '').trim();
      if (match) {
        try {
          const upd = JSON.parse(match[1]);
          if (Array.isArray(upd.blocks)) {
            // Build tracked-change diff — only show blocks that changed
            const newBlocks: DocBlock[] = upd.blocks;
            const diffs: typeof polishDiff = [];
            newBlocks.forEach(nb => {
              const ob = content.blocks.find(b => b.id === nb.id);
              const textOld = JSON.stringify(ob ?? {});
              const textNew = JSON.stringify(nb);
              if (ob && textOld !== textNew) {
                diffs.push({ id: nb.id, old: ob, new: nb, accepted: null });
              }
            });
            if (diffs.length > 0) {
              setPolishDiff(diffs);
              setShowPolishPanel(true);
            } else {
              setContent(prev => ({ ...prev, blocks: newBlocks }));
            }
          }
        } catch {}
      }
      setMessages(prev => [...prev, { role:'assistant', text: `✨ Polish: ${display}` }]);

      // DOC-5-H-4: keyword match if a URL source looks like a job posting
      const jobSource = sources.find(s => s.startsWith('http'));
      if (jobSource) {
        try {
          const kwResp = await invoke<string>('doc_creator_ai_message', {
            systemPrompt: 'You are a resume keyword analyzer. Be concise.',
            messages: [{ role:'user', content: `Job source: ${jobSource}\nResume text: ${content.blocks.map(b => b.text ?? (b.items ?? []).join(' ')).join(' ')}\n\nReturn JSON: {"score":0-100,"matched":["word",...],"missing":["word",...]}` }],
            modelId: docModelId || null,
          });
          const kwJson = kwResp.match(/\{[\s\S]*\}/)?.[0];
          if (kwJson) {
            const kw = JSON.parse(kwJson);
            setKeywordScore(kw);
            setMessages(prev => [...prev, { role:'assistant', text: `📊 Keyword match: ${kw.score}% — ✅ ${kw.matched?.slice(0,5).join(', ')} | ❌ Missing: ${kw.missing?.slice(0,5).join(', ')}` }]);
          }
        } catch {}
      }
    } catch (e: any) { setStatusMsg(String(e)); }
    finally { setPolishing(false); }
  };

  const addSource = async (source: string) => {
    setSources(prev => [...prev, source]);
    // AI auto-summarizes the source and posts a message (DOC-5-G-3)
    setSummarizingSource(true);
    try {
      const isUrl = source.startsWith('http://') || source.startsWith('https://');
      const prompt = isUrl
        ? `I just added this URL as source material: ${source}\nBriefly tell me in one sentence what this source is about and how you'll use it to help write the document.`
        : `I just added this file as source material: ${source}\nAcknowledge it briefly and tell me how you'll use it.`;
      const summary = await invoke<string>('doc_creator_ai_message', {
        systemPrompt: `You are helping write a ${docType} document. Be brief and friendly.`,
        messages: [{ role:'user', content: prompt }],
        modelId: docModelId || null,
      });
      setMessages(prev => [...prev, { role:'assistant', text: summary }]);
    } catch { /* silent — source was added, summary just failed */ }
    finally { setSummarizingSource(false); }
  };

  // ── Facts Vault handlers (DCE-2) ──────────────────────────────────────────

  const loadVault = async (pin: string) => {
    try {
      const facts = await invoke<typeof vaultFacts>('get_facts_vault', { profileId: profile.id, pin });
      setVaultFacts(facts);
      setVaultLoaded(true);
      setVaultPin(pin);
      // DCE-2-7: pre-populate from profile on first load
      if (facts.length === 0) {
        const seed: typeof vaultFacts = [];
        if (profileData.company) seed.push({ id:`v${Date.now()}a`, category:'Clients', label:'Employer', value: profileData.company });
        if (profileData.title)   seed.push({ id:`v${Date.now()}b`, category:'Other',   label:'Role',     value: profileData.title });
        if (profileData.bio)     seed.push({ id:`v${Date.now()}c`, category:'Other',   label:'Bio',      value: profileData.bio });
        if (seed.length > 0) {
          await invoke('save_facts_vault', { profileId: profile.id, pin, facts: seed });
          setVaultFacts(seed);
        }
      }
    } catch (e: any) { setStatusMsg(String(e)); }
  };

  const saveVault = async (updated: typeof vaultFacts) => {
    if (!vaultPin) return;
    try { await invoke('save_facts_vault', { profileId: profile.id, pin: vaultPin, facts: updated }); }
    catch {}
  };

  const removeFact = async (id: string) => {
    const updated = vaultFacts.filter(f => f.id !== id);
    setVaultFacts(updated);
    await saveVault(updated);
  };

  const addFact = async () => {
    if (!newFact.label.trim() || !newFact.value.trim()) return;
    const fact = { id: `v${Date.now()}`, ...newFact };
    const updated = [...vaultFacts, fact];
    setVaultFacts(updated);
    await saveVault(updated);
    setNewFact(prev => ({ ...prev, label: '', value: '' }));
  };

  // ── Style update helpers ──────────────────────────────────────────────────

  const updateStyle = (patch: Partial<DocStyle>) => setContent(prev => ({ ...prev, style: { ...prev.style, ...patch } }));
  const updatePageSetup = (patch: Partial<PageSetup>) => setContent(prev => ({ ...prev, page_setup: { ...prev.page_setup, ...patch } }));

  const ps = PAGE_SIZES[content.style.page_size] ?? PAGE_SIZES.letter;

  // ── Render ────────────────────────────────────────────────────────────────

  const sideInp: React.CSSProperties = { width:'100%', background:'var(--color-bg-input)', color:'var(--color-text-primary)', border:'1px solid var(--color-border)', borderRadius:3, padding:'4px 6px', fontSize:11, boxSizing:'border-box' };

  return (
    <div style={{ display:'flex', flexDirection:'column', height:'100%', background:'var(--color-bg-primary)', color:'var(--color-text-primary)', userSelect:dragging?'none':'auto' }}>

      {/* ── Header ── */}
      <div style={{ padding:'7px 14px', borderBottom:'1px solid var(--color-border)', display:'flex', alignItems:'center', gap:10, flexShrink:0 }}>
        <div style={{ width:30, height:30, borderRadius:'50%', background:profile.avatar_color, display:'flex', alignItems:'center', justifyContent:'center', fontSize:11, fontWeight:700, color:'#fff', flexShrink:0 }}>{profile.initials}</div>
        <input value={docTitle} onChange={e => setDocTitle(e.target.value)}
          style={{ flex:1, background:'transparent', border:'none', color:'var(--color-text-primary)', fontSize:14, fontWeight:600, outline:'none' }} placeholder="Document title…" />
        {statusMsg && <span style={{ fontSize:11, color:'var(--color-text-secondary)' }}>{statusMsg}</span>}
        <div style={{ display:'flex', gap:6, flexShrink:0 }}>
          <Btn onClick={() => setShowDocList(v=>!v)} title="My documents — open, switch, or create a new document"         >📁 {docs.length}</Btn>
          <Btn onClick={() => { loadVersions(); setShowVersions(v=>!v); }} disabled={!activeDocId} title="Version history — view, compare, or restore previous versions">🕐 History</Btn>
          <Btn onClick={() => setShowPlaybookPanel(v=>!v)} title="Playbooks — save or run document setups">📚 Playbooks</Btn>
          <Btn onClick={() => setShowCompanyPanel(v=>!v)} title="Company Standards — link to a company profile for shared branding and standards">🏢 {companyProfile ? companyProfile.company_name.slice(0,10) : 'Company'}</Btn>
          <Btn onClick={() => { if (!showVault) { const pin = window.prompt('Enter PIN to access Facts Vault:'); if (pin) loadVault(pin); } setShowVault(v=>!v); }} title="Facts Vault — your reusable knowledge base injected into every document">🗄 Vault</Btn>
          <Btn onClick={handlePolish} disabled={polishing || !content.blocks.length} title="AI Polish — runs a second AI pass to strengthen language, fix passive voice, and add quantification">✨ Polish</Btn>
          <Btn onClick={() => setShowExportPanel(v=>!v)} disabled={!content.blocks.length} title="Export — save as Word, HTML, Markdown, Plain Text, or Print to PDF">⬇ Export</Btn>
          <Btn onClick={handleSave} disabled={saving} title="Save document with version snapshot — prompts for change notes">{saving?'Saving…':'💾 Save'}</Btn>
          <Btn onClick={() => setFullscreen(v=>!v)} title="Toggle full-screen document preview — hides the left panel">{fullscreen ? '◀ Show Panel' : '⛶ Full Screen'}</Btn>
          <Btn onClick={onLock} title="Lock profile — re-locks without closing the app">🔒</Btn>
        </div>
      </div>

      {/* Export panel */}
      {showExportPanel && (
        <div style={{ borderBottom:'1px solid var(--color-border)', background:'var(--color-bg-surface)', padding:'8px 14px', display:'flex', gap:8, alignItems:'center', flexShrink:0 }}>
          <span style={{ fontSize:11, color:'var(--color-text-secondary)' }}>Export as:</span>
          {[['docx','Word (.docx)'],['html','HTML'],['markdown','Markdown'],['txt','Plain Text'],['print','Print / PDF']].map(([fmt, label]) => (
            <button key={fmt} onClick={() => exportDoc(fmt as any)}
              style={{ fontSize:11, background:'var(--color-bg-elevated)', border:'1px solid var(--color-border)', color:'var(--color-text-primary)', padding:'4px 10px', borderRadius:4, cursor:'pointer' }}>
              {label}
            </button>
          ))}
          <button
            title="Export as HTML and open in Doc Extractor for data extraction"
            onClick={async () => {
              // Export HTML to temp file then navigate to Doc Extractor (DOC-6-5)
              const html = buildHtmlExport(content, docTitle, profileData, profile.avatar_color);
              const tempPath = `${(window as any).__TAURI_INTERNALS__?.metadata?.currentDir ?? ''}doc_creator_export.html`;
              try {
                const { writeTextFile } = await import('@tauri-apps/plugin-fs');
                await writeTextFile(tempPath, html);
                // Navigate to doc extractor
                window.dispatchEvent(new CustomEvent('coe:navigate', { detail: 'docextractor' }));
                setStatusMsg('Exported — open the file in Doc Extractor');
              } catch (e: any) { setStatusMsg(String(e)); }
              setShowExportPanel(false);
            }}
            style={{ fontSize:11, background:'#7c3aed', border:'none', color:'#fff', padding:'4px 10px', borderRadius:4, cursor:'pointer' }}>
            → Doc Extractor
          </button>
          <button onClick={() => setShowExportPanel(false)} style={{ marginLeft:'auto', background:'transparent', border:'none', color:'var(--color-text-secondary)', cursor:'pointer', fontSize:14 }}>×</button>
        </div>
      )}

      {coeDocNotice && (
        <div
          data-testid="doccreator-coe-banner"
          style={{
            borderBottom:'1px solid rgba(245,158,11,0.35)',
            background:'rgba(245,158,11,0.09)',
            padding:'8px 14px',
            display:'flex',
            alignItems:'center',
            gap:10,
            flexShrink:0,
            color:'#f8d38a',
            fontSize:11,
          }}
        >
          <strong style={{ color:'#fbbf24' }}>COE</strong>
          <span style={{ flex:1 }}>{coeDocNotice}</span>
          {pendingCoeSave && (
            <>
              <span title={pendingCoeSave.reason} style={{ color:'#d6bc73' }}>
                Filename: {pendingCoeSave.filename ?? 'ask first'} | Format: {pendingCoeSave.format}
              </span>
              <button
                onClick={async () => {
                  const ok = window.confirm(`Confirm save/export?\n\nFilename: ${pendingCoeSave.filename ?? docTitle}\nFormat: ${pendingCoeSave.format}\n\nThis may write a file to disk.`);
                  if (!ok) return;
                  const fmt = pendingCoeSave.format as CoeDocumentFormat;
                  setPendingCoeSave(null);
                  setCoeDocNotice('COE save/export confirmed. Use the system save dialog to choose the final location.');
                  if (fmt === 'docx' || fmt === 'markdown' || fmt === 'txt' || fmt === 'html' || fmt === 'print') {
                    await exportDoc(fmt);
                  } else {
                    await handleSave();
                  }
                }}
                style={{ background:'#f59e0b', border:'none', color:'#111827', borderRadius:4, padding:'4px 8px', cursor:'pointer', fontSize:11, fontWeight:700 }}
              >
                Confirm save/export
              </button>
            </>
          )}
          <button
            onClick={() => { setCoeDocNotice(''); setPendingCoeSave(null); }}
            style={{ background:'transparent', border:'1px solid rgba(255,255,255,0.16)', color:'#f8d38a', borderRadius:4, padding:'3px 7px', cursor:'pointer', fontSize:11 }}
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Doc list panel */}
      {/* Playbooks panel (DCE-7-1/3/4) */}
      {showPlaybookPanel && (
        <div style={{ borderBottom:'1px solid var(--color-border)', background:'var(--color-bg-surface)', padding:'8px 14px', flexShrink:0 }}>
          <div style={{ display:'flex', alignItems:'center', gap:8, marginBottom:8 }}>
            <span style={{ fontSize:12, fontWeight:600 }}>📚 Playbooks</span>
            <span style={{ fontSize:10, color:'var(--color-text-secondary)' }}>One-click document setups</span>
            <button onClick={() => setShowPlaybookPanel(false)} style={{ marginLeft:'auto', background:'transparent', border:'none', color:'var(--color-text-secondary)', cursor:'pointer', fontSize:14 }}>×</button>
          </div>
          {/* DCE-7-1: Save as Playbook */}
          <div style={{ marginBottom:8 }}>
            <button onClick={async () => {
                const name = window.prompt(`Save current setup as a playbook. Name it:`);
                if (!name) return;
                const sectionStructure = content.blocks.map(b => ({ type: b.type, level: b.level }));
                await invoke('save_doc_playbook', {
                  profileId: profile.id, name, docType,
                  styleJson: JSON.stringify(content.style),
                  sectionStructureJson: JSON.stringify(sectionStructure),
                  sourcePathsJson: JSON.stringify(sources),
                });
                await loadPlaybooks();
                setStatusMsg(`Playbook "${name}" saved`);
                setTimeout(()=>setStatusMsg(''), 2000);
              }}
              style={{ fontSize:11, background:'var(--color-accent)', border:'none', color:'#fff', padding:'4px 12px', borderRadius:4, cursor:'pointer' }}>
              💾 Save Current as Playbook
            </button>
          </div>
          {/* DCE-7-3: Run playbook */}
          <div style={{ display:'flex', flexWrap:'wrap', gap:6 }}>
            {playbooks.length === 0 && <span style={{ fontSize:11, color:'var(--color-text-secondary)' }}>No playbooks saved yet.</span>}
            {playbooks.map(pb => (
              <div key={pb.id} style={{ display:'flex', gap:2 }}>
                <button onClick={() => {
                    try {
                      const style = JSON.parse(pb.style_json);
                      const srcs:string[] = JSON.parse(pb.source_paths_json);
                      setDocType(pb.doc_type);
                      setContent(prev => ({ ...prev, style: { ...prev.style, ...style } }));
                      srcs.forEach(s => setSources(prev => [...new Set([...prev, s])]));
                      setMode('interview');
                      setMessages([{ role:'assistant', text:`Playbook "${pb.name}" loaded. Ready to interview for your ${pb.doc_type}.` }]);
                      setShowPlaybookPanel(false);
                    } catch {}
                  }}
                  style={{ fontSize:11, background:'var(--color-bg-elevated)', border:'1px solid var(--color-border)', color:'var(--color-text-primary)', padding:'3px 10px', borderRadius:'4px 0 0 4px', cursor:'pointer' }}>
                  ▶ {pb.name}
                </button>
                {/* DCE-7-4: Delete */}
                <button onClick={async () => { await invoke('delete_doc_playbook',{playbookId:pb.id}); await loadPlaybooks(); }}
                  style={{ fontSize:11, background:'var(--color-bg-elevated)', border:'1px solid var(--color-border)', borderLeft:'none', color:'#ef4444', padding:'3px 7px', borderRadius:'0 4px 4px 0', cursor:'pointer' }}>×</button>
              </div>
            ))}
          </div>
          {/* DCE-7-5: Export/Import playbook as JSON */}
          <div style={{ display:'flex', gap:6, marginTop:8 }}>
            <button onClick={() => {
                if (playbooks.length === 0) return;
                const json = JSON.stringify(playbooks, null, 2);
                const blob = new Blob([json], { type:'application/json' });
                const url  = URL.createObjectURL(blob);
                const a    = document.createElement('a'); a.href=url; a.download='playbooks.json'; a.click();
                URL.revokeObjectURL(url);
              }}
              disabled={playbooks.length === 0}
              style={{ fontSize:10, background:'transparent', border:'1px solid var(--color-border)', color:'var(--color-text-secondary)', padding:'3px 8px', borderRadius:3, cursor:'pointer', opacity:playbooks.length===0?0.4:1 }}>
              ⬇ Export Playbooks
            </button>
          </div>
        </div>
      )}

      {/* Company Profile panel (DCE-4-1/2) */}
      {showCompanyPanel && (
        <div style={{ borderBottom:'1px solid var(--color-border)', background:'var(--color-bg-surface)', padding:'8px 14px', flexShrink:0 }}>
          <div style={{ display:'flex', alignItems:'center', gap:8, marginBottom:8 }}>
            <span style={{ fontSize:12, fontWeight:600 }}>🏢 Company Standards</span>
            {companyProfile && <span style={{ fontSize:11, color:'#16a34a' }}>✓ Linked: {companyProfile.company_name}</span>}
            <button onClick={() => setShowCompanyPanel(false)} style={{ marginLeft:'auto', background:'transparent', border:'none', color:'var(--color-text-secondary)', cursor:'pointer', fontSize:14 }}>×</button>
          </div>
          <div style={{ display:'flex', gap:8, flexWrap:'wrap', alignItems:'center' }}>
            {companyList.map(cp => cp && (
              <button key={cp.id}
                onClick={async () => {
                  await invoke('link_company_profile', { profileId: profile.id, companyProfileId: cp.id });
                  setCompanyProfile(cp);
                  setContent(prev => ({ ...prev, style: { ...prev.style, accent_color: cp.primary_color }, page_setup: { ...prev.page_setup, footer_text: cp.footer_text ?? prev.page_setup.footer_text } }));
                  setShowCompanyPanel(false);
                }}
                style={{ fontSize:11, padding:'4px 10px', background: companyProfile?.id === cp.id ? 'var(--color-accent)' : 'var(--color-bg-elevated)', color: companyProfile?.id === cp.id ? '#fff' : 'var(--color-text-primary)', border:'1px solid var(--color-border)', borderRadius:4, cursor:'pointer', display:'flex', alignItems:'center', gap:6 }}>
                <div style={{ width:12, height:12, borderRadius:'50%', background: cp.primary_color }} />
                {cp.company_name}
              </button>
            ))}
            <button onClick={async () => {
                const name = window.prompt('Company name:');
                if (!name) return;
                const color = window.prompt('Primary color (hex, e.g. #1e40af):') ?? '#1e40af';
                await invoke<string>('create_company_profile', { companyName:name, primaryColor:color, secondaryColor:'#374151', headerText:null, footerText:null });
                const updated = await invoke<any[]>('list_company_profiles');
                setCompanyList(updated);
                setStatusMsg(`Company "${name}" created`);
                setTimeout(()=>setStatusMsg(''), 2000);
              }}
              style={{ fontSize:11, padding:'4px 10px', background:'transparent', border:'1px dashed var(--color-border)', color:'var(--color-text-secondary)', borderRadius:4, cursor:'pointer' }}>
              + New Company
            </button>
            {companyProfile && (
              <button onClick={async () => {
                  await invoke('link_company_profile', { profileId: profile.id, companyProfileId: null });
                  setCompanyProfile(null);
                  setShowCompanyPanel(false);
                }}
                style={{ fontSize:11, padding:'4px 10px', background:'transparent', border:'1px solid #ef4444', color:'#ef4444', borderRadius:4, cursor:'pointer' }}>
                Unlink
              </button>
            )}
          </div>
        </div>
      )}

      {/* Facts Vault panel (DCE-2-1) */}
      {showVault && (
        <div style={{ borderBottom:'1px solid var(--color-border)', background:'var(--color-bg-surface)', padding:'8px 14px', flexShrink:0, maxHeight:280, overflowY:'auto' }}>
          <div style={{ display:'flex', alignItems:'center', gap:8, marginBottom:8 }}>
            <span style={{ fontSize:12, fontWeight:600 }}>🗄 Facts Vault</span>
            <span style={{ fontSize:10, color:'var(--color-text-secondary)' }}>{vaultFacts.length} facts · auto-injected into every interview</span>
            <button onClick={() => setShowVault(false)} style={{ marginLeft:'auto', background:'transparent', border:'none', color:'var(--color-text-secondary)', cursor:'pointer', fontSize:14 }}>×</button>
          </div>
          {!vaultLoaded ? (
            <div style={{ fontSize:11, color:'var(--color-text-secondary)' }}>Click 🗄 Vault in the header to unlock.</div>
          ) : (
            <>
              {/* Fact chips (DCE-2-5) */}
              <div style={{ display:'flex', flexWrap:'wrap', gap:6, marginBottom:10 }}>
                {vaultFacts.length === 0 && <span style={{ fontSize:11, color:'var(--color-text-secondary)' }}>No facts yet. Add your first one below.</span>}
                {vaultFacts.map(f => (
                  <span key={f.id} style={{ display:'inline-flex', alignItems:'center', gap:4, background:'var(--color-bg-elevated)', border:'1px solid var(--color-border)', borderRadius:20, padding:'2px 10px', fontSize:10 }}>
                    <span style={{ color:'var(--color-text-secondary)', fontSize:9 }}>{f.category}</span>
                    <strong>{f.label}:</strong> {f.value}
                    <button onClick={() => removeFact(f.id)} style={{ background:'none', border:'none', color:'#ef4444', cursor:'pointer', fontSize:12, lineHeight:1, padding:0 }}>×</button>
                  </span>
                ))}
              </div>
              {/* Add new fact */}
              <div style={{ display:'flex', gap:6, flexWrap:'wrap', alignItems:'center' }}>
                <select value={newFact.category} onChange={e => setNewFact(p=>({...p,category:e.target.value}))}
                  style={{ fontSize:10, background:'var(--color-bg-input)', color:'var(--color-text-primary)', border:'1px solid var(--color-border)', borderRadius:3, padding:'3px 6px' }}>
                  {VAULT_CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
                </select>
                <input value={newFact.label} onChange={e => setNewFact(p=>({...p,label:e.target.value}))} placeholder="Label (e.g. Tool)"
                  style={{ fontSize:10, background:'var(--color-bg-input)', color:'var(--color-text-primary)', border:'1px solid var(--color-border)', borderRadius:3, padding:'3px 8px', width:100 }} />
                <input value={newFact.value} onChange={e => setNewFact(p=>({...p,value:e.target.value}))} placeholder="Value (e.g. Fortigate)"
                  style={{ fontSize:10, background:'var(--color-bg-input)', color:'var(--color-text-primary)', border:'1px solid var(--color-border)', borderRadius:3, padding:'3px 8px', width:120 }}
                  onKeyDown={e => { if (e.key === 'Enter') addFact(); }} />
                <button onClick={addFact} disabled={!newFact.label.trim() || !newFact.value.trim()}
                  style={{ fontSize:10, background:'var(--color-accent)', border:'none', color:'#fff', padding:'3px 10px', borderRadius:3, cursor:'pointer' }}>+ Add</button>
              </div>
            </>
          )}
        </div>
      )}

      {showDocList && (
        <div style={{ borderBottom:'1px solid var(--color-border)', background:'var(--color-bg-surface)', padding:'7px 14px', display:'flex', gap:8, flexWrap:'wrap', maxHeight:110, overflowY:'auto', flexShrink:0 }}>
          <button onClick={async () => { const id = await invoke<string>('create_doc_document', { profileId:profile.id, docType, title:docTitle||'Untitled' }); setActiveDocId(id); setContent(DEFAULT_CONTENT); setMessages([{ role:'assistant', text: INTERVIEW_OPENERS[docType]??INTERVIEW_OPENERS['default'] }]); setMode('interview'); setShowDocList(false); await loadDocs(); }}
            style={{ fontSize:11, background:'var(--color-accent)', border:'none', color:'#fff', padding:'4px 10px', borderRadius:4, cursor:'pointer' }}>+ New</button>
          {docs.map(d => (
            <button key={d.id} onClick={async () => { try { const full = await invoke<any>('get_doc_document',{docId:d.id}); setActiveDocId(d.id); setDocTitle(d.title); setDocType(d.doc_type); if(full.content?.blocks) setContent(full.content); setShowDocList(false); } catch {} }}
              style={{ fontSize:11, background:'var(--color-bg-elevated)', border:'1px solid var(--color-border)', color:'var(--color-text-primary)', padding:'4px 10px', borderRadius:4, cursor:'pointer' }}>
              {d.title} <span style={{ color:'var(--color-text-secondary)' }}>v{d.version}</span>
            </button>
          ))}
        </div>
      )}

      {/* Version history panel */}
      {showVersions && (
        <div style={{ borderBottom:'1px solid var(--color-border)', background:'var(--color-bg-surface)', padding:'7px 14px', flexShrink:0 }}>
          <div style={{ fontSize:11, fontWeight:600, marginBottom:6 }}>Version History</div>
          {versions.length === 0 ? <span style={{ fontSize:11, color:'var(--color-text-secondary)' }}>No saved versions yet. Save the document to create your first version.</span> : (
            <div style={{ display:'flex', gap:8, flexWrap:'wrap' }}>
              {versions.map(v => (
                <div key={v.id} style={{ display:'flex', gap:2 }}>
                  <button onClick={() => handleRestoreVersion(v.id)}
                    style={{ fontSize:11, background:'var(--color-bg-elevated)', border:'1px solid var(--color-border)', color:'var(--color-text-primary)', padding:'4px 10px', borderRadius:'4px 0 0 4px', cursor:'pointer' }}>
                    v{v.version_num} — {v.created_at.slice(0,10)} {v.notes ? `(${v.notes})` : ''}
                  </button>
                  <button
                    title="Compare this version with current document"
                    onClick={async () => {
                      try {
                        const restored = await invoke<DocContent>('restore_doc_version', { docId: activeDocId, versionId: v.id });
                        setDiffVersion({ version_num: v.version_num, blocks: restored?.blocks ?? [] });
                      } catch {}
                    }}
                    style={{ fontSize:10, background:'var(--color-bg-elevated)', border:'1px solid var(--color-border)', borderLeft:'none', color:'var(--color-text-secondary)', padding:'4px 6px', borderRadius:'0 4px 4px 0', cursor:'pointer' }}>
                    ⇄
                  </button>
                </div>
              ))}
            </div>
          )}
          {diffVersion && (
            <div style={{ marginTop:10, borderTop:'1px solid var(--color-border)', paddingTop:8 }}>
              <div style={{ display:'flex', justifyContent:'space-between', marginBottom:6 }}>
                <span style={{ fontSize:11, fontWeight:600 }}>Diff: v{diffVersion.version_num} vs current</span>
                <button onClick={() => setDiffVersion(null)} style={{ background:'transparent', border:'none', color:'var(--color-text-secondary)', cursor:'pointer', fontSize:13 }}>×</button>
              </div>
              <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:8, maxHeight:200, overflowY:'auto' }}>
                <div>
                  <div style={{ fontSize:10, fontWeight:600, color:'#ef4444', marginBottom:4 }}>v{diffVersion.version_num}</div>
                  {diffVersion.blocks.map(b => (
                    <div key={b.id} style={{ fontSize:10, padding:'3px 0', borderBottom:'1px solid var(--color-border)', color: content.blocks.find(cb=>cb.id===b.id&&JSON.stringify(cb)!==JSON.stringify(b))?'#ef4444':'var(--color-text-secondary)' }}>
                      {(b.text ?? b.items?.join(' ') ?? b.type)?.slice(0,80)}
                    </div>
                  ))}
                </div>
                <div>
                  <div style={{ fontSize:10, fontWeight:600, color:'#16a34a', marginBottom:4 }}>Current</div>
                  {content.blocks.map(b => (
                    <div key={b.id} style={{ fontSize:10, padding:'3px 0', borderBottom:'1px solid var(--color-border)', color: diffVersion.blocks.find(vb=>vb.id===b.id&&JSON.stringify(vb)!==JSON.stringify(b))?'#16a34a':'var(--color-text-secondary)' }}>
                      {(b.text ?? b.items?.join(' ') ?? b.type)?.slice(0,80)}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Polish tracked-changes panel (DOC-5-H-2/3) */}
      {showPolishPanel && polishDiff.length > 0 && (
        <div style={{ borderBottom:'1px solid var(--color-border)', background:'var(--color-bg-surface)', flexShrink:0 }}>
          <div style={{ padding:'6px 14px', display:'flex', alignItems:'center', gap:10 }}>
            <span style={{ fontSize:12, fontWeight:600 }}>✨ Polish Suggestions ({polishDiff.filter(d=>d.accepted===null).length} pending)</span>
            <button onClick={() => {
                const accepted = polishDiff.filter(d => d.accepted !== false);
                setContent(prev => ({ ...prev, blocks: prev.blocks.map(b => { const d = accepted.find(x => x.id === b.id); return d ? d.new : b; }) }));
                setShowPolishPanel(false); setPolishDiff([]);
              }}
              style={{ fontSize:11, background:'#16a34a', border:'none', color:'#fff', padding:'3px 10px', borderRadius:4, cursor:'pointer' }}>
              ✅ Accept All
            </button>
            <button onClick={() => { setShowPolishPanel(false); setPolishDiff([]); }}
              style={{ fontSize:11, background:'transparent', border:'1px solid var(--color-border)', color:'var(--color-text-secondary)', padding:'3px 10px', borderRadius:4, cursor:'pointer' }}>
              ✗ Reject All
            </button>
          </div>
          <div style={{ maxHeight:180, overflowY:'auto', padding:'0 14px 8px' }}>
            {polishDiff.map((d, i) => (
              <div key={d.id} style={{ display:'flex', gap:8, alignItems:'flex-start', padding:'6px 0', borderBottom:'1px solid var(--color-border)', opacity:d.accepted!==null?0.5:1 }}>
                <div style={{ flex:1 }}>
                  <div style={{ fontSize:10, color:'#ef4444', textDecoration:'line-through', marginBottom:2 }}>{(d.old.text ?? d.old.items?.join(' ') ?? '')?.slice(0,100)}</div>
                  <div style={{ fontSize:10, color:'#16a34a' }}>{(d.new.text ?? d.new.items?.join(' ') ?? '')?.slice(0,100)}</div>
                </div>
                <div style={{ display:'flex', gap:4, flexShrink:0 }}>
                  <button onClick={() => { setPolishDiff(prev => prev.map((x,j)=>j===i?{...x,accepted:true}:x)); setContent(prev=>({...prev,blocks:prev.blocks.map(b=>b.id===d.id?d.new:b)})); }}
                    disabled={d.accepted!==null}
                    style={{ fontSize:10, background:'#16a34a', border:'none', color:'#fff', padding:'2px 7px', borderRadius:3, cursor:'pointer' }}>✓</button>
                  <button onClick={() => setPolishDiff(prev => prev.map((x,j)=>j===i?{...x,accepted:false}:x))}
                    disabled={d.accepted!==null}
                    style={{ fontSize:10, background:'#ef4444', border:'none', color:'#fff', padding:'2px 7px', borderRadius:3, cursor:'pointer' }}>✗</button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Main content */}
      <div style={{ display:'flex', flex:1, overflow:'hidden' }}>

        {/* ── Left pane ── */}
        {!fullscreen && <div style={{ width:leftWidth, minWidth:240, display:'flex', flexDirection:'column', borderRight:'1px solid var(--color-border)', overflow:'hidden', flexShrink:0 }}>

          {/* Doc type + mode */}
          <div style={{ padding:'8px 10px', borderBottom:'1px solid var(--color-border)', flexShrink:0 }}>
            <div style={{ fontSize:10, color:'var(--color-text-secondary)', marginBottom:3 }}>Document Type</div>
            <select value={docType} onChange={e => {
              const newType = e.target.value;
              setDocType(newType);
              setMessages([]);
              setMode('interview');
              // DCE-3-1: check for prior documents of this type
              const prior = docs.filter(d => d.doc_type === newType);
              if (prior.length > 0) {
                setPreviousDocsOfType(prior);
                setShowPreviousPrompt(true);
              } else {
                setShowPreviousPrompt(false);
              }
            }}
              style={{ width:'100%', background:'var(--color-bg-input)', color:'var(--color-text-primary)', border:'1px solid var(--color-border)', borderRadius:3, padding:'4px 6px', fontSize:11 }}>
              {DOC_TYPES.map(g => <optgroup key={g.group} label={g.group}>{g.types.map(t => <option key={t} value={t}>{t}</option>)}</optgroup>)}
            </select>

            {/* DCE-3-1: Use Previous Document prompt */}
            {showPreviousPrompt && previousDocsOfType.length > 0 && (
              <div style={{ marginTop:8, padding:'8px 10px', background:'rgba(59,130,246,.1)', border:'1px solid rgba(59,130,246,.3)', borderRadius:6 }}>
                <div style={{ fontSize:11, fontWeight:600, color:'#3b82f6', marginBottom:6 }}>
                  I found {previousDocsOfType.length} previous {docType}{previousDocsOfType.length > 1 ? 's' : ''}. How would you like to start?
                </div>
                <div style={{ display:'flex', gap:5, flexWrap:'wrap' }}>
                  {/* DCE-3-2: Start Fresh */}
                  <button onClick={() => setShowPreviousPrompt(false)}
                    style={{ fontSize:10, padding:'4px 8px', background:'var(--color-bg-elevated)', border:'1px solid var(--color-border)', color:'var(--color-text-primary)', borderRadius:3, cursor:'pointer' }}>
                    🆕 Start Fresh
                  </button>
                  {/* DCE-3-4: Use Previous Style */}
                  <button onClick={async () => {
                      const last = previousDocsOfType[0];
                      try { const full = await invoke<any>('get_doc_document',{docId:last.id}); if(full.content?.style) setContent(prev=>({...prev,style:{...DEFAULT_STYLE,...full.content.style}})); } catch {}
                      setShowPreviousPrompt(false);
                    }}
                    style={{ fontSize:10, padding:'4px 8px', background:'var(--color-bg-elevated)', border:'1px solid var(--color-border)', color:'var(--color-text-primary)', borderRadius:3, cursor:'pointer' }}>
                    🎨 Use Previous Style
                  </button>
                  {/* DCE-3-3: Use Previous Structure */}
                  <button onClick={async () => {
                      const last = previousDocsOfType[0];
                      try {
                        const full = await invoke<any>('get_doc_document',{docId:last.id});
                        if (full.content?.blocks) {
                          // Keep block types/structure but clear text content
                          const skeleton = (full.content.blocks as DocBlock[]).map(b => ({ ...b, text:'', items:[], id:`new_${Date.now()}_${b.id}` }));
                          setContent(prev => ({ ...prev, blocks: skeleton }));
                        }
                      } catch {}
                      setShowPreviousPrompt(false);
                      // DCE-3-6: interview shortening — ask only what's new
                      setMessages([{ role:'assistant', text:`I've loaded the structure from your last ${docType}. Tell me what's changed or different since then, and I'll fill in the updated content.` }]);
                    }}
                    style={{ fontSize:10, padding:'4px 8px', background:'var(--color-bg-elevated)', border:'1px solid var(--color-border)', color:'var(--color-text-primary)', borderRadius:3, cursor:'pointer' }}>
                    🏗 Use Previous Structure
                  </button>
                  {/* DCE-3-5: Clone Last */}
                  <button onClick={async () => {
                      const last = previousDocsOfType[0];
                      try {
                        const full = await invoke<any>('get_doc_document',{docId:last.id});
                        if (full.content) setContent(full.content);
                        setDocTitle(last.title + ' (copy)');
                        setMode('refinement');
                      } catch {}
                      setShowPreviousPrompt(false);
                      // DCE-3-7: "what changed?" prompt
                      const dateStr = previousDocsOfType[0].updated_at?.slice(0,10);
                      setMessages([{ role:'assistant', text:`I've cloned your ${docType} from ${dateStr ?? 'last time'}. What has changed since then? Tell me and I'll update the relevant sections.` }]);
                    }}
                    style={{ fontSize:10, padding:'4px 8px', background:'var(--color-accent)', border:'none', color:'#fff', borderRadius:3, cursor:'pointer' }}>
                    📋 Clone Last
                  </button>
                </div>
              </div>
            )}

            {/* DCE-1-3/1-5: Profile completeness hints */}
            {(() => {
              const { score, missing } = computeCompleteness(profileData);
              const typeHints: Record<string, string[]> = {
                'Resume / CV':        ['bio', 'linkedin', 'title'],
                'Cover Letter':       ['bio', 'linkedin', 'title'],
                'Network Topology':   ['company', 'department', 'site_code'],
                'Server Rack Diagram':['company', 'department'],
                'Floor Plan / Site Map':['company', 'address'],
              };
              const relevantMissing = (typeHints[docType] ?? []).filter(f => !profileData[f] || !(profileData[f] as string).trim());
              if (score < 60) {
                return (
                  <div style={{ marginTop:6, padding:'6px 8px', background:'rgba(245,158,11,.12)', border:'1px solid rgba(245,158,11,.3)', borderRadius:4, fontSize:10 }}>
                    <div style={{ color:'#f59e0b', fontWeight:600, marginBottom:2 }}>Profile {score}% complete</div>
                    <div style={{ color:'var(--color-text-secondary)' }}>Add {missing.slice(0,3).join(', ')} to improve results.</div>
                  </div>
                );
              }
              if (relevantMissing.length > 0) {
                return (
                  <div style={{ marginTop:6, padding:'5px 8px', background:'rgba(59,130,246,.08)', border:'1px solid rgba(59,130,246,.25)', borderRadius:4, fontSize:10 }}>
                    <span style={{ color:'#3b82f6' }}>💡 For {docType}: add {relevantMissing.join(', ')} to your profile for better results.</span>
                  </div>
                );
              }
              return null;
            })()}

            {/* DCE-9-4: Pattern detected notifications */}
            {detectedPatterns.map((p, i) => (
              <div key={i} style={{ marginTop:4, padding:'5px 8px', background:'rgba(139,92,246,.1)', border:'1px solid rgba(139,92,246,.3)', borderRadius:4, fontSize:10, display:'flex', alignItems:'center', gap:6 }}>
                <span style={{ color:'#8b5cf6' }}>🧠</span>
                <span style={{ flex:1, color:'var(--color-text-secondary)' }}>{p.description}</span>
                <button
                  onClick={() => {
                    if (p.pattern_type === 'style') {
                      const fontMatch = p.value.match(/^(.+)$/);
                      if (fontMatch) updateStyle({ font_family: fontMatch[1] });
                    }
                    setDetectedPatterns(prev => prev.filter((_, j) => j !== i));
                  }}
                  style={{ fontSize:9, padding:'1px 5px', background:'#8b5cf6', border:'none', color:'#fff', borderRadius:3, cursor:'pointer' }}>
                  Apply
                </button>
                <button onClick={() => setDetectedPatterns(prev => prev.filter((_, j) => j !== i))}
                  style={{ background:'transparent', border:'none', color:'var(--color-text-secondary)', cursor:'pointer', fontSize:11 }}>×</button>
              </div>
            ))}

            {/* Interview / Refinement toggle + Regenerate */}
            <div style={{ display:'flex', gap:4, marginTop:6 }}>
              {(['interview','refinement'] as const).map(m => (
                <button key={m} onClick={() => setMode(m)}
                  style={{ flex:1, padding:'4px', fontSize:10, background:mode===m?'var(--color-accent)':'var(--color-bg-elevated)', color:mode===m?'#fff':'var(--color-text-secondary)', border:'1px solid var(--color-border)', borderRadius:3, cursor:'pointer' }}>
                  {m === 'interview' ? '💬 Interview' : '✏️ Refine'}
                </button>
              ))}
              <button
                onClick={() => {
                  setContent({ blocks:[], style:content.style, page_setup:content.page_setup });
                  setMessages([{ role:'assistant', text: INTERVIEW_OPENERS[docType] ?? INTERVIEW_OPENERS['default'] }]);
                  setMode('interview');
                  setInterviewStep(0);
                  setEditingBlockId(null);
                }}
                disabled={content.blocks.length === 0}
                title="Regenerate entire document — restart interview from scratch using same profile"
                style={{ padding:'4px 6px', fontSize:10, background:'transparent', border:'1px solid var(--color-border)', color:'var(--color-text-secondary)', borderRadius:3, cursor:'pointer', opacity:content.blocks.length===0?0.4:1 }}>
                🔄
              </button>
            </div>
            {mode === 'interview' && (
              <div style={{ marginTop:4 }}>
                <div style={{ fontSize:10, color:'var(--color-text-secondary)' }}>
                  AI asks questions, document builds live. Press "Refine" when done.
                </div>
                {interviewStep > 0 && (
                  <div style={{ marginTop:4, display:'flex', alignItems:'center', gap:6 }}>
                    <div style={{ flex:1, height:3, background:'var(--color-border)', borderRadius:2, overflow:'hidden' }}>
                      <div style={{ height:'100%', width:`${Math.min(100, interviewStep * 12.5)}%`, background:'var(--color-accent)', transition:'width .4s' }} />
                    </div>
                    <span style={{ fontSize:9, color:'var(--color-text-secondary)', whiteSpace:'nowrap' }}>Q {interviewStep}</span>
                  </div>
                )}
              </div>
            )}
            {mode === 'refinement' && (
              <div style={{ fontSize:10, color:'var(--color-accent)', marginTop:4 }}>
                Highlight text in the preview → click "Edit this" to refine that section.
              </div>
            )}
          </div>

          {/* Style panel (collapsible) */}
          <div style={{ flexShrink:0, borderBottom:'1px solid var(--color-border)' }}>
            <button onClick={() => setShowStylePanel(v=>!v)}
              style={{ width:'100%', padding:'6px 10px', background:'transparent', border:'none', color:'var(--color-text-secondary)', cursor:'pointer', fontSize:10, textAlign:'left', display:'flex', justifyContent:'space-between' }}>
              🎨 Style & Page Setup <span>{showStylePanel?'▲':'▼'}</span>
            </button>
            {showStylePanel && (
              <div style={{ padding:'0 10px 10px', display:'flex', flexDirection:'column', gap:6 }}>
                <StyleRow label="Tone">
                  <select value={content.style.tone} onChange={e => updateStyle({ tone: e.target.value })} style={sideInp}>
                    {TONES.map(t => <option key={t} value={t}>{t}</option>)}
                  </select>
                </StyleRow>
                <StyleRow label="Body Font">
                  <select value={content.style.font_family} onChange={e => updateStyle({ font_family: e.target.value })} style={sideInp}>
                    {BODY_FONTS.map(f => <option key={f} value={f}>{f}</option>)}
                  </select>
                </StyleRow>
                <StyleRow label="Body Size">
                  <input type="number" min={9} max={14} value={content.style.font_size} onChange={e => updateStyle({ font_size: +e.target.value })} style={{ ...sideInp, width:54 }} />
                </StyleRow>
                <StyleRow label="Heading Font">
                  <select value={content.style.heading_font} onChange={e => updateStyle({ heading_font: e.target.value })} style={sideInp}>
                    {HEADING_FONTS.map(f => <option key={f} value={f}>{f}</option>)}
                  </select>
                </StyleRow>
                <StyleRow label="Line Spacing">
                  <select value={content.style.line_spacing} onChange={e => updateStyle({ line_spacing: +e.target.value })} style={sideInp}>
                    {[['1','Single'],['1.15','1.15'],['1.5','1.5'],['2','Double']].map(([v,l]) => <option key={v} value={v}>{l}</option>)}
                  </select>
                </StyleRow>
                <StyleRow label="Page Size">
                  <select value={content.style.page_size} onChange={e => updateStyle({ page_size: e.target.value })} style={sideInp}>
                    {Object.entries(PAGE_SIZES).map(([k,v]) => <option key={k} value={k}>{v.label}</option>)}
                  </select>
                </StyleRow>
                <StyleRow label="Margins">
                  <select value={`${content.style.margin_left}`} onChange={e => { const v=+e.target.value; updateStyle({ margin_top:v, margin_bottom:v, margin_left:v, margin_right:v }); }} style={sideInp}>
                    <option value="36">Narrow (0.375")</option>
                    <option value="54">Narrow (0.5")</option>
                    <option value="72">Normal (0.75")</option>
                    <option value="96">Wide (1")</option>
                    <option value="144">Extra Wide (1.5")</option>
                  </select>
                </StyleRow>
                <StyleRow label="Accent Color">
                  <div style={{ display:'flex', gap:4 }}>
                    {ACCENT_COLORS.map(c => (
                      <button key={c} onClick={() => updateStyle({ accent_color: c })}
                        style={{ width:20, height:20, borderRadius:'50%', background:c, border:c===content.style.accent_color?'2px solid #fff':'2px solid transparent', cursor:'pointer' }} />
                    ))}
                  </div>
                </StyleRow>
                {/* Apply style — AI reformats document */}
                <button
                  onClick={() => {
                    const styleDesc = `Font: ${content.style.font_family} ${content.style.font_size}pt, Heading: ${content.style.heading_font} ${content.style.heading_size}pt, Spacing: ${content.style.line_spacing}, Tone: ${content.style.tone}`;
                    setInput(`Reformat the entire document to use these style settings: ${styleDesc}. Keep all content exactly the same, only adjust formatting and tone.`);
                    setTimeout(() => (document.querySelector('.doc-chat-input') as HTMLElement)?.focus(), 50);
                    setMode('refinement');
                  }}
                  disabled={content.blocks.length === 0}
                  style={{ width:'100%', marginTop:6, padding:'5px', background:'var(--color-accent)', border:'none', color:'#fff', borderRadius:3, cursor:'pointer', fontSize:10, opacity:content.blocks.length===0?0.4:1 }}>
                  Apply Style (AI Reformat)
                </button>
                {/* Page setup */}
                <div style={{ borderTop:'1px solid var(--color-border)', paddingTop:6, marginTop:8 }}>
                  <div style={{ fontSize:10, color:'var(--color-text-secondary)', marginBottom:4 }}>Page Setup</div>
                  <StyleRow label="Watermark">
                    <input value={content.page_setup.watermark_text??''} onChange={e => updatePageSetup({ watermark_text: e.target.value })} placeholder="DRAFT / CONFIDENTIAL" style={sideInp} />
                  </StyleRow>
                  <StyleRow label="Page #">
                    <select value={content.page_setup.page_numbers??'none'} onChange={e => updatePageSetup({ page_numbers: e.target.value as any })} style={sideInp}>
                      {[['none','None'],['1','1'],['Page 1','Page 1'],['1 of N','1 of N'],['Page 1 of N','Page 1 of N']].map(([v,l]) => <option key={v} value={v}>{l}</option>)}
                    </select>
                  </StyleRow>
                  <StyleRow label="Footer">
                    <input value={content.page_setup.footer_text ?? `${profileData.email ?? ''} | ${profileData.phone ?? ''}`}
                      onChange={e => updatePageSetup({ footer_text: e.target.value })} style={sideInp} />
                  </StyleRow>
                </div>
                {/* Text & highlight color + quick insert (DOC-5-D-5/6) */}
                <div style={{ borderTop:'1px solid var(--color-border)', paddingTop:6, marginTop:6 }}>
                  <div style={{ fontSize:10, color:'var(--color-text-secondary)', marginBottom:4 }}>Text & Highlight</div>
                  <div style={{ display:'flex', gap:6, alignItems:'center', marginBottom:6 }}>
                    <StyleRow label="Heading color">
                      <input type="color" value={content.style.accent_color} onChange={e => updateStyle({ accent_color: e.target.value })}
                        style={{ width:36, height:22, border:'1px solid var(--color-border)', borderRadius:3, cursor:'pointer' }} />
                    </StyleRow>
                  </div>
                  <div style={{ fontSize:10, color:'var(--color-text-secondary)', marginBottom:4 }}>Quick Insert</div>
                  <div style={{ display:'flex', gap:4, flexWrap:'wrap' }}>
                    <button onClick={() => setContent(prev => ({ ...prev, blocks: [...prev.blocks, { id:`d_${Date.now()}`, type:'divider' as const }] }))}
                      style={{ padding:'3px 8px', fontSize:10, background:'var(--color-bg-elevated)', border:'1px solid var(--color-border)', color:'var(--color-text-primary)', borderRadius:3, cursor:'pointer' }}
                      title="Insert horizontal rule">— Rule</button>
                    <button onClick={() => setContent(prev => ({ ...prev, blocks: [...prev.blocks, { id:`s_${Date.now()}`, type:'spacer' as const }] }))}
                      style={{ padding:'3px 8px', fontSize:10, background:'var(--color-bg-elevated)', border:'1px solid var(--color-border)', color:'var(--color-text-primary)', borderRadius:3, cursor:'pointer' }}
                      title="Insert vertical space">↕ Space</button>
                    <button onClick={() => setContent(prev => ({ ...prev, blocks: [...prev.blocks, { id:`pg_${Date.now()}`, type:'divider' as const }] }))}
                      style={{ padding:'3px 8px', fontSize:10, background:'var(--color-bg-elevated)', border:'1px solid var(--color-border)', color:'var(--color-text-primary)', borderRadius:3, cursor:'pointer' }}
                      title="Insert page break marker">⏎ Page Break</button>
                    <button onClick={async () => {
                        const path = await open({ title:'Insert Image', filters:[{ name:'Images', extensions:['png','jpg','jpeg','webp','gif'] }], multiple:false }) as string|null;
                        if (!path) return;
                        const { convertFileSrc } = await import('@tauri-apps/api/core');
                        const src = convertFileSrc(path);
                        const caption = path.split(/[/\\]/).pop() ?? '';
                        setContent(prev => ({ ...prev, blocks: [...prev.blocks, { id:`img_${Date.now()}`, type:'image' as const, image_src:src, image_caption:caption, image_align:'center' as const }] }));
                      }}
                      style={{ padding:'3px 8px', fontSize:10, background:'var(--color-bg-elevated)', border:'1px solid var(--color-border)', color:'var(--color-text-primary)', borderRadius:3, cursor:'pointer' }}
                      title="Insert image from disk">🖼 Image</button>
                    <button onClick={async () => {
                        try {
                          // Fetch signature from profile — ask for PIN first via prompt
                          const pin = window.prompt('Enter your PIN to insert signature:');
                          if (!pin) return;
                          const b64 = await invoke<string|null>('get_doc_signature', { profileId: profile.id, pin });
                          const today = new Date().toLocaleDateString();
                          setContent(prev => ({ ...prev, blocks: [...prev.blocks, {
                            id:`sig_${Date.now()}`, type:'signature' as const,
                            signature_b64: b64 ?? undefined,
                            signature_name: `${profileData.first_name} ${profileData.last_name}`,
                            signature_date: today,
                          }]}));
                        } catch (e: any) { setStatusMsg(String(e)); }
                      }}
                      style={{ padding:'3px 8px', fontSize:10, background:'var(--color-bg-elevated)', border:'1px solid var(--color-border)', color:'var(--color-text-primary)', borderRadius:3, cursor:'pointer' }}
                      title="Insert your digital signature from profile">✍ Signature</button>
                    <button onClick={async () => {
                        const url = window.prompt('URL or text for QR code:');
                        if (!url) return;
                        try {
                          const QRCode = (await import('qrcode')).default;
                          const dataUrl = await QRCode.toDataURL(url, { width: 200, margin: 1 });
                          setContent(prev => ({ ...prev, blocks: [...prev.blocks, {
                            id:`qr_${Date.now()}`, type:'image' as const,
                            image_src: dataUrl,
                            image_caption: url.length > 40 ? url.slice(0,40)+'…' : url,
                            image_align: 'center' as const,
                          }]}));
                        } catch (e: any) { setStatusMsg(String(e)); }
                      }}
                      style={{ padding:'3px 8px', fontSize:10, background:'var(--color-bg-elevated)', border:'1px solid var(--color-border)', color:'var(--color-text-primary)', borderRadius:3, cursor:'pointer' }}
                      title="Insert QR code — generates a scannable QR from any URL or text">⬛ QR Code</button>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Source material zone */}
          <div style={{ padding:'6px 10px', borderBottom:'1px solid var(--color-border)', flexShrink:0 }}>
            <div style={{ display:'flex', alignItems:'center', marginBottom:3 }}>
              <span style={{ fontSize:10, color:'var(--color-text-secondary)', flex:1 }}>Source Material</span>
              {/* DCE-5-5: Manage Sources button */}
              <button onClick={async () => {
                  if (!typeSourcesLoaded) {
                    const pin = window.prompt('Enter PIN to manage saved sources:');
                    if (!pin) return;
                    try {
                      const ts = await invoke<Record<string,string[]>>('get_type_sources', { profileId: profile.id, pin });
                      setTypeSources(ts); setTypeSourcesPin(pin); setTypeSourcesLoaded(true);
                    } catch (e: any) { setStatusMsg(String(e)); return; }
                  }
                  // Toggle current sources into/out of type sources
                  const current = typeSources[docType] ?? [];
                  const updated = sources.length > 0 ? [...new Set([...current, ...sources])] : current;
                  const newMap = { ...typeSources, [docType]: updated };
                  setTypeSources(newMap);
                  await invoke('save_type_sources', { profileId: profile.id, pin: typeSourcesPin, sourcesJson: JSON.stringify(newMap) });
                  setStatusMsg(`Saved ${updated.length} sources for ${docType}`);
                  setTimeout(()=>setStatusMsg(''), 2000);
                }}
                style={{ fontSize:9, padding:'1px 6px', background:'transparent', border:'1px solid var(--color-border)', color:'var(--color-text-secondary)', borderRadius:3, cursor:'pointer' }}
                title="Save current sources as defaults for this document type">
                💾 Save for {docType.split(' / ')[0].slice(0,10)}
              </button>
            </div>
            <div style={{ display:'flex', gap:4, marginBottom:4 }}>
              <input value={urlInput} onChange={e => setUrlInput(e.target.value)} placeholder="Paste a URL or job posting link…"
                style={{ ...sideInp, flex:1 }}
                onKeyDown={e => { if (e.key==='Enter' && urlInput.trim()) { addSource(urlInput.trim()); setUrlInput(''); } }} />
              <button onClick={() => { if (urlInput.trim()) { addSource(urlInput.trim()); setUrlInput(''); } }}
                style={{ background:'var(--color-accent)', border:'none', color:'#fff', borderRadius:3, padding:'0 8px', cursor:'pointer', fontSize:12 }}>+</button>
            </div>
            <div onDrop={e => { e.preventDefault(); Array.from(e.dataTransfer.files).forEach(f => addSource(f.name)); }}
              onDragOver={e => e.preventDefault()}
              onClick={async () => { const p = await open({ multiple:false }) as string|null; if(p) addSource(p.split(/[/\\]/).pop()??p); }}
              style={{ border:'1px dashed var(--color-border)', borderRadius:3, padding:'4px 6px', minHeight:26, fontSize:10, color:'var(--color-text-secondary)', cursor:'pointer' }}>
              {sources.length === 0 ? 'Drop files here or click to browse…'
                : sources.map((s, i) => (
                  <span key={i} style={{ display:'inline-flex', alignItems:'center', gap:2, background:'var(--color-bg-elevated)', border:'1px solid var(--color-border)', borderRadius:3, padding:'1px 5px', margin:'1px', fontSize:9 }}>
                    {s.length>22?s.slice(0,22)+'…':s}
                    <button onClick={ev => { ev.stopPropagation(); setSources(prev=>prev.filter((_,j)=>j!==i)); }}
                      style={{ background:'none', border:'none', color:'#ef4444', cursor:'pointer', padding:0, fontSize:11, lineHeight:1 }}>×</button>
                  </span>
                ))}
            </div>
          </div>

          {/* Chat */}
          <div style={{ flex:1, display:'flex', flexDirection:'column', overflow:'hidden' }}>
            <div style={{ flex:1, overflowY:'auto', padding:'8px 10px', display:'flex', flexDirection:'column', gap:8 }}>
              {messages.map((m, i) => {
                // DCE-6-3: render "💡 Used for:" lines in distinct style
                const lines = m.text.split('\n');
                const hasUsedFor = m.role === 'assistant' && lines.some(l => l.startsWith('💡 Used for:'));
                return (
                  <div key={i} style={{ alignSelf:m.role==='user'?'flex-end':'flex-start', maxWidth:'92%' }}>
                    <div style={{
                      background:m.role==='user'?'var(--color-accent)':'var(--color-bg-elevated)',
                      color:m.role==='user'?'#fff':'var(--color-text-primary)',
                      padding:'7px 9px', borderRadius:m.role==='user'?'10px 10px 2px 10px':'10px 10px 10px 2px',
                      fontSize:11, lineHeight:1.5 }}>
                      {hasUsedFor ? lines.map((line, li) =>
                        line.startsWith('💡 Used for:')
                          ? <div key={li} style={{ fontSize:9, color:'rgba(255,255,255,0.55)', fontStyle:'italic', marginTop:4 }}>{line}</div>
                          : <div key={li}>{line}</div>
                      ) : m.text}
                    </div>
                    {/* DCE-6-4: Skip — already in profile button for interview questions */}
                    {m.role === 'assistant' && mode === 'interview' && i === messages.length - 1 && vaultFacts.length > 0 && (
                      <div style={{ display:'flex', gap:4, marginTop:3 }}>
                        <button
                          onClick={() => {
                            setInput('Skip — this is already in my profile.');
                            setTimeout(handleSend, 50);
                          }}
                          style={{ fontSize:9, padding:'2px 7px', background:'transparent', border:'1px solid rgba(255,255,255,0.2)', color:'rgba(255,255,255,0.5)', borderRadius:10, cursor:'pointer' }}>
                          ✓ Already in my profile — skip
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
              {sending && <div style={{ alignSelf:'flex-start', background:'var(--color-bg-elevated)', padding:'7px 10px', borderRadius:'10px 10px 10px 2px', fontSize:11, color:'var(--color-text-secondary)' }}>Thinking…</div>}
              <div ref={chatEndRef} />
            </div>
            {/* Model selector — native <select> so it renders outside overflow:hidden boundaries */}
            <div style={{ padding:'4px 10px 0', borderTop:'1px solid var(--color-border)', display:'flex', alignItems:'center', gap:6, flexShrink:0 }}>
              <span style={{ fontSize:10, color:'var(--color-text-secondary)', whiteSpace:'nowrap', flexShrink:0 }}>AI Model:</span>
              {docModels.length === 0 ? (
                <div style={{ flex:1, fontSize:10, color:'#f59e0b', display:'flex', alignItems:'center', gap:4 }}>
                  <span>⚠ No models added.</span>
                  <a
                    href="#"
                    onClick={e => { e.preventDefault(); window.dispatchEvent(new CustomEvent('nav:goto', { detail: { tab: 'settings', section: 'local-llm' } })); }}
                    style={{ color:'#60a5fa', textDecoration:'underline', cursor:'pointer' }}
                  >
                    Settings → Local LLM
                  </a>
                  <span>to add models.</span>
                </div>
              ) : (
                <select
                  value={docModelId}
                  onChange={e => setDocModelId(e.target.value)}
                  style={{ flex:1, background:'var(--color-bg-input)', color:'var(--color-text-primary)', border:'1px solid var(--color-border)', borderRadius:4, padding:'2px 4px', fontSize:11, cursor:'pointer' }}
                >
                  {docModels.map(m => (
                    <option key={m.id} value={m.id}>
                      {(['ollama','llama_cpp','lm_studio','vllm'] as string[]).includes(m.provider_type)
                        ? `⚡ ${m.display_name}`
                        : `☁ ${m.display_name}`}
                    </option>
                  ))}
                </select>
              )}
            </div>
            <div style={{ padding:'6px 10px', display:'flex', gap:5, flexShrink:0 }}>
              <textarea className="doc-chat-input" value={input} onChange={e => setInput(e.target.value)}
                onKeyDown={e => { if(e.key==='Enter' && !e.shiftKey) { e.preventDefault(); handleSend(); } }}
                placeholder={mode==='interview'?'Answer the question… (Enter to send)':'Describe the change you want… (Enter to send)'}
                style={{ flex:1, background:'var(--color-bg-input)', color:'var(--color-text-primary)', border:'1px solid var(--color-border)', borderRadius:5, padding:'6px 8px', fontSize:11, resize:'none', height:52, lineHeight:1.4 }} />
              {mode === 'interview' && (
                <button onClick={() => { setInput('Skip this question, move to the next.'); setTimeout(handleSend, 50); }}
                  disabled={sending}
                  title="Skip this question — leave this section blank for now"
                  style={{ padding:'0 8px', background:'transparent', border:'1px solid var(--color-border)', color:'var(--color-text-secondary)', borderRadius:5, cursor:'pointer', fontSize:10, whiteSpace:'nowrap' }}>
                  Skip ⏭
                </button>
              )}
              <button onClick={toggleVoice}
                title="Voice input — click to speak your answer"
                style={{ padding:'0 10px', background:isVoice?'#ef4444':'var(--color-bg-elevated)', border:'1px solid var(--color-border)', color:isVoice?'#fff':'var(--color-text-primary)', borderRadius:5, cursor:'pointer', fontSize:14 }}>
                {isVoice ? '⏹' : '🎤'}
              </button>
              <button onClick={handleSend} disabled={!input.trim()||sending}
                style={{ padding:'0 12px', background:'var(--color-accent)', border:'none', color:'#fff', borderRadius:5, cursor:'pointer', fontSize:15, opacity:(!input.trim()||sending)?0.5:1 }}>↑</button>
            </div>
          </div>
        </div>}

        {/* Drag handle — hidden in fullscreen */}
        {!fullscreen && <div onMouseDown={startDrag}
          style={{ width:4, cursor:'col-resize', background:'transparent', flexShrink:0 }}
          onMouseEnter={e=>(e.currentTarget.style.background='var(--color-accent)')}
          onMouseLeave={e=>(e.currentTarget.style.background='transparent')} />}

        {/* ── Right pane — document preview OR schematic canvas ── */}
        {SCHEMATIC_TYPES.has(docType) ? (
          <div style={{ flex:1, overflow:'hidden', display:'flex', flexDirection:'column' }}>
            <SchematicCanvas
              subtype={docType}
              profileData={profileData}
              data={{ ...schematicData, subtype: docType, header: { ...schematicData.header, company: profileData.company??'', author:`${profileData.first_name} ${profileData.last_name}`, drawing_title: docTitle } }}
              onDataChange={d => setSchematicData(d)}
            />
          </div>
        ) : (
          <div style={{ flex:1, overflow:'auto', background:'#2a2a2a', display:'flex', justifyContent:'center', padding:'20px 16px', position:'relative' }}
            onMouseUp={handleDocMouseUp}>

            {/* Refinement bubble */}
            {bubblePos && mode==='refinement' && (
              <button onClick={handleBubbleClick}
                style={{ position:'absolute', left:bubblePos.x + parseInt(ps.w.toString())/2 - 60, top:bubblePos.y + 20, zIndex:999,
                  background:'var(--color-accent)', color:'#fff', border:'none', borderRadius:20, padding:'5px 12px', fontSize:11, cursor:'pointer', boxShadow:'0 2px 8px rgba(0,0,0,.4)', whiteSpace:'nowrap' }}>
                ✏️ Edit this
              </button>
            )}

            {/* Document */}
            <div ref={docPreviewRef} style={{ position:'relative' }}>
              <DocPage
                content={content} title={docTitle} profileData={profileData} pageW={ps.w} pageH={ps.h}
                editingBlockId={editingBlockId}
                onBlockClick={(id, type) => {
                  setEditingBlockId(id);
                  setMode('refinement');
                  const block = content.blocks.find(b => b.id === id);
                  const preview = block?.text?.slice(0,80) ?? block?.chart_title ?? (block?.table_headers?.join(', ')) ?? type;
                  setInput(`[Editing ${type} block: "${preview}"] `);
                  const el = document.querySelector('.doc-chat-input') as HTMLTextAreaElement;
                  el?.focus();
                }}
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

// ── Style row helper ──────────────────────────────────────────────────────────

const StyleRow: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div style={{ display:'flex', alignItems:'center', gap:6 }}>
    <span style={{ fontSize:10, color:'var(--color-text-secondary)', width:72, flexShrink:0 }}>{label}</span>
    <div style={{ flex:1 }}>{children}</div>
  </div>
);

// ── Simple button ─────────────────────────────────────────────────────────────

const Btn: React.FC<{ onClick(): void; disabled?: boolean; title?: string; children: React.ReactNode }> = ({ onClick, disabled, title, children }) => (
  <button onClick={onClick} disabled={disabled} title={title}
    style={{ fontSize:11, background:'var(--color-bg-elevated)', border:'1px solid var(--color-border)', color:'var(--color-text-primary)', padding:'4px 9px', borderRadius:4, cursor:disabled?'default':'pointer', opacity:disabled?0.5:1, whiteSpace:'nowrap' }}>
    {children}
  </button>
);

// ── Document Page ─────────────────────────────────────────────────────────────

const DocPage: React.FC<{
  content: DocContent; title: string;
  profileData: Record<string,string>; pageW: number; pageH: number;
  onBlockClick?: (blockId: string, type: string) => void;
  editingBlockId?: string | null;
}> = ({ content, profileData, pageW, pageH, onBlockClick, editingBlockId }) => {
  const s   = content.style;
  const ps  = content.page_setup;
  const mt  = s.margin_top, mb = s.margin_bottom, ml = s.margin_left, mr = s.margin_right;

  return (
    <div style={{ width:pageW, minHeight:pageH, background:'#fff', color:'#000', fontFamily:s.font_family,
      fontSize:s.font_size, lineHeight:s.line_spacing,
      padding:`${mt}px ${mr}px ${mb}px ${ml}px`,
      boxShadow:'0 4px 24px rgba(0,0,0,.4)', boxSizing:'border-box', position:'relative' }}>

      {/* Watermark */}
      {ps.watermark_text && (
        <div style={{ position:'absolute', inset:0, display:'flex', alignItems:'center', justifyContent:'center', pointerEvents:'none', zIndex:0 }}>
          <div style={{ fontSize:72, fontWeight:900, color:`rgba(0,0,0,${ps.watermark_opacity??0.07})`, transform:ps.watermark_diagonal!==false?'rotate(-45deg)':'none', whiteSpace:'nowrap', letterSpacing:8 }}>
            {ps.watermark_text}
          </div>
        </div>
      )}

      <div style={{ position:'relative', zIndex:1 }}>
        {/* Profile header */}
        <div style={{ marginBottom:20, paddingBottom:14, borderBottom:`2.5px solid ${s.accent_color}` }}>
          <h1 style={{ margin:'0 0 3px 0', fontSize:s.heading_size+6, fontWeight:700, color:s.accent_color, fontFamily:s.heading_font }}>
            {profileData.first_name} {profileData.last_name}
          </h1>
          {profileData.title && <div style={{ fontSize:s.font_size+2, color:'#555', marginBottom:3 }}>
            {profileData.title}{profileData.company?` — ${profileData.company}`:''}
          </div>}
          <div style={{ fontSize:s.font_size-1, color:'#777', display:'flex', gap:16, flexWrap:'wrap' }}>
            {profileData.email && <span>{profileData.email}</span>}
            {profileData.phone && <span>{profileData.phone}</span>}
            {profileData.city && <span>{profileData.city}{profileData.state?`, ${profileData.state}`:''}</span>}
          </div>
        </div>

        {/* Blocks */}
        {content.blocks.length === 0 ? (
          <div style={{ textAlign:'center', marginTop:40, userSelect:'none' }}>
            <div style={{ fontSize:36, marginBottom:12 }}>📄</div>
            <div style={{ color:'#999', fontSize:14, fontWeight:600, marginBottom:6 }}>Your document will appear here</div>
            <div style={{ color:'#bbb', fontSize:12 }}>Answer the AI's questions in the chat panel on the left.<br/>The document builds live as you talk.</div>
            <div style={{ marginTop:16, fontSize:11, color:'#888' }}>
              💡 Tip: Select a document type to get a tailored interview. Use <strong>Voice 🎤</strong> to answer hands-free.
            </div>
          </div>
        ) : (
          content.blocks.map(b => (
            <div key={b.id}
              onClick={() => onBlockClick?.(b.id, b.type)}
              style={{ outline: editingBlockId===b.id ? '2px solid #f59e0b' : 'none', outlineOffset:2, cursor: onBlockClick ? 'pointer' : 'default', borderRadius:2 }}>
              <BlockRenderer block={b} style={s} />
            </div>
          ))
        )}

        {/* Footer */}
        {ps.footer_text && (
          <div style={{ marginTop:24, paddingTop:8, borderTop:'1px solid #eee', fontSize:s.font_size-2, color:'#999', textAlign:'center' }}>
            {ps.footer_text}
            {ps.page_numbers && ps.page_numbers !== 'none' && <span style={{ marginLeft:16 }}>{ps.page_numbers === '1' ? '1' : ps.page_numbers === 'Page 1' ? 'Page 1' : ps.page_numbers}</span>}
          </div>
        )}
      </div>
    </div>
  );
};

// ── Block renderer ────────────────────────────────────────────────────────────

const CHART_COLORS = ['#3b82f6','#8b5cf6','#10b981','#f59e0b','#ef4444','#6366f1','#14b8a6','#ec4899'];

const BlockRenderer: React.FC<{ block: DocBlock; style: DocStyle }> = ({ block, style: s }) => {
  const blockProps: Record<string, unknown> = { 'data-block-id': block.id };

  switch (block.type) {
    case 'heading':
      return React.createElement(`h${block.level??2}`, {
        ...blockProps,
        style: { color: block.level===1?s.accent_color:'#333', margin:`${block.level===1?16:12}px 0 5px 0`,
          fontSize: block.level===1?s.heading_size:block.level===2?s.heading_size-2:s.font_size+1,
          fontFamily: s.heading_font, fontWeight:700 }
      }, block.text);

    case 'paragraph':
      return <p {...blockProps} style={{ margin:'0 0 9px 0', fontSize:s.font_size, lineHeight:s.line_spacing, color:'#222' }}>{block.text}</p>;

    case 'bullet_list':
      return <ul {...blockProps} style={{ margin:'0 0 9px 0', paddingLeft:20 }}>
        {(block.items??[]).map((item, i) => <li key={i} style={{ fontSize:s.font_size, lineHeight:s.line_spacing, color:'#222', marginBottom:2 }}>{item}</li>)}
      </ul>;

    case 'numbered_list':
      return <ol {...blockProps} style={{ margin:'0 0 9px 0', paddingLeft:20 }}>
        {(block.items??[]).map((item, i) => <li key={i} style={{ fontSize:s.font_size, lineHeight:s.line_spacing, color:'#222', marginBottom:2 }}>{item}</li>)}
      </ol>;

    case 'table': {
      const ts = block.table_style ?? 'striped';
      return (
        <div {...blockProps} style={{ margin:'0 0 12px 0', overflowX:'auto' }}>
          <table style={{ width:'100%', borderCollapse:'collapse', fontSize:s.font_size-1 }}>
            {block.table_headers && block.table_headers.length > 0 && (
              <thead>
                <tr>{block.table_headers.map((h,i) => (
                  <th key={i} style={{ padding:'6px 10px', textAlign:'left', background:s.accent_color, color:'#fff', fontWeight:600, borderBottom:`2px solid ${s.accent_color}`, fontSize:s.font_size-1 }}>{h}</th>
                ))}</tr>
              </thead>
            )}
            <tbody>
              {(block.table_rows??[]).map((row, ri) => (
                <tr key={ri} style={{ background: ts==='striped' && ri%2===1 ? '#f9f9f9' : '#fff' }}>
                  {row.map((cell, ci) => (
                    <td key={ci} style={{ padding:'5px 10px', borderBottom: ts==='bordered'?'1px solid #ddd':'1px solid #eee', color:'#333', fontSize:s.font_size-1 }}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }

    case 'chart': {
      const data = block.chart_data ?? [];
      return (
        <div {...blockProps} style={{ margin:'0 0 16px 0' }}>
          {block.chart_title && <div style={{ fontSize:s.font_size, fontWeight:600, color:'#444', marginBottom:6, textAlign:'center' }}>{block.chart_title}</div>}
          <ResponsiveContainer width="100%" height={180}>
            {block.chart_type === 'pie' ? (
              <PieChart>
                <Pie data={data} dataKey="value" nameKey="name" cx="50%" cy="50%" outerRadius={70} label>
                  {data.map((_, i) => <Cell key={i} fill={CHART_COLORS[i % CHART_COLORS.length]} />)}
                </Pie>
                <Tooltip />
              </PieChart>
            ) : block.chart_type === 'line' ? (
              <LineChart data={data}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="name" tick={{ fontSize:10 }} />
                <YAxis tick={{ fontSize:10 }} />
                <Tooltip />
                <Line type="monotone" dataKey="value" stroke={s.accent_color} strokeWidth={2} />
              </LineChart>
            ) : (
              <BarChart data={data}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="name" tick={{ fontSize:10 }} />
                <YAxis tick={{ fontSize:10 }} />
                <Tooltip />
                <Bar dataKey="value" fill={s.accent_color} />
              </BarChart>
            )}
          </ResponsiveContainer>
        </div>
      );
    }

    case 'image':
      return (
        <div {...blockProps} style={{ margin:'0 0 12px 0', textAlign: block.image_align==='center'?'center':block.image_align==='right'?'right':'left' }}>
          <img src={block.image_src} alt={block.image_caption??''} style={{ maxWidth:'100%', borderRadius:3 }} />
          {block.image_caption && <div style={{ fontSize:s.font_size-2, color:'#888', fontStyle:'italic', marginTop:3 }}>{block.image_caption}</div>}
        </div>
      );

    case 'signature':
      return (
        <div {...blockProps} style={{ margin:'16px 0 8px 0' }}>
          {block.signature_b64 && <img src={`data:image/png;base64,${block.signature_b64}`} alt="Signature" style={{ maxWidth:240, maxHeight:80, display:'block' }} />}
          <div style={{ width:240, borderTop:'1px solid #555', paddingTop:4, marginTop:4, fontSize:s.font_size-1, color:'#555' }}>
            {block.signature_name && <div style={{ fontWeight:600 }}>{block.signature_name}</div>}
            {block.signature_date && <div>{block.signature_date}</div>}
          </div>
        </div>
      );

    case 'mermaid':
      return <MermaidBlock key={block.id} code={block.mermaid_code ?? ''} title={block.mermaid_title} blockProps={blockProps} />;

    case 'divider':
      return <hr {...blockProps} style={{ border:'none', borderTop:'1px solid #ddd', margin:'12px 0' }} />;

    case 'spacer':
      return <div {...blockProps} style={{ height:14 }} />;

    default:
      return null;
  }
};

// ── Mermaid diagram block ─────────────────────────────────────────────────────

const MermaidBlock: React.FC<{ code: string; title?: string; blockProps: Record<string, unknown> }> = ({ code, title, blockProps }) => {
  const [svg, setSvg]   = useState('');
  const [error, setErr] = useState('');
  const [editing, setEditing] = useState(false);
  const [editCode, setEditCode] = useState(code);

  useLayoutEffect(() => {
    if (!code.trim()) return;
    let cancelled = false;
    import('mermaid').then(m => {
      // securityLevel: strict required - mermaid_code is AI model output
      m.default.initialize({ startOnLoad: false, theme: 'default', securityLevel: 'strict' });
      m.default.render(`mmd_${Date.now()}`, code)
        .then(({ svg: s }) => { if (!cancelled) setSvg(s); setErr(''); })
        .catch(e => { if (!cancelled) setErr(String(e)); });
    });
    return () => { cancelled = true; };
  }, [code]);

  return (
    <div {...blockProps} style={{ margin:'0 0 14px 0' }}>
      {title && <div style={{ fontSize:12, fontWeight:600, color:'#444', marginBottom:6, textAlign:'center' }}>{title}</div>}
      {error
        ? <div style={{ padding:8, background:'#fff3cd', border:'1px solid #ffc107', borderRadius:3, fontSize:11, color:'#856404' }}>Diagram error: {error}<br/><code style={{ fontSize:10 }}>{code}</code></div>
        // Input source: SVG output from Mermaid.js (securityLevel: strict). DOMPurify adds a second sanitization pass.
        : svg ? <div dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(svg, { USE_PROFILES: { svg: true, svgFilters: true } }) }} style={{ textAlign:'center' }} />
              : <div style={{ padding:16, textAlign:'center', color:'#aaa', fontSize:11 }}>Rendering diagram…</div>
      }
      {editing ? (
        <textarea value={editCode} onChange={e => setEditCode(e.target.value)}
          style={{ width:'100%', fontFamily:'monospace', fontSize:11, border:'1px solid #ccc', borderRadius:3, padding:6, marginTop:4, height:80, resize:'vertical', boxSizing:'border-box' }} />
      ) : null}
      <div style={{ display:'flex', gap:6, marginTop:4, justifyContent:'flex-end' }}>
        <button onClick={() => setEditing(v => !v)}
          style={{ fontSize:9, padding:'2px 6px', background:'transparent', border:'1px solid #ccc', borderRadius:3, cursor:'pointer', color:'#666' }}>
          {editing ? 'Close' : '✏️ Edit code'}
        </button>
      </div>
    </div>
  );
};

// ── Export helpers ────────────────────────────────────────────────────────────

function buildHtmlExport(content: DocContent, title: string, profileData: Record<string,string>, accentColor: string): string {
  const s = content.style;
  const blocksHtml = content.blocks.map(b => {
    switch (b.type) {
      case 'heading': return `<h${b.level??2} style="color:${b.level===1?s.accent_color:'#333'}">${b.text??''}</h${b.level??2}>`;
      case 'paragraph': return `<p>${b.text??''}</p>`;
      case 'bullet_list': return `<ul>${(b.items??[]).map(i=>`<li>${i}</li>`).join('')}</ul>`;
      case 'numbered_list': return `<ol>${(b.items??[]).map(i=>`<li>${i}</li>`).join('')}</ol>`;
      case 'table': return `<table border="1" cellpadding="6"><thead><tr>${(b.table_headers??[]).map(h=>`<th>${h}</th>`).join('')}</tr></thead><tbody>${(b.table_rows??[]).map(r=>`<tr>${r.map(c=>`<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
      case 'divider': return '<hr/>';
      default: return '';
    }
  }).join('\n');

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><title>${title}</title>
<style>
  body { font-family:${s.font_family},serif; font-size:${s.font_size}pt; line-height:${s.line_spacing}; margin:72px; color:#000; }
  h1 { color:${s.accent_color}; font-family:${s.heading_font}; font-size:${s.heading_size+6}pt; }
  h2 { color:#333; font-family:${s.heading_font}; font-size:${s.heading_size}pt; }
  h3 { color:#333; font-family:${s.heading_font}; font-size:${s.font_size+1}pt; }
  table { border-collapse:collapse; width:100%; margin:12px 0; }
  th { background:${s.accent_color}; color:#fff; padding:6px 10px; }
  td { padding:5px 10px; border:1px solid #ddd; }
</style></head><body>
<h1>${profileData.first_name} ${profileData.last_name}</h1>
<p>${profileData.title??''}${profileData.company?` — ${profileData.company}`:''}</p>
<p>${[profileData.email, profileData.phone, profileData.city].filter(Boolean).join(' | ')}</p>
<hr style="border:2px solid ${accentColor}; margin:14px 0"/>
${blocksHtml}
</body></html>`;
}

function buildMarkdownExport(content: DocContent, title: string): string {
  const lines: string[] = [`# ${title}\n`];
  for (const b of content.blocks) {
    switch (b.type) {
      case 'heading': lines.push(`${'#'.repeat(b.level??2)} ${b.text??''}\n`); break;
      case 'paragraph': lines.push(`${b.text??''}\n`); break;
      case 'bullet_list': (b.items??[]).forEach(i => lines.push(`- ${i}`)); lines.push(''); break;
      case 'numbered_list': (b.items??[]).forEach((i,idx) => lines.push(`${idx+1}. ${i}`)); lines.push(''); break;
      case 'table':
        if (b.table_headers?.length) {
          lines.push(`| ${b.table_headers.join(' | ')} |`);
          lines.push(`| ${b.table_headers.map(()=>'---').join(' | ')} |`);
          (b.table_rows??[]).forEach(r => lines.push(`| ${r.join(' | ')} |`));
          lines.push('');
        }
        break;
      case 'divider': lines.push('---\n'); break;
    }
  }
  return lines.join('\n');
}

function buildPlainTextExport(content: DocContent, title: string): string {
  const lines: string[] = [title.toUpperCase(), '='.repeat(title.length), ''];
  for (const b of content.blocks) {
    switch (b.type) {
      case 'heading': lines.push(`\n${b.text??''}\n${'-'.repeat((b.text??'').length)}`); break;
      case 'paragraph': lines.push(b.text??''); break;
      case 'bullet_list': (b.items??[]).forEach(i => lines.push(`  • ${i}`)); lines.push(''); break;
      case 'numbered_list': (b.items??[]).forEach((i,idx) => lines.push(`  ${idx+1}. ${i}`)); lines.push(''); break;
      case 'table':
        if (b.table_headers?.length) {
          lines.push(b.table_headers.join('\t'));
          (b.table_rows??[]).forEach(r => lines.push(r.join('\t')));
          lines.push('');
        }
        break;
      case 'divider': lines.push('---'); break;
    }
  }
  return lines.join('\n');
}

export default DocCreatorWorkspace;
