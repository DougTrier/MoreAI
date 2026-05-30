// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * SchematicCanvas.tsx — SVG-based schematic editor (P3, Section 7)
 * =================================================================
 * Covers: 7-A (canvas/pan/zoom/grid), 7-B (header block), 7-C (element libraries),
 * 7-D (per-element properties), 7-E (layer system), 7-F (parts list / export).
 *
 * Subtypes: Server Rack, Network Topology, Process Flow, Org Chart, Floor Plan,
 *           Electrical Panel, Cable Run.
 */

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { save } from '@tauri-apps/plugin-dialog';
import { writeTextFile, writeFile } from '@tauri-apps/plugin-fs';
import { SiteSurveyPanel } from './SiteSurveyPanel';

// ── Types ─────────────────────────────────────────────────────────────────────

export interface SchematicElement {
  id: string;
  type: string;
  x: number; y: number;
  w: number; h: number;
  label: string;
  color: string;
  layer: 'physical' | 'network' | 'power';
  props: ElementProps;
}

interface ElementProps {
  make?: string; model?: string; serial?: string;
  asset_tag?: string; ip?: string; ip2?: string;
  mac?: string; hostname?: string; os?: string;
  status?: 'active' | 'decommissioned' | 'planned' | 'unknown' | 'offline';
  notes?: string; tag?: string; site_code?: string; photo_ref?: string;
  match?: 'confirmed' | 'probable' | 'unmatched' | 'data_only';
}

export interface SchematicConnection {
  id: string;
  from: string; to: string;
  label: string;
  style: 'solid' | 'dashed' | 'dotted' | 'thick';
  color: string;
}

export interface SchematicData {
  subtype: string;
  elements: SchematicElement[];
  connections: SchematicConnection[];
  header: SchematicHeader;
  view: { x: number; y: number; zoom: number };
}

interface SchematicHeader {
  company: string; site_name: string; site_code: string;
  drawing_title: string; drawing_number: string; revision: string;
  date: string; author: string; reviewed_by: string;
  classification: 'Internal' | 'Confidential' | 'For Client' | 'Public';
}

// ── Element library definitions ───────────────────────────────────────────────

interface ElementDef {
  type: string; label: string; w: number; h: number;
  color: string; layer: 'physical' | 'network' | 'power'; icon: string;
}

const RACK_ELEMENTS: ElementDef[] = [
  { type:'rack_frame', label:'42U Rack Frame', w:240, h:840, color:'#374151', layer:'physical', icon:'🗄️' },
  { type:'server_1u',  label:'Server 1U',      w:220, h:22,  color:'#4b5563', layer:'physical', icon:'🖥️' },
  { type:'server_2u',  label:'Server 2U',      w:220, h:44,  color:'#374151', layer:'physical', icon:'🖥️' },
  { type:'server_4u',  label:'Server 4U',      w:220, h:88,  color:'#1f2937', layer:'physical', icon:'🖥️' },
  { type:'switch_1u',  label:'Switch 1U',      w:220, h:22,  color:'#1d4ed8', layer:'network',  icon:'🔀' },
  { type:'switch_2u',  label:'Switch 2U',      w:220, h:44,  color:'#1e40af', layer:'network',  icon:'🔀' },
  { type:'patch_24',   label:'Patch Panel 24p',w:220, h:22,  color:'#6b7280', layer:'physical', icon:'🔌' },
  { type:'patch_48',   label:'Patch Panel 48p',w:220, h:22,  color:'#6b7280', layer:'physical', icon:'🔌' },
  { type:'firewall_1u',label:'Firewall 1U',    w:220, h:22,  color:'#dc2626', layer:'network',  icon:'🛡️' },
  { type:'ups_2u',     label:'UPS 2U',         w:220, h:44,  color:'#16a34a', layer:'power',    icon:'⚡' },
  { type:'ups_4u',     label:'UPS 4U',         w:220, h:88,  color:'#15803d', layer:'power',    icon:'⚡' },
  { type:'kvm_1u',     label:'KVM 1U',         w:220, h:22,  color:'#7c3aed', layer:'physical', icon:'⌨️' },
  { type:'pdu_1u',     label:'PDU 1U',         w:220, h:22,  color:'#f59e0b', layer:'power',    icon:'🔋' },
  { type:'blank_1u',   label:'Blank Panel',    w:220, h:22,  color:'#e5e7eb', layer:'physical', icon:'▬' },
];

const NETWORK_ELEMENTS: ElementDef[] = [
  { type:'router',     label:'Router',       w:90, h:70, color:'#1d4ed8', layer:'network',  icon:'📡' },
  { type:'switch_l2',  label:'Switch L2',    w:100,h:70, color:'#2563eb', layer:'network',  icon:'🔀' },
  { type:'switch_l3',  label:'Switch L3',    w:100,h:70, color:'#1e3a8a', layer:'network',  icon:'🔀' },
  { type:'firewall',   label:'Firewall',     w:90, h:70, color:'#dc2626', layer:'network',  icon:'🛡️' },
  { type:'server',     label:'Server',       w:90, h:70, color:'#374151', layer:'physical', icon:'🖥️' },
  { type:'workstation',label:'Workstation',  w:90, h:70, color:'#6b7280', layer:'physical', icon:'💻' },
  { type:'laptop',     label:'Laptop',       w:80, h:70, color:'#9ca3af', layer:'physical', icon:'💻' },
  { type:'ap',         label:'Access Point', w:80, h:70, color:'#0891b2', layer:'network',  icon:'📶' },
  { type:'camera',     label:'IP Camera',    w:80, h:70, color:'#065f46', layer:'physical', icon:'📷' },
  { type:'nas',        label:'NAS',          w:90, h:70, color:'#374151', layer:'physical', icon:'💾' },
  { type:'cloud_aws',  label:'AWS Cloud',    w:110,h:80, color:'#ff9900', layer:'network',  icon:'☁️' },
  { type:'cloud_azure',label:'Azure',        w:110,h:80, color:'#0078d4', layer:'network',  icon:'☁️' },
  { type:'internet',   label:'Internet',     w:90, h:80, color:'#1d4ed8', layer:'network',  icon:'🌐' },
  { type:'printer',    label:'Printer',      w:90, h:70, color:'#6b7280', layer:'physical', icon:'🖨️' },
  { type:'vlan_box',   label:'VLAN Zone',    w:200,h:140,color:'transparent', layer:'network', icon:'⬜' },
];

const PROCESS_ELEMENTS: ElementDef[] = [
  { type:'start_end',  label:'Start / End',  w:120,h:55, color:'#16a34a', layer:'physical', icon:'⬭' },
  { type:'process',    label:'Process',      w:140,h:65, color:'#1d4ed8', layer:'physical', icon:'▬' },
  { type:'decision',   label:'Decision',     w:110,h:90, color:'#f59e0b', layer:'physical', icon:'◆' },
  { type:'machine',    label:'Machine',      w:130,h:90, color:'#374151', layer:'physical', icon:'⚙️' },
  { type:'conveyor',   label:'Conveyor',     w:180,h:45, color:'#6b7280', layer:'physical', icon:'→' },
  { type:'station',    label:'Station',      w:110,h:90, color:'#7c3aed', layer:'physical', icon:'📦' },
  { type:'operator',   label:'Operator',     w:70, h:90, color:'#0891b2', layer:'physical', icon:'👤' },
  { type:'qc_check',   label:'QC Check',     w:110,h:65, color:'#f59e0b', layer:'physical', icon:'✓' },
  { type:'input_buf',  label:'Input Buffer', w:110,h:65, color:'#6b7280', layer:'physical', icon:'◁' },
  { type:'output_buf', label:'Output Buffer',w:110,h:65, color:'#6b7280', layer:'physical', icon:'▷' },
];

const ORG_ELEMENTS: ElementDef[] = [
  { type:'org_person', label:'Person / Role', w:170, h:65, color:'#1d4ed8', layer:'physical', icon:'👤' },
  { type:'org_dept',   label:'Department',    w:170, h:65, color:'#7c3aed', layer:'physical', icon:'🏢' },
  { type:'org_team',   label:'Team',          w:170, h:65, color:'#0891b2', layer:'physical', icon:'👥' },
];

const FLOOR_ELEMENTS: ElementDef[] = [
  { type:'room',        label:'Room',          w:200,h:160,color:'transparent',layer:'physical', icon:'⬛' },
  { type:'workstation', label:'Workstation',   w:80, h:60, color:'#6b7280',    layer:'physical', icon:'💻' },
  { type:'rack_floor',  label:'Server Rack',   w:60, h:80, color:'#374151',    layer:'physical', icon:'🗄️' },
  { type:'ap_floor',    label:'Access Point',  w:50, h:50, color:'#0891b2',    layer:'network',  icon:'📶' },
  { type:'camera_floor',label:'IP Camera',     w:50, h:50, color:'#065f46',    layer:'physical', icon:'📷' },
  { type:'printer_floor',label:'Printer',      w:70, h:60, color:'#6b7280',    layer:'physical', icon:'🖨️' },
  { type:'netjack',     label:'Network Jack',  w:30, h:30, color:'#1d4ed8',    layer:'network',  icon:'🔌' },
  { type:'outlet',      label:'Power Outlet',  w:30, h:30, color:'#f59e0b',    layer:'power',    icon:'⚡' },
];

const ELEMENT_LIBS: Record<string, ElementDef[]> = {
  'Server Rack Diagram':     RACK_ELEMENTS,
  'Network Topology':        NETWORK_ELEMENTS,
  'Process Flow / Plant Floor': PROCESS_ELEMENTS,
  'Org Chart':               ORG_ELEMENTS,
  'Floor Plan / Site Map':   FLOOR_ELEMENTS,
  'Electrical Panel':        NETWORK_ELEMENTS.slice(0, 4),
  'Cable Run Diagram':       RACK_ELEMENTS.slice(0, 6),
  'Schematic':               NETWORK_ELEMENTS,
  'Network Documentation':   NETWORK_ELEMENTS,
};

const STATUS_COLORS: Record<string, string> = {
  active:         '#16a34a',
  decommissioned: '#9ca3af',
  planned:        '#2563eb',
  unknown:        '#f59e0b',
  offline:        '#dc2626',
};

const MATCH_BADGES: Record<string, string> = {
  confirmed:  '✅',
  probable:   '🟡',
  unmatched:  '🔴',
  data_only:  '⚪',
};

const GRID_SIZE = 20;

// ── Element SVG shapes ────────────────────────────────────────────────────────

function ElementShape({ el, selected }: { el: SchematicElement; selected: boolean }) {
  const sc = STATUS_COLORS[el.props.status ?? ''] ?? el.color;
  const isVlan = el.type === 'vlan_box' || el.type === 'room';
  const rx = el.type === 'start_end' ? el.h/2 : el.type === 'ap' || el.type === 'ap_floor' ? el.w/2 : 3;

  return (
    <g>
      {/* Shadow */}
      {!isVlan && <rect x={2} y={2} width={el.w} height={el.h} rx={rx} fill="rgba(0,0,0,0.15)" />}

      {/* Background */}
      <rect x={0} y={0} width={el.w} height={el.h} rx={rx}
        fill={isVlan ? 'rgba(59,130,246,0.08)' : sc}
        stroke={selected ? '#f59e0b' : isVlan ? '#3b82f6' : 'rgba(255,255,255,0.25)'}
        strokeWidth={selected ? 2.5 : isVlan ? 1.5 : 1}
        strokeDasharray={isVlan ? '6 3' : undefined}
      />

      {/* Decision diamond overlay */}
      {el.type === 'decision' && (
        <polygon points={`${el.w/2},4 ${el.w-4},${el.h/2} ${el.w/2},${el.h-4} 4,${el.h/2}`}
          fill="none" stroke="rgba(255,255,255,0.4)" strokeWidth={1.5} />
      )}

      {/* Server rack slots indicator */}
      {el.type === 'rack_frame' && (
        <>
          {Array.from({ length: 42 }, (_, i) => (
            <line key={i} x1={8} y1={20 + i*20} x2={el.w-8} y2={20 + i*20}
              stroke="rgba(255,255,255,0.15)" strokeWidth={0.5} />
          ))}
          <text x={el.w/2} y={12} textAnchor="middle" fill="rgba(255,255,255,0.6)" fontSize={9}>42U RACK</text>
        </>
      )}

      {/* Port dots for switches and patch panels */}
      {(el.type === 'switch_1u' || el.type === 'switch_l2' || el.type === 'switch_l3') && (
        <>{Array.from({length:8},(_,i)=><rect key={i} x={10+i*12} y={el.h/2-3} width={8} height={6} rx={1} fill="rgba(255,255,255,0.6)" />)}</>
      )}
      {(el.type === 'patch_24' || el.type === 'patch_48') && (
        <>{Array.from({length:12},(_,i)=><circle key={i} cx={12+i*16} cy={el.h/2} r={4} fill="rgba(0,0,0,0.3)" stroke="rgba(255,255,255,0.5)" strokeWidth={0.5} />)}</>
      )}

      {/* Label */}
      {!isVlan && (
        <text x={el.w/2} y={el.h/2 + (el.type==='decision'?0:2)} textAnchor="middle"
          dominantBaseline="central" fill="#fff" fontSize={el.h < 30 ? 9 : 11} fontWeight={600}
          style={{ userSelect:'none', pointerEvents:'none' }}>
          {el.label.length > 20 ? el.label.slice(0,18)+'…' : el.label}
        </text>
      )}
      {isVlan && (
        <text x={8} y={16} fill="#3b82f6" fontSize={11} fontWeight={600} style={{ userSelect:'none' }}>{el.label}</text>
      )}

      {/* IP badge */}
      {el.props.ip && (
        <text x={el.w-4} y={el.h-4} textAnchor="end" fill="rgba(255,255,255,0.7)" fontSize={8}>
          {el.props.ip}
        </text>
      )}

      {/* Match badge */}
      {el.props.match && (
        <text x={el.w-4} y={12} textAnchor="end" fontSize={11}>{MATCH_BADGES[el.props.match]}</text>
      )}

      {/* Selection handles */}
      {selected && [
        [0,0],   [el.w/2,0], [el.w,0],
        [el.w,el.h/2],
        [el.w,el.h], [el.w/2,el.h], [0,el.h],
        [0,el.h/2],
      ].map(([hx,hy],i) => (
        <rect key={i} x={hx-4} y={hy-4} width={8} height={8} rx={2}
          fill="#f59e0b" stroke="#fff" strokeWidth={1} />
      ))}
    </g>
  );
}

// ── Connection path ───────────────────────────────────────────────────────────

function ConnectionLine({ conn, elements }: { conn: SchematicConnection; elements: SchematicElement[] }) {
  const from = elements.find(e => e.id === conn.from);
  const to   = elements.find(e => e.id === conn.to);
  if (!from || !to) return null;

  const fx = from.x + from.w / 2, fy = from.y + from.h / 2;
  const tx = to.x   + to.w   / 2, ty = to.y   + to.h   / 2;
  const cx1 = fx + (tx - fx) * 0.5, cy1 = fy;
  const cx2 = fx + (tx - fx) * 0.5, cy2 = ty;

  const dash = conn.style === 'dashed' ? '8 4' : conn.style === 'dotted' ? '2 4' : undefined;
  const sw   = conn.style === 'thick'  ? 3    : 1.5;
  const mid  = { x:(fx+tx)/2, y:(fy+ty)/2 };

  return (
    <g>
      <path d={`M ${fx} ${fy} C ${cx1} ${cy1} ${cx2} ${cy2} ${tx} ${ty}`}
        fill="none" stroke={conn.color} strokeWidth={sw} strokeDasharray={dash}
        markerEnd="url(#arrowhead)" />
      {conn.label && (
        <text x={mid.x} y={mid.y-6} textAnchor="middle" fill={conn.color} fontSize={10}
          style={{ userSelect:'none' }}>
          {conn.label}
        </text>
      )}
    </g>
  );
}

// ── Main component ────────────────────────────────────────────────────────────

interface SchematicCanvasProps {
  subtype: string;
  profileData: Record<string, string>;
  data: SchematicData;
  onDataChange(d: SchematicData): void;
}

export const SchematicCanvas: React.FC<SchematicCanvasProps> = ({ subtype, profileData, data, onDataChange }) => {
  const svgRef         = useRef<SVGSVGElement>(null);
  const containerRef   = useRef<HTMLDivElement>(null);
  const [view, setView]= useState({ x: data.view?.x ?? 40, y: data.view?.y ?? 40, zoom: data.view?.zoom ?? 1 });
  const [selected, setSelected] = useState<string | null>(null);
  const [connecting, setConnecting] = useState<string | null>(null); // element id being connected from
  const [connStyle, setConnStyle] = useState<SchematicConnection['style']>('solid');
  const [connColor, setConnColor] = useState('#374151');
  const [draggingEl, setDraggingEl] = useState<{ id: string; startX: number; startY: number; elX: number; elY: number } | null>(null);
  const [panState, setPanState] = useState<{ active: boolean; startX: number; startY: number; vx: number; vy: number }>({ active:false, startX:0, startY:0, vx:0, vy:0 });
  const [spaceDown, setSpaceDown] = useState(false);
  const [snapToGrid, setSnapToGrid] = useState(true);
  const [layers, setLayers] = useState({ physical: true, network: true, power: true });
  const [showProps, setShowProps] = useState(false);
  const [showHeader, setShowHeader] = useState(false);
  const [showPartsList, setShowPartsList]       = useState(false);
  const [appendixTab, setAppendixTab]           = useState<'parts'|'cable'|'circuit'|'changelog'|'unmatched'>('parts');
  const [changeLog, setChangeLog]               = useState<{ date: string; revision: string; description: string }[]>([]);
  const [showSiteSurvey, setShowSiteSurvey] = useState(false);
  const [floorplanBg, setFloorplanBg]       = useState<string | null>(null);
  const [exportPageSize, setExportPageSize] = useState('Letter');
  const [showMinimap, setShowMinimap]       = useState(true);
  const [showRuler, setShowRuler]           = useState(true);
  const [header, setHeader] = useState<SchematicHeader>(data.header ?? {
    company: profileData.company ?? '', site_name: '', site_code: '',
    drawing_title: subtype, drawing_number: 'DWG-001', revision: 'A',
    date: new Date().toISOString().slice(0,10), author: `${profileData.first_name} ${profileData.last_name}`,
    reviewed_by: '', classification: 'Internal',
  });
  const [libDrag, setLibDrag] = useState<ElementDef | null>(null);
  const [statusMsg, setStatusMsg] = useState('');

  const elements    = data.elements;
  const connections = data.connections;
  const lib         = ELEMENT_LIBS[subtype] ?? NETWORK_ELEMENTS;
  const selEl       = elements.find(e => e.id === selected) ?? null;

  const update = useCallback((patch: Partial<SchematicData>) => {
    onDataChange({ ...data, elements, connections, header, view, ...patch });
  }, [data, elements, connections, header, view, onDataChange]);

  // ── Keyboard ──────────────────────────────────────────────────────────────

  // DOC-8-B-5: Listen for floor plan background from SiteSurveyPanel
  useEffect(() => {
    const handler = (e: Event) => setFloorplanBg((e as CustomEvent<string>).detail);
    window.addEventListener('schematic:floorplan', handler);
    return () => window.removeEventListener('schematic:floorplan', handler);
  }, []);

  // DOC-8-E-4: Auto-add delta comparison result to change log
  useEffect(() => {
    const handler = (e: Event) => {
      const desc = (e as CustomEvent<string>).detail;
      setChangeLog(prev => [...prev, { date: new Date().toLocaleDateString(), revision: header.revision, description: desc }]);
    };
    window.addEventListener('schematic:changelog_entry', handler);
    return () => window.removeEventListener('schematic:changelog_entry', handler);
  }, [header.revision]);

  useEffect(() => {
    const kd = (e: KeyboardEvent) => {
      if (e.code === 'Space' && e.target === document.body) { e.preventDefault(); setSpaceDown(true); }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selected && document.activeElement === document.body) {
          update({ elements: elements.filter(el => el.id !== selected), connections: connections.filter(c => c.from !== selected && c.to !== selected) });
          setSelected(null);
        }
      }
      if (e.key === 'Escape') { setConnecting(null); }
    };
    const ku = (e: KeyboardEvent) => { if (e.code === 'Space') setSpaceDown(false); };
    window.addEventListener('keydown', kd); window.addEventListener('keyup', ku);
    return () => { window.removeEventListener('keydown', kd); window.removeEventListener('keyup', ku); };
  }, [selected, elements, connections, update]);

  // ── Wheel zoom ────────────────────────────────────────────────────────────

  const handleWheel = useCallback((e: React.WheelEvent) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.1 : 0.9;
    setView(v => {
      const newZoom = Math.max(0.2, Math.min(3, v.zoom * factor));
      const rect = containerRef.current!.getBoundingClientRect();
      const mx = e.clientX - rect.left, my = e.clientY - rect.top;
      return {
        zoom: newZoom,
        x: mx - (mx - v.x) * (newZoom / v.zoom),
        y: my - (my - v.y) * (newZoom / v.zoom),
      };
    });
  }, []);

  // ── SVG coords ───────────────────────────────────────────────────────────

  const svgCoords = useCallback((clientX: number, clientY: number) => {
    const rect = containerRef.current!.getBoundingClientRect();
    return {
      x: (clientX - rect.left - view.x) / view.zoom,
      y: (clientY - rect.top  - view.y) / view.zoom,
    };
  }, [view]);

  const snap = useCallback((v: number) => snapToGrid ? Math.round(v / GRID_SIZE) * GRID_SIZE : v, [snapToGrid]);

  // ── Library drag ─────────────────────────────────────────────────────────

  const handleLibDragStart = (def: ElementDef) => setLibDrag(def);

  const handleCanvasDrop = (e: React.DragEvent) => {
    e.preventDefault();
    if (!libDrag) return;
    const { x, y } = svgCoords(e.clientX, e.clientY);
    const newEl: SchematicElement = {
      id: `el_${Date.now()}`,
      type: libDrag.type, label: libDrag.label,
      x: snap(x - libDrag.w/2), y: snap(y - libDrag.h/2),
      w: libDrag.w, h: libDrag.h,
      color: libDrag.color, layer: libDrag.layer,
      props: {},
    };
    update({ elements: [...elements, newEl] });
    setSelected(newEl.id);
    setLibDrag(null);
  };

  // ── Element mouse events ──────────────────────────────────────────────────

  const handleElMouseDown = (e: React.MouseEvent, elId: string) => {
    e.stopPropagation();
    if (connecting) {
      if (connecting !== elId) {
        const newConn: SchematicConnection = {
          id: `cn_${Date.now()}`, from: connecting, to: elId,
          label: '', style: connStyle, color: connColor,
        };
        update({ connections: [...connections, newConn] });
      }
      setConnecting(null);
      return;
    }
    setSelected(elId);
    const el = elements.find(e2 => e2.id === elId)!;
    setDraggingEl({ id: elId, startX: e.clientX, startY: e.clientY, elX: el.x, elY: el.y });
  };

  const handleMouseMove = useCallback((e: React.MouseEvent) => {
    if (draggingEl) {
      const dx = (e.clientX - draggingEl.startX) / view.zoom;
      const dy = (e.clientY - draggingEl.startY) / view.zoom;
      const newX = snap(draggingEl.elX + dx), newY = snap(draggingEl.elY + dy);
      update({ elements: elements.map(el => el.id === draggingEl.id ? { ...el, x: newX, y: newY } : el) });
    }
    if (panState.active) {
      setView(v => ({ ...v, x: panState.vx + e.clientX - panState.startX, y: panState.vy + e.clientY - panState.startY }));
    }
  }, [draggingEl, panState, view.zoom, elements, snap, update]);

  const handleMouseUp = useCallback(() => {
    if (draggingEl) { setDraggingEl(null); }
    if (panState.active) setPanState(p => ({ ...p, active: false }));
  }, [draggingEl, panState]);

  const handleCanvasMouseDown = (e: React.MouseEvent) => {
    if (spaceDown || e.button === 1) {
      setPanState({ active:true, startX:e.clientX, startY:e.clientY, vx:view.x, vy:view.y });
      return;
    }
    if (connecting) { setConnecting(null); return; }
    setSelected(null);
  };

  // ── Update props ──────────────────────────────────────────────────────────

  const updateElProp = (field: keyof ElementProps | 'label' | 'color', value: string) => {
    if (!selected) return;
    update({
      elements: elements.map(el => el.id !== selected ? el :
        field === 'label' ? { ...el, label: value } :
        field === 'color' ? { ...el, color: value } :
        { ...el, props: { ...el.props, [field]: value } }
      ),
    });
  };

  // ── Header update ─────────────────────────────────────────────────────────

  const updateHeader = (patch: Partial<SchematicHeader>) => {
    const nh = { ...header, ...patch };
    setHeader(nh);
    update({ header: nh });
  };

  // ── Export ────────────────────────────────────────────────────────────────

  const exportSvg = async () => {
    if (!svgRef.current) return;
    const serializer = new XMLSerializer();
    const svgStr = serializer.serializeToString(svgRef.current);
    const full = `<?xml version="1.0" encoding="UTF-8"?>\n${svgStr}`;
    const savePath = await save({ title:'Export SVG', defaultPath:`${header.drawing_title}.svg`, filters:[{name:'SVG',extensions:['svg']}] }) as string|null;
    if (!savePath) return;
    await writeTextFile(savePath, full);
    setStatusMsg('SVG exported ✓');
    setTimeout(()=>setStatusMsg(''), 2000);
  };

  const exportCsv = async () => {
    const rows = elements
      .filter(e => e.type !== 'rack_frame' && e.type !== 'vlan_box' && e.type !== 'room')
      .map((el, i) => [
        String(i+1), el.label, el.props.make??'', el.props.model??'',
        el.props.serial??'', el.props.asset_tag??'', el.props.ip??'',
        el.props.mac??'', el.props.hostname??'', el.props.status??'active', el.props.notes??'',
      ].join(','));
    const csv = ['Item,Label,Make,Model,Serial,Asset Tag,IP Address,MAC Address,Hostname,Status,Notes', ...rows].join('\n');
    const savePath = await save({ title:'Export Parts List', defaultPath:`${header.drawing_title}_parts.csv`, filters:[{name:'CSV',extensions:['csv']}] }) as string|null;
    if (!savePath) return;
    await writeTextFile(savePath, csv);
    setStatusMsg('Parts list exported ✓');
    setTimeout(()=>setStatusMsg(''), 2000);
  };

  // ── Draw.io XML export ────────────────────────────────────────────────────

  const exportDrawio = async () => {
    const STYLE: Record<string, string> = {
      server_1u:'rounded=1;fillColor=#dae8fc;strokeColor=#6c8ebf;',
      server_2u:'rounded=1;fillColor=#dae8fc;strokeColor=#6c8ebf;',
      server_4u:'rounded=1;fillColor=#dae8fc;strokeColor=#6c8ebf;',
      switch_l2:'shape=mxgraph.cisco.switches.layer_2_catalyst_702x_702x;fillColor=#dae8fc;strokeColor=#6c8ebf;',
      switch_l3:'shape=mxgraph.cisco.switches.layer_3_catalyst_702x_702x;fillColor=#dae8fc;strokeColor=#023d7b;',
      switch_1u:'rounded=1;fillColor=#dae8fc;strokeColor=#6c8ebf;',
      switch_2u:'rounded=1;fillColor=#dae8fc;strokeColor=#6c8ebf;',
      router:'shape=mxgraph.cisco.routers.router;fillColor=#f8cecc;strokeColor=#b85450;',
      firewall:'shape=mxgraph.cisco.firewalls.firewall;fillColor=#ffe6cc;strokeColor=#d6b656;',
      firewall_1u:'rounded=1;fillColor=#ffe6cc;strokeColor=#d6b656;',
      server:'rounded=1;fillColor=#dae8fc;strokeColor=#6c8ebf;',
      workstation:'shape=mxgraph.cisco.computers_and_peripherals.pc;fillColor=#dae8fc;',
      laptop:'shape=mxgraph.cisco.computers_and_peripherals.workstation;fillColor=#dae8fc;',
      ap:'ellipse;fillColor=#d5e8d4;strokeColor=#82b366;',
      camera:'shape=mxgraph.cisco.computers_and_peripherals.video_camera;',
      nas:'rounded=1;fillColor=#f5f5f5;strokeColor=#666666;',
      cloud_aws:'shape=cloud;fillColor=#ff9900;strokeColor=#d6b656;fontStyle=1;',
      cloud_azure:'shape=cloud;fillColor=#dae8fc;strokeColor=#0078d4;fontStyle=1;',
      internet:'ellipse;fillColor=#dae8fc;strokeColor=#6c8ebf;',
      vlan_box:'rounded=1;fillColor=none;strokeColor=#3b82f6;dashed=1;dashPattern=8 4;',
      room:'rounded=0;fillColor=none;strokeColor=#666666;dashed=1;',
      rack_frame:'rounded=0;fillColor=#f5f5f5;strokeColor=#374151;',
      ups_2u:'rounded=1;fillColor=#d5e8d4;strokeColor=#82b366;',
      ups_4u:'rounded=1;fillColor=#d5e8d4;strokeColor=#82b366;',
      start_end:'ellipse;fillColor=#d5e8d4;strokeColor=#82b366;',
      process:'rounded=0;fillColor=#dae8fc;strokeColor=#6c8ebf;',
      decision:'rhombus;fillColor=#ffe6cc;strokeColor=#d6b656;',
      org_person:'rounded=1;fillColor=#dae8fc;strokeColor=#6c8ebf;',
      org_dept:'rounded=1;fillColor=#e1d5e7;strokeColor=#9673a6;',
    };
    const CONN_STYLE: Record<string, string> = {
      solid:  'edgeStyle=orthogonalEdgeStyle;',
      dashed: 'edgeStyle=orthogonalEdgeStyle;dashed=1;dashPattern=8 4;',
      dotted: 'edgeStyle=orthogonalEdgeStyle;dashed=1;dashPattern=2 4;',
      thick:  'edgeStyle=orthogonalEdgeStyle;strokeWidth=3;',
    };

    const cells = elements.map(el => {
      const style = STYLE[el.type] ?? `rounded=1;fillColor=${el.color};strokeColor=#000000;fontColor=#ffffff;`;
      const tooltip = [
        el.props.make && `Make: ${el.props.make}`,
        el.props.model && `Model: ${el.props.model}`,
        el.props.serial && `Serial: ${el.props.serial}`,
        el.props.ip && `IP: ${el.props.ip}`,
        el.props.hostname && `Host: ${el.props.hostname}`,
        el.props.status && `Status: ${el.props.status}`,
      ].filter(Boolean).join('&#xa;');
      return `<mxCell id="${el.id}" value="${el.label.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')}" style="${style}" vertex="1" parent="1" tooltip="${tooltip}"><mxGeometry x="${el.x}" y="${el.y}" width="${el.w}" height="${el.h}" as="geometry"/></mxCell>`;
    });

    const connCells = connections.map(conn => {
      const style = CONN_STYLE[conn.style] ?? CONN_STYLE.solid;
      return `<mxCell id="${conn.id}" value="${conn.label}" style="${style}strokeColor=${conn.color};" edge="1" source="${conn.from}" target="${conn.to}" parent="1"><mxGeometry relative="1" as="geometry"/></mxCell>`;
    });

    const rev = header.revision || 'A';
    const xml = `<mxfile host="More AI by Trier OS" modified="${new Date().toISOString()}">
  <diagram name="${(header.drawing_title||subtype).replace(/&/g,'&amp;')}" id="diagram-1">
    <mxGraphModel dx="1422" dy="762" grid="1" gridSize="20" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="1169" pageHeight="827" math="0" shadow="0">
      <root>
        <mxCell id="0"/>
        <mxCell id="1" parent="0"/>
        ${cells.join('\n        ')}
        ${connCells.join('\n        ')}
      </root>
    </mxGraphModel>
  </diagram>
</mxfile>`;

    const newRev = String.fromCharCode(rev.charCodeAt(0) + 1);
    const bump = window.confirm(`Export as Rev ${newRev}? (Cancel to keep Rev ${rev})`);
    if (bump) {
      updateHeader({ revision: newRev });
      const desc = window.prompt('Change log entry (describe what changed):') ?? 'Exported';
      setChangeLog(prev => [...prev, { date: new Date().toLocaleDateString(), revision: newRev, description: desc }]);
    }

    const savePath = await save({ title:'Export Draw.io', defaultPath:`${header.drawing_title || 'schematic'}_Rev${bump?newRev:rev}.drawio`, filters:[{name:'Draw.io',extensions:['drawio','xml']}] }) as string|null;
    if (!savePath) return;
    await writeTextFile(savePath, xml);
    setStatusMsg('Draw.io exported ✓');
    setTimeout(()=>setStatusMsg(''), 2000);
  };

  // ── PNG export (via offscreen canvas) ────────────────────────────────────

  const exportPng = async () => {
    if (!svgRef.current || !containerRef.current) return;
    const serializer = new XMLSerializer();
    const svgStr = serializer.serializeToString(svgRef.current);
    const rect = containerRef.current.getBoundingClientRect();

    return new Promise<void>(resolve => {
      const canvas = document.createElement('canvas');
      canvas.width = rect.width * 2;
      canvas.height = rect.height * 2;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#1a1a2e';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      const img = new Image();
      const blob = new Blob([svgStr], { type:'image/svg+xml' });
      const url  = URL.createObjectURL(blob);
      img.onload = async () => {
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        URL.revokeObjectURL(url);
        canvas.toBlob(async (b) => {
          if (!b) { resolve(); return; }
          const ab = await b.arrayBuffer();
          const savePath = await save({ title:'Export PNG', defaultPath:`${header.drawing_title || 'schematic'}.png`, filters:[{name:'PNG',extensions:['png']}] }) as string|null;
          if (savePath) {
            await writeFile(savePath, new Uint8Array(ab));
            setStatusMsg('PNG exported ✓');
            setTimeout(()=>setStatusMsg(''), 2000);
          }
          resolve();
        }, 'image/png');
      };
      img.src = url;
    });
  };

  // ── Schematic save / load ─────────────────────────────────────────────────

  const [savedSchematics, setSavedSchematics]  = useState<any[]>([]);
  const [showSavePanel, setShowSavePanel]       = useState(false);
  const [schematicTitle, setSchematicTitle]     = useState(header.drawing_title || subtype);
  const [schematicId, setSchematicId]           = useState<string | null>(null);

  const handleSaveSchematic = async () => {
    try {
      const id = await invoke<string>('save_schematic', {
        profileId: '', // workspace already locked to profile
        schematicId,
        subtype,
        title: schematicTitle || subtype,
        canvasJson: JSON.stringify({ ...data, header }),
        siteCode: header.site_code || null,
        revision: header.revision,
      });
      setSchematicId(id);
      setStatusMsg('Schematic saved ✓');
      setTimeout(()=>setStatusMsg(''), 2000);
    } catch (e: any) { setStatusMsg(String(e)); }
  };

  const handleLoadSchematics = async () => {
    try {
      const list = await invoke<any[]>('list_schematics', { profileId: '' });
      setSavedSchematics(list.filter((s: any) => s.subtype === subtype));
      setShowSavePanel(true);
    } catch {}
  };

  const handleLoadSchematic = async (id: string) => {
    try {
      const sc = await invoke<any>('get_schematic', { schematicId: id });
      if (sc.canvas) {
        onDataChange(sc.canvas);
        if (sc.canvas.header) updateHeader(sc.canvas.header);
      }
      setSchematicId(id);
      setSchematicTitle(sc.title);
      setShowSavePanel(false);
      setStatusMsg(`Loaded: ${sc.title}`);
      setTimeout(()=>setStatusMsg(''), 2000);
    } catch {}
  };

  const fitToScreen = () => {
    if (elements.length === 0) { setView({ x:40, y:40, zoom:1 }); return; }
    const bounds = elements.reduce((b, el) => ({
      minX: Math.min(b.minX, el.x), minY: Math.min(b.minY, el.y),
      maxX: Math.max(b.maxX, el.x + el.w), maxY: Math.max(b.maxY, el.y + el.h),
    }), { minX:Infinity, minY:Infinity, maxX:-Infinity, maxY:-Infinity });
    const vw = (containerRef.current?.clientWidth ?? 800) - 32;
    const vh = (containerRef.current?.clientHeight ?? 600) - 32;
    const zoom = Math.min(3, Math.max(0.2, Math.min(vw/(bounds.maxX-bounds.minX), vh/(bounds.maxY-bounds.minY)) * 0.85));
    setView({ x: 16 - bounds.minX*zoom, y: 16 - bounds.minY*zoom, zoom });
  };

  // ── Parts list ────────────────────────────────────────────────────────────

  const partRows = elements.filter(e => e.type !== 'rack_frame' && e.type !== 'vlan_box' && e.type !== 'room');

  // ── Grid pattern ─────────────────────────────────────────────────────────

  const gridSpacing = GRID_SIZE * view.zoom;

  const inp9: React.CSSProperties = { width:'100%', background:'var(--color-bg-input)', color:'#000', border:'1px solid #ccc', borderRadius:2, padding:'2px 5px', fontSize:9, boxSizing:'border-box' };

  // ── Render ────────────────────────────────────────────────────────────────

  return (
    <div style={{ display:'flex', flexDirection:'column', height:'100%', background:'var(--color-bg-primary)', color:'var(--color-text-primary)' }}>

      {/* Toolbar */}
      <div style={{ padding:'5px 12px', borderBottom:'1px solid var(--color-border)', display:'flex', alignItems:'center', gap:8, flexShrink:0, flexWrap:'wrap' }}>
        <span style={{ fontWeight:600, fontSize:12 }}>{subtype}</span>
        {statusMsg && <span style={{ fontSize:11, color:'var(--color-accent)' }}>{statusMsg}</span>}
        <div style={{ marginLeft:'auto', display:'flex', gap:6, alignItems:'center', flexWrap:'wrap' }}>
          {/* Layers */}
          {(['physical','network','power'] as const).map(l => (
            <label key={l} style={{ display:'flex', alignItems:'center', gap:3, fontSize:10, cursor:'pointer' }}>
              <input type="checkbox" checked={layers[l]} onChange={e => setLayers(lv => ({ ...lv, [l]: e.target.checked }))} />
              {l.charAt(0).toUpperCase()+l.slice(1)}
            </label>
          ))}
          <div style={{ width:1, height:16, background:'var(--color-border)' }} />
          {/* Snap */}
          <label style={{ display:'flex', alignItems:'center', gap:3, fontSize:10, cursor:'pointer' }}>
            <input type="checkbox" checked={snapToGrid} onChange={e => setSnapToGrid(e.target.checked)} />Snap
          </label>
          {/* Connect mode */}
          <button onClick={() => connecting ? setConnecting(null) : undefined}
            style={{ fontSize:10, padding:'3px 8px', background:connecting?'#f59e0b':'var(--color-bg-elevated)', border:'1px solid var(--color-border)', color:connecting?'#fff':'var(--color-text-primary)', borderRadius:3, cursor:'pointer' }}>
            {connecting ? '⚡ Connecting…' : '→ Connect'}
          </button>
          {!connecting && (
            <select value={connStyle} onChange={e => setConnStyle(e.target.value as typeof connStyle)}
              style={{ fontSize:10, background:'var(--color-bg-input)', color:'var(--color-text-primary)', border:'1px solid var(--color-border)', borderRadius:3, padding:'2px 4px' }}>
              <option value="solid">Solid</option><option value="dashed">Dashed</option>
              <option value="dotted">Dotted</option><option value="thick">Thick</option>
            </select>
          )}
          {/* Zoom */}
          <span style={{ fontSize:10 }}>{Math.round(view.zoom*100)}%</span>
          <button onClick={() => setView(v=>({...v,zoom:Math.min(3,v.zoom*1.2)}))} style={{ fontSize:11, padding:'2px 7px', background:'var(--color-bg-elevated)', border:'1px solid var(--color-border)', borderRadius:3, cursor:'pointer' }}>+</button>
          <button onClick={() => setView(v=>({...v,zoom:Math.max(0.2,v.zoom/1.2)}))} style={{ fontSize:11, padding:'2px 7px', background:'var(--color-bg-elevated)', border:'1px solid var(--color-border)', borderRadius:3, cursor:'pointer' }}>−</button>
          <button onClick={fitToScreen} style={{ fontSize:10, padding:'3px 8px', background:'var(--color-bg-elevated)', border:'1px solid var(--color-border)', borderRadius:3, cursor:'pointer' }}>⊞ Fit</button>
          <div style={{ width:1, height:16, background:'var(--color-border)' }} />
          <button onClick={() => setShowHeader(v=>!v)} style={{ fontSize:10, padding:'3px 8px', background:showHeader?'var(--color-accent)':'var(--color-bg-elevated)', color:showHeader?'#fff':'var(--color-text-primary)', border:'1px solid var(--color-border)', borderRadius:3, cursor:'pointer' }}>📋 Header</button>
          <button onClick={() => setShowPartsList(v=>!v)} style={{ fontSize:10, padding:'3px 8px', background:showPartsList?'var(--color-accent)':'var(--color-bg-elevated)', color:showPartsList?'#fff':'var(--color-text-primary)', border:'1px solid var(--color-border)', borderRadius:3, cursor:'pointer' }}>📊 Parts</button>
          {/* DOC-9-4: Page size for export */}
          <select value={exportPageSize} onChange={e => setExportPageSize(e.target.value)}
            title="Page size for schematic export"
            style={{ fontSize:10, background:'var(--color-bg-input)', color:'var(--color-text-primary)', border:'1px solid var(--color-border)', borderRadius:3, padding:'2px 4px' }}>
            {['Letter','A4','Legal','A3','A2','A1','A0','Arch D','Custom'].map(s => <option key={s} value={s}>{s}</option>)}
          </select>
          <button onClick={exportSvg}    style={{ fontSize:10, padding:'3px 8px', background:'var(--color-bg-elevated)', border:'1px solid var(--color-border)', borderRadius:3, cursor:'pointer' }}>⬇ SVG</button>
          <button onClick={exportPng}    style={{ fontSize:10, padding:'3px 8px', background:'var(--color-bg-elevated)', border:'1px solid var(--color-border)', borderRadius:3, cursor:'pointer' }}>⬇ PNG</button>
          <button onClick={exportDrawio} style={{ fontSize:10, padding:'3px 8px', background:'var(--color-bg-elevated)', border:'1px solid var(--color-border)', borderRadius:3, cursor:'pointer' }}>⬇ Draw.io</button>
          <button onClick={exportCsv}    style={{ fontSize:10, padding:'3px 8px', background:'var(--color-bg-elevated)', border:'1px solid var(--color-border)', borderRadius:3, cursor:'pointer' }}>⬇ CSV</button>
          {/* DOC-7-E-3 + DOC-9-3: Export per-layer views + Export all views */}
          <button
            title="Export all three views (Physical, Network, Power) as separate SVG files"
            onClick={async () => {
              for (const layer of ['physical','network','power'] as const) {
                const prev = { ...layers };
                setLayers({ physical: layer==='physical', network: layer==='network', power: layer==='power' });
                await new Promise(r => setTimeout(r, 150));
                await exportSvg();
                setLayers(prev);
                await new Promise(r => setTimeout(r, 100));
              }
            }}
            style={{ fontSize:10, padding:'3px 8px', background:'#7c3aed', border:'none', color:'#fff', borderRadius:3, cursor:'pointer' }}>
            ⬇ All Views
          </button>
          {(['physical','network','power'] as const).map(layer => (
            <button key={layer}
              title={`Export ${layer} layer only as SVG`}
              onClick={async () => {
                const prev = { ...layers };
                setLayers({ physical: layer==='physical', network: layer==='network', power: layer==='power' });
                await new Promise(r => setTimeout(r, 100));
                await exportSvg();
                setLayers(prev);
              }}
              style={{ fontSize:10, padding:'3px 6px', background:'var(--color-bg-elevated)', border:'1px solid var(--color-border)', borderRadius:3, cursor:'pointer', textTransform:'capitalize' }}>
              ⬇ {layer}
            </button>
          ))}
          <div style={{ width:1, height:16, background:'var(--color-border)' }} />
          <button onClick={handleSaveSchematic}
            style={{ fontSize:10, padding:'3px 8px', background:'var(--color-accent)', border:'none', color:'#fff', borderRadius:3, cursor:'pointer' }}>💾 Save</button>
          <button onClick={handleLoadSchematics}
            style={{ fontSize:10, padding:'3px 8px', background:'var(--color-bg-elevated)', border:'1px solid var(--color-border)', borderRadius:3, cursor:'pointer' }}>📂 Load</button>
          <div style={{ width:1, height:16, background:'var(--color-border)' }} />
          <label style={{ fontSize:10, display:'flex', alignItems:'center', gap:3, cursor:'pointer' }} title="Show/hide mini-map">
            <input type="checkbox" checked={showMinimap} onChange={e=>setShowMinimap(e.target.checked)} />Map
          </label>
          <label style={{ fontSize:10, display:'flex', alignItems:'center', gap:3, cursor:'pointer' }} title="Show/hide ruler">
            <input type="checkbox" checked={showRuler} onChange={e=>setShowRuler(e.target.checked)} />Ruler
          </label>
          <button onClick={() => setShowSiteSurvey(v=>!v)}
            style={{ fontSize:10, padding:'3px 8px', background:showSiteSurvey?'#7c3aed':'var(--color-bg-elevated)', color:showSiteSurvey?'#fff':'var(--color-text-primary)', border:'1px solid var(--color-border)', borderRadius:3, cursor:'pointer' }}>
            🛰 Site Survey
          </button>
          {floorplanBg && (
            <button onClick={() => setFloorplanBg(null)}
              style={{ fontSize:10, padding:'3px 8px', background:'rgba(59,130,246,.2)', border:'1px solid #3b82f6', color:'#90cdf4', borderRadius:3, cursor:'pointer' }}
              title="Remove floor plan background">
              🗺 Clear Floor Plan
            </button>
          )}
        </div>
      </div>

      {/* Header block panel */}
      {showHeader && (
        <div style={{ padding:'8px 12px', borderBottom:'1px solid var(--color-border)', background:'var(--color-bg-surface)', display:'flex', flexWrap:'wrap', gap:8, flexShrink:0 }}>
          {([['company','Company'],['site_name','Site Name'],['site_code','Site Code'],['drawing_title','Title'],['drawing_number','Drawing #'],['revision','Rev'],['date','Date'],['author','Author'],['reviewed_by','Reviewed By']] as [keyof SchematicHeader, string][]).map(([k,l]) => (
            <label key={k} style={{ display:'flex', flexDirection:'column', gap:1, fontSize:9, color:'var(--color-text-secondary)' }}>
              {l}
              <input value={header[k] as string} onChange={e => updateHeader({ [k]: e.target.value })}
                style={{ ...inp9, width:90, color:'var(--color-text-primary)' }} />
            </label>
          ))}
          <label style={{ display:'flex', flexDirection:'column', gap:1, fontSize:9, color:'var(--color-text-secondary)' }}>
            Classification
            <select value={header.classification} onChange={e => updateHeader({ classification: e.target.value as any })}
              style={{ ...inp9, width:90, color:'var(--color-text-primary)' }}>
              {['Internal','Confidential','For Client','Public'].map(v=><option key={v} value={v}>{v}</option>)}
            </select>
          </label>
        </div>
      )}

      {/* Parts list panel */}
      {/* Save panel — title field */}
      <div style={{ padding:'4px 12px', borderBottom:'1px solid var(--color-border)', background:'var(--color-bg-surface)', display:'flex', gap:8, alignItems:'center', flexShrink:0 }}>
        <span style={{ fontSize:10, color:'var(--color-text-secondary)', whiteSpace:'nowrap' }}>Title:</span>
        <input value={schematicTitle} onChange={e => setSchematicTitle(e.target.value)}
          style={{ flex:1, background:'var(--color-bg-input)', color:'var(--color-text-primary)', border:'1px solid var(--color-border)', borderRadius:3, padding:'2px 6px', fontSize:11 }} />
      </div>

      {/* Load panel */}
      {showSavePanel && (
        <div style={{ padding:'8px 12px', borderBottom:'1px solid var(--color-border)', background:'var(--color-bg-surface)', flexShrink:0 }}>
          <div style={{ fontSize:11, fontWeight:600, marginBottom:6 }}>Saved {subtype} Schematics</div>
          {savedSchematics.length === 0
            ? <div style={{ fontSize:11, color:'var(--color-text-secondary)' }}>No saved schematics found.</div>
            : <div style={{ display:'flex', gap:8, flexWrap:'wrap' }}>
                {savedSchematics.map(s => (
                  <button key={s.id} onClick={() => handleLoadSchematic(s.id)}
                    style={{ fontSize:11, background:'var(--color-bg-elevated)', border:'1px solid var(--color-border)', color:'var(--color-text-primary)', padding:'4px 10px', borderRadius:4, cursor:'pointer' }}>
                    {s.title} <span style={{ color:'var(--color-text-secondary)' }}>Rev {s.revision} · {s.updated_at?.slice(0,10)}</span>
                  </button>
                ))}
              </div>
          }
          <button onClick={() => setShowSavePanel(false)}
            style={{ marginTop:6, fontSize:10, background:'transparent', border:'none', color:'var(--color-text-secondary)', cursor:'pointer' }}>Close</button>
        </div>
      )}

      {showPartsList && (
        <div style={{ borderBottom:'1px solid var(--color-border)', background:'var(--color-bg-surface)', maxHeight:230, display:'flex', flexDirection:'column', flexShrink:0 }}>
          {/* Appendix tabs */}
          <div style={{ display:'flex', borderBottom:'1px solid var(--color-border)', flexShrink:0 }}>
            {([['parts','Parts List'],['cable','Cable Schedule'],['circuit','Circuit Directory'],['changelog','Change Log'],['unmatched','Unmatched']] as const).map(([id,label]) => (
              <button key={id} onClick={() => setAppendixTab(id)}
                style={{ padding:'4px 10px', fontSize:10, background:appendixTab===id?'var(--color-accent)':'transparent', color:appendixTab===id?'#fff':'var(--color-text-secondary)', border:'none', cursor:'pointer' }}>
                {label}
              </button>
            ))}
            <button onClick={() => setShowPartsList(false)} style={{ marginLeft:'auto', padding:'4px 8px', background:'transparent', border:'none', color:'var(--color-text-secondary)', cursor:'pointer', fontSize:13 }}>×</button>
          </div>
          <div style={{ flex:1, overflowY:'auto', padding:'8px 12px' }}>
          {appendixTab === 'parts' && <>
          <div style={{ fontWeight:600, fontSize:11, marginBottom:6 }}>Parts List / Bill of Materials ({partRows.length} items)</div>
          <table style={{ width:'100%', borderCollapse:'collapse', fontSize:10 }}>
            <thead><tr style={{ background:'var(--color-bg-elevated)' }}>
              {['#','Label','Make/Model','Serial','Asset Tag','IP','Status','Notes'].map(h=><th key={h} style={{ padding:'3px 6px', textAlign:'left', borderBottom:'1px solid var(--color-border)' }}>{h}</th>)}
            </tr></thead>
            <tbody>
              {partRows.map((el,i) => (
                <tr key={el.id} onClick={()=>setSelected(el.id)} style={{ cursor:'pointer', background:selected===el.id?'var(--color-bg-elevated)':'transparent' }}>
                  <td style={{ padding:'2px 6px', borderBottom:'1px solid var(--color-border)' }}>{i+1}</td>
                  <td style={{ padding:'2px 6px', borderBottom:'1px solid var(--color-border)' }}>{el.label}</td>
                  <td style={{ padding:'2px 6px', borderBottom:'1px solid var(--color-border)' }}>{[el.props.make,el.props.model].filter(Boolean).join(' ')}</td>
                  <td style={{ padding:'2px 6px', borderBottom:'1px solid var(--color-border)' }}>{el.props.serial}</td>
                  <td style={{ padding:'2px 6px', borderBottom:'1px solid var(--color-border)' }}>{el.props.asset_tag}</td>
                  <td style={{ padding:'2px 6px', borderBottom:'1px solid var(--color-border)' }}>{el.props.ip}</td>
                  <td style={{ padding:'2px 6px', borderBottom:'1px solid var(--color-border)' }}>
                    <span style={{ color:STATUS_COLORS[el.props.status??'active']??'#999' }}>{el.props.status??'active'}</span>
                  </td>
                  <td style={{ padding:'2px 6px', borderBottom:'1px solid var(--color-border)', maxWidth:120, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{el.props.notes}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </>}

          {/* Cable Schedule (DOC-7-F-2) */}
          {appendixTab === 'cable' && (
            <div>
              <div style={{ fontWeight:600, fontSize:11, marginBottom:6 }}>Cable Schedule</div>
              {connections.length === 0
                ? <div style={{ fontSize:11, color:'var(--color-text-secondary)' }}>No connections defined yet.</div>
                : <table style={{ width:'100%', borderCollapse:'collapse', fontSize:10 }}>
                    <thead><tr style={{ background:'var(--color-bg-elevated)' }}>
                      {['Run ID','From','To','Style','Label'].map(h=><th key={h} style={{ padding:'3px 6px', textAlign:'left', borderBottom:'1px solid var(--color-border)' }}>{h}</th>)}
                    </tr></thead>
                    <tbody>
                      {connections.map((c, i) => {
                        const fromEl = elements.find(e=>e.id===c.from);
                        const toEl   = elements.find(e=>e.id===c.to);
                        return (
                          <tr key={c.id} style={{ borderBottom:'1px solid var(--color-border)' }}>
                            <td style={{ padding:'2px 6px' }}>CABLE-{String(i+1).padStart(3,'0')}</td>
                            <td style={{ padding:'2px 6px' }}>{fromEl?.label ?? c.from}</td>
                            <td style={{ padding:'2px 6px' }}>{toEl?.label ?? c.to}</td>
                            <td style={{ padding:'2px 6px' }}>{c.style}</td>
                            <td style={{ padding:'2px 6px' }}>{c.label}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
              }
            </div>
          )}

          {/* Circuit Directory (DOC-7-F-3) */}
          {appendixTab === 'circuit' && (
            <div>
              <div style={{ fontWeight:600, fontSize:11, marginBottom:6 }}>Circuit Directory</div>
              {elements.filter(e=>e.type==='firewall_1u'||e.type==='pdu_1u'||e.type==='ups_2u'||e.type==='ups_4u').length === 0
                ? <div style={{ fontSize:11, color:'var(--color-text-secondary)' }}>Add electrical elements (UPS, PDU, Firewall) to generate the circuit directory.</div>
                : <table style={{ width:'100%', borderCollapse:'collapse', fontSize:10 }}>
                    <thead><tr style={{ background:'var(--color-bg-elevated)' }}>
                      {['#','Equipment','Asset Tag','IP','Status','Notes'].map(h=><th key={h} style={{ padding:'3px 6px', textAlign:'left', borderBottom:'1px solid var(--color-border)' }}>{h}</th>)}
                    </tr></thead>
                    <tbody>
                      {elements.filter(e=>e.layer==='power').map((el, i) => (
                        <tr key={el.id} style={{ borderBottom:'1px solid var(--color-border)' }}>
                          <td style={{ padding:'2px 6px' }}>{i+1}</td>
                          <td style={{ padding:'2px 6px' }}>{el.label}</td>
                          <td style={{ padding:'2px 6px' }}>{el.props.asset_tag}</td>
                          <td style={{ padding:'2px 6px' }}>{el.props.ip}</td>
                          <td style={{ padding:'2px 6px' }}>{el.props.status??'active'}</td>
                          <td style={{ padding:'2px 6px' }}>{el.props.notes}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
              }
            </div>
          )}

          {/* Change Log (DOC-7-F-4) */}
          {appendixTab === 'changelog' && (
            <div>
              <div style={{ fontWeight:600, fontSize:11, marginBottom:6 }}>Change Log</div>
              {changeLog.length === 0
                ? <div style={{ fontSize:11, color:'var(--color-text-secondary)' }}>No revisions yet. Each export with revision bump adds an entry here.</div>
                : <table style={{ width:'100%', borderCollapse:'collapse', fontSize:10 }}>
                    <thead><tr style={{ background:'var(--color-bg-elevated)' }}>
                      {['Rev','Date','Description'].map(h=><th key={h} style={{ padding:'3px 6px', textAlign:'left', borderBottom:'1px solid var(--color-border)' }}>{h}</th>)}
                    </tr></thead>
                    <tbody>
                      {changeLog.map((c, i) => (
                        <tr key={i} style={{ borderBottom:'1px solid var(--color-border)' }}>
                          <td style={{ padding:'2px 6px' }}>{c.revision}</td>
                          <td style={{ padding:'2px 6px' }}>{c.date}</td>
                          <td style={{ padding:'2px 6px' }}>{c.description}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
              }
            </div>
          )}

          {/* Unmatched Devices (DOC-7-F-5) */}
          {appendixTab === 'unmatched' && (
            <div>
              <div style={{ fontWeight:600, fontSize:11, marginBottom:6 }}>Unmatched / Unmanaged Devices</div>
              {elements.filter(e=>e.props.match==='unmatched'||e.props.match==='data_only').length === 0
                ? <div style={{ fontSize:11, color:'var(--color-text-secondary)' }}>No unmatched devices. All elements are confirmed or have no match data.</div>
                : <table style={{ width:'100%', borderCollapse:'collapse', fontSize:10 }}>
                    <thead><tr style={{ background:'var(--color-bg-elevated)' }}>
                      {['Badge','Label','Serial','IP','Notes'].map(h=><th key={h} style={{ padding:'3px 6px', textAlign:'left', borderBottom:'1px solid var(--color-border)' }}>{h}</th>)}
                    </tr></thead>
                    <tbody>
                      {elements.filter(e=>e.props.match==='unmatched'||e.props.match==='data_only').map(el => (
                        <tr key={el.id} style={{ borderBottom:'1px solid var(--color-border)' }}>
                          <td style={{ padding:'2px 6px' }}>{el.props.match==='unmatched'?'🔴':'⚪'}</td>
                          <td style={{ padding:'2px 6px' }}>{el.label}</td>
                          <td style={{ padding:'2px 6px' }}>{el.props.serial}</td>
                          <td style={{ padding:'2px 6px' }}>{el.props.ip}</td>
                          <td style={{ padding:'2px 6px' }}>{el.props.notes}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
              }
            </div>
          )}
          </div>
        </div>
      )}

      {/* Main area: library | canvas | properties */}
      <div style={{ display:'flex', flex:1, overflow:'hidden' }}>

        {/* Element library */}
        <div style={{ width:130, flexShrink:0, borderRight:'1px solid var(--color-border)', overflowY:'auto', background:'var(--color-bg-surface)', padding:6 }}>
          <div style={{ fontSize:10, color:'var(--color-text-secondary)', marginBottom:6, fontWeight:600 }}>Elements</div>
          <div style={{ display:'flex', flexDirection:'column', gap:5 }}>
            {lib.map(def => (
              <div key={def.type}
                draggable
                onDragStart={() => handleLibDragStart(def)}
                style={{ padding:'5px 6px', background:'var(--color-bg-elevated)', border:'1px solid var(--color-border)', borderRadius:4, cursor:'grab', fontSize:10, display:'flex', alignItems:'center', gap:5 }}>
                <span style={{ fontSize:14 }}>{def.icon}</span>
                <span style={{ color:'var(--color-text-primary)' }}>{def.label}</span>
              </div>
            ))}
          </div>
          {/* Quick connection color */}
          <div style={{ marginTop:10, fontSize:9, color:'var(--color-text-secondary)' }}>Connection color</div>
          <input type="color" value={connColor} onChange={e => setConnColor(e.target.value)}
            style={{ width:'100%', height:24, marginTop:4, border:'none', borderRadius:3, cursor:'pointer' }} />
          <div style={{ marginTop:8, fontSize:9, color:'var(--color-text-secondary)' }}>
            💡 Drag elements onto canvas.<br/>Hold Space + drag to pan.
          </div>
        </div>

        {/* Canvas */}
        <div ref={containerRef}
          style={{ flex:1, overflow:'hidden', background:'#1a1a2e', cursor:spaceDown?'grab':connecting?'crosshair':'default', position:'relative' }}
          onWheel={handleWheel}
          onMouseMove={handleMouseMove}
          onMouseUp={handleMouseUp}
          onMouseDown={handleCanvasMouseDown}
          onDragOver={e => e.preventDefault()}
          onDrop={handleCanvasDrop}
        >
          <svg ref={svgRef} style={{ width:'100%', height:'100%' }}>
            <defs>
              {/* Grid pattern */}
              <pattern id="grid" width={gridSpacing} height={gridSpacing} patternUnits="userSpaceOnUse"
                x={view.x % gridSpacing} y={view.y % gridSpacing}>
                <circle cx={0} cy={0} r={0.8} fill="rgba(255,255,255,0.15)" />
              </pattern>
              {/* Arrowhead */}
              <marker id="arrowhead" markerWidth="8" markerHeight="6" refX="7" refY="3" orient="auto">
                <polygon points="0 0, 8 3, 0 6" fill="#9ca3af" />
              </marker>
            </defs>

            {/* Grid background */}
            <rect width="100%" height="100%" fill="url(#grid)" />

            {/* Canvas group (pan/zoom transform) */}
            <g transform={`translate(${view.x}, ${view.y}) scale(${view.zoom})`}>

              {/* Floor plan background image (DOC-8-B-5) */}
              {floorplanBg && (
                <image href={floorplanBg} x={0} y={0} width={1200} height={800} opacity={0.35} preserveAspectRatio="xMidYMid meet" />
              )}

              {/* Connections */}
              {connections.map(conn => {
                const fromEl = elements.find(e => e.id === conn.from);
                const toEl   = elements.find(e => e.id === conn.to);
                const fromLayer = fromEl?.layer ?? 'physical';
                const toLayer   = toEl?.layer   ?? 'physical';
                if (!layers[fromLayer] && !layers[toLayer]) return null;
                return <ConnectionLine key={conn.id} conn={conn} elements={elements} />;
              })}

              {/* Elements */}
              {elements.map(el => {
                if (!layers[el.layer]) return null;
                return (
                  <g key={el.id}
                    transform={`translate(${el.x}, ${el.y})`}
                    onMouseDown={e => handleElMouseDown(e, el.id)}
                    onClick={e => { e.stopPropagation(); if (connecting) return; setSelected(el.id); setShowProps(true); }}
                    style={{ cursor: connecting ? 'crosshair' : 'move' }}
                  >
                    <ElementShape el={el} selected={selected === el.id} />
                  </g>
                );
              })}

              {/* Active connection preview dot */}
              {connecting && elements.find(e => e.id === connecting) && (() => {
                const el = elements.find(e => e.id === connecting)!;
                return <circle cx={el.x+el.w/2} cy={el.y+el.h/2} r={6} fill="#f59e0b" opacity={0.7} />;
              })()}
            </g>
          </svg>

          {/* Drawing number watermark */}
          {header.drawing_number && (
            <div style={{ position:'absolute', bottom:8, right:12, fontSize:10, color:'rgba(255,255,255,0.25)', userSelect:'none' }}>
              {header.site_code && `${header.site_code} · `}{header.drawing_number} Rev {header.revision} · {header.author}
            </div>
          )}

          {/* Ruler (DOC-7-A-7) */}
          {showRuler && (
            <>
              {/* Top ruler */}
              <div style={{ position:'absolute', top:0, left:20, right:0, height:20, background:'rgba(0,0,0,0.5)', borderBottom:'1px solid rgba(255,255,255,0.1)', pointerEvents:'none', overflow:'hidden' }}>
                {Array.from({ length: Math.ceil((containerRef.current?.clientWidth ?? 800) / (GRID_SIZE * view.zoom)) + 1 }, (_, i) => {
                  const xCanvas = i * GRID_SIZE * view.zoom + (view.x % (GRID_SIZE * view.zoom));
                  const xWorld  = Math.round((i * GRID_SIZE * view.zoom - view.x % (GRID_SIZE * view.zoom)) / view.zoom);
                  return xCanvas > 0 ? <div key={i} style={{ position:'absolute', left:xCanvas, top:0, fontSize:8, color:'rgba(255,255,255,0.4)', whiteSpace:'nowrap', paddingLeft:2 }}>{xWorld}</div> : null;
                })}
              </div>
              {/* Left ruler */}
              <div style={{ position:'absolute', top:20, left:0, width:20, bottom:0, background:'rgba(0,0,0,0.5)', borderRight:'1px solid rgba(255,255,255,0.1)', pointerEvents:'none', overflow:'hidden' }}>
                {Array.from({ length: Math.ceil((containerRef.current?.clientHeight ?? 600) / (GRID_SIZE * view.zoom)) + 1 }, (_, i) => {
                  const yCanvas = i * GRID_SIZE * view.zoom + (view.y % (GRID_SIZE * view.zoom));
                  const yWorld  = Math.round((i * GRID_SIZE * view.zoom - view.y % (GRID_SIZE * view.zoom)) / view.zoom);
                  return yCanvas > 20 ? <div key={i} style={{ position:'absolute', top:yCanvas-20, left:0, fontSize:8, color:'rgba(255,255,255,0.4)', writingMode:'vertical-rl', transform:'rotate(180deg)', paddingTop:1 }}>{yWorld}</div> : null;
                })}
              </div>
            </>
          )}

          {/* Mini-map (DOC-7-A-6) */}
          {showMinimap && elements.length > 0 && (() => {
            const bounds = elements.reduce((b, el) => ({
              minX: Math.min(b.minX, el.x), minY: Math.min(b.minY, el.y),
              maxX: Math.max(b.maxX, el.x + el.w), maxY: Math.max(b.maxY, el.y + el.h),
            }), { minX:Infinity, minY:Infinity, maxX:-Infinity, maxY:-Infinity });
            const mw = 140, mh = 90;
            const scale = Math.min(mw / (bounds.maxX - bounds.minX + 40), mh / (bounds.maxY - bounds.minY + 40), 0.15);
            return (
              <div style={{ position:'absolute', bottom:28, right:8, width:mw, height:mh, background:'rgba(0,0,0,0.7)', border:'1px solid rgba(255,255,255,0.15)', borderRadius:4, pointerEvents:'none', overflow:'hidden' }}>
                <div style={{ position:'absolute', top:1, left:3, fontSize:8, color:'rgba(255,255,255,0.4)' }}>Overview</div>
                <svg width={mw} height={mh}>
                  {elements.map(el => (
                    <rect key={el.id}
                      x={(el.x - bounds.minX + 20) * scale}
                      y={(el.y - bounds.minY + 20) * scale + 8}
                      width={Math.max(3, el.w * scale)}
                      height={Math.max(2, el.h * scale)}
                      fill={el.color === 'transparent' ? 'rgba(255,255,255,0.1)' : el.color}
                      opacity={0.7}
                    />
                  ))}
                  {/* Viewport indicator */}
                  {containerRef.current && (() => {
                    const vw = containerRef.current.clientWidth / view.zoom;
                    const vh = containerRef.current.clientHeight / view.zoom;
                    const vx = -view.x / view.zoom;
                    const vy = -view.y / view.zoom;
                    return <rect x={(vx - bounds.minX + 20)*scale} y={(vy - bounds.minY + 20)*scale+8} width={vw*scale} height={vh*scale} fill="none" stroke="rgba(255,255,255,0.4)" strokeWidth={1} />;
                  })()}
                </svg>
              </div>
            );
          })()}

          {/* Empty state */}
          {elements.length === 0 && (
            <div style={{ position:'absolute', inset:0, display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center', pointerEvents:'none' }}>
              <div style={{ fontSize:48, opacity:0.15 }}>📐</div>
              <div style={{ fontSize:13, color:'rgba(255,255,255,0.2)', marginTop:8 }}>Drag elements from the library to start</div>
            </div>
          )}
        </div>

        {/* Properties panel */}
        {showProps && selEl && (
          <div style={{ width:220, flexShrink:0, borderLeft:'1px solid var(--color-border)', background:'var(--color-bg-surface)', overflowY:'auto', padding:10 }}>
            <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom:10 }}>
              <div style={{ fontSize:12, fontWeight:600 }}>Properties</div>
              <button onClick={() => setShowProps(false)} style={{ background:'transparent', border:'none', color:'var(--color-text-secondary)', cursor:'pointer', fontSize:14 }}>×</button>
            </div>

            {/* Label */}
            <PropRow label="Label">
              <input value={selEl.label} onChange={e => updateElProp('label', e.target.value)} style={{ ...inp9, color:'var(--color-text-primary)' }} />
            </PropRow>

            {/* Color */}
            <PropRow label="Color">
              <div style={{ display:'flex', gap:4, alignItems:'center' }}>
                <input type="color" value={selEl.color === 'transparent' ? '#ffffff' : selEl.color} onChange={e => updateElProp('color', e.target.value)}
                  style={{ width:36, height:22, border:'none', borderRadius:3, cursor:'pointer' }} />
                <span style={{ fontSize:9, color:'var(--color-text-secondary)' }}>{selEl.color}</span>
              </div>
            </PropRow>

            {/* Status */}
            <PropRow label="Status">
              <select value={selEl.props.status??'active'} onChange={e => updateElProp('status', e.target.value)}
                style={{ ...inp9, color:'var(--color-text-primary)' }}>
                {['active','decommissioned','planned','unknown','offline'].map(s=><option key={s} value={s}>{s}</option>)}
              </select>
            </PropRow>

            <div style={{ borderTop:'1px solid var(--color-border)', paddingTop:6, marginTop:6 }}>
              <div style={{ fontSize:9, color:'var(--color-text-secondary)', marginBottom:4, fontWeight:600 }}>Asset Fields</div>
              {([
                ['tag','Tag'],['site_code','Site Code'],['make','Make'],['model','Model'],
                ['serial','Serial #'],['asset_tag','Asset Tag'],['ip','IP Address'],
                ['ip2','Secondary IP'],['mac','MAC Address'],['hostname','Hostname'],['os','OS / Firmware'],['photo_ref','Photo Reference'],
              ] as [keyof ElementProps, string][]).map(([k,l]) => (
                <PropRow key={k} label={l}>
                  <input value={(selEl.props[k]??'') as string} onChange={e => updateElProp(k, e.target.value)}
                    style={{ ...inp9, color:'var(--color-text-primary)' }} />
                </PropRow>
              ))}
            </div>

            <div style={{ borderTop:'1px solid var(--color-border)', paddingTop:6, marginTop:6 }}>
              <PropRow label="Notes">
                <textarea value={selEl.props.notes??''} onChange={e => updateElProp('notes', e.target.value)}
                  style={{ ...inp9, height:52, resize:'vertical', color:'var(--color-text-primary)' }} />
              </PropRow>
            </div>

            {/* Match badge */}
            <div style={{ borderTop:'1px solid var(--color-border)', paddingTop:6, marginTop:6 }}>
              <PropRow label="Match">
                <select value={selEl.props.match??''} onChange={e => updateElProp('match', e.target.value)}
                  style={{ ...inp9, color:'var(--color-text-primary)' }}>
                  <option value="">—</option>
                  {(['confirmed','probable','unmatched','data_only'] as const).map(m=><option key={m} value={m}>{MATCH_BADGES[m]} {m}</option>)}
                </select>
              </PropRow>
            </div>

            {/* Connect from this element */}
            <div style={{ borderTop:'1px solid var(--color-border)', paddingTop:6, marginTop:6 }}>
              <button onClick={() => { setConnecting(selEl.id); setShowProps(false); }}
                style={{ width:'100%', padding:'6px', background:'var(--color-bg-elevated)', border:'1px solid var(--color-border)', color:'var(--color-text-primary)', borderRadius:3, cursor:'pointer', fontSize:10 }}>
                → Connect from this element
              </button>
            </div>

            {/* Delete */}
            <button onClick={() => { update({ elements: elements.filter(e => e.id !== selEl.id), connections: connections.filter(c => c.from !== selEl.id && c.to !== selEl.id) }); setSelected(null); setShowProps(false); }}
              style={{ width:'100%', marginTop:6, padding:'5px', background:'rgba(239,68,68,.15)', border:'1px solid #ef4444', color:'#ef4444', borderRadius:3, cursor:'pointer', fontSize:10 }}>
              🗑 Delete Element
            </button>
          </div>
        )}
      </div>

      {/* Site Survey panel — bottom drawer */}
      {showSiteSurvey && (
        <div style={{ height:380, borderTop:'2px solid #7c3aed', background:'var(--color-bg-surface)', flexShrink:0 }}>
          <SiteSurveyPanel
            onPlaceElements={newEls => update({ elements: [...elements, ...newEls] })}
            onClose={() => setShowSiteSurvey(false)}
          />
        </div>
      )}
    </div>
  );
};

const PropRow: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div style={{ display:'flex', flexDirection:'column', gap:1, marginBottom:5 }}>
    <span style={{ fontSize:9, color:'var(--color-text-secondary)' }}>{label}</span>
    {children}
  </div>
);

export default SchematicCanvas;
