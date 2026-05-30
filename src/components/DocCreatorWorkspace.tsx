// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * DocCreatorWorkspace.tsx — Doc / Schematic Creator
 * ==================================================
 * Multi-profile PIN-protected workspace for AI-driven document creation.
 * Profile selection → PIN auth → workspace with AI interview + live preview.
 */

import React, { useState, useEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';

// ── Types ─────────────────────────────────────────────────────────────────────

interface ProfileTile {
  id: string;
  display_name: string;
  initials: string;
  avatar_color: string;
  avatar_path?: string;
  is_locked: boolean;
  created_at: string;
}

interface DocSummary {
  id: string;
  profile_id: string;
  doc_type: string;
  title: string;
  version: number;
  updated_at: string;
}

interface DocContent {
  blocks: DocBlock[];
  style: DocStyle;
}

interface DocBlock {
  id: string;
  type: 'heading' | 'paragraph' | 'bullet_list' | 'numbered_list' | 'divider' | 'spacer';
  text?: string;
  items?: string[];
  level?: 1 | 2 | 3;
}

interface DocStyle {
  font_family: string;
  font_size: number;
  line_spacing: number;
  margin_top: number;
  margin_bottom: number;
  margin_left: number;
  margin_right: number;
  page_size: string;
  accent_color: string;
}

const DEFAULT_STYLE: DocStyle = {
  font_family: 'Georgia',
  font_size: 11,
  line_spacing: 1.5,
  margin_top: 72, margin_bottom: 72,
  margin_left: 72, margin_right: 72,
  page_size: 'letter',
  accent_color: '#1e40af',
};

const DOC_TYPES = [
  { group: 'Professional', types: ['Resume / CV', 'Cover Letter', 'Reference Letter', 'Recommendation Letter', 'Professional Bio'] },
  { group: 'Business', types: ['Business Proposal', 'Project Brief', 'Business Plan', 'Meeting Notes', 'Press Release', 'Invoice', 'NDA', 'Statement of Work', 'RFP Response'] },
  { group: 'Personal', types: ['Personal Letter', 'Postcard', 'Flyer', 'Certificate', 'Guide / How-To', 'Report'] },
  { group: 'Technical / IT', types: ['SOP', 'Technical Report', 'Network Documentation', 'Schematic'] },
  { group: 'Schematics', types: ['Server Rack Diagram', 'Network Topology', 'Floor Plan / Site Map', 'Electrical Panel', 'Cable Run Diagram', 'Process Flow / Plant Floor', 'Org Chart'] },
];

const INTERVIEW_OPENERS: Record<string, string> = {
  'Resume / CV': "Let's build your resume. Tell me about your most recent position — what was your title and what did you accomplish there?",
  'Cover Letter': "I'll write your cover letter. What position are you applying for, and what company?",
  'Business Proposal': "What problem does this proposal solve, and who is the client?",
  'SOP': "What process are we documenting? Walk me through it step by step.",
  'Meeting Notes': "What was the meeting about, and who attended?",
  'Invoice': "Who is this invoice for, and what services or products are you billing?",
  'NDA': "Who are the two parties in this NDA, and what information needs to be protected?",
  'Project Brief': "What is the project, and what problem does it solve?",
  'default': "What would you like to create? Tell me about this document and I'll help you build it.",
};

const AVATAR_COLORS = ['#3b82f6','#8b5cf6','#ec4899','#f59e0b','#10b981','#ef4444','#6366f1','#14b8a6'];

// ── Main component ─────────────────────────────────────────────────────────────

type Screen = 'profiles' | 'create-profile' | 'pin-entry' | 'workspace';

export const DocCreatorWorkspace: React.FC = () => {
  const [screen, setScreen] = useState<Screen>('profiles');
  const [profiles, setProfiles] = useState<ProfileTile[]>([]);
  const [selectedProfile, setSelectedProfile] = useState<ProfileTile | null>(null);
  const [unlockedData, setUnlockedData] = useState<Record<string, string> | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => { loadProfiles(); }, []);

  const loadProfiles = async () => {
    try { setProfiles(await invoke<ProfileTile[]>('list_doc_profiles')); }
    catch {}
  };

  if (screen === 'profiles') {
    return <ProfileSelectScreen
      profiles={profiles}
      onSelect={p => { setSelectedProfile(p); setScreen('pin-entry'); setError(''); }}
      onCreate={() => { setSelectedProfile(null); setScreen('create-profile'); setError(''); }}
    />;
  }

  if (screen === 'create-profile') {
    return <CreateProfileScreen
      onCreated={() => { loadProfiles(); setScreen('profiles'); }}
      onBack={() => setScreen('profiles')}
    />;
  }

  if (screen === 'pin-entry' && selectedProfile) {
    return <PinEntryScreen
      profile={selectedProfile}
      error={error}
      loading={loading}
      onSubmit={async (pin) => {
        setLoading(true); setError('');
        try {
          const data = await invoke<Record<string, string>>('unlock_doc_profile', {
            profileId: selectedProfile.id, pin,
          });
          setUnlockedData(data);
          setScreen('workspace');
        } catch (e: any) {
          setError(String(e));
        } finally { setLoading(false); }
      }}
      onBack={() => { setScreen('profiles'); setError(''); }}
    />;
  }

  if (screen === 'workspace' && selectedProfile && unlockedData) {
    return <WorkspaceScreen
      profile={selectedProfile}
      profileData={unlockedData}
      onLock={() => { setUnlockedData(null); setScreen('profiles'); }}
    />;
  }

  return null;
};

// ── Profile Select Screen ─────────────────────────────────────────────────────

const ProfileSelectScreen: React.FC<{
  profiles: ProfileTile[];
  onSelect: (p: ProfileTile) => void;
  onCreate: () => void;
}> = ({ profiles, onSelect, onCreate }) => (
  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100%', gap: 32, background: 'var(--color-bg-primary)', color: 'var(--color-text-primary)' }}>
    <div style={{ textAlign: 'center' }}>
      <h2 style={{ margin: '0 0 4px 0', fontSize: 24 }}>Doc / Schematic Creator</h2>
      <p style={{ margin: 0, color: 'var(--color-text-secondary)', fontSize: 14 }}>
        {profiles.length === 0 ? 'Create a profile to get started.' : 'Select your profile to continue.'}
      </p>
    </div>

    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, justifyContent: 'center', maxWidth: 600 }}>
      {profiles.map(p => (
        <button
          key={p.id}
          onClick={() => onSelect(p)}
          style={{ width: 130, padding: '20px 12px', background: 'var(--color-bg-surface)', border: '1px solid var(--color-border)', borderRadius: 12, cursor: 'pointer', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, color: 'var(--color-text-primary)', transition: 'border-color .15s' }}
          onMouseEnter={e => (e.currentTarget.style.borderColor = p.avatar_color)}
          onMouseLeave={e => (e.currentTarget.style.borderColor = 'var(--color-border)')}
        >
          <div style={{ width: 56, height: 56, borderRadius: '50%', background: p.avatar_color, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 20, fontWeight: 700, color: '#fff' }}>
            {p.initials}
          </div>
          <div style={{ fontSize: 13, fontWeight: 600, textAlign: 'center', lineHeight: 1.3 }}>{p.display_name}</div>
          {p.is_locked && <div style={{ fontSize: 10, color: '#f59e0b' }}>🔒 Temporarily locked</div>}
        </button>
      ))}

      <button
        onClick={onCreate}
        style={{ width: 130, padding: '20px 12px', background: 'transparent', border: '2px dashed var(--color-border)', borderRadius: 12, cursor: 'pointer', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, color: 'var(--color-text-secondary)' }}
      >
        <div style={{ width: 56, height: 56, borderRadius: '50%', border: '2px dashed var(--color-border)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 28 }}>+</div>
        <div style={{ fontSize: 13 }}>Add Profile</div>
      </button>
    </div>
  </div>
);

// ── Create Profile Screen ─────────────────────────────────────────────────────

const CreateProfileScreen: React.FC<{ onCreated: () => void; onBack: () => void }> = ({ onCreated, onBack }) => {
  const [step, setStep] = useState(1);
  const [fields, setFields] = useState<Record<string, string>>({
    first_name: '', last_name: '', title: '', company: '', phone: '', email: '',
    address: '', city: '', state: '', zip: '', country: 'United States',
    department: '', website: '', linkedin: '', bio: '',
  });
  const [avatarColor, setAvatarColor] = useState(AVATAR_COLORS[0]);
  const [pin, setPin] = useState('');
  const [pinConfirm, setPinConfirm] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const f = (k: string) => fields[k] ?? '';
  const set = (k: string, v: string) => setFields(prev => ({ ...prev, [k]: v }));

  const inputStyle: React.CSSProperties = {
    width: '100%', background: 'var(--color-bg-input)', color: 'var(--color-text-primary)',
    border: '1px solid var(--color-border)', borderRadius: 4, padding: '7px 10px', fontSize: 13,
    boxSizing: 'border-box',
  };

  const labelStyle: React.CSSProperties = { fontSize: 12, color: 'var(--color-text-secondary)', marginBottom: 3, display: 'block' };

  const handleFinish = async () => {
    if (pin.length !== 6 || !/^\d{6}$/.test(pin)) { setError('PIN must be exactly 6 digits.'); return; }
    if (pin !== pinConfirm) { setError('PINs do not match.'); return; }
    if (!f('first_name') && !f('last_name')) { setError('Enter at least a first or last name.'); return; }

    setSaving(true); setError('');
    try {
      await invoke('create_doc_profile', {
        profileData: fields,
        pin,
        avatarColor,
        avatarPath: null,
      });
      onCreated();
    } catch (e: any) { setError(String(e)); }
    finally { setSaving(false); }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100%', background: 'var(--color-bg-primary)', color: 'var(--color-text-primary)', padding: 24 }}>
      <div style={{ width: '100%', maxWidth: 480, background: 'var(--color-bg-surface)', border: '1px solid var(--color-border)', borderRadius: 12, padding: 28 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 24 }}>
          <button onClick={onBack} style={{ background: 'transparent', border: 'none', color: 'var(--color-text-secondary)', cursor: 'pointer', fontSize: 20, lineHeight: 1 }}>←</button>
          <h3 style={{ margin: 0, fontSize: 18 }}>Create Profile — Step {step} of 3</h3>
        </div>

        {/* Step indicator */}
        <div style={{ display: 'flex', gap: 8, marginBottom: 24 }}>
          {[1,2,3].map(s => (
            <div key={s} style={{ flex: 1, height: 4, borderRadius: 2, background: s <= step ? 'var(--color-accent)' : 'var(--color-border)' }} />
          ))}
        </div>

        {error && <div style={{ background: 'rgba(239,68,68,.15)', border: '1px solid #ef4444', borderRadius: 6, padding: '8px 12px', fontSize: 12, color: '#ef4444', marginBottom: 16 }}>{error}</div>}

        {step === 1 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ display: 'flex', gap: 12 }}>
              <div style={{ flex: 1 }}><label style={labelStyle}>First Name *</label><input style={inputStyle} value={f('first_name')} onChange={e => set('first_name', e.target.value)} /></div>
              <div style={{ flex: 1 }}><label style={labelStyle}>Last Name *</label><input style={inputStyle} value={f('last_name')} onChange={e => set('last_name', e.target.value)} /></div>
            </div>
            <div><label style={labelStyle}>Title / Role</label><input style={inputStyle} placeholder="e.g. Senior Network Engineer" value={f('title')} onChange={e => set('title', e.target.value)} /></div>
            <div><label style={labelStyle}>Company</label><input style={inputStyle} value={f('company')} onChange={e => set('company', e.target.value)} /></div>
            <div style={{ display: 'flex', gap: 12 }}>
              <div style={{ flex: 1 }}><label style={labelStyle}>Phone</label><input style={inputStyle} value={f('phone')} onChange={e => set('phone', e.target.value)} /></div>
              <div style={{ flex: 1 }}><label style={labelStyle}>Email</label><input style={inputStyle} type="email" value={f('email')} onChange={e => set('email', e.target.value)} /></div>
            </div>
            <div><label style={labelStyle}>Address</label><input style={inputStyle} value={f('address')} onChange={e => set('address', e.target.value)} /></div>
            <div style={{ display: 'flex', gap: 8 }}>
              <div style={{ flex: 2 }}><label style={labelStyle}>City</label><input style={inputStyle} value={f('city')} onChange={e => set('city', e.target.value)} /></div>
              <div style={{ flex: 1 }}><label style={labelStyle}>State</label><input style={inputStyle} value={f('state')} onChange={e => set('state', e.target.value)} /></div>
              <div style={{ flex: 1 }}><label style={labelStyle}>Zip</label><input style={inputStyle} value={f('zip')} onChange={e => set('zip', e.target.value)} /></div>
            </div>
            <div><label style={labelStyle}>Country</label><input style={inputStyle} value={f('country')} onChange={e => set('country', e.target.value)} /></div>
          </div>
        )}

        {step === 2 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div><label style={labelStyle}>Department</label><input style={inputStyle} value={f('department')} onChange={e => set('department', e.target.value)} /></div>
            <div><label style={labelStyle}>Website</label><input style={inputStyle} placeholder="https://" value={f('website')} onChange={e => set('website', e.target.value)} /></div>
            <div><label style={labelStyle}>LinkedIn URL</label><input style={inputStyle} placeholder="https://linkedin.com/in/..." value={f('linkedin')} onChange={e => set('linkedin', e.target.value)} /></div>
            <div><label style={labelStyle}>Professional Bio (short paragraph)</label>
              <textarea style={{ ...inputStyle, height: 90, resize: 'vertical' }} placeholder="A brief introduction used in bios and cover letters…" value={f('bio')} onChange={e => set('bio', e.target.value)} />
            </div>
            <div>
              <label style={labelStyle}>Avatar Color</label>
              <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
                {AVATAR_COLORS.map(c => (
                  <button key={c} onClick={() => setAvatarColor(c)}
                    style={{ width: 32, height: 32, borderRadius: '50%', background: c, border: c === avatarColor ? '3px solid #fff' : '3px solid transparent', cursor: 'pointer', outline: c === avatarColor ? `2px solid ${c}` : 'none' }}
                  />
                ))}
              </div>
              <div style={{ marginTop: 12, display: 'flex', alignItems: 'center', gap: 10 }}>
                <div style={{ width: 48, height: 48, borderRadius: '50%', background: avatarColor, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 18, fontWeight: 700, color: '#fff' }}>
                  {(f('first_name')[0] ?? '?').toUpperCase()}{(f('last_name')[0] ?? '').toUpperCase()}
                </div>
                <span style={{ fontSize: 13 }}>{f('first_name')} {f('last_name')}</span>
              </div>
            </div>
          </div>
        )}

        {step === 3 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <p style={{ margin: 0, fontSize: 13, color: 'var(--color-text-secondary)' }}>
              Set a 6-digit PIN to protect your profile. This PIN is required to access your documents.
            </p>
            <div>
              <label style={labelStyle}>PIN (6 digits)</label>
              <PinInput value={pin} onChange={setPin} />
            </div>
            <div>
              <label style={labelStyle}>Confirm PIN</label>
              <PinInput value={pinConfirm} onChange={setPinConfirm} />
            </div>
          </div>
        )}

        <div style={{ display: 'flex', gap: 10, marginTop: 24 }}>
          {step > 1 && (
            <button onClick={() => setStep(s => s - 1)}
              style={{ flex: 1, padding: '10px', background: 'transparent', border: '1px solid var(--color-border)', color: 'var(--color-text-primary)', borderRadius: 6, cursor: 'pointer', fontSize: 13 }}>
              Back
            </button>
          )}
          {step < 3 ? (
            <button onClick={() => setStep(s => s + 1)}
              style={{ flex: 1, padding: '10px', background: 'var(--color-accent)', border: 'none', color: '#fff', borderRadius: 6, cursor: 'pointer', fontSize: 13 }}>
              Next →
            </button>
          ) : (
            <button onClick={handleFinish} disabled={saving}
              style={{ flex: 1, padding: '10px', background: 'var(--color-accent)', border: 'none', color: '#fff', borderRadius: 6, cursor: 'pointer', fontSize: 13, opacity: saving ? 0.6 : 1 }}>
              {saving ? 'Creating…' : 'Create Profile'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

// ── PIN Input Component ────────────────────────────────────────────────────────

const PinInput: React.FC<{ value: string; onChange: (v: string) => void }> = ({ value, onChange }) => {
  const refs = [useRef<HTMLInputElement>(null), useRef<HTMLInputElement>(null), useRef<HTMLInputElement>(null), useRef<HTMLInputElement>(null), useRef<HTMLInputElement>(null), useRef<HTMLInputElement>(null)];

  const handleKey = (i: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace') {
      const arr = value.split('');
      if (arr[i]) { arr[i] = ''; onChange(arr.join('')); }
      else if (i > 0) { arr[i-1] = ''; onChange(arr.join('')); refs[i-1].current?.focus(); }
    }
  };

  const handleChange = (i: number, v: string) => {
    const digit = v.replace(/\D/g,'').slice(-1);
    const arr = value.padEnd(6, ' ').split('');
    arr[i] = digit;
    const joined = arr.join('').trimEnd();
    onChange(joined);
    if (digit && i < 5) refs[i+1].current?.focus();
  };

  return (
    <div style={{ display: 'flex', gap: 10, justifyContent: 'center', marginTop: 8 }}>
      {[0,1,2,3,4,5].map(i => (
        <input
          key={i}
          ref={refs[i]}
          type="password"
          maxLength={1}
          value={value[i] ?? ''}
          onChange={e => handleChange(i, e.target.value)}
          onKeyDown={e => handleKey(i, e)}
          style={{ width: 48, height: 56, textAlign: 'center', fontSize: 24, background: 'var(--color-bg-input)', border: '2px solid var(--color-border)', borderRadius: 8, color: 'var(--color-text-primary)', outline: 'none' }}
          onFocus={e => (e.currentTarget.style.borderColor = 'var(--color-accent)')}
          onBlur={e => (e.currentTarget.style.borderColor = 'var(--color-border)')}
        />
      ))}
    </div>
  );
};

// ── PIN Entry Screen ──────────────────────────────────────────────────────────

const PinEntryScreen: React.FC<{
  profile: ProfileTile;
  error: string;
  loading: boolean;
  onSubmit: (pin: string) => void;
  onBack: () => void;
}> = ({ profile, error, loading, onSubmit, onBack }) => {
  const [pin, setPin] = useState('');

  useEffect(() => {
    if (pin.length === 6) onSubmit(pin);
  }, [pin]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100%', gap: 28, background: 'var(--color-bg-primary)', color: 'var(--color-text-primary)' }}>
      <div style={{ width: 72, height: 72, borderRadius: '50%', background: profile.avatar_color, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 26, fontWeight: 700, color: '#fff' }}>
        {profile.initials}
      </div>
      <div style={{ textAlign: 'center' }}>
        <h3 style={{ margin: '0 0 4px 0', fontSize: 20 }}>{profile.display_name}</h3>
        <p style={{ margin: 0, fontSize: 13, color: 'var(--color-text-secondary)' }}>Enter your 6-digit PIN</p>
      </div>

      <PinInput value={pin} onChange={setPin} />

      {error && <div style={{ fontSize: 12, color: '#ef4444', textAlign: 'center', maxWidth: 280 }}>{error}</div>}
      {loading && <div style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>Verifying…</div>}

      <button onClick={onBack} style={{ background: 'transparent', border: 'none', color: 'var(--color-text-secondary)', cursor: 'pointer', fontSize: 13, textDecoration: 'underline' }}>
        ← Back to profiles
      </button>
    </div>
  );
};

// ── Workspace Screen ──────────────────────────────────────────────────────────

const WorkspaceScreen: React.FC<{
  profile: ProfileTile;
  profileData: Record<string, string>;
  onLock: () => void;
}> = ({ profile, profileData, onLock }) => {
  const [docType, setDocType] = useState('Resume / CV');
  const [docTitle, setDocTitle] = useState('Untitled');
  const [activeDocId, setActiveDocId] = useState<string | null>(null);
  const [docs, setDocs] = useState<DocSummary[]>([]);
  const [content, setContent] = useState<DocContent>({ blocks: [], style: DEFAULT_STYLE });
  const [messages, setMessages] = useState<{ role: 'user' | 'assistant'; text: string }[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [sources, setSources] = useState<string[]>([]);
  const [showDocList, setShowDocList] = useState(false);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [leftWidth, setLeftWidth] = useState(320);
  const [dragging, setDragging] = useState(false);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => { loadDocs(); }, []);

  useEffect(() => {
    if (messages.length === 0 && docType) {
      const opener = INTERVIEW_OPENERS[docType] ?? INTERVIEW_OPENERS['default'];
      setMessages([{ role: 'assistant', text: opener }]);
    }
  }, [docType]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const loadDocs = async () => {
    try { setDocs(await invoke<DocSummary[]>('list_doc_documents', { profileId: profile.id })); }
    catch {}
  };

  const handleNewDoc = async () => {
    try {
      const id = await invoke<string>('create_doc_document', {
        profileId: profile.id, docType, title: docTitle || 'Untitled',
      });
      setActiveDocId(id);
      setContent({ blocks: [], style: DEFAULT_STYLE });
      setMessages([{ role: 'assistant', text: INTERVIEW_OPENERS[docType] ?? INTERVIEW_OPENERS['default'] }]);
      await loadDocs();
      setStatusMsg('New document created.');
    } catch (e: any) { setStatusMsg(String(e)); }
  };

  const handleSave = async () => {
    if (!activeDocId) { await handleNewDoc(); return; }
    setSaving(true);
    try {
      await invoke('save_doc_document', {
        docId: activeDocId,
        title: docTitle,
        contentJson: JSON.stringify(content),
        versionNotes: null,
      });
      setStatusMsg('Saved ✓');
      setTimeout(() => setStatusMsg(''), 2000);
      await loadDocs();
    } catch (e: any) { setStatusMsg(String(e)); }
    finally { setSaving(false); }
  };

  const handleSend = async () => {
    const text = input.trim();
    if (!text || sending) return;
    setInput('');
    const newMessages = [...messages, { role: 'user' as const, text }];
    setMessages(newMessages);
    setSending(true);

    try {
      // Build a system prompt with profile context and current document state
      const profileContext = `
User profile:
Name: ${profileData.first_name} ${profileData.last_name}
Title: ${profileData.title ?? ''}
Company: ${profileData.company ?? ''}
Email: ${profileData.email ?? ''}
Phone: ${profileData.phone ?? ''}
Address: ${profileData.address ?? ''}, ${profileData.city ?? ''}, ${profileData.state ?? ''} ${profileData.zip ?? ''}
Bio: ${profileData.bio ?? ''}
`.trim();

      const systemPrompt = `You are a professional document writing assistant helping create a ${docType}.

${profileContext}

Current document has ${content.blocks.length} sections.
Source materials: ${sources.length > 0 ? sources.join(', ') : 'none'}

Your job:
1. Ask focused questions one at a time to gather information
2. After each answer, update the document with a JSON block in your response
3. Format document updates as: <DOC_UPDATE>{"blocks":[...]}</DOC_UPDATE>
4. Each block has: { "id": "unique_id", "type": "heading|paragraph|bullet_list|numbered_list|divider", "text": "...", "items": [...], "level": 1|2|3 }
5. Always return the FULL updated blocks array, not just the new parts
6. Keep the conversation natural and professional

Current blocks: ${JSON.stringify(content.blocks)}`;

      const history = newMessages.map(m => ({
        role: m.role,
        content: m.text,
      }));

      // Use existing Claude API via the app's API key infrastructure
      const response = await invoke<string>('doc_creator_ai_message', {
        systemPrompt,
        messages: history,
      });

      // Parse DOC_UPDATE from response
      const docUpdateMatch = response.match(/<DOC_UPDATE>([\s\S]*?)<\/DOC_UPDATE>/);
      let displayResponse = response.replace(/<DOC_UPDATE>[\s\S]*?<\/DOC_UPDATE>/g, '').trim();

      if (docUpdateMatch) {
        try {
          const update = JSON.parse(docUpdateMatch[1]);
          if (update.blocks) {
            setContent(prev => ({ ...prev, blocks: update.blocks }));
          }
        } catch {}
      }

      setMessages(prev => [...prev, { role: 'assistant', text: displayResponse }]);
    } catch (e: any) {
      setMessages(prev => [...prev, { role: 'assistant', text: `Sorry, I ran into an error: ${e}` }]);
    } finally {
      setSending(false);
    }
  };

  // Pane drag resize
  const startDrag = (e: React.MouseEvent) => {
    e.preventDefault();
    setDragging(true);
    const startX = e.clientX;
    const startW = leftWidth;
    const onMove = (ev: MouseEvent) => {
      const newW = Math.max(240, Math.min(500, startW + (ev.clientX - startX)));
      setLeftWidth(newW);
    };
    const onUp = () => { setDragging(false); window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  return (
    <div ref={containerRef} style={{ display: 'flex', flexDirection: 'column', height: '100%', background: 'var(--color-bg-primary)', color: 'var(--color-text-primary)', userSelect: dragging ? 'none' : 'auto' }}>

      {/* Header */}
      <div style={{ padding: '8px 16px', borderBottom: '1px solid var(--color-border)', display: 'flex', alignItems: 'center', gap: 12, flexShrink: 0 }}>
        <div style={{ width: 32, height: 32, borderRadius: '50%', background: profile.avatar_color, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, fontWeight: 700, color: '#fff', flexShrink: 0 }}>
          {profile.initials}
        </div>
        <input
          value={docTitle}
          onChange={e => setDocTitle(e.target.value)}
          style={{ flex: 1, background: 'transparent', border: 'none', color: 'var(--color-text-primary)', fontSize: 15, fontWeight: 600, outline: 'none' }}
          placeholder="Document title…"
        />
        {statusMsg && <span style={{ fontSize: 11, color: 'var(--color-text-secondary)' }}>{statusMsg}</span>}
        <div style={{ display: 'flex', gap: 8 }}>
          <button onClick={() => setShowDocList(v => !v)}
            style={{ fontSize: 11, background: 'var(--color-bg-elevated)', border: '1px solid var(--color-border)', color: 'var(--color-text-primary)', padding: '4px 10px', borderRadius: 4, cursor: 'pointer' }}>
            📁 My Docs ({docs.length})
          </button>
          <button onClick={handleSave} disabled={saving}
            style={{ fontSize: 11, background: 'var(--color-bg-elevated)', border: '1px solid var(--color-border)', color: 'var(--color-text-primary)', padding: '4px 10px', borderRadius: 4, cursor: 'pointer' }}>
            {saving ? 'Saving…' : '💾 Save'}
          </button>
          <button onClick={onLock}
            title="Lock profile"
            style={{ fontSize: 11, background: 'transparent', border: '1px solid var(--color-border)', color: 'var(--color-text-secondary)', padding: '4px 10px', borderRadius: 4, cursor: 'pointer' }}>
            🔒 Lock
          </button>
        </div>
      </div>

      {/* Doc list panel */}
      {showDocList && (
        <div style={{ borderBottom: '1px solid var(--color-border)', background: 'var(--color-bg-surface)', padding: '8px 16px', display: 'flex', gap: 8, flexWrap: 'wrap', maxHeight: 120, overflowY: 'auto', flexShrink: 0 }}>
          <button onClick={handleNewDoc}
            style={{ fontSize: 11, background: 'var(--color-accent)', border: 'none', color: '#fff', padding: '4px 10px', borderRadius: 4, cursor: 'pointer' }}>
            + New Document
          </button>
          {docs.map(d => (
            <button key={d.id}
              onClick={async () => {
                try {
                  const full = await invoke<any>('get_doc_document', { docId: d.id });
                  setActiveDocId(d.id);
                  setDocTitle(d.title);
                  setDocType(d.doc_type);
                  if (full.content?.blocks) setContent(full.content);
                  setShowDocList(false);
                } catch {}
              }}
              style={{ fontSize: 11, background: 'var(--color-bg-elevated)', border: '1px solid var(--color-border)', color: 'var(--color-text-primary)', padding: '4px 10px', borderRadius: 4, cursor: 'pointer' }}>
              {d.title} <span style={{ color: 'var(--color-text-secondary)' }}>({d.doc_type})</span>
            </button>
          ))}
        </div>
      )}

      {/* Main two-pane area */}
      <div style={{ display: 'flex', flex: 1, overflow: 'hidden' }}>

        {/* Left pane */}
        <div style={{ width: leftWidth, minWidth: 240, display: 'flex', flexDirection: 'column', borderRight: '1px solid var(--color-border)', overflow: 'hidden', flexShrink: 0 }}>

          {/* Document type */}
          <div style={{ padding: '10px 12px', borderBottom: '1px solid var(--color-border)', flexShrink: 0 }}>
            <div style={{ fontSize: 11, color: 'var(--color-text-secondary)', marginBottom: 4 }}>Document Type</div>
            <select
              value={docType}
              onChange={e => { setDocType(e.target.value); setMessages([]); }}
              style={{ width: '100%', background: 'var(--color-bg-input)', color: 'var(--color-text-primary)', border: '1px solid var(--color-border)', borderRadius: 4, padding: '5px 8px', fontSize: 12 }}
            >
              {DOC_TYPES.map(g => (
                <optgroup key={g.group} label={g.group}>
                  {g.types.map(t => <option key={t} value={t}>{t}</option>)}
                </optgroup>
              ))}
            </select>
          </div>

          {/* Source material zone */}
          <div style={{ padding: '8px 12px', borderBottom: '1px solid var(--color-border)', flexShrink: 0 }}>
            <div style={{ fontSize: 11, color: 'var(--color-text-secondary)', marginBottom: 4 }}>Source Material</div>
            <div
              onDrop={async e => {
                e.preventDefault();
                const items = Array.from(e.dataTransfer.files).map(f => f.name);
                setSources(prev => [...prev, ...items]);
              }}
              onDragOver={e => e.preventDefault()}
              style={{ border: '1px dashed var(--color-border)', borderRadius: 4, padding: '6px 8px', minHeight: 32, fontSize: 11, color: 'var(--color-text-secondary)', cursor: 'pointer' }}
              onClick={async () => {
                try {
                  const path = await open({ multiple: false }) as string | null;
                  if (path) setSources(prev => [...prev, path.split(/[/\\]/).pop() ?? path]);
                } catch {}
              }}
            >
              {sources.length === 0 ? 'Drop files or URLs here…' : sources.map((s, i) => (
                <span key={i} style={{ display: 'inline-flex', alignItems: 'center', gap: 3, background: 'var(--color-bg-elevated)', border: '1px solid var(--color-border)', borderRadius: 3, padding: '1px 5px', margin: '1px', fontSize: 10 }}>
                  {s.length > 20 ? s.slice(0, 20) + '…' : s}
                  <button onClick={ev => { ev.stopPropagation(); setSources(prev => prev.filter((_, j) => j !== i)); }}
                    style={{ background: 'none', border: 'none', color: '#ef4444', cursor: 'pointer', padding: 0, fontSize: 12, lineHeight: 1 }}>×</button>
                </span>
              ))}
            </div>
          </div>

          {/* Chat window */}
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
            <div style={{ flex: 1, overflowY: 'auto', padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 10 }}>
              {messages.map((m, i) => (
                <div key={i} style={{
                  alignSelf: m.role === 'user' ? 'flex-end' : 'flex-start',
                  maxWidth: '90%',
                  background: m.role === 'user' ? 'var(--color-accent)' : 'var(--color-bg-elevated)',
                  color: m.role === 'user' ? '#fff' : 'var(--color-text-primary)',
                  padding: '8px 10px',
                  borderRadius: m.role === 'user' ? '10px 10px 2px 10px' : '10px 10px 10px 2px',
                  fontSize: 12,
                  lineHeight: 1.5,
                  whiteSpace: 'pre-wrap',
                }}>
                  {m.text}
                </div>
              ))}
              {sending && (
                <div style={{ alignSelf: 'flex-start', background: 'var(--color-bg-elevated)', padding: '8px 12px', borderRadius: '10px 10px 10px 2px', fontSize: 12, color: 'var(--color-text-secondary)' }}>
                  Thinking…
                </div>
              )}
              <div ref={chatEndRef} />
            </div>

            {/* Input */}
            <div style={{ padding: '8px 12px', borderTop: '1px solid var(--color-border)', display: 'flex', gap: 6, flexShrink: 0 }}>
              <textarea
                value={input}
                onChange={e => setInput(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleSend(); } }}
                placeholder="Type your answer or ask a question… (Enter to send)"
                style={{ flex: 1, background: 'var(--color-bg-input)', color: 'var(--color-text-primary)', border: '1px solid var(--color-border)', borderRadius: 6, padding: '7px 10px', fontSize: 12, resize: 'none', height: 60, lineHeight: 1.4 }}
              />
              <button
                onClick={handleSend}
                disabled={!input.trim() || sending}
                style={{ padding: '0 14px', background: 'var(--color-accent)', border: 'none', color: '#fff', borderRadius: 6, cursor: 'pointer', fontSize: 16, opacity: (!input.trim() || sending) ? 0.5 : 1 }}
              >
                ↑
              </button>
            </div>
          </div>
        </div>

        {/* Drag handle */}
        <div
          onMouseDown={startDrag}
          style={{ width: 4, cursor: 'col-resize', background: 'transparent', flexShrink: 0, transition: 'background .1s' }}
          onMouseEnter={e => (e.currentTarget.style.background = 'var(--color-accent)')}
          onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}
        />

        {/* Right pane — live document preview */}
        <div style={{ flex: 1, overflow: 'auto', background: '#2a2a2a', display: 'flex', justifyContent: 'center', padding: '24px 16px' }}>
          <DocumentPreview content={content} title={docTitle} profileData={profileData} docType={docType} style={content.style} />
        </div>
      </div>
    </div>
  );
};

// ── Document Preview ──────────────────────────────────────────────────────────

const DocumentPreview: React.FC<{
  content: DocContent;
  title: string;
  profileData: Record<string, string>;
  docType: string;
  style: DocStyle;
}> = ({ content, profileData, docType, style }) => {
  const pageW = 816; // 8.5in @ 96dpi
  const pageH = 1056; // 11in @ 96dpi

  return (
    <div style={{
      width: pageW,
      minHeight: pageH,
      background: '#fff',
      color: '#000',
      fontFamily: style.font_family,
      fontSize: style.font_size,
      lineHeight: style.line_spacing,
      padding: `${style.margin_top}px ${style.margin_right}px ${style.margin_bottom}px ${style.margin_left}px`,
      boxShadow: '0 4px 24px rgba(0,0,0,0.4)',
      boxSizing: 'border-box',
    }}>
      {/* Document header */}
      <div style={{ marginBottom: 24, paddingBottom: 16, borderBottom: `2px solid ${style.accent_color}` }}>
        <h1 style={{ margin: '0 0 4px 0', fontSize: 24, fontWeight: 700, color: style.accent_color }}>
          {profileData.first_name} {profileData.last_name}
        </h1>
        {profileData.title && <div style={{ fontSize: 14, color: '#555', marginBottom: 4 }}>{profileData.title}{profileData.company ? ` — ${profileData.company}` : ''}</div>}
        <div style={{ fontSize: 11, color: '#777', display: 'flex', gap: 16, flexWrap: 'wrap' }}>
          {profileData.email && <span>{profileData.email}</span>}
          {profileData.phone && <span>{profileData.phone}</span>}
          {profileData.city && <span>{profileData.city}{profileData.state ? `, ${profileData.state}` : ''}</span>}
          {profileData.linkedin && <span>{profileData.linkedin}</span>}
        </div>
      </div>

      {/* Document body */}
      {content.blocks.length === 0 ? (
        <div style={{ color: '#aaa', fontSize: 13, fontStyle: 'italic', textAlign: 'center', marginTop: 60 }}>
          Chat with the AI on the left to start building your {docType}…
        </div>
      ) : (
        content.blocks.map(block => <BlockRenderer key={block.id} block={block} accentColor={style.accent_color} />)
      )}
    </div>
  );
};

const BlockRenderer: React.FC<{ block: DocBlock; accentColor: string }> = ({ block, accentColor }) => {
  switch (block.type) {
    case 'heading':
      return React.createElement(
        `h${block.level ?? 2}`,
        { style: { color: block.level === 1 ? accentColor : '#333', margin: '16px 0 6px 0', fontSize: block.level === 1 ? 16 : block.level === 2 ? 14 : 13 } },
        block.text
      );
    case 'paragraph':
      return <p style={{ margin: '0 0 10px 0', fontSize: 11, lineHeight: 1.6, color: '#222' }}>{block.text}</p>;
    case 'bullet_list':
      return <ul style={{ margin: '0 0 10px 0', paddingLeft: 20 }}>{(block.items ?? []).map((item, i) => <li key={i} style={{ fontSize: 11, lineHeight: 1.6, color: '#222', marginBottom: 2 }}>{item}</li>)}</ul>;
    case 'numbered_list':
      return <ol style={{ margin: '0 0 10px 0', paddingLeft: 20 }}>{(block.items ?? []).map((item, i) => <li key={i} style={{ fontSize: 11, lineHeight: 1.6, color: '#222', marginBottom: 2 }}>{item}</li>)}</ol>;
    case 'divider':
      return <hr style={{ border: 'none', borderTop: `1px solid #ddd`, margin: '12px 0' }} />;
    case 'spacer':
      return <div style={{ height: 16 }} />;
    default:
      return null;
  }
};

export default DocCreatorWorkspace;
