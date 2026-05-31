// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * SiteSurveyPanel.tsx — Site Survey & Data Fusion UI (Section 8)
 * ==============================================================
 * Integrates into SchematicCanvas. Handles:
 * - Photo import with EXIF GPS + VLM hardware ID (8-A)
 * - GPS floor plan placement (8-B)
 * - Network scan import with AI column mapping (8-C)
 * - Data fusion cross-reference with confidence badges (8-D)
 * - Audit delta between schematics (8-E)
 */

import React, { useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { open } from '@tauri-apps/plugin-dialog';
import { SchematicElement } from './SchematicCanvas';

// ── Types ─────────────────────────────────────────────────────────────────────

interface IdentifiedHardware {
  device_type: string; make: string; model: string;
  service_tag: string; confidence: number;
}

interface PhotoAnalysis {
  id: string; file_path: string; file_name: string;
  gps: { lat: number; lon: number; heading?: number } | null;
  has_gps: boolean; hardware: IdentifiedHardware[];
  vlm_raw: string; status: string;
}

interface ScanDevice {
  hostname: string; ip: string; mac: string; serial: string;
  os: string; last_seen: string; site: string; make: string; model: string;
}

interface ScanImportResult {
  id: string; source_file: string; format: string;
  device_count: number; devices: ScanDevice[];
  column_mapping: Record<string, string>; scanned_at: string;
}

interface FusedDevice {
  photo_id?: string; file_path?: string;
  hardware?: IdentifiedHardware; scan_device?: ScanDevice;
  gps?: { lat: number; lon: number }; match_type: string;
  match_score: number; canvas_x: number; canvas_y: number;
}

const MATCH_BADGE: Record<string, string> = {
  confirmed:  '✅', probable: '🟡', unmatched: '🔴', data_only: '⚪',
};
const MATCH_DESC: Record<string, string> = {
  confirmed:  'Service tag matched exactly',
  probable:   'Model match — verify manually',
  unmatched:  'In photo, not in scan data',
  data_only:  'In scan data, not in any photo',
};

const DEVICE_TYPE_MAP: Record<string, string> = {
  server:'server', switch:'switch_l2', router:'router', firewall:'firewall',
  workstation:'workstation', laptop:'laptop', ap:'ap', camera:'camera',
  printer:'printer', nas:'nas', ups:'ups_2u', kvm:'kvm_1u',
  patch_panel:'patch_24', pdu:'pdu_1u', other:'server',
};

// ── Component ─────────────────────────────────────────────────────────────────

interface SiteSurveyPanelProps {
  onPlaceElements(elements: SchematicElement[]): void;
  onClose(): void;
}

export const SiteSurveyPanel: React.FC<SiteSurveyPanelProps> = ({ onPlaceElements, onClose }) => {
  const [tab, setTab] = useState<'photos' | 'scan' | 'fusion' | 'delta' | 'floorplan'>('photos');
  const [floorplanUrl, setFloorplanUrl] = useState<string | null>(null);

  // Photos
  const [photos, setPhotos]           = useState<PhotoAnalysis[]>([]);
  const [photoProgress, setPhotoProgress] = useState<{ current: number; total: number; msg: string } | null>(null);
  const [importingPhotos, setImportingPhotos] = useState(false);

  // Scan
  const [scan, setScan]               = useState<ScanImportResult | null>(null);
  const [importingScan, setImportingScan] = useState(false);

  // Fusion
  const [fused, setFused]             = useState<FusedDevice[]>([]);
  const [fuseRunning, setFuseRunning] = useState(false);
  const [confirmed, setConfirmed]     = useState<Set<number>>(new Set());
  const [rejected, setRejected]       = useState<Set<number>>(new Set());

  // Delta
  const [schematics, setSchematics]   = useState<any[]>([]);
  const [deltaA, setDeltaA]           = useState('');
  const [deltaB, setDeltaB]           = useState('');
  const [delta, setDelta]             = useState<any | null>(null);

  // ── Photo import ──────────────────────────────────────────────────────────

  const handleImportPhotos = async () => {
    const paths = await open({
      title: 'Import Site Photos',
      filters: [{ name: 'Images', extensions: ['jpg','jpeg','heic','png','webp'] }],
      multiple: true,
    }) as string[] | null;
    if (!paths || paths.length === 0) return;

    setImportingPhotos(true);
    setPhotoProgress({ current: 0, total: paths.length, msg: 'Starting…' });

    const unlisten = await listen<{ current: number; total: number; msg: string }>('site-survey:progress', e => {
      setPhotoProgress(e.payload);
    });

    try {
      const result = await invoke<PhotoAnalysis[]>('import_site_photos', {
        schematicId: null,
        photoPaths: paths,
        apiKey: null,
      });
      setPhotos(prev => [...prev, ...result]);
      setTab('photos');
    } catch (e: any) {
      console.error('Photo import error:', e);
    } finally {
      unlisten();
      setImportingPhotos(false);
      setPhotoProgress(null);
    }
  };

  // ── Scan import ───────────────────────────────────────────────────────────

  const handleImportScan = async () => {
    const path = await open({
      title: 'Import Network Scan',
      filters: [{ name: 'Scan Files', extensions: ['csv','xml','json','txt','xlsx'] }],
      multiple: false,
    }) as string | null;
    if (!path) return;

    setImportingScan(true);
    try {
      const result = await invoke<ScanImportResult>('import_network_scan', {
        schematicId: null,
        filePath: path,
        apiKey: null,
      });
      setScan(result);
      setTab('scan');
    } catch (e: any) {
      console.error('Scan import error:', e);
    } finally { setImportingScan(false); }
  };

  // ── Data fusion ───────────────────────────────────────────────────────────

  const handleFuse = async () => {
    if (photos.length === 0 && !scan) return;
    setFuseRunning(true);
    setConfirmed(new Set()); setRejected(new Set());
    try {
      const result = await invoke<FusedDevice[]>('fuse_site_data', {
        photos,
        scanDevices: scan?.devices ?? [],
      });
      setFused(result);
      setTab('fusion');
    } catch (e: any) { console.error('Fusion error:', e); }
    finally { setFuseRunning(false); }
  };

  const handlePlaceSelected = () => {
    const toPlace: SchematicElement[] = fused
      .filter((_, i) => !rejected.has(i))
      .map((fd, i) => {
        const hw = fd.hardware;
        const sd = fd.scan_device;
        const elType = hw ? (DEVICE_TYPE_MAP[hw.device_type] ?? 'server') : 'server';
        const label = sd?.hostname || hw?.model || hw?.device_type || 'Device';

        return {
          id: `survey_${Date.now()}_${i}`,
          type: elType,
          x: Math.round(fd.canvas_x / 20) * 20,
          y: Math.round(fd.canvas_y / 20) * 20,
          w: 90, h: 70,
          label,
          color: fd.match_type === 'confirmed' ? '#16a34a'
               : fd.match_type === 'probable'  ? '#f59e0b'
               : fd.match_type === 'data_only' ? '#6b7280'
               : '#dc2626',
          layer: 'physical' as const,
          props: {
            make:      hw?.make  ?? sd?.make  ?? '',
            model:     hw?.model ?? sd?.model ?? '',
            serial:    hw?.service_tag ?? sd?.serial ?? '',
            ip:        sd?.ip       ?? '',
            mac:       sd?.mac      ?? '',
            hostname:  sd?.hostname ?? '',
            os:        sd?.os       ?? '',
            status:    'active' as const,
            match:     fd.match_type as any,
            // DOC-8-B-4: compass heading stored in notes for icon orientation
            notes:     [
              sd?.last_seen ? `Last seen: ${sd.last_seen}` : '',
              fd.gps ? `GPS: ${fd.gps.lat.toFixed(5)}, ${fd.gps.lon.toFixed(5)}` : '',
              (fd.gps as any)?.heading != null ? `Heading: ${Math.round((fd.gps as any).heading)}°` : '',
              fd.file_path ? `Photo: ${fd.file_path.split(/[/\\]/).pop()}` : '',
            ].filter(Boolean).join(' | '),
            photo_ref: fd.file_path ?? undefined,
          },
        };
      });

    onPlaceElements(toPlace);
    onClose();
  };

  // ── Delta ─────────────────────────────────────────────────────────────────

  const handleLoadSchematics = async () => {
    try { setSchematics(await invoke<any[]>('list_schematics', { profileId: '' })); }
    catch {}
  };

  const handleCompareDelta = async () => {
    if (!deltaA || !deltaB) return;
    try {
      const result = await invoke<any>('compare_schematics', { schematicIdA: deltaA, schematicIdB: deltaB });
      setDelta(result);
      // DOC-8-E-4: auto-add to change log in schematic
      const totalChanges = (result.new_devices?.length ?? 0) + (result.removed_devices?.length ?? 0) + (result.changed_devices?.length ?? 0) + (result.moved_devices?.length ?? 0);
      if (totalChanges > 0) {
        const desc = `Delta: ${result.new_devices?.length ?? 0} new, ${result.removed_devices?.length ?? 0} removed, ${result.changed_devices?.length ?? 0} changed, ${result.moved_devices?.length ?? 0} moved`;
        window.dispatchEvent(new CustomEvent('schematic:changelog_entry', { detail: desc }));
      }
    }
    catch (e: any) { console.error(e); }
  };

  // ── Render ────────────────────────────────────────────────────────────────

  const tabBtn = (id: typeof tab, label: string) => (
    <button onClick={() => setTab(id)} key={id}
      style={{ padding:'5px 12px', fontSize:11, background:tab===id?'var(--color-accent)':'var(--color-bg-elevated)', color:tab===id?'#fff':'var(--color-text-secondary)', border:'1px solid var(--color-border)', cursor:'pointer', borderRadius:0 }}>
      {label}
    </button>
  );

  return (
    <div style={{ display:'flex', flexDirection:'column', height:'100%', background:'var(--color-bg-surface)', color:'var(--color-text-primary)' }}>

      {/* Header */}
      <div style={{ padding:'8px 12px', borderBottom:'1px solid var(--color-border)', display:'flex', alignItems:'center', gap:8, flexShrink:0 }}>
        <span style={{ fontWeight:600, fontSize:13 }}>🛰 Site Survey</span>
        <span style={{ fontSize:11, color:'var(--color-text-secondary)', flex:1 }}>
          {photos.length > 0 && `${photos.length} photo${photos.length>1?'s':''}`}
          {scan && ` · ${scan.device_count} scan devices`}
          {fused.length > 0 && ` · ${fused.length} fused`}
        </span>
        <button onClick={handleImportPhotos} disabled={importingPhotos}
          style={{ fontSize:11, background:'var(--color-accent)', border:'none', color:'#fff', padding:'4px 10px', borderRadius:4, cursor:'pointer', opacity:importingPhotos?0.6:1 }}>
          {importingPhotos ? 'Importing…' : '📷 Import Photos'}
        </button>
        <button onClick={handleImportScan} disabled={importingScan}
          style={{ fontSize:11, background:'var(--color-bg-elevated)', border:'1px solid var(--color-border)', color:'var(--color-text-primary)', padding:'4px 10px', borderRadius:4, cursor:'pointer', opacity:importingScan?0.6:1 }}>
          {importingScan ? 'Importing…' : '📊 Import Scan'}
        </button>
        <button onClick={handleFuse} disabled={fuseRunning || (photos.length === 0 && !scan)}
          style={{ fontSize:11, background:'#7c3aed', border:'none', color:'#fff', padding:'4px 10px', borderRadius:4, cursor:'pointer', opacity:fuseRunning?0.6:1 }}>
          {fuseRunning ? 'Fusing…' : '⚡ Run Data Fusion'}
        </button>
        <button onClick={onClose}
          style={{ background:'transparent', border:'none', color:'var(--color-text-secondary)', cursor:'pointer', fontSize:16 }}>×</button>
      </div>

      {/* Progress bar */}
      {photoProgress && (
        <div style={{ padding:'6px 12px', borderBottom:'1px solid var(--color-border)', background:'var(--color-bg-elevated)', flexShrink:0 }}>
          <div style={{ display:'flex', justifyContent:'space-between', fontSize:11, marginBottom:4 }}>
            <span>{photoProgress.msg}</span>
            <span>{photoProgress.current}/{photoProgress.total}</span>
          </div>
          <div style={{ height:4, background:'var(--color-border)', borderRadius:2, overflow:'hidden' }}>
            <div style={{ height:'100%', width:`${(photoProgress.current/photoProgress.total)*100}%`, background:'var(--color-accent)', transition:'width .3s' }} />
          </div>
        </div>
      )}

      {/* Tabs */}
      <div style={{ display:'flex', borderBottom:'1px solid var(--color-border)', flexShrink:0 }}>
        {tabBtn('photos', `Photos (${photos.length})`)}
        {tabBtn('scan', scan ? `Scan (${scan.device_count})` : 'Scan')}
        {tabBtn('fusion', fused.length > 0 ? `Fusion (${fused.length})` : 'Fusion')}
        {tabBtn('delta', 'Audit Delta')}
        {tabBtn('floorplan', floorplanUrl ? '🗺 Floor Plan ✓' : '🗺 Floor Plan')}
      </div>

      {/* Tab content */}
      <div style={{ flex:1, overflowY:'auto', padding:10 }}>

        {/* Photos tab */}
        {tab === 'photos' && (
          <div>
            {photos.length === 0 ? (
              <div style={{ textAlign:'center', padding:24, color:'var(--color-text-secondary)', fontSize:13 }}>
                Click "Import Photos" to load site photos.<br/>
                <span style={{ fontSize:11 }}>EXIF GPS is extracted automatically. VLM hardware identification requires an Anthropic API key.</span>
              </div>
            ) : (
              <div style={{ display:'flex', flexDirection:'column', gap:8 }}>
                {photos.map(p => (
                  <div key={p.id} style={{ border:'1px solid var(--color-border)', borderRadius:6, padding:10, background:'var(--color-bg-elevated)' }}>
                    <div style={{ display:'flex', alignItems:'center', gap:8, marginBottom:4 }}>
                      <span style={{ fontSize:12, fontWeight:600, flex:1 }}>{p.file_name}</span>
                      <span style={{ fontSize:10 }}>{p.has_gps ? '📍 GPS' : '⚠️ No GPS'}</span>
                      <span style={{ fontSize:10, color: p.status==='ok'?'#16a34a':p.status==='error'?'#ef4444':'var(--color-text-secondary)' }}>{p.status}</span>
                    </div>
                    {p.gps && (
                      <div style={{ fontSize:10, color:'var(--color-text-secondary)', marginBottom:4 }}>
                        {p.gps.lat.toFixed(6)}, {p.gps.lon.toFixed(6)}
                        {p.gps.heading != null && ` · Heading: ${p.gps.heading.toFixed(0)}°`}
                      </div>
                    )}
                    {p.hardware.length > 0 ? (
                      <div style={{ display:'flex', flexDirection:'column', gap:3 }}>
                        {p.hardware.map((hw, i) => (
                          <div key={i} style={{ fontSize:11, display:'flex', gap:8, alignItems:'center' }}>
                            <span style={{ background:'var(--color-bg-surface)', border:'1px solid var(--color-border)', borderRadius:3, padding:'1px 5px', fontSize:10 }}>{hw.device_type}</span>
                            <span>{hw.make} {hw.model}</span>
                            {hw.service_tag && <span style={{ color:'#3b82f6', fontSize:10 }}>#{hw.service_tag}</span>}
                            <span style={{ marginLeft:'auto', fontSize:10, color: hw.confidence>=0.9?'#16a34a':hw.confidence>=0.7?'#f59e0b':'#ef4444' }}>{Math.round(hw.confidence*100)}%</span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div style={{ fontSize:10, color:'var(--color-text-secondary)' }}>No hardware identified</div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Scan tab */}
        {tab === 'scan' && (
          <div>
            {!scan ? (
              <div style={{ textAlign:'center', padding:24, color:'var(--color-text-secondary)', fontSize:13 }}>
                Click "Import Scan" to load a network scan file.<br/>
                <span style={{ fontSize:11 }}>Supported: Datto CSV, Auvik CSV/JSON, Nmap XML, Lansweeper, SCCM, SolarWinds, Spiceworks, IP list TXT</span>
              </div>
            ) : (
              <div>
                <div style={{ display:'flex', gap:10, marginBottom:10, fontSize:11, color:'var(--color-text-secondary)' }}>
                  <span>Source: <strong style={{ color:'var(--color-text-primary)' }}>{scan.source_file}</strong></span>
                  <span>Format: <strong style={{ color:'var(--color-text-primary)' }}>{scan.format}</strong></span>
                  <span>Devices: <strong style={{ color:'var(--color-text-primary)' }}>{scan.device_count}</strong></span>
                  <span>Scanned: <strong style={{ color:'var(--color-text-primary)' }}>{scan.scanned_at.slice(0,16)}</strong></span>
                </div>
                <table style={{ width:'100%', borderCollapse:'collapse', fontSize:10 }}>
                  <thead><tr style={{ background:'var(--color-bg-elevated)' }}>
                    {['Hostname','IP','MAC','Serial','OS','Last Seen'].map(h=><th key={h} style={{ padding:'4px 6px', textAlign:'left', borderBottom:'1px solid var(--color-border)' }}>{h}</th>)}
                  </tr></thead>
                  <tbody>
                    {scan.devices.slice(0, 100).map((d, i) => (
                      <tr key={i} style={{ borderBottom:'1px solid var(--color-border)' }}>
                        <td style={{ padding:'3px 6px' }}>{d.hostname||'—'}</td>
                        <td style={{ padding:'3px 6px', color:'#3b82f6' }}>{d.ip||'—'}</td>
                        <td style={{ padding:'3px 6px', fontSize:9 }}>{d.mac||'—'}</td>
                        <td style={{ padding:'3px 6px' }}>{d.serial||'—'}</td>
                        <td style={{ padding:'3px 6px' }}>{d.os.slice(0,20)||'—'}</td>
                        <td style={{ padding:'3px 6px' }}>{d.last_seen.slice(0,10)||'—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {scan.device_count > 100 && <div style={{ fontSize:10, color:'var(--color-text-secondary)', marginTop:6 }}>Showing first 100 of {scan.device_count} devices</div>}
              </div>
            )}
          </div>
        )}

        {/* Fusion tab */}
        {tab === 'fusion' && (
          <div>
            {fused.length === 0 ? (
              <div style={{ textAlign:'center', padding:24, color:'var(--color-text-secondary)', fontSize:13 }}>
                Import photos and/or a scan file, then click "Run Data Fusion" to cross-reference them.
              </div>
            ) : (
              <div>
                <div style={{ display:'flex', gap:8, marginBottom:10, alignItems:'center' }}>
                  <span style={{ fontSize:11, color:'var(--color-text-secondary)' }}>
                    {fused.filter(f=>f.match_type==='confirmed').length} confirmed · {fused.filter(f=>f.match_type==='probable').length} probable · {fused.filter(f=>f.match_type==='unmatched').length} unmatched · {fused.filter(f=>f.match_type==='data_only').length} data only
                  </span>
                  <button onClick={() => setConfirmed(new Set(fused.map((_,i)=>i)))}
                    style={{ fontSize:11, background:'#16a34a', border:'none', color:'#fff', padding:'3px 8px', borderRadius:3, cursor:'pointer', marginLeft:'auto' }}>Accept All</button>
                  <button onClick={handlePlaceSelected} disabled={fused.length===0}
                    style={{ fontSize:11, background:'var(--color-accent)', border:'none', color:'#fff', padding:'3px 8px', borderRadius:3, cursor:'pointer' }}>
                    ▶ Place on Canvas ({fused.filter((_,i)=>!rejected.has(i)).length})
                  </button>
                </div>

                <div style={{ display:'flex', flexDirection:'column', gap:6 }}>
                  {fused.map((fd, i) => (
                    <div key={i} style={{ border:`1px solid ${rejected.has(i)?'#ef444440':'var(--color-border)'}`, borderRadius:6, padding:8, background:rejected.has(i)?'rgba(239,68,68,.05)':'var(--color-bg-elevated)', opacity:rejected.has(i)?0.5:1 }}>
                      <div style={{ display:'flex', alignItems:'center', gap:8, marginBottom:4 }}>
                        <span title={MATCH_DESC[fd.match_type]}>{MATCH_BADGE[fd.match_type]}</span>
                        <span style={{ fontSize:11, fontWeight:600, flex:1 }}>
                          {fd.hardware?.make} {fd.hardware?.model || fd.scan_device?.hostname || fd.scan_device?.ip || 'Unknown Device'}
                        </span>
                        <span style={{ fontSize:10, color:fd.match_score>=0.9?'#16a34a':fd.match_score>=0.7?'#f59e0b':'var(--color-text-secondary)' }}>
                          {fd.match_score > 0 ? `${Math.round(fd.match_score*100)}% match` : fd.match_type}
                        </span>
                        <button onClick={() => setConfirmed(prev=>{ const s=new Set(prev); if (s.has(i)) s.delete(i); else s.add(i); return s; })}
                          style={{ fontSize:10, background:confirmed.has(i)?'#16a34a':'transparent', border:'1px solid #16a34a', color:confirmed.has(i)?'#fff':'#16a34a', padding:'1px 6px', borderRadius:3, cursor:'pointer' }}>✓</button>
                        <button onClick={() => setRejected(prev=>{ const s=new Set(prev); if (s.has(i)) s.delete(i); else s.add(i); return s; })}
                          style={{ fontSize:10, background:rejected.has(i)?'#ef4444':'transparent', border:'1px solid #ef4444', color:rejected.has(i)?'#fff':'#ef4444', padding:'1px 6px', borderRadius:3, cursor:'pointer' }}>✗</button>
                      </div>
                      <div style={{ fontSize:10, color:'var(--color-text-secondary)', display:'flex', gap:12, flexWrap:'wrap' }}>
                        {fd.hardware?.service_tag && <span>Tag: {fd.hardware.service_tag}</span>}
                        {fd.scan_device?.ip && <span>IP: {fd.scan_device.ip}</span>}
                        {fd.scan_device?.mac && <span>MAC: {fd.scan_device.mac}</span>}
                        {fd.gps && <span>GPS: {fd.gps.lat.toFixed(4)}, {fd.gps.lon.toFixed(4)}</span>}
                        {fd.file_path && <span>📷 {fd.file_path.split(/[/\\]/).pop()}</span>}
                      </div>
                    </div>
                  ))}
                </div>
                {/* DOC-8-E-5: Unmanaged / Shadow IT devices */}
                {fused.filter(f => f.match_type === 'unmatched').length > 0 && (
                  <div style={{ marginTop:12, padding:10, background:'rgba(239,68,68,.08)', border:'1px solid rgba(239,68,68,.3)', borderRadius:6 }}>
                    <div style={{ fontSize:11, fontWeight:600, color:'#ef4444', marginBottom:6 }}>
                      ⚠️ Potential Shadow IT / Unmanaged Devices ({fused.filter(f=>f.match_type==='unmatched').length})
                    </div>
                    <div style={{ fontSize:10, color:'var(--color-text-secondary)', marginBottom:6 }}>
                      These devices appear in your site photos but were NOT found in any network scan (Datto, Auvik, Nmap, etc.). They may be unmanaged or unknown assets.
                    </div>
                    {fused.filter(f => f.match_type === 'unmatched').map((fd, i) => (
                      <div key={i} style={{ fontSize:10, padding:'4px 0', borderBottom:'1px solid rgba(239,68,68,.2)' }}>
                        🔴 {fd.hardware?.make} {fd.hardware?.model} {fd.hardware?.service_tag ? `(${fd.hardware.service_tag})` : ''} — {fd.file_path?.split(/[/\\]/).pop()}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Delta tab */}
        {tab === 'delta' && (
          <div>
            <div style={{ marginBottom:12 }}>
              <button onClick={handleLoadSchematics}
                style={{ fontSize:11, background:'var(--color-bg-elevated)', border:'1px solid var(--color-border)', color:'var(--color-text-primary)', padding:'4px 10px', borderRadius:4, cursor:'pointer', marginBottom:8 }}>
                Load Saved Schematics
              </button>
              {schematics.length > 0 && (
                <div style={{ display:'flex', gap:10, flexWrap:'wrap' }}>
                  <label style={{ fontSize:11, display:'flex', flexDirection:'column', gap:2 }}>
                    Schematic A (older)
                    <select value={deltaA} onChange={e=>setDeltaA(e.target.value)} style={{ fontSize:11, background:'var(--color-bg-input)', color:'var(--color-text-primary)', border:'1px solid var(--color-border)', borderRadius:3, padding:'3px 6px' }}>
                      <option value="">— select —</option>
                      {schematics.map(s=><option key={s.id} value={s.id}>{s.title} (Rev {s.revision})</option>)}
                    </select>
                  </label>
                  <label style={{ fontSize:11, display:'flex', flexDirection:'column', gap:2 }}>
                    Schematic B (newer)
                    <select value={deltaB} onChange={e=>setDeltaB(e.target.value)} style={{ fontSize:11, background:'var(--color-bg-input)', color:'var(--color-text-primary)', border:'1px solid var(--color-border)', borderRadius:3, padding:'3px 6px' }}>
                      <option value="">— select —</option>
                      {schematics.map(s=><option key={s.id} value={s.id}>{s.title} (Rev {s.revision})</option>)}
                    </select>
                  </label>
                  <button onClick={handleCompareDelta} disabled={!deltaA || !deltaB}
                    style={{ fontSize:11, background:'var(--color-accent)', border:'none', color:'#fff', padding:'4px 10px', borderRadius:4, cursor:'pointer', alignSelf:'flex-end' }}>
                    Compare
                  </button>
                  {delta && (
                    <button onClick={() => window.print()}
                      title="Export delta report as PDF"
                      style={{ fontSize:11, background:'var(--color-bg-elevated)', border:'1px solid var(--color-border)', color:'var(--color-text-primary)', padding:'4px 10px', borderRadius:4, cursor:'pointer', alignSelf:'flex-end' }}>
                      ⬇ Print / PDF
                    </button>
                  )}
                </div>
              )}
            </div>

            {delta && (
              <div style={{ display:'flex', flexDirection:'column', gap:10 }}>
                {delta.new_devices?.length > 0 && (
                  <div>
                    <div style={{ fontSize:11, fontWeight:600, color:'#16a34a', marginBottom:4 }}>🆕 New Devices ({delta.new_devices.length})</div>
                    {delta.new_devices.map((s: string, i: number) => <div key={i} style={{ fontSize:11, padding:'2px 0' }}>{s}</div>)}
                  </div>
                )}
                {delta.removed_devices?.length > 0 && (
                  <div>
                    <div style={{ fontSize:11, fontWeight:600, color:'#ef4444', marginBottom:4 }}>❌ Removed Devices ({delta.removed_devices.length})</div>
                    {delta.removed_devices.map((s: string, i: number) => <div key={i} style={{ fontSize:11, padding:'2px 0' }}>{s}</div>)}
                  </div>
                )}
                {delta.changed_devices?.length > 0 && (
                  <div>
                    <div style={{ fontSize:11, fontWeight:600, color:'#f59e0b', marginBottom:4 }}>🔄 Changed ({delta.changed_devices.length})</div>
                    {delta.changed_devices.map((c: any, i: number) => <div key={i} style={{ fontSize:11 }}>{c.serial}: {c.field} {c.old_val} → {c.new_val}</div>)}
                  </div>
                )}
                {delta.moved_devices?.length > 0 && (
                  <div>
                    <div style={{ fontSize:11, fontWeight:600, color:'#3b82f6', marginBottom:4 }}>📍 Moved ({delta.moved_devices.length})</div>
                    {delta.moved_devices.map((m: any, i: number) => <div key={i} style={{ fontSize:11 }}>{m.serial}: ({m.old_x.toFixed(0)},{m.old_y.toFixed(0)}) → ({m.new_x.toFixed(0)},{m.new_y.toFixed(0)})</div>)}
                  </div>
                )}
                {delta.new_devices?.length === 0 && delta.removed_devices?.length === 0 && delta.changed_devices?.length === 0 && delta.moved_devices?.length === 0 && (
                  <div style={{ fontSize:13, color:'#16a34a', textAlign:'center', padding:20 }}>✅ No differences found between the two schematics.</div>
                )}
              </div>
            )}
          </div>
        )}
        {/* Floor Plan (DOC-8-B-5) */}
        {tab === 'floorplan' && (
          <div>
            <div style={{ fontSize:12, fontWeight:600, marginBottom:8 }}>Floor Plan Background Layer</div>
            <div style={{ fontSize:11, color:'var(--color-text-secondary)', marginBottom:10 }}>
              Import a building floor plan (PNG, JPG, or PDF screenshot) as a background layer.
              GPS-positioned devices will overlay on top when you click "Place on Canvas".
            </div>
            <button onClick={async () => {
                const path = await open({ title:'Import Floor Plan', filters:[{ name:'Images', extensions:['png','jpg','jpeg','webp','pdf'] }], multiple:false }) as string | null;
                if (!path) return;
                const { convertFileSrc } = await import('@tauri-apps/api/core');
                setFloorplanUrl(convertFileSrc(path));
              }}
              style={{ fontSize:11, background:'var(--color-accent)', border:'none', color:'#fff', padding:'6px 14px', borderRadius:4, cursor:'pointer', marginBottom:10 }}>
              📂 Import Floor Plan Image
            </button>
            {floorplanUrl && (
              <div>
                <img src={floorplanUrl} alt="Floor plan" style={{ maxWidth:'100%', borderRadius:4, border:'1px solid var(--color-border)', marginBottom:8 }} />
                <div style={{ display:'flex', gap:8 }}>
                  <button onClick={() => {
                      // Notify parent to use this as background — pass via custom event
                      window.dispatchEvent(new CustomEvent('schematic:floorplan', { detail: floorplanUrl }));
                      setTab('fusion');
                    }}
                    style={{ flex:1, fontSize:11, background:'var(--color-accent)', border:'none', color:'#fff', padding:'6px', borderRadius:4, cursor:'pointer' }}>
                    Apply as Canvas Background
                  </button>
                  <button onClick={() => setFloorplanUrl(null)}
                    style={{ fontSize:11, background:'transparent', border:'1px solid #ef4444', color:'#ef4444', padding:'6px 10px', borderRadius:4, cursor:'pointer' }}>
                    Remove
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

export default SiteSurveyPanel;
