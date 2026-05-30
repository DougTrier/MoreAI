// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * PictureEditorWorkspace.tsx — More AI Picture Editor (P1)
 * =========================================================
 * Dead simple for everyone. Left sidebar tool icons — click a tool,
 * the right panel transforms to show only that tool's controls.
 *
 * P1 covers: IMG-1/2/3/4-A/4-B/4-G/4-H/4-J/5/6
 * - Import (disk, clipboard), canvas with CSS-filter adjustments
 * - Crop with 50+ platform presets
 * - Text overlays (hover-to-remove element model)
 * - Adjustments (brightness, contrast, saturation, temperature, sharpness)
 * - Resize & Rotate (with DPI, flip, percentage)
 * - Export (PNG/JPEG/WEBP) with Save As dialog, remembers last path
 */

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { open, save } from '@tauri-apps/plugin-dialog';
import { writeFile } from '@tauri-apps/plugin-fs';

// ── Types ─────────────────────────────────────────────────────────────────────

interface TextElement {
  id: string; text: string;
  x: number; y: number;        // percent of image width/height
  fontSize: number; fontFamily: string;
  color: string; bgColor: string;
  bold: boolean; italic: boolean;
  align: 'left' | 'center' | 'right';
}

interface Adjustments {
  brightness: number;   // -100 to +100
  contrast:   number;
  saturation: number;
  temperature: number;  // -100 (cool) to +100 (warm)
  sharpness:  number;   // 0 to +100
}

interface CropState {
  x: number; y: number; w: number; h: number;
  lockRatio: boolean; preset: string;
}

type ActiveTool = 'select' | 'crop' | 'text' | 'adjust' | 'resize';

const DEFAULT_ADJ: Adjustments = { brightness:0, contrast:0, saturation:0, temperature:0, sharpness:0 };

// ── Platform crop presets ─────────────────────────────────────────────────────

interface CropPreset { label: string; w: number; h: number; group: string; }

const CROP_PRESETS: CropPreset[] = [
  // Profile Pictures
  { group:'Profile Pictures', label:'Instagram Profile', w:320, h:320 },
  { group:'Profile Pictures', label:'Facebook Profile', w:180, h:180 },
  { group:'Profile Pictures', label:'Twitter / X Profile', w:400, h:400 },
  { group:'Profile Pictures', label:'LinkedIn Profile', w:400, h:400 },
  { group:'Profile Pictures', label:'YouTube Channel Icon', w:800, h:800 },
  { group:'Profile Pictures', label:'TikTok Profile', w:200, h:200 },
  { group:'Profile Pictures', label:'Discord Avatar', w:512, h:512 },
  { group:'Profile Pictures', label:'Reddit Avatar', w:256, h:256 },
  { group:'Profile Pictures', label:'Twitch Profile', w:600, h:600 },
  { group:'Profile Pictures', label:'GitHub Avatar', w:500, h:500 },
  { group:'Profile Pictures', label:'Steam Avatar', w:184, h:184 },
  { group:'Profile Pictures', label:'Xbox Gamerpic', w:1080, h:1080 },
  { group:'Profile Pictures', label:'PlayStation Avatar', w:256, h:256 },
  { group:'Profile Pictures', label:'Microsoft Account', w:448, h:448 },
  { group:'Profile Pictures', label:'Apple ID Photo', w:256, h:256 },
  { group:'Profile Pictures', label:'Google Account', w:512, h:512 },
  { group:'Profile Pictures', label:'Zoom Profile', w:400, h:400 },
  { group:'Profile Pictures', label:'Teams Profile', w:648, h:648 },
  // Banners & Covers
  { group:'Banners & Covers', label:'Facebook Cover', w:820, h:312 },
  { group:'Banners & Covers', label:'Twitter / X Header', w:1500, h:500 },
  { group:'Banners & Covers', label:'LinkedIn Banner', w:1584, h:396 },
  { group:'Banners & Covers', label:'YouTube Channel Art', w:2560, h:1440 },
  { group:'Banners & Covers', label:'Twitch Offline Banner', w:1920, h:1080 },
  { group:'Banners & Covers', label:'LinkedIn Company Cover', w:1128, h:191 },
  { group:'Banners & Covers', label:'Steam Background', w:1920, h:1080 },
  // Content & Thumbnails
  { group:'Content & Thumbnails', label:'YouTube Thumbnail', w:1280, h:720 },
  { group:'Content & Thumbnails', label:'Instagram Post Square', w:1080, h:1080 },
  { group:'Content & Thumbnails', label:'Instagram Post Portrait', w:1080, h:1350 },
  { group:'Content & Thumbnails', label:'Instagram Story / TikTok', w:1080, h:1920 },
  { group:'Content & Thumbnails', label:'Pinterest Pin', w:1000, h:1500 },
  { group:'Content & Thumbnails', label:'Twitter / X Post', w:1200, h:675 },
  { group:'Content & Thumbnails', label:'Facebook Post', w:1200, h:630 },
  { group:'Content & Thumbnails', label:'LinkedIn Post', w:1200, h:627 },
  { group:'Content & Thumbnails', label:'Open Graph / Link Preview', w:1200, h:630 },
  // Professional & Print
  { group:'Professional & Print', label:'Business Card', w:1050, h:600 },
  { group:'Professional & Print', label:'Resume Headshot', w:413, h:531 },
  { group:'Professional & Print', label:'Email Signature', w:600, h:200 },
  { group:'Professional & Print', label:'A4 Document Header', w:794, h:150 },
  { group:'Professional & Print', label:'Presentation 16:9', w:1920, h:1080 },
  { group:'Professional & Print', label:'Presentation 4:3', w:1024, h:768 },
  // Gaming
  { group:'Gaming', label:'Steam Capsule / Header', w:460, h:215 },
  { group:'Gaming', label:'Itch.io Game Cover', w:630, h:500 },
  { group:'Gaming', label:'Xbox Store Art', w:1920, h:1080 },
  { group:'Gaming', label:'Discord Server Banner', w:960, h:540 },
  { group:'Gaming', label:'Discord Server Icon', w:512, h:512 },
  // Wallpapers
  { group:'Wallpapers', label:'Desktop 1080p', w:1920, h:1080 },
  { group:'Wallpapers', label:'Desktop 4K', w:3840, h:2160 },
  { group:'Wallpapers', label:'Desktop Ultrawide', w:2560, h:1080 },
  { group:'Wallpapers', label:'Phone Wallpaper', w:1080, h:1920 },
  { group:'Wallpapers', label:'Tablet Wallpaper', w:2048, h:1536 },
];

const PRESET_GROUPS = [...new Set(CROP_PRESETS.map(p => p.group))];

const FONTS = ['Arial','Georgia','Times New Roman','Impact','Courier New','Helvetica','Roboto','Verdana'];

const TOOLS: { id: ActiveTool; icon: string; title: string }[] = [
  { id:'select',  icon:'🖱',  title:'Select / Move — click elements to select, drag to reposition' },
  { id:'crop',    icon:'✂️',  title:'Crop — drag handles or pick a platform preset' },
  { id:'text',    icon:'T',   title:'Text — click canvas to place a title card' },
  { id:'adjust',  icon:'🎨',  title:'Adjustments — brightness, contrast, saturation, temperature, sharpness' },
  { id:'resize',  icon:'📐',  title:'Resize & Rotate — change dimensions, DPI, flip, rotate' },
];

// ── CSS filter builder ────────────────────────────────────────────────────────

function buildFilter(adj: Adjustments): string {
  const b = 1 + adj.brightness / 100;
  const c = 1 + adj.contrast   / 100;
  const s = 1 + adj.saturation / 100;
  const h = adj.temperature * 0.5;   // ≈ hue-rotate for warm/cool
  const sharp = adj.sharpness > 0 ? `contrast(${1 + adj.sharpness * 0.003})` : '';
  return `brightness(${b.toFixed(3)}) contrast(${c.toFixed(3)}) saturate(${s.toFixed(3)}) hue-rotate(${h.toFixed(1)}deg) ${sharp}`.trim();
}

// ── Component ─────────────────────────────────────────────────────────────────

export const PictureEditorWorkspace: React.FC = () => {
  const [imageUrl, setImageUrl]         = useState<string | null>(null);
  const [_imageFile, setImageFile]       = useState<string | null>(null);
  const [imageW, setImageW]             = useState(0);
  const [imageH, setImageH]             = useState(0);
  const [activeTool, setActiveTool]     = useState<ActiveTool>('select');
  const [adj, setAdj]                   = useState<Adjustments>(DEFAULT_ADJ);
  const [textElements, setTextElements] = useState<TextElement[]>([]);
  const [selectedElId, setSelectedElId] = useState<string | null>(null);
  const [hoveredElId, setHoveredElId]   = useState<string | null>(null);
  const [crop, setCrop]                 = useState<CropState>({ x:0, y:0, w:1, h:1, lockRatio:false, preset:'Custom' });
  const [resizeW, setResizeW]           = useState(0);
  const [resizeH, setResizeH]           = useState(0);
  const [resizeDpi, setResizeDpi]       = useState(72);
  const [lockAspect, setLockAspect]     = useState(true);
  const [rotation, setRotation]         = useState(0);
  const [flipH, setFlipH]               = useState(false);
  const [flipV, setFlipV]               = useState(false);
  const [statusMsg, setStatusMsg]       = useState('');
  const [exporting, setExporting]       = useState(false);
  // Text input state
  const [newText, setNewText]           = useState('');
  const [textFont, setTextFont]         = useState('Arial');
  const [textSize, setTextSize]         = useState(36);
  const [textColor, setTextColor]       = useState('#ffffff');
  const [textBg, setTextBg]             = useState('transparent');
  const [textBold, setTextBold]         = useState(false);
  const [textItalic, setTextItalic]     = useState(false);
  const [textAlign, setTextAlign]       = useState<'left'|'center'|'right'>('center');
  const imgRef                          = useRef<HTMLImageElement>(null);
  const canvasRef                       = useRef<HTMLDivElement>(null);
  const exportCanvasRef                 = useRef<HTMLCanvasElement>(null);

  // ── Load image ─────────────────────────────────────────────────────────────

  const loadImage = useCallback((url: string, filePath?: string) => {
    const img = new Image();
    img.onload = () => {
      setImageW(img.naturalWidth);
      setImageH(img.naturalHeight);
      setResizeW(img.naturalWidth);
      setResizeH(img.naturalHeight);
      setCrop({ x:0, y:0, w:img.naturalWidth, h:img.naturalHeight, lockRatio:false, preset:'Custom' });
    };
    img.src = url;
    setImageUrl(url);
    if (filePath) setImageFile(filePath);
    setTextElements([]);
    setSelectedElId(null);
    setAdj(DEFAULT_ADJ);
    setRotation(0);
    setFlipH(false); setFlipV(false);
    setStatusMsg('');
  }, []);

  const handleImport = async () => {
    const path = await open({
      title:'Open Image',
      filters:[{ name:'Images', extensions:['jpg','jpeg','png','webp','bmp','gif','tiff'] }],
      multiple:false,
    }) as string | null;
    if (!path) return;
    const { convertFileSrc } = await import('@tauri-apps/api/core');
    loadImage(convertFileSrc(path), path);
  };

  // Paste from clipboard
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.type.startsWith('image/')) {
          const blob = item.getAsFile();
          if (blob) {
            const url = URL.createObjectURL(blob);
            loadImage(url);
          }
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [loadImage]);

  // ── Crop preset ────────────────────────────────────────────────────────────

  const applyCropPreset = (preset: string) => {
    const p = CROP_PRESETS.find(cp => cp.label === preset);
    if (!p || !imageW || !imageH) { setCrop(prev => ({ ...prev, preset })); return; }
    // Center-crop to fit the preset's aspect ratio
    const targetRatio = p.w / p.h;
    const srcRatio    = imageW / imageH;
    let cw, ch, cx, cy;
    if (srcRatio > targetRatio) {
      ch = imageH; cw = Math.round(imageH * targetRatio);
      cx = Math.round((imageW - cw) / 2); cy = 0;
    } else {
      cw = imageW; ch = Math.round(imageW / targetRatio);
      cx = 0; cy = Math.round((imageH - ch) / 2);
    }
    setCrop({ x:cx, y:cy, w:cw, h:ch, lockRatio:true, preset });
    setResizeW(p.w); setResizeH(p.h);
  };

  // ── Text placement ─────────────────────────────────────────────────────────

  const handleCanvasClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (activeTool !== 'text' || !newText.trim() || !canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    const xPct = (e.clientX - rect.left) / rect.width;
    const yPct = (e.clientY - rect.top)  / rect.height;
    const el: TextElement = {
      id: `txt_${Date.now()}`, text: newText,
      x: xPct, y: yPct,
      fontSize: textSize, fontFamily: textFont,
      color: textColor, bgColor: textBg,
      bold: textBold, italic: textItalic, align: textAlign,
    };
    setTextElements(prev => [...prev, el]);
    setSelectedElId(el.id);
  };

  const removeElement = (id: string) => {
    setTextElements(prev => prev.filter(e => e.id !== id));
    if (selectedElId === id) setSelectedElId(null);
  };

  // ── Export ─────────────────────────────────────────────────────────────────

  const handleExport = async (fmt: 'png' | 'jpeg' | 'webp') => {
    if (!imageUrl || exporting) return;
    setExporting(true);

    const lastPath = localStorage.getItem('img_editor_last_path') || '';
    const ext = fmt;
    const savePath = await save({
      title:'Save Image',
      defaultPath: lastPath ? `${lastPath}/image.${ext}` : `image.${ext}`,
      filters:[{ name: ext.toUpperCase(), extensions:[ext] }],
    }) as string | null;
    if (!savePath) { setExporting(false); return; }

    const dir = savePath.split(/[/\\]/).slice(0,-1).join('/');
    localStorage.setItem('img_editor_last_path', dir);

    try {
      const cvs = document.createElement('canvas');
      const img = imgRef.current;
      if (!img) { setExporting(false); return; }

      // Apply crop
      const srcX = crop.x, srcY = crop.y;
      const srcW = Math.min(crop.w, imageW - srcX);
      const srcH = Math.min(crop.h, imageH - srcY);
      cvs.width  = resizeW || srcW;
      cvs.height = resizeH || srcH;

      const ctx = cvs.getContext('2d')!;

      // Transform for flip/rotate
      ctx.save();
      ctx.translate(cvs.width/2, cvs.height/2);
      ctx.rotate(rotation * Math.PI / 180);
      ctx.scale(flipH ? -1 : 1, flipV ? -1 : 1);
      ctx.translate(-cvs.width/2, -cvs.height/2);

      // Draw image with CSS filter approximation via canvas filter
      ctx.filter = buildFilter(adj);
      ctx.drawImage(img, srcX, srcY, srcW, srcH, 0, 0, cvs.width, cvs.height);
      ctx.restore();

      // Burn in text overlays
      for (const el of textElements) {
        ctx.save();
        ctx.font = `${el.italic?'italic ':''} ${el.bold?'bold ':''} ${el.fontSize}px ${el.fontFamily}`;
        ctx.textAlign = el.align;
        const tx = el.x * cvs.width;
        const ty = el.y * cvs.height;
        if (el.bgColor && el.bgColor !== 'transparent') {
          const metrics = ctx.measureText(el.text);
          const pad = 8;
          ctx.fillStyle = el.bgColor;
          ctx.fillRect(tx - metrics.width/2 - pad, ty - el.fontSize - pad, metrics.width + pad*2, el.fontSize + pad*2);
        }
        ctx.fillStyle = el.color;
        ctx.fillText(el.text, tx, ty);
        ctx.restore();
      }

      const quality = fmt === 'png' ? undefined : 0.92;
      cvs.toBlob(async blob => {
        if (blob) {
          const ab = await blob.arrayBuffer();
          await writeFile(savePath, new Uint8Array(ab));
          setStatusMsg(`Saved as ${savePath.split(/[/\\]/).pop()}`);
          setTimeout(()=>setStatusMsg(''), 3000);
        }
        setExporting(false);
      }, `image/${fmt}`, quality);

    } catch (e: any) { setStatusMsg(String(e)); setExporting(false); }
  };

  const handleCopyToClipboard = async () => {
    if (!imageUrl) return;
    try {
      const resp = await fetch(imageUrl);
      const blob = await resp.blob();
      await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })]);
      setStatusMsg('Copied to clipboard ✓');
      setTimeout(()=>setStatusMsg(''), 2000);
    } catch { setStatusMsg('Copy failed — use Export instead'); }
  };

  // ── Resize helpers ─────────────────────────────────────────────────────────

  const updateResizeW = (w: number) => {
    setResizeW(w);
    if (lockAspect && imageH > 0) setResizeH(Math.round(w * imageH / imageW));
  };
  const updateResizeH = (h: number) => {
    setResizeH(h);
    if (lockAspect && imageW > 0) setResizeW(Math.round(h * imageW / imageH));
  };

  // ── Render ─────────────────────────────────────────────────────────────────

  const inpStyle: React.CSSProperties = {
    width:'100%', background:'var(--color-bg-input)', color:'var(--color-text-primary)',
    border:'1px solid var(--color-border)', borderRadius:3, padding:'4px 6px', fontSize:11, boxSizing:'border-box',
  };

  const imgTransform = [
    rotation !== 0 ? `rotate(${rotation}deg)` : '',
    flipH ? 'scaleX(-1)' : '',
    flipV ? 'scaleY(-1)' : '',
  ].filter(Boolean).join(' ') || undefined;

  return (
    <div style={{ display:'flex', flexDirection:'column', height:'100%', background:'var(--color-bg-primary)', color:'var(--color-text-primary)' }}>

      {/* Header */}
      <div style={{ padding:'7px 14px', borderBottom:'1px solid var(--color-border)', display:'flex', alignItems:'center', gap:10, flexShrink:0 }}>
        <h2 style={{ margin:0, fontSize:16 }}>Picture Editor</h2>
        {statusMsg && <span style={{ fontSize:11, color:'var(--color-text-secondary)' }}>{statusMsg}</span>}
        <div style={{ marginLeft:'auto', display:'flex', gap:6 }}>
          <button onClick={handleImport}
            style={{ fontSize:11, background:'var(--color-bg-elevated)', border:'1px solid var(--color-border)', color:'var(--color-text-primary)', padding:'4px 10px', borderRadius:4, cursor:'pointer' }}
            title="Import an image from disk">
            📂 Import
          </button>
          <button onClick={() => { setImageUrl(null); setTextElements([]); setAdj(DEFAULT_ADJ); }}
            disabled={!imageUrl}
            style={{ fontSize:11, background:'var(--color-bg-elevated)', border:'1px solid var(--color-border)', color:'var(--color-text-primary)', padding:'4px 10px', borderRadius:4, cursor:'pointer', opacity:imageUrl?1:0.4 }}>
            🗑 Clear
          </button>
          <button onClick={handleCopyToClipboard} disabled={!imageUrl}
            style={{ fontSize:11, background:'var(--color-bg-elevated)', border:'1px solid var(--color-border)', color:'var(--color-text-primary)', padding:'4px 10px', borderRadius:4, cursor:'pointer', opacity:imageUrl?1:0.4 }}
            title="Copy current image to clipboard">
            📋 Copy
          </button>
          {(['png','jpeg','webp'] as const).map(fmt => (
            <button key={fmt} onClick={() => handleExport(fmt)} disabled={!imageUrl || exporting}
              style={{ fontSize:11, background: fmt==='png'?'var(--color-accent)':'var(--color-bg-elevated)', border:'1px solid var(--color-border)', color: fmt==='png'?'#fff':'var(--color-text-primary)', padding:'4px 10px', borderRadius:4, cursor:'pointer', opacity:imageUrl&&!exporting?1:0.4 }}
              title={`Export as ${fmt.toUpperCase()}`}>
              ⬇ {fmt.toUpperCase()}
            </button>
          ))}
        </div>
      </div>

      <div style={{ display:'flex', flex:1, overflow:'hidden' }}>

        {/* ── Left sidebar — tool icons ── */}
        <div style={{ width:50, flexShrink:0, borderRight:'1px solid var(--color-border)', background:'var(--color-bg-surface)', display:'flex', flexDirection:'column', alignItems:'center', paddingTop:8, gap:4 }}>
          {TOOLS.map(t => (
            <button key={t.id} onClick={() => setActiveTool(t.id)} title={t.title}
              style={{ width:38, height:38, display:'flex', alignItems:'center', justifyContent:'center', fontSize:18, background:activeTool===t.id?'var(--color-accent)':'transparent', border:activeTool===t.id?'1px solid var(--color-accent)':'1px solid transparent', borderRadius:6, cursor:'pointer', color:activeTool===t.id?'#fff':'var(--color-text-primary)' }}>
              {t.icon}
            </button>
          ))}
        </div>

        {/* ── Canvas area ── */}
        <div ref={canvasRef}
          onClick={handleCanvasClick}
          style={{ flex:1, overflow:'auto', background:'#1a1a2e', display:'flex', alignItems:'center', justifyContent:'center', cursor:activeTool==='text'?'crosshair':'default', position:'relative', minWidth:0 }}>

          {!imageUrl ? (
            <div style={{ textAlign:'center', color:'rgba(255,255,255,0.3)', userSelect:'none' }}
              onDrop={e => { e.preventDefault(); const f=e.dataTransfer.files[0]; if(f&&f.type.startsWith('image/')){const u=URL.createObjectURL(f);loadImage(u);} }}
              onDragOver={e=>e.preventDefault()}>
              <div style={{ fontSize:64, marginBottom:16 }}>🖼️</div>
              <div style={{ fontSize:14 }}>Drop an image here, click Import, or press Ctrl+V to paste</div>
            </div>
          ) : (
            <div style={{ position:'relative', display:'inline-block', boxShadow:'0 4px 24px rgba(0,0,0,.6)' }}>
              <img ref={imgRef} src={imageUrl} alt=""
                style={{ display:'block', maxWidth:'100%', maxHeight:'calc(100vh - 200px)', filter:buildFilter(adj), transform:imgTransform, transformOrigin:'center center' }}
                onLoad={e => { const i=e.currentTarget; setImageW(i.naturalWidth); setImageH(i.naturalHeight); setResizeW(i.naturalWidth); setResizeH(i.naturalHeight); }}
              />

              {/* Crop overlay */}
              {activeTool === 'crop' && crop.preset !== 'Custom' && (
                <div style={{ position:'absolute', inset:0, pointerEvents:'none' }}>
                  {/* Darken areas outside crop */}
                  <div style={{ position:'absolute', inset:0, background:'rgba(0,0,0,0.5)', maskImage:`inset(${crop.y/imageH*100}% ${(1-(crop.x+crop.w)/imageW)*100}% ${(1-(crop.y+crop.h)/imageH)*100}% ${crop.x/imageW*100}%)`, WebkitMaskImage:`inset(${crop.y/imageH*100}% ${(1-(crop.x+crop.w)/imageW)*100}% ${(1-(crop.y+crop.h)/imageH)*100}% ${crop.x/imageW*100}%)` }} />
                  <div style={{ position:'absolute', left:`${crop.x/imageW*100}%`, top:`${crop.y/imageH*100}%`, width:`${crop.w/imageW*100}%`, height:`${crop.h/imageH*100}%`, border:'2px solid #3b82f6', boxSizing:'border-box' }}>
                    <div style={{ position:'absolute', top:-4, left:-4, width:8, height:8, background:'#3b82f6', borderRadius:'50%' }} />
                    <div style={{ position:'absolute', top:-4, right:-4, width:8, height:8, background:'#3b82f6', borderRadius:'50%' }} />
                    <div style={{ position:'absolute', bottom:-4, left:-4, width:8, height:8, background:'#3b82f6', borderRadius:'50%' }} />
                    <div style={{ position:'absolute', bottom:-4, right:-4, width:8, height:8, background:'#3b82f6', borderRadius:'50%' }} />
                  </div>
                </div>
              )}

              {/* Text overlays — hover to remove */}
              {textElements.map(el => (
                <div key={el.id}
                  onMouseEnter={() => setHoveredElId(el.id)}
                  onMouseLeave={() => setHoveredElId(null)}
                  onClick={e => { e.stopPropagation(); setSelectedElId(el.id); }}
                  style={{ position:'absolute', left:`${el.x*100}%`, top:`${el.y*100}%`, transform:'translate(-50%,-50%)', cursor:'move', outline:selectedElId===el.id?'2px dashed #f59e0b':'none', outlineOffset:4 }}>
                  <span style={{ fontFamily:el.fontFamily, fontSize:el.fontSize, fontWeight:el.bold?'bold':'normal', fontStyle:el.italic?'italic':'normal', color:el.color, background:el.bgColor === 'transparent' ? undefined : el.bgColor, padding:'4px 8px', textAlign:el.align, whiteSpace:'nowrap', display:'block', textShadow:'0 1px 3px rgba(0,0,0,.8)' }}>
                    {el.text}
                  </span>
                  {hoveredElId === el.id && (
                    <button onClick={e=>{e.stopPropagation();removeElement(el.id);}}
                      style={{ position:'absolute', top:-10, right:-10, width:20, height:20, borderRadius:'50%', background:'#ef4444', border:'2px solid #fff', color:'#fff', fontSize:12, cursor:'pointer', display:'flex', alignItems:'center', justifyContent:'center', lineHeight:1 }}>×</button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* ── Right tool panel ── */}
        <div style={{ width:230, flexShrink:0, borderLeft:'1px solid var(--color-border)', background:'var(--color-bg-surface)', overflowY:'auto', padding:12 }}>

          {/* SELECT */}
          {activeTool === 'select' && (
            <div>
              <div style={{ fontSize:12, fontWeight:600, marginBottom:8 }}>Select / Move</div>
              <div style={{ fontSize:11, color:'var(--color-text-secondary)', marginBottom:12 }}>
                Click any text element on the canvas to select it.<br/>Hover over an element to reveal the × remove button.
              </div>
              {textElements.length > 0 && (
                <div>
                  <div style={{ fontSize:11, fontWeight:600, marginBottom:6 }}>Placed elements ({textElements.length})</div>
                  {textElements.map(el => (
                    <div key={el.id} style={{ display:'flex', alignItems:'center', gap:6, marginBottom:4, padding:'4px 6px', background:selectedElId===el.id?'var(--color-bg-elevated)':'transparent', borderRadius:3, cursor:'pointer' }}
                      onClick={() => setSelectedElId(el.id)}>
                      <span style={{ flex:1, fontSize:11, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{el.text}</span>
                      <button onClick={e=>{e.stopPropagation();removeElement(el.id);}}
                        style={{ background:'transparent', border:'none', color:'#ef4444', cursor:'pointer', fontSize:14, lineHeight:1 }}>×</button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* CROP */}
          {activeTool === 'crop' && (
            <div>
              <div style={{ fontSize:12, fontWeight:600, marginBottom:8 }}>Crop / Resize</div>
              <div style={{ fontSize:11, color:'var(--color-text-secondary)', marginBottom:8 }}>Crop For:</div>
              <select value={crop.preset} onChange={e => applyCropPreset(e.target.value)} style={inpStyle}>
                <option value="Custom">Custom</option>
                {PRESET_GROUPS.map(g => (
                  <optgroup key={g} label={g}>
                    {CROP_PRESETS.filter(p=>p.group===g).map(p=>(
                      <option key={p.label} value={p.label}>{p.label} ({p.w}×{p.h})</option>
                    ))}
                  </optgroup>
                ))}
              </select>
              {crop.preset !== 'Custom' && (
                <div style={{ marginTop:8, fontSize:11, color:'#3b82f6' }}>
                  Crop: {crop.w}×{crop.h} px (centered)
                </div>
              )}
              <div style={{ marginTop:12, display:'flex', flexDirection:'column', gap:6, fontSize:11 }}>
                <div style={{ display:'flex', gap:6 }}>
                  <label style={{ flex:1, display:'flex', flexDirection:'column', gap:2 }}>
                    X (px)<input type="number" value={crop.x} onChange={e=>setCrop(p=>({...p,x:+e.target.value}))} style={{ ...inpStyle, width:'100%' }} />
                  </label>
                  <label style={{ flex:1, display:'flex', flexDirection:'column', gap:2 }}>
                    Y (px)<input type="number" value={crop.y} onChange={e=>setCrop(p=>({...p,y:+e.target.value}))} style={{ ...inpStyle, width:'100%' }} />
                  </label>
                </div>
                <div style={{ display:'flex', gap:6 }}>
                  <label style={{ flex:1, display:'flex', flexDirection:'column', gap:2 }}>
                    W (px)<input type="number" value={crop.w} onChange={e=>setCrop(p=>({...p,w:+e.target.value}))} style={{ ...inpStyle, width:'100%' }} />
                  </label>
                  <label style={{ flex:1, display:'flex', flexDirection:'column', gap:2 }}>
                    H (px)<input type="number" value={crop.h} onChange={e=>setCrop(p=>({...p,h:+e.target.value}))} style={{ ...inpStyle, width:'100%' }} />
                  </label>
                </div>
                <button onClick={() => setCrop({ x:0, y:0, w:imageW, h:imageH, lockRatio:false, preset:'Custom' })}
                  style={{ padding:'5px', background:'transparent', border:'1px solid var(--color-border)', color:'var(--color-text-primary)', borderRadius:3, cursor:'pointer', fontSize:11 }}>
                  Reset to Full Frame
                </button>
              </div>
            </div>
          )}

          {/* TEXT */}
          {activeTool === 'text' && (
            <div>
              <div style={{ fontSize:12, fontWeight:600, marginBottom:8 }}>Title Cards</div>
              <div style={{ fontSize:11, color: imageUrl?'var(--color-accent)':'var(--color-text-secondary)', marginBottom:8 }}>
                {imageUrl ? 'Type text below then click the image to place it.' : 'Import an image first.'}
              </div>
              <textarea value={newText} onChange={e=>setNewText(e.target.value)} placeholder="Your text here…"
                style={{ ...inpStyle, height:60, resize:'vertical', marginBottom:8 }} />
              <label style={{ fontSize:10, color:'var(--color-text-secondary)', display:'block', marginBottom:3 }}>Font Family</label>
              <select value={textFont} onChange={e=>setTextFont(e.target.value)} style={{ ...inpStyle, marginBottom:6 }}>
                {FONTS.map(f=><option key={f} value={f}>{f}</option>)}
              </select>
              <div style={{ display:'flex', gap:6, marginBottom:6 }}>
                <label style={{ fontSize:10, color:'var(--color-text-secondary)', flex:1 }}>
                  Size<input type="number" min={8} max={200} value={textSize} onChange={e=>setTextSize(+e.target.value)} style={{ ...inpStyle, width:'100%' }} />
                </label>
                <label style={{ fontSize:10, color:'var(--color-text-secondary)', flex:1 }}>
                  Color<input type="color" value={textColor} onChange={e=>setTextColor(e.target.value)} style={{ width:'100%', height:28, border:'1px solid var(--color-border)', borderRadius:3, cursor:'pointer' }} />
                </label>
              </div>
              <label style={{ fontSize:10, color:'var(--color-text-secondary)', display:'block', marginBottom:3 }}>Background</label>
              <div style={{ display:'flex', gap:6, marginBottom:8, alignItems:'center' }}>
                <input type="color" value={textBg === 'transparent' ? '#000000' : textBg} onChange={e=>setTextBg(e.target.value)} style={{ width:36, height:24, border:'1px solid var(--color-border)', borderRadius:3, cursor:'pointer' }} />
                <label style={{ fontSize:10, display:'flex', alignItems:'center', gap:4 }}>
                  <input type="checkbox" checked={textBg==='transparent'} onChange={e=>setTextBg(e.target.checked?'transparent':'#000000aa')} />Transparent
                </label>
              </div>
              <div style={{ display:'flex', gap:4, marginBottom:8 }}>
                {(['left','center','right'] as const).map(a=>(
                  <button key={a} onClick={()=>setTextAlign(a)}
                    style={{ flex:1, padding:'4px', fontSize:10, background:textAlign===a?'var(--color-accent)':'var(--color-bg-elevated)', color:textAlign===a?'#fff':'var(--color-text-primary)', border:'1px solid var(--color-border)', borderRadius:3, cursor:'pointer' }}>
                    {a==='left'?'←':a==='center'?'↔':'→'}
                  </button>
                ))}
              </div>
              <div style={{ display:'flex', gap:6, marginBottom:10 }}>
                <button onClick={()=>setTextBold(v=>!v)} style={{ flex:1, padding:'4px', fontWeight:textBold?'bold':'normal', background:textBold?'var(--color-accent)':'var(--color-bg-elevated)', color:textBold?'#fff':'var(--color-text-primary)', border:'1px solid var(--color-border)', borderRadius:3, cursor:'pointer', fontSize:12 }}>B</button>
                <button onClick={()=>setTextItalic(v=>!v)} style={{ flex:1, padding:'4px', fontStyle:textItalic?'italic':'normal', background:textItalic?'var(--color-accent)':'var(--color-bg-elevated)', color:textItalic?'#fff':'var(--color-text-primary)', border:'1px solid var(--color-border)', borderRadius:3, cursor:'pointer', fontSize:12 }}>I</button>
              </div>
              {textElements.length > 0 && (
                <button onClick={()=>{setTextElements([]); setSelectedElId(null);}}
                  style={{ width:'100%', padding:'5px', background:'transparent', border:'1px solid #ef4444', color:'#ef4444', borderRadius:3, cursor:'pointer', fontSize:10 }}>
                  Clear all text
                </button>
              )}
            </div>
          )}

          {/* ADJUSTMENTS */}
          {activeTool === 'adjust' && (
            <div>
              <div style={{ fontSize:12, fontWeight:600, marginBottom:8 }}>Adjustments</div>
              {([
                ['brightness','Brightness','☀️'],
                ['contrast','Contrast','◑'],
                ['saturation','Saturation','🎨'],
                ['temperature','Temperature (cool/warm)','🌡'],
                ['sharpness','Sharpness','🔍'],
              ] as [keyof Adjustments, string, string][]).map(([key, label, icon]) => (
                <div key={key} style={{ marginBottom:10 }}>
                  <div style={{ display:'flex', justifyContent:'space-between', fontSize:11, marginBottom:3 }}>
                    <span>{icon} {label}</span>
                    <span style={{ color:'var(--color-text-secondary)' }}>{adj[key]}</span>
                  </div>
                  <input type="range" min={key==='sharpness'?0:-100} max={100} value={adj[key]}
                    onChange={e=>setAdj(a=>({...a,[key]:+e.target.value}))}
                    style={{ width:'100%' }} />
                </div>
              ))}
              <div style={{ display:'flex', gap:6, marginTop:4 }}>
                <button onClick={() => setAdj(prev => ({
                  brightness: Math.min(100, prev.brightness + 10),
                  contrast:   Math.min(100, prev.contrast + 5),
                  saturation: Math.min(100, prev.saturation + 15),
                  temperature: prev.temperature,
                  sharpness:  Math.min(100, prev.sharpness + 10),
                })) }
                  style={{ flex:1, padding:'5px', background:'var(--color-accent)', border:'none', color:'#fff', borderRadius:3, cursor:'pointer', fontSize:10 }}>
                  ✨ Auto Enhance
                </button>
                <button onClick={()=>setAdj(DEFAULT_ADJ)}
                  style={{ flex:1, padding:'5px', background:'transparent', border:'1px solid var(--color-border)', color:'var(--color-text-primary)', borderRadius:3, cursor:'pointer', fontSize:10 }}>
                  Reset All
                </button>
              </div>
            </div>
          )}

          {/* RESIZE & ROTATE */}
          {activeTool === 'resize' && (
            <div>
              <div style={{ fontSize:12, fontWeight:600, marginBottom:8 }}>Resize & Rotate</div>
              <div style={{ display:'flex', gap:6, marginBottom:6 }}>
                <label style={{ fontSize:10, color:'var(--color-text-secondary)', flex:1, display:'flex', flexDirection:'column', gap:2 }}>
                  Width (px)<input type="number" value={resizeW} onChange={e=>updateResizeW(+e.target.value)} style={inpStyle} />
                </label>
                <label style={{ fontSize:10, color:'var(--color-text-secondary)', flex:1, display:'flex', flexDirection:'column', gap:2 }}>
                  Height (px)<input type="number" value={resizeH} onChange={e=>updateResizeH(+e.target.value)} style={inpStyle} />
                </label>
              </div>
              <label style={{ fontSize:10, display:'flex', alignItems:'center', gap:6, marginBottom:8 }}>
                <input type="checkbox" checked={lockAspect} onChange={e=>setLockAspect(e.target.checked)} />
                Lock aspect ratio
              </label>
              <div style={{ display:'flex', flexWrap:'wrap', gap:4, marginBottom:8 }}>
                {[50,75,150,200].map(pct=>(
                  <button key={pct} onClick={()=>{updateResizeW(Math.round(imageW*pct/100));}}
                    style={{ padding:'3px 8px', fontSize:10, background:'var(--color-bg-elevated)', border:'1px solid var(--color-border)', color:'var(--color-text-primary)', borderRadius:3, cursor:'pointer' }}>
                    {pct}%
                  </button>
                ))}
              </div>
              <label style={{ fontSize:10, color:'var(--color-text-secondary)', display:'flex', flexDirection:'column', gap:2, marginBottom:10 }}>
                DPI
                <select value={resizeDpi} onChange={e=>setResizeDpi(+e.target.value)} style={inpStyle}>
                  <option value={72}>72 dpi (screen)</option>
                  <option value={150}>150 dpi (web)</option>
                  <option value={300}>300 dpi (print)</option>
                </select>
              </label>
              <div style={{ fontSize:11, fontWeight:600, marginBottom:6 }}>Rotate</div>
              <div style={{ display:'flex', gap:4, marginBottom:8 }}>
                {[[-90,'↺ 90°'],[90,'↻ 90°'],[180,'180°']].map(([deg,lbl])=>(
                  <button key={lbl} onClick={()=>setRotation(r=>(r+(deg as number)+360)%360)}
                    style={{ flex:1, padding:'5px', fontSize:10, background:'var(--color-bg-elevated)', border:'1px solid var(--color-border)', color:'var(--color-text-primary)', borderRadius:3, cursor:'pointer' }}>
                    {lbl}
                  </button>
                ))}
              </div>
              <label style={{ fontSize:10, color:'var(--color-text-secondary)', display:'flex', flexDirection:'column', gap:2, marginBottom:8 }}>
                Custom rotation
                <div style={{ display:'flex', alignItems:'center', gap:6 }}>
                  <input type="range" min={-180} max={180} value={rotation} onChange={e=>setRotation(+e.target.value)} style={{ flex:1 }} />
                  <span style={{ fontSize:10, width:36 }}>{rotation}°</span>
                </div>
              </label>
              <div style={{ fontSize:11, fontWeight:600, marginBottom:6 }}>Flip</div>
              <div style={{ display:'flex', gap:6 }}>
                <button onClick={()=>setFlipH(v=>!v)}
                  style={{ flex:1, padding:'5px', fontSize:10, background:flipH?'var(--color-accent)':'var(--color-bg-elevated)', color:flipH?'#fff':'var(--color-text-primary)', border:'1px solid var(--color-border)', borderRadius:3, cursor:'pointer' }}>
                  ↔ Horizontal
                </button>
                <button onClick={()=>setFlipV(v=>!v)}
                  style={{ flex:1, padding:'5px', fontSize:10, background:flipV?'var(--color-accent)':'var(--color-bg-elevated)', color:flipV?'#fff':'var(--color-text-primary)', border:'1px solid var(--color-border)', borderRadius:3, cursor:'pointer' }}>
                  ↕ Vertical
                </button>
              </div>
              {(rotation !== 0 || flipH || flipV || resizeW !== imageW || resizeH !== imageH) && (
                <button onClick={()=>{setRotation(0);setFlipH(false);setFlipV(false);setResizeW(imageW);setResizeH(imageH);}}
                  style={{ width:'100%', marginTop:8, padding:'5px', background:'transparent', border:'1px solid var(--color-border)', color:'var(--color-text-primary)', borderRadius:3, cursor:'pointer', fontSize:10 }}>
                  Reset
                </button>
              )}
            </div>
          )}

          {/* AI placeholder (P3) */}
          {activeTool !== 'select' && activeTool !== 'crop' && activeTool !== 'text' && activeTool !== 'adjust' && activeTool !== 'resize' && (
            <div style={{ fontSize:11, color:'var(--color-text-secondary)', textAlign:'center', padding:20 }}>Coming in P2/P3</div>
          )}

          {/* Image info footer */}
          {imageUrl && (
            <div style={{ marginTop:16, paddingTop:10, borderTop:'1px solid var(--color-border)', fontSize:10, color:'var(--color-text-secondary)' }}>
              Original: {imageW}×{imageH}px<br/>
              Export: {resizeW}×{resizeH}px · {resizeDpi} dpi<br/>
              {textElements.length > 0 && `${textElements.length} text element${textElements.length>1?'s':''} placed`}
            </div>
          )}
        </div>
      </div>

      {/* Hidden export canvas */}
      <canvas ref={exportCanvasRef} style={{ display:'none' }} />
    </div>
  );
};

export default PictureEditorWorkspace;
