// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * PictureEditorWorkspace.tsx — More AI Picture Editor (P1-P3)
 * ===========================================================
 * Dead simple for everyone. Left sidebar tool icons — click a tool,
 * the right panel transforms to show only that tool's controls.
 */

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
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

// IMG-4-D: Shape elements
interface ShapeElement {
  id: string; kind: 'rect'|'circle'|'triangle'|'star'|'speech'|'heart'|'hexagon'|'checkmark';
  x: number; y: number; w: number; h: number;  // percent
  fill: string; stroke: string; strokeWidth: number; opacity: number;
}

// IMG-4-E: Arrow/line elements
interface ArrowElement {
  id: string;
  x1: number; y1: number; x2: number; y2: number;  // percent
  color: string; width: number;
  style: 'solid'|'dashed';
  arrowStart: boolean; arrowEnd: boolean;
}

// IMG-4-F: Highlight/blur regions
interface HighlightElement {
  id: string;
  x: number; y: number; w: number; h: number;  // percent
  mode: 'highlight'|'blur'|'redact';
  color: string; opacity: number; blurAmount: number;
}

type ActiveTool = 'select' | 'crop' | 'brush' | 'shapes' | 'arrows' | 'highlights' | 'text' | 'adjust' | 'ai' | 'resize';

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
  { id:'select',     icon:'🖱',  title:'Select / Move — click elements to select, hover to remove' },
  { id:'crop',       icon:'✂️',  title:'Crop — drag handles or pick a platform preset' },
  { id:'brush',      icon:'🖌',  title:'Brush — freehand painting, eraser, adjustable size and opacity' },
  { id:'shapes',     icon:'🔷',  title:'Shapes — place rectangles, circles, stars, hearts and more' },
  { id:'arrows',     icon:'➡️',  title:'Arrows & Lines — draw arrows and lines with style options' },
  { id:'highlights', icon:'🔦',  title:'Highlights / Blur — highlight, blur, or redact regions' },
  { id:'text',       icon:'T',   title:'Text — click canvas to place a title card' },
  { id:'adjust',     icon:'🎨',  title:'Adjustments — brightness, contrast, saturation, temperature, sharpness' },
  { id:'ai',         icon:'✨',  title:'AI Tools — background removal, upscale, and more' },
  { id:'resize',     icon:'📐',  title:'Resize & Rotate — change dimensions, DPI, flip, rotate' },
];

const SHAPES: { kind: ShapeElement['kind']; label: string; icon: string }[] = [
  { kind:'rect',      label:'Rectangle',  icon:'▬' },
  { kind:'circle',    label:'Circle',     icon:'⭕' },
  { kind:'triangle',  label:'Triangle',   icon:'△' },
  { kind:'star',      label:'Star',       icon:'⭐' },
  { kind:'speech',    label:'Speech',     icon:'💬' },
  { kind:'heart',     label:'Heart',      icon:'❤️' },
  { kind:'hexagon',   label:'Hexagon',    icon:'⬡' },
  { kind:'checkmark', label:'Checkmark',  icon:'✓' },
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

// ── Shape SVG renderer (normalized 0→w, 0→h coordinate space) ─────────────────

const ShapeSVG: React.FC<{ sh: ShapeElement; hov: boolean }> = ({ sh, hov }) => {
  const stroke = hov ? '#f59e0b' : sh.stroke;
  const sw = sh.strokeWidth;
  const W = 100, H = 100; // viewBox units
  const cx = W/2, cy = H/2;
  switch (sh.kind) {
    case 'rect':      return <rect x={0} y={0} width={W} height={H} fill={sh.fill} stroke={stroke} strokeWidth={sw} opacity={sh.opacity} rx={3} />;
    case 'circle':    return <ellipse cx={cx} cy={cy} rx={W/2} ry={H/2} fill={sh.fill} stroke={stroke} strokeWidth={sw} opacity={sh.opacity} />;
    case 'triangle':  return <polygon points={`${cx},0 ${W},${H} 0,${H}`} fill={sh.fill} stroke={stroke} strokeWidth={sw} opacity={sh.opacity} />;
    case 'star':      return <polygon
      points={[0,1,2,3,4].flatMap(i=>{const a=i*72-90,b=a+36;return [`${cx+cx*Math.cos(a*Math.PI/180)},${cy+cy*Math.sin(a*Math.PI/180)}`,`${cx+cx*0.4*Math.cos(b*Math.PI/180)},${cy+cy*0.4*Math.sin(b*Math.PI/180)}`]}).join(' ')}
      fill={sh.fill} stroke={stroke} strokeWidth={sw} opacity={sh.opacity} />;
    case 'heart':     return <path
      d={`M ${cx} ${H*0.3} C ${cx} 0, 0 0, 0 ${H*0.3} C 0 ${H*0.6}, ${cx} ${H*0.85}, ${cx} ${H} C ${cx} ${H*0.85}, ${W} ${H*0.6}, ${W} ${H*0.3} C ${W} 0, ${cx} 0, ${cx} ${H*0.3} Z`}
      fill={sh.fill} stroke={stroke} strokeWidth={sw} opacity={sh.opacity} />;
    case 'hexagon':   return <polygon
      points={[0,1,2,3,4,5].map(i=>`${cx+cx*Math.cos((i*60-30)*Math.PI/180)},${cy+cy*Math.sin((i*60-30)*Math.PI/180)}`).join(' ')}
      fill={sh.fill} stroke={stroke} strokeWidth={sw} opacity={sh.opacity} />;
    case 'speech':    return <><rect x={0} y={0} width={W} height={H*0.8} fill={sh.fill} stroke={stroke} strokeWidth={sw} opacity={sh.opacity} rx={5} /><polygon points={`${W*0.2},${H*0.8} ${W*0.35},${H*0.8} ${W*0.25},${H}`} fill={sh.fill} stroke={stroke} strokeWidth={sw} opacity={sh.opacity} /></>;
    case 'checkmark': return <polyline points={`0,${H*0.5} ${W*0.4},${H} ${W},0`} fill="none" stroke={sh.fill} strokeWidth={sw*2} opacity={sh.opacity} strokeLinecap="round" strokeLinejoin="round" />;
    default:          return <rect x={0} y={0} width={W} height={H} fill={sh.fill} stroke={stroke} strokeWidth={sw} opacity={sh.opacity} />;
  }
};

// ── Main component ──────────────────────────────────────────────────────────────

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
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Immediate show, delayed hide — so cursor can move to the × without it vanishing
  const showHover  = (id: string) => { if (hoverTimer.current) clearTimeout(hoverTimer.current); setHoveredElId(id); };
  const hideHover  = ()           => { hoverTimer.current = setTimeout(() => setHoveredElId(null), 250); };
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
  // IMG-4-D: Shapes
  const [shapeElements, setShapeElements] = useState<ShapeElement[]>([]);
  const [newShapeKind, setNewShapeKind]   = useState<ShapeElement['kind']>('rect');
  const [shapeFill, setShapeFill]         = useState('#3b82f6');
  const [shapeStroke, setShapeStroke]     = useState('#1e40af');
  const [shapeStrokeW, setShapeStrokeW]   = useState(2);
  const [shapeOpacity, setShapeOpacity]   = useState(0.85);
  const [placingShape, setPlacingShape]   = useState(false);
  const [shapeStart, setShapeStart]       = useState<{x:number;y:number}|null>(null);
  const [dragCurrent, setDragCurrent]     = useState<{x:number;y:number}|null>(null); // live preview
  const [draggingShapeId, setDraggingShapeId] = useState<string|null>(null);
  const [draggingShapeOffset, setDraggingShapeOffset] = useState<{dx:number;dy:number}>({dx:0,dy:0});

  // IMG-4-E: Arrows & Lines
  const [arrowElements, setArrowElements] = useState<ArrowElement[]>([]);
  const [arrowColor, setArrowColor]       = useState('#ef4444');
  const [arrowWidth, setArrowWidth]       = useState(3);
  const [arrowStyle, setArrowStyle]       = useState<'solid'|'dashed'>('solid');
  const [arrowStart, setArrowStartFlag]   = useState(false);
  const [arrowEnd, setArrowEndFlag]       = useState(true);
  const [drawingArrow, setDrawingArrow]   = useState<{x1:number;y1:number}|null>(null);

  // IMG-4-F: Highlights / Blur
  const [highlightElements, setHighlightElements] = useState<HighlightElement[]>([]);
  const [hlMode, setHlMode]               = useState<'highlight'|'blur'|'redact'>('highlight');
  const [hlColor, setHlColor]             = useState('#ffff00');
  const [hlOpacity, setHlOpacity]         = useState(0.4);
  const [hlBlur, setHlBlur]               = useState(8);
  const [drawingHl, setDrawingHl]         = useState<{x:number;y:number}|null>(null);

  // IMG-4-C: Brush
  const brushCanvasRef                    = useRef<HTMLCanvasElement>(null);
  const [brushSize, setBrushSize]         = useState(20);
  const [brushOpacity, setBrushOpacity]   = useState(1.0);
  const [brushColor, setBrushColor]       = useState('#ff0000');
  const [brushEraser, setBrushEraser]     = useState(false);
  const [brushSoft, setBrushSoft]         = useState(false);
  const [brushDrawing, setBrushDrawing]   = useState(false);
  const [brushUndoStack, setBrushUndoStack] = useState<ImageData[]>([]);

  // IMG-4-I: AI Tools
  const [gpuInfo, setGpuInfo]             = useState<{gpu_name:string;vram_gb:number;has_cuda:boolean}|null>(null);
  const [aiRunning, setAiRunning]         = useState(false);
  const [modelStatus, setModelStatus]     = useState<Record<string,{downloaded:boolean}>>({});
  const [downloadProgress, setDownloadProgress] = useState<Record<string,number>>({});

  // IMG-2-7: Screen capture state
  const [capturing, setCapturing]         = useState(false);
  const [captureScreenUrl, setCaptureScreenUrl] = useState<string|null>(null);

  // Text tool: draw-box-then-type redesign
  const [textDraftBox, setTextDraftBox] = useState<{x:number;y:number;w:number;h:number}|null>(null);
  const [textDraftStart, setTextDraftStart] = useState<{x:number;y:number}|null>(null);
  const [inlineText, setInlineText]     = useState('');
  const inlineRef                       = useRef<HTMLTextAreaElement>(null);

  const imgRef                          = useRef<HTMLImageElement>(null);
  const imageWrapperRef                 = useRef<HTMLDivElement>(null); // events go here, not outer div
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
    setShapeElements([]);
    setArrowElements([]);
    setHighlightElements([]);
    setSelectedElId(null);
    setAdj(DEFAULT_ADJ);
    setRotation(0);
    setFlipH(false); setFlipV(false);
    setStatusMsg('');
    // Clear brush canvas
    if (brushCanvasRef.current) {
      const ctx = brushCanvasRef.current.getContext('2d');
      if (ctx) ctx.clearRect(0, 0, brushCanvasRef.current.width, brushCanvasRef.current.height);
    }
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

  // IMG-2-6: Check for frame passed from Video Editor
  useEffect(() => {
    const frame = sessionStorage.getItem('img_editor_from_video');
    if (frame) {
      sessionStorage.removeItem('img_editor_from_video');
      loadImage(frame);
    }
  }, [loadImage]);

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

  // handleCanvasClick replaced by handleWrapperMouseDown/Up on imageWrapperRef

  const removeElement = (id: string) => {
    setTextElements(prev => prev.filter(e => e.id !== id));
    if (selectedElId === id) setSelectedElId(null);
  };

  // ── Screen capture (IMG-2-4) ──────────────────────────────────────────────

  const handleScreenCapture = async () => {
    setCapturing(true);
    try {
      const path = await invoke<string>('capture_screen_to_temp');
      const { convertFileSrc } = await import('@tauri-apps/api/core');
      setCaptureScreenUrl(convertFileSrc(path));
      setStatusMsg('Screen captured — drag to select region, then click Apply');
    } catch (e: any) { setStatusMsg(`Capture failed: ${e}`); }
    finally { setCapturing(false); }
  };

  const applyCaptureRegion = () => {
    if (!captureScreenUrl) return;
    loadImage(captureScreenUrl);
    setCaptureScreenUrl(null);
    setStatusMsg('');
  };

  // ── Blank canvas (IMG-2-7) ────────────────────────────────────────────────

  const handleNewCanvas = () => {
    const w = parseInt(window.prompt('Width in pixels:', '1920') ?? '0');
    const h = parseInt(window.prompt('Height in pixels:', '1080') ?? '0');
    if (!w || !h) return;
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    loadImage(canvas.toDataURL('image/png'));
    setImageW(w); setImageH(h); setResizeW(w); setResizeH(h);
  };

  // ── Auto-center crop (IMG-4-B-5) ──────────────────────────────────────────

  const handleAutoCenter = () => {
    if (!imgRef.current || !imageW || !imageH) return;
    // Simple heuristic: detect "center of mass" via pixel brightness sample
    const tmp = document.createElement('canvas');
    tmp.width = 64; tmp.height = 64;
    const ctx = tmp.getContext('2d')!;
    ctx.drawImage(imgRef.current, 0, 0, 64, 64);
    const data = ctx.getImageData(0, 0, 64, 64).data;
    let sumX = 0, sumY = 0, total = 0;
    for (let i = 0; i < data.length; i += 4) {
      const brightness = (data[i] + data[i+1] + data[i+2]) / 3;
      const weight = brightness;
      const px = (i / 4) % 64, py = Math.floor((i / 4) / 64);
      sumX += px * weight; sumY += py * weight; total += weight;
    }
    if (total === 0) return;
    const cx = sumX / total / 64; // 0-1
    const cy = sumY / total / 64;
    const cropW = crop.w, cropH = crop.h;
    const newX = Math.max(0, Math.min(imageW - cropW, cx * imageW - cropW / 2));
    const newY = Math.max(0, Math.min(imageH - cropH, cy * imageH - cropH / 2));
    setCrop(prev => ({ ...prev, x: Math.round(newX), y: Math.round(newY) }));
  };

  // ── Brush tool handlers (IMG-4-C) ─────────────────────────────────────────

  const getBrushCanvas = () => brushCanvasRef.current;

  const syncBrushCanvas = () => {
    const bc = getBrushCanvas();
    const img = imgRef.current;
    if (!bc || !img) return;
    if (bc.width !== img.offsetWidth || bc.height !== img.offsetHeight) {
      bc.width  = img.offsetWidth;
      bc.height = img.offsetHeight;
    }
  };

  const brushDraw = (e: React.MouseEvent<HTMLCanvasElement>, type: 'move'|'down') => {
    const bc = getBrushCanvas();
    if (!bc) return;
    if (type === 'down') {
      setBrushDrawing(true);
      // Save undo snapshot
      const ctx = bc.getContext('2d')!;
      setBrushUndoStack(prev => [...prev.slice(-9), ctx.getImageData(0, 0, bc.width, bc.height)]);
    }
    if (!brushDrawing && type === 'move') return;
    const rect = bc.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const ctx = bc.getContext('2d')!;
    ctx.save();
    if (brushEraser) {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.fillStyle = 'rgba(0,0,0,1)';
    } else {
      ctx.globalCompositeOperation = 'source-over';
      if (brushSoft) {
        const grad = ctx.createRadialGradient(x, y, 0, x, y, brushSize/2);
        grad.addColorStop(0, brushColor + Math.round(brushOpacity * 255).toString(16).padStart(2,'0'));
        grad.addColorStop(1, brushColor + '00');
        ctx.fillStyle = grad;
      } else {
        ctx.fillStyle = brushColor + Math.round(brushOpacity * 255).toString(16).padStart(2,'0');
      }
    }
    ctx.beginPath();
    ctx.arc(x, y, brushSize / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  };

  const brushUndo = () => {
    const bc = getBrushCanvas();
    if (!bc || brushUndoStack.length === 0) return;
    const ctx = bc.getContext('2d')!;
    const last = brushUndoStack[brushUndoStack.length - 1];
    ctx.putImageData(last, 0, 0);
    setBrushUndoStack(prev => prev.slice(0, -1));
  };

  // IMG-4-C-5: Keyboard shortcuts
  useEffect(() => {
    const kd = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'z' && activeTool === 'brush') {
        e.preventDefault(); brushUndo();
      }
    };
    window.addEventListener('keydown', kd);
    return () => window.removeEventListener('keydown', kd);
  }, [activeTool, brushUndoStack]);

  // Window-level mouse tracking for shape drag-to-move (works even when cursor leaves shape div)
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!draggingShapeId || !imageWrapperRef.current) return;
      const rect = imageWrapperRef.current.getBoundingClientRect();
      const xPct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      const yPct = Math.max(0, Math.min(1, (e.clientY - rect.top)  / rect.height));
      setShapeElements(prev => prev.map(sh =>
        sh.id === draggingShapeId
          ? { ...sh, x: Math.max(0, Math.min(1 - sh.w, xPct - draggingShapeOffset.dx)), y: Math.max(0, Math.min(1 - sh.h, yPct - draggingShapeOffset.dy)) }
          : sh
      ));
    };
    const onUp = () => setDraggingShapeId(null);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); };
  }, [draggingShapeId, draggingShapeOffset]);

  // Sync brush canvas whenever user switches to brush tool (fix: brush was 0×0 if switched after load)
  useEffect(() => {
    if (activeTool === 'brush' && imageUrl) {
      requestAnimationFrame(() => syncBrushCanvas());
    }
    // FIX: clear all drawing states when tool changes — prevents "stuck in mode" bug
    setDrawingArrow(null);
    setShapeStart(null);
    setPlacingShape(false);
    setDrawingHl(null);
    setDragCurrent(null);
  }, [activeTool]);

  // ── Unified image-wrapper mouse handlers ─────────────────────────────────
  // All events are on imageWrapperRef (the div that wraps the image), not the outer
  // flex container. Coordinates are calculated directly from the wrapper's bounds.

  const getWrapperPct = (e: React.MouseEvent): { x: number; y: number } | null => {
    const wrapper = imageWrapperRef.current;
    if (!wrapper) return null;
    const rect = wrapper.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (e.clientX - rect.left)  / rect.width)),
      y: Math.max(0, Math.min(1, (e.clientY - rect.top)   / rect.height)),
    };
  };

  const handleWrapperMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!imageUrl) return;
    const p = getWrapperPct(e);
    if (!p) return;
    e.preventDefault(); // stop text selection during drag

    if (activeTool === 'text') {
      // Start drawing text box
      setTextDraftStart({ x: p.x, y: p.y });
      setTextDraftBox({ x: p.x, y: p.y, w: 0, h: 0 });
      setInlineText('');
    } else if (activeTool === 'shapes') {
      setShapeStart({ x: p.x, y: p.y });
      setPlacingShape(true);
    } else if (activeTool === 'arrows') {
      setDrawingArrow({ x1: p.x, y1: p.y });
    } else if (activeTool === 'highlights') {
      setDrawingHl({ x: p.x, y: p.y });
    }
  };

  const handleWrapperMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const p = getWrapperPct(e);
    if (!p) return;
    setDragCurrent(p);

    if (activeTool === 'text' && textDraftStart && textDraftBox !== null) {
      setTextDraftBox({
        x: Math.min(p.x, textDraftStart.x),
        y: Math.min(p.y, textDraftStart.y),
        w: Math.abs(p.x - textDraftStart.x),
        h: Math.abs(p.y - textDraftStart.y),
      });
    }
  };

  const handleWrapperMouseUp = (e: React.MouseEvent<HTMLDivElement>) => {
    const p = getWrapperPct(e);
    if (!p) return;

    if (activeTool === 'text' && textDraftStart && textDraftBox) {
      const w = Math.abs(p.x - textDraftStart.x);
      const h = Math.abs(p.y - textDraftStart.y);
      if (w > 0.02 || h > 0.02) {
        // Box was drawn — focus the inline textarea
        setTextDraftBox({
          x: Math.min(p.x, textDraftStart.x),
          y: Math.min(p.y, textDraftStart.y),
          w: Math.max(w, 0.1), h: Math.max(h, 0.04),
        });
        setTimeout(() => inlineRef.current?.focus(), 30);
      }
      setTextDraftStart(null);
      setDragCurrent(null);
      return;
    }

    if (activeTool === 'shapes' && shapeStart && placingShape) {
      const w = Math.abs(p.x - shapeStart.x);
      const h = Math.abs(p.y - shapeStart.y);
      // Accept even a small placement (click without drag = 5% box)
      const fw = w > 0.01 ? w : 0.08;
      const fh = h > 0.01 ? h : 0.06;
      setShapeElements(prev => [...prev, {
        id: `sh_${Date.now()}`, kind: newShapeKind,
        x: Math.min(p.x, shapeStart.x), y: Math.min(p.y, shapeStart.y),
        w: fw, h: fh,
        fill: shapeFill, stroke: shapeStroke,
        strokeWidth: shapeStrokeW, opacity: shapeOpacity,
      }]);
      setShapeStart(null); setPlacingShape(false);
    }

    if (activeTool === 'arrows' && drawingArrow) {
      const dx = p.x - drawingArrow.x1, dy = p.y - drawingArrow.y1;
      if (Math.sqrt(dx*dx + dy*dy) > 0.01) {
        setArrowElements(prev => [...prev, {
          id: `ar_${Date.now()}`,
          x1: drawingArrow.x1, y1: drawingArrow.y1, x2: p.x, y2: p.y,
          color: arrowColor, width: arrowWidth,
          style: arrowStyle, arrowStart, arrowEnd,
        }]);
      }
      setDrawingArrow(null);
    }

    if (activeTool === 'highlights' && drawingHl) {
      const w = Math.abs(p.x - drawingHl.x);
      const h = Math.abs(p.y - drawingHl.y);
      if (w > 0.01 && h > 0.01) {
        setHighlightElements(prev => [...prev, {
          id: `hl_${Date.now()}`,
          x: Math.min(p.x, drawingHl.x), y: Math.min(p.y, drawingHl.y),
          w, h, mode: hlMode, color: hlColor, opacity: hlOpacity, blurAmount: hlBlur,
        }]);
      }
      setDrawingHl(null);
    }

    setDragCurrent(null);
  };

  // Confirm inline text box (Enter key or click outside)
  const confirmTextBox = () => {
    if (!textDraftBox || !inlineText.trim()) {
      setTextDraftBox(null); setTextDraftStart(null); setInlineText('');
      return;
    }
    setTextElements(prev => [...prev, {
      id: `txt_${Date.now()}`,
      text: inlineText,
      x: textDraftBox.x + textDraftBox.w / 2,
      y: textDraftBox.y + textDraftBox.h / 2,
      fontSize: textSize, fontFamily: textFont,
      color: textColor, bgColor: textBg,
      bold: textBold, italic: textItalic, align: textAlign,
    }]);
    setTextDraftBox(null); setTextDraftStart(null); setInlineText('');
  };

  // ── AI Tools (IMG-4-I) ────────────────────────────────────────────────────

  const loadGpuInfo = async () => {
    try {
      await invoke('start_image_server');
      const info = await invoke<typeof gpuInfo>('get_image_gpu_info');
      setGpuInfo(info);
      const models = await invoke<typeof modelStatus>('list_image_models');
      setModelStatus(models as typeof modelStatus);
    } catch {}
  };

  useEffect(() => {
    if (activeTool === 'ai' && !gpuInfo) loadGpuInfo();
  }, [activeTool]);

  const handleRemoveBg = async () => {
    if (!imageUrl || aiRunning) return;
    setAiRunning(true); setStatusMsg('Removing background…');
    try {
      // Export current canvas as temp file, run remove_background
      const blob = await (await fetch(imageUrl)).blob();
      const arr  = await blob.arrayBuffer();
      const tmp  = `${Date.now()}_input.png`;
      const tmpPath = (await invoke<string>('get_app_data_dir') ?? '') + '/' + tmp;
      await writeFile(tmpPath, new Uint8Array(arr));
      const outPath = await invoke<string>('remove_background', { imagePath: tmpPath });
      const { convertFileSrc } = await import('@tauri-apps/api/core');
      loadImage(convertFileSrc(outPath), outPath);
      setStatusMsg('Background removed ✓');
    } catch (e: any) { setStatusMsg(`Remove BG failed: ${e}`); }
    finally { setAiRunning(false); }
  };

  const handleUpscale = async (scale: number) => {
    if (!imageUrl || aiRunning) return;
    setAiRunning(true); setStatusMsg(`Upscaling ${scale}×…`);
    try {
      const blob = await (await fetch(imageUrl)).blob();
      const arr  = await blob.arrayBuffer();
      const tmp  = `${Date.now()}_input.png`;
      const tmpPath = (await invoke<string>('get_app_data_dir') ?? '') + '/' + tmp;
      await writeFile(tmpPath, new Uint8Array(arr));
      const outPath = await invoke<string>('upscale_image', { imagePath: tmpPath, scale });
      const { convertFileSrc } = await import('@tauri-apps/api/core');
      loadImage(convertFileSrc(outPath), outPath);
      setStatusMsg(`Upscaled ${scale}× ✓`);
    } catch (e: any) { setStatusMsg(`Upscale failed: ${e}`); }
    finally { setAiRunning(false); }
  };

  const handleDownloadModel = async (modelName: string) => {
    setDownloadProgress(prev => ({ ...prev, [modelName]: 0 }));
    const { listen } = await import('@tauri-apps/api/event');
    const unlisten = await listen<{percent:number;complete?:boolean}>('image:download_progress', e => {
      setDownloadProgress(prev => ({ ...prev, [modelName]: e.payload.percent }));
    });
    try {
      await invoke('download_image_model', { modelName });
      const models = await invoke<typeof modelStatus>('list_image_models');
      setModelStatus(models as typeof modelStatus);
    } finally { unlisten(); }
  };

  // ── Open in Video Editor (IMG-6-5) ────────────────────────────────────────

  const handleOpenInVideoEditor = async () => {
    if (!imageUrl) return;
    // Export canvas as PNG to temp, then navigate to Video Editor
    const blob = await (await fetch(imageUrl)).blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = 'image_for_video.png'; a.click();
    URL.revokeObjectURL(url);
    window.dispatchEvent(new CustomEvent('coe:navigate', { detail: 'editor' }));
    setStatusMsg('Image exported — use Import in Video Editor to add it');
    setTimeout(() => setStatusMsg(''), 3000);
  };

  // ── Remove background shortcut (IMG-6-3) ─────────────────────────────────

  const handleRemoveBgAndExport = async () => {
    await handleRemoveBg();
    // After removal, trigger export as PNG
    if (imageUrl) await handleExport('png');
  };

  // ── Apply resize confirmation (IMG-4-J-6) ────────────────────────────────

  const handleApplyResize = () => {
    if (!imageW || !imageH) return;
    const isDownscaling = resizeW < imageW || resizeH < imageH;
    if (isDownscaling) {
      const ok = window.confirm(`You're downscaling from ${imageW}×${imageH} to ${resizeW}×${resizeH}. This cannot be undone. Continue?`);
      if (!ok) return;
    }
    setImageW(resizeW); setImageH(resizeH);
    setStatusMsg(`Dimensions set to ${resizeW}×${resizeH}px — applied on export`);
    setTimeout(() => setStatusMsg(''), 2000);
  };

  // ── Element remove helpers ────────────────────────────────────────────────

  const removeShape = (id: string) => setShapeElements(prev => prev.filter(e => e.id !== id));
  const removeArrow = (id: string) => setArrowElements(prev => prev.filter(e => e.id !== id));
  const removeHighlight = (id: string) => setHighlightElements(prev => prev.filter(e => e.id !== id));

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

      // Burn in brush strokes from canvas overlay
      if (brushCanvasRef.current && brushCanvasRef.current.width > 0) {
        ctx.drawImage(brushCanvasRef.current, 0, 0, cvs.width, cvs.height);
      }

      // Burn in shape elements (IMG-4-D)
      for (const sh of shapeElements) {
        ctx.save();
        ctx.globalAlpha = sh.opacity;
        ctx.fillStyle   = sh.fill;
        ctx.strokeStyle = sh.stroke;
        ctx.lineWidth   = sh.strokeWidth;
        const sx = sh.x * cvs.width, sy = sh.y * cvs.height;
        const sw = sh.w * cvs.width, shh = sh.h * cvs.height;
        ctx.beginPath();
        if (sh.kind === 'rect')     { ctx.rect(sx, sy, sw, shh); }
        else if (sh.kind === 'circle') { ctx.ellipse(sx+sw/2, sy+shh/2, sw/2, shh/2, 0, 0, Math.PI*2); }
        else if (sh.kind === 'triangle') { ctx.moveTo(sx+sw/2,sy); ctx.lineTo(sx+sw,sy+shh); ctx.lineTo(sx,sy+shh); ctx.closePath(); }
        else { ctx.rect(sx, sy, sw, shh); }
        ctx.fill(); if (sh.strokeWidth > 0) ctx.stroke();
        ctx.restore();
      }

      // Burn in arrow elements (IMG-4-E)
      for (const ar of arrowElements) {
        ctx.save();
        ctx.strokeStyle = ar.color;
        ctx.lineWidth   = ar.width;
        ctx.setLineDash(ar.style === 'dashed' ? [12, 6] : []);
        const ax1 = ar.x1*cvs.width, ay1 = ar.y1*cvs.height;
        const ax2 = ar.x2*cvs.width, ay2 = ar.y2*cvs.height;
        ctx.beginPath(); ctx.moveTo(ax1, ay1); ctx.lineTo(ax2, ay2); ctx.stroke();
        if (ar.arrowEnd) {
          const angle = Math.atan2(ay2-ay1, ax2-ax1);
          const hw = ar.width * 3;
          ctx.fillStyle = ar.color;
          ctx.beginPath();
          ctx.moveTo(ax2, ay2);
          ctx.lineTo(ax2 - hw*Math.cos(angle-0.4), ay2 - hw*Math.sin(angle-0.4));
          ctx.lineTo(ax2 - hw*Math.cos(angle+0.4), ay2 - hw*Math.sin(angle+0.4));
          ctx.closePath(); ctx.fill();
        }
        ctx.restore();
      }

      // Burn in highlight/blur regions (IMG-4-F)
      for (const hl of highlightElements) {
        ctx.save();
        const hx = hl.x*cvs.width, hy = hl.y*cvs.height;
        const hw = hl.w*cvs.width, hh2 = hl.h*cvs.height;
        if (hl.mode === 'highlight') {
          ctx.globalAlpha = hl.opacity;
          ctx.fillStyle   = hl.color;
          ctx.fillRect(hx, hy, hw, hh2);
        } else if (hl.mode === 'redact') {
          ctx.fillStyle = '#000000';
          ctx.fillRect(hx, hy, hw, hh2);
        } else if (hl.mode === 'blur') {
          // Approximated blur via repeated small-scale draw
          ctx.filter = `blur(${hl.blurAmount}px)`;
          ctx.drawImage(cvs, hx, hy, hw, hh2, hx, hy, hw, hh2);
          ctx.filter = 'none';
        }
        ctx.restore();
      }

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
        <div style={{ marginLeft:'auto', display:'flex', gap:6, flexWrap:'wrap' }}>
          <button onClick={handleImport}
            style={{ fontSize:11, background:'var(--color-bg-elevated)', border:'1px solid var(--color-border)', color:'var(--color-text-primary)', padding:'4px 10px', borderRadius:4, cursor:'pointer' }}
            title="Import an image from disk">
            📂 Import
          </button>
          {/* IMG-2-4: Screen region capture */}
          <button onClick={handleScreenCapture} disabled={capturing}
            style={{ fontSize:11, background:'var(--color-bg-elevated)', border:'1px solid var(--color-border)', color:'var(--color-text-primary)', padding:'4px 10px', borderRadius:4, cursor:'pointer', opacity:capturing?0.5:1 }}
            title="Capture a region of the screen — click then drag to select area">
            📸 Capture
          </button>
          {/* IMG-2-7: New blank canvas */}
          <button onClick={handleNewCanvas}
            style={{ fontSize:11, background:'var(--color-bg-elevated)', border:'1px solid var(--color-border)', color:'var(--color-text-primary)', padding:'4px 10px', borderRadius:4, cursor:'pointer' }}
            title="New blank canvas — pick dimensions">
            ＋ New
          </button>
          <button onClick={() => {
              if (imageUrl && !window.confirm('Close this image? All unsaved edits will be lost.')) return;
              setImageUrl(null); setTextElements([]); setShapeElements([]); setArrowElements([]); setHighlightElements([]); setAdj(DEFAULT_ADJ);
            }}
            disabled={!imageUrl}
            title="Close image and return to empty canvas"
            style={{ fontSize:11, background:'var(--color-bg-elevated)', border:'1px solid var(--color-border)', color:'var(--color-text-primary)', padding:'4px 10px', borderRadius:4, cursor:'pointer', opacity:imageUrl?1:0.4 }}>
            ✕ Close
          </button>
          <button onClick={handleCopyToClipboard} disabled={!imageUrl}
            style={{ fontSize:11, background:'var(--color-bg-elevated)', border:'1px solid var(--color-border)', color:'var(--color-text-primary)', padding:'4px 10px', borderRadius:4, cursor:'pointer', opacity:imageUrl?1:0.4 }}
            title="Copy current image to clipboard">
            📋 Copy
          </button>
          {/* IMG-6-3: Remove background + save */}
          <button onClick={handleRemoveBgAndExport} disabled={!imageUrl || aiRunning}
            style={{ fontSize:11, background:'#7c3aed', border:'none', color:'#fff', padding:'4px 10px', borderRadius:4, cursor:'pointer', opacity:imageUrl&&!aiRunning?1:0.5 }}
            title="Remove background and save as PNG — one click">
            ✂ Remove BG
          </button>
          {/* IMG-6-5: Open in Video Editor */}
          <button onClick={handleOpenInVideoEditor} disabled={!imageUrl}
            style={{ fontSize:11, background:'var(--color-bg-elevated)', border:'1px solid var(--color-border)', color:'var(--color-text-primary)', padding:'4px 10px', borderRadius:4, cursor:'pointer', opacity:imageUrl?1:0.4 }}
            title="Export and open in Video Editor">
            🎬 → Video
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
          style={{ flex:1, overflow:'auto', background:'#1a1a2e', display:'flex', alignItems:'center', justifyContent:'center', position:'relative', minWidth:0 }}>

          {!imageUrl ? (
            <div style={{ textAlign:'center', color:'rgba(255,255,255,0.3)', userSelect:'none' }}
              onDrop={e => { e.preventDefault(); const f=e.dataTransfer.files[0]; if(f&&f.type.startsWith('image/')){const u=URL.createObjectURL(f);loadImage(u);} }}
              onDragOver={e=>e.preventDefault()}>
              <div style={{ fontSize:64, marginBottom:16 }}>🖼️</div>
              <div style={{ fontSize:14 }}>Drop an image here, click Import, or press Ctrl+V to paste</div>
            </div>
          ) : (
            <div
              ref={imageWrapperRef}
              onMouseDown={handleWrapperMouseDown}
              onMouseMove={handleWrapperMouseMove}
              onMouseUp={handleWrapperMouseUp}
              onMouseLeave={() => { setDragCurrent(null); }}
              style={{ position:'relative', display:'inline-block', boxShadow:'0 4px 24px rgba(0,0,0,.6)', cursor:(['text','shapes','arrows','highlights','brush'] as ActiveTool[]).includes(activeTool)?'crosshair':'default', userSelect:'none' }}>
              <img ref={imgRef} src={imageUrl} alt=""
                style={{ display:'block', maxWidth:'100%', maxHeight:'calc(100vh - 200px)', filter:buildFilter(adj), transform:imgTransform, transformOrigin:'center center' }}
                onLoad={e => { const i=e.currentTarget; setImageW(i.naturalWidth); setImageH(i.naturalHeight); setResizeW(i.naturalWidth); setResizeH(i.naturalHeight); syncBrushCanvas(); }}
              />

              {/* IMG-4-C: Brush canvas overlay */}
              <canvas ref={brushCanvasRef}
                style={{ position:'absolute', inset:0, width:'100%', height:'100%', pointerEvents: activeTool==='brush' ? 'auto' : 'none', cursor:'crosshair', touchAction:'none' }}
                onMouseDown={e => { syncBrushCanvas(); brushDraw(e, 'down'); }}
                onMouseMove={e => brushDraw(e, 'move')}
                onMouseUp={() => setBrushDrawing(false)}
                onMouseLeave={() => setBrushDrawing(false)}
              />

              {/* IMG-4-F: Highlight/blur overlays */}
              {highlightElements.map(hl => (
                <div key={hl.id}
                  onMouseEnter={() => showHover(hl.id)}
                  onMouseLeave={hideHover}
                  style={{ position:'absolute', left:`${hl.x*100}%`, top:`${hl.y*100}%`, width:`${hl.w*100}%`, height:`${hl.h*100}%`, pointerEvents:'auto',
                    background: hl.mode==='highlight' ? hl.color : hl.mode==='redact' ? '#000' : 'transparent',
                    opacity: hl.mode==='highlight'||hl.mode==='redact' ? hl.opacity : 1,
                    backdropFilter: hl.mode==='blur' ? `blur(${hl.blurAmount}px)` : undefined,
                    border: hoveredElId===hl.id ? '2px dashed #f59e0b' : 'none',
                    cursor:'pointer',
                  }}>
                  {hoveredElId===hl.id && <button onMouseDown={e=>e.stopPropagation()} onClick={()=>removeHighlight(hl.id)} onMouseEnter={()=>showHover(hl.id)} style={{ position:'absolute',top:4,right:4,width:22,height:22,borderRadius:'50%',background:'#ef4444',border:'2px solid #fff',color:'#fff',fontSize:13,fontWeight:700,cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'center',zIndex:30 }}>×</button>}
                </div>
              ))}

              {/* IMG-4-D: Shapes as absolutely-positioned divs — drag to place, drag to move */}
              {shapeElements.map(sh => {
                const hov = hoveredElId === sh.id;
                return (
                  <div
                    key={sh.id}
                    onMouseEnter={() => showHover(sh.id)}
                    onMouseLeave={hideHover}
                    onMouseDown={e => {
                      // Allow drag-to-move in ANY tool mode — stop propagation so wrapper doesn't start a new shape
                      e.stopPropagation();
                      setDraggingShapeId(sh.id);
                      const wrapper = imageWrapperRef.current!;
                      const rect = wrapper.getBoundingClientRect();
                      setDraggingShapeOffset({
                        dx: (e.clientX - rect.left) / rect.width - sh.x,
                        dy: (e.clientY - rect.top) / rect.height - sh.y,
                      });
                    }}
                    style={{
                      position: 'absolute',
                      left: `${sh.x * 100}%`, top: `${sh.y * 100}%`,
                      width: `${sh.w * 100}%`, height: `${sh.h * 100}%`,
                      cursor: hoveredElId===sh.id ? 'move' : 'default',
                      outline: hov ? '2px dashed #f59e0b' : 'none',
                      outlineOffset: 2,
                      zIndex: hov ? 10 : 5,
                    }}>
                    <svg width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none" style={{ overflow:'visible', display:'block' }}>
                      <ShapeSVG sh={sh} hov={hov} />
                    </svg>
                    {hov && (
                      <button
                        onMouseDown={e => e.stopPropagation()}
                        onClick={e => { e.stopPropagation(); removeShape(sh.id); }}
                        onMouseEnter={() => showHover(sh.id)}
                        style={{ position:'absolute', top:4, right:4, width:22, height:22, borderRadius:'50%', background:'#ef4444', border:'2px solid #fff', color:'#fff', fontSize:14, cursor:'pointer', zIndex:30, display:'flex', alignItems:'center', justifyContent:'center', fontWeight:700 }}>
                        ×
                      </button>
                    )}
                  </div>
                );
              })}

              {/* Shape drag preview while drawing */}
              {placingShape && shapeStart && dragCurrent && (
                <div style={{
                  position:'absolute',
                  left:`${Math.min(shapeStart.x, dragCurrent.x)*100}%`,
                  top:`${Math.min(shapeStart.y, dragCurrent.y)*100}%`,
                  width:`${Math.abs(dragCurrent.x - shapeStart.x)*100}%`,
                  height:`${Math.abs(dragCurrent.y - shapeStart.y)*100}%`,
                  border:'2px dashed #f59e0b',
                  background:'rgba(245,158,11,0.1)',
                  pointerEvents:'none',
                  zIndex:15,
                }} />
              )}

              {/* IMG-4-E: Arrow lines in SVG (percentage coords work for <line>) */}
              <svg style={{ position:'absolute', inset:0, width:'100%', height:'100%', overflow:'visible', pointerEvents:'none' }}>
                {arrowElements.map(ar => {
                  const hov = hoveredElId===ar.id;
                  const color = hov ? '#f59e0b' : ar.color;
                  return (
                    <g key={ar.id} style={{ pointerEvents:'auto', cursor:'pointer' }}
                      onMouseEnter={()=>showHover(ar.id)} onMouseLeave={hideHover}>
                      <line x1={`${ar.x1*100}%`} y1={`${ar.y1*100}%`} x2={`${ar.x2*100}%`} y2={`${ar.y2*100}%`}
                        stroke="rgba(0,0,0,0)" strokeWidth={Math.max(ar.width+16,20)} />
                      <line x1={`${ar.x1*100}%`} y1={`${ar.y1*100}%`} x2={`${ar.x2*100}%`} y2={`${ar.y2*100}%`}
                        stroke={color} strokeWidth={ar.width}
                        strokeDasharray={ar.style==='dashed'?'10 5':undefined}
                        strokeLinecap="round" />
                      {hov && <circle cx={`${(ar.x1+ar.x2)/2*100}%`} cy={`${(ar.y1+ar.y2)/2*100}%`}
                        r="10" fill="#f59e0b" opacity={0.25} />}
                    </g>
                  );
                })}
                {/* Drag preview line */}
                {drawingArrow && dragCurrent && (
                  <line x1={`${drawingArrow.x1*100}%`} y1={`${drawingArrow.y1*100}%`}
                    x2={`${dragCurrent.x*100}%`} y2={`${dragCurrent.y*100}%`}
                    stroke="#f59e0b" strokeWidth={arrowWidth} strokeDasharray="6 3" strokeLinecap="round" />
                )}
              </svg>

              {/* Arrowheads as positioned divs — CSS % positioning works, small SVG for pixel-perfect head */}
              {arrowElements.flatMap(ar => {
                const angle = Math.atan2(ar.y2 - ar.y1, ar.x2 - ar.x1) * 180 / Math.PI;
                const color = hoveredElId===ar.id ? '#f59e0b' : ar.color;
                const s = Math.max(ar.width * 3 + 6, 12); // arrowhead size in px
                const headDiv = (x: number, y: number, rot: number, key: string) => (
                  <div key={key} style={{ position:'absolute', left:`${x*100}%`, top:`${y*100}%`, width:0, height:0, pointerEvents:'none', zIndex:8 }}>
                    <svg width="0" height="0" style={{ overflow:'visible', position:'absolute', left:0, top:0, transform:`rotate(${rot}deg)` }}>
                      {/* Triangle: tip at 0,0 — base behind at -s */}
                      <polygon points={`0,0 ${-s},${-s*0.42} ${-s},${s*0.42}`} fill={color} />
                    </svg>
                  </div>
                );
                const heads = [];
                if (ar.arrowEnd)   heads.push(headDiv(ar.x2, ar.y2, angle,       `ah-e-${ar.id}`));
                if (ar.arrowStart) heads.push(headDiv(ar.x1, ar.y1, angle + 180, `ah-s-${ar.id}`));
                return heads;
              })}
              {/* Preview arrowhead */}
              {drawingArrow && dragCurrent && (() => {
                const angle = Math.atan2(dragCurrent.y - drawingArrow.y1, dragCurrent.x - drawingArrow.x1) * 180/Math.PI;
                const s = Math.max(arrowWidth*3+6, 12);
                return (
                  <div style={{ position:'absolute', left:`${dragCurrent.x*100}%`, top:`${dragCurrent.y*100}%`, width:0, height:0, pointerEvents:'none', zIndex:8 }}>
                    <svg width="0" height="0" style={{ overflow:'visible', position:'absolute', left:0, top:0, transform:`rotate(${angle}deg)` }}>
                      <polygon points={`0,0 ${-s},${-s*0.42} ${-s},${s*0.42}`} fill="#f59e0b" />
                    </svg>
                  </div>
                );
              })()}

              {/* Shape delete buttons are now inside each shape div — see shape map above */}
              {arrowElements.map(ar => hoveredElId===ar.id && (
                <button key={`del-ar-${ar.id}`}
                  onMouseDown={e => e.stopPropagation()}
                  onClick={e => { e.stopPropagation(); removeArrow(ar.id); }}
                  onMouseEnter={() => showHover(ar.id)}
                  onMouseLeave={hideHover}
                  style={{
                    position:'absolute',
                    left:`${(ar.x1+ar.x2)/2*100}%`,
                    top:`${(ar.y1+ar.y2)/2*100}%`,
                    transform:'translate(-50%,-50%)',
                    // Larger target — 32px makes it easy to click
                    width:32, height:32, borderRadius:'50%',
                    background:'#ef4444', border:'3px solid #fff',
                    color:'#fff', fontSize:16, cursor:'pointer',
                    display:'flex', alignItems:'center', justifyContent:'center',
                    zIndex:30, lineHeight:1, fontWeight:700,
                    boxShadow:'0 2px 8px rgba(0,0,0,0.5)',
                  }}>
                  ×
                </button>
              ))}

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

              {/* Inline text box — draw then type, Enter to confirm */}
              {textDraftBox && (
                <div style={{ position:'absolute', left:`${textDraftBox.x*100}%`, top:`${textDraftBox.y*100}%`, width:`${textDraftBox.w*100}%`, minHeight:`${Math.max(textDraftBox.h*100, 4)}%`, border:'2px solid #3b82f6', background:'rgba(0,0,0,0.4)', boxSizing:'border-box', zIndex:30 }}>
                  {textDraftStart === null ? (
                    // Box drawn — show textarea
                    <textarea
                      ref={inlineRef}
                      value={inlineText}
                      onChange={e => setInlineText(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); confirmTextBox(); }
                        if (e.key === 'Escape') { setTextDraftBox(null); setInlineText(''); }
                      }}
                      onBlur={confirmTextBox}
                      placeholder="Type here, Enter to save…"
                      style={{ width:'100%', height:'100%', minHeight:40, background:'transparent', border:'none', outline:'none', color:textColor, fontSize:textSize, fontFamily:textFont, fontWeight:textBold?'bold':'normal', fontStyle:textItalic?'italic':'normal', textAlign:textAlign, padding:'4px 6px', resize:'none', boxSizing:'border-box' }}
                    />
                  ) : (
                    // Still dragging — show preview
                    <div style={{ width:'100%', height:'100%', minHeight:8 }} />
                  )}
                </div>
              )}

              {/* Text overlays — hover to remove */}
              {textElements.map(el => (
                <div key={el.id}
                  onMouseEnter={() => showHover(el.id)}
                  onMouseLeave={hideHover}
                  onClick={e => { e.stopPropagation(); setSelectedElId(el.id); }}
                  onMouseDown={e => {
                    e.stopPropagation();
                    // Drag to move text element
                    const wrapper = imageWrapperRef.current!;
                    const rect = wrapper.getBoundingClientRect();
                    const startX = e.clientX, startY = e.clientY;
                    const origX = el.x, origY = el.y;
                    const onMove = (ev: MouseEvent) => {
                      const dx = (ev.clientX - startX) / rect.width;
                      const dy = (ev.clientY - startY) / rect.height;
                      setTextElements(prev => prev.map(t =>
                        t.id === el.id
                          ? { ...t, x: Math.max(0.01, Math.min(0.99, origX + dx)), y: Math.max(0.01, Math.min(0.99, origY + dy)) }
                          : t
                      ));
                    };
                    const onUp = () => { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); };
                    window.addEventListener('mousemove', onMove);
                    window.addEventListener('mouseup', onUp);
                  }}
                  style={{ position:'absolute', left:`${el.x*100}%`, top:`${el.y*100}%`, transform:'translate(-50%,-50%)', cursor:'move', outline:selectedElId===el.id?'2px dashed #f59e0b':'none', outlineOffset:4, userSelect:'none' }}>
                  <span style={{ fontFamily:el.fontFamily, fontSize:el.fontSize, fontWeight:el.bold?'bold':'normal', fontStyle:el.italic?'italic':'normal', color:el.color, background:el.bgColor === 'transparent' ? undefined : el.bgColor, padding:'4px 8px', textAlign:el.align, whiteSpace:'nowrap', display:'block', textShadow:'0 1px 3px rgba(0,0,0,.8)' }}>
                    {el.text}
                  </span>
                  {hoveredElId === el.id && (
                    <>
                      <button onMouseDown={e=>e.stopPropagation()} onClick={e=>{e.stopPropagation();removeElement(el.id);}}
                        onMouseEnter={() => showHover(el.id)}
                        style={{ position:'absolute', top:2, right:2, width:20, height:20, borderRadius:'50%', background:'#ef4444', border:'2px solid #fff', color:'#fff', fontSize:12, fontWeight:700, cursor:'pointer', display:'flex', alignItems:'center', justifyContent:'center', zIndex:30 }}>×</button>
                      {/* IMG-4-A-3: Resize handle (bottom-right) — adjusts font size */}
                      <div
                        onMouseDown={e => {
                          e.stopPropagation();
                          const startY = e.clientY, startSize = el.fontSize;
                          const onMove = (ev: MouseEvent) => {
                            const dy = ev.clientY - startY;
                            const newSize = Math.max(8, Math.min(200, startSize + dy * 0.5));
                            setTextElements(prev => prev.map(t => t.id===el.id ? {...t,fontSize:Math.round(newSize)} : t));
                          };
                          const onUp = () => { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); };
                          window.addEventListener('mousemove', onMove); window.addEventListener('mouseup', onUp);
                        }}
                        style={{ position:'absolute', bottom:-8, right:-8, width:14, height:14, background:'#f59e0b', border:'2px solid #fff', borderRadius:3, cursor:'se-resize', zIndex:10 }}
                        title="Drag to resize text"
                      />
                    </>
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
                      <button onMouseDown={e=>e.stopPropagation()} onClick={e=>{e.stopPropagation();removeElement(el.id);}}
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
                <div style={{ display:'flex', gap:6 }}>
                  <button onClick={() => setCrop({ x:0, y:0, w:imageW, h:imageH, lockRatio:false, preset:'Custom' })}
                    style={{ flex:1, padding:'5px', background:'transparent', border:'1px solid var(--color-border)', color:'var(--color-text-primary)', borderRadius:3, cursor:'pointer', fontSize:11 }}>
                    Reset
                  </button>
                  {/* IMG-4-B-5: Auto-center subject */}
                  <button onClick={handleAutoCenter} disabled={!imageUrl}
                    title="Auto-center — shifts crop box toward the most active area of the image"
                    style={{ flex:1, padding:'5px', background:'transparent', border:'1px solid var(--color-border)', color:'var(--color-text-primary)', borderRadius:3, cursor:'pointer', fontSize:11, opacity:imageUrl?1:0.4 }}>
                    Auto-center
                  </button>
                  {/* IMG-4-B-4: Apply Crop */}
                  <button onClick={() => {
                      if (!imageW) return;
                      setImageW(crop.w); setImageH(crop.h);
                      setResizeW(crop.w); setResizeH(crop.h);
                      setStatusMsg(`Crop applied: ${crop.w}×${crop.h}px`);
                      setTimeout(()=>setStatusMsg(''), 2000);
                    }}
                    disabled={!imageUrl || crop.preset === 'Custom'}
                    style={{ flex:1, padding:'5px', background:'var(--color-accent)', border:'none', color:'#fff', borderRadius:3, cursor:'pointer', fontSize:11, opacity:imageUrl&&crop.preset!=='Custom'?1:0.4 }}>
                    Apply
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* TEXT */}
          {activeTool === 'text' && (
            <div>
              <div style={{ fontSize:12, fontWeight:600, marginBottom:8 }}>Title Cards</div>
              <div style={{ fontSize:11, color: imageUrl?'var(--color-accent)':'var(--color-text-secondary)', marginBottom:8 }}>
                {imageUrl ? '① Drag a box on the image to position the text ② Type ③ Press Enter to save' : 'Import an image first.'}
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
              {/* IMG-4-J-6: Apply resize with confirmation */}
              <button onClick={handleApplyResize} disabled={!imageUrl}
                style={{ width:'100%', marginTop:8, padding:'6px', background:'var(--color-accent)', border:'none', color:'#fff', borderRadius:3, cursor:'pointer', fontSize:11, opacity:imageUrl?1:0.4 }}>
                ✓ Apply Resize
              </button>
              {(rotation !== 0 || flipH || flipV || resizeW !== imageW || resizeH !== imageH) && (
                <button onClick={()=>{setRotation(0);setFlipH(false);setFlipV(false);setResizeW(imageW);setResizeH(imageH);}}
                  style={{ width:'100%', marginTop:4, padding:'5px', background:'transparent', border:'1px solid var(--color-border)', color:'var(--color-text-primary)', borderRadius:3, cursor:'pointer', fontSize:10 }}>
                  Reset
                </button>
              )}
            </div>
          )}

          {/* IMG-4-C: BRUSH */}
          {activeTool === 'brush' && (
            <div>
              <div style={{ fontSize:12, fontWeight:600, marginBottom:8 }}>Brush</div>
              <label style={{ fontSize:10, color:'var(--color-text-secondary)', display:'flex', justifyContent:'space-between', marginBottom:2 }}>Size <span>{brushSize}px</span></label>
              <input type="range" min={1} max={100} value={brushSize} onChange={e=>setBrushSize(+e.target.value)} style={{ width:'100%', marginBottom:8 }} />
              <label style={{ fontSize:10, color:'var(--color-text-secondary)', display:'flex', justifyContent:'space-between', marginBottom:2 }}>Opacity <span>{Math.round(brushOpacity*100)}%</span></label>
              <input type="range" min={0.1} max={1} step={0.05} value={brushOpacity} onChange={e=>setBrushOpacity(+e.target.value)} style={{ width:'100%', marginBottom:8 }} />
              <label style={{ fontSize:10, color:'var(--color-text-secondary)', display:'block', marginBottom:3 }}>Color</label>
              <input type="color" value={brushColor} onChange={e=>setBrushColor(e.target.value)} style={{ width:'100%', height:28, border:'1px solid var(--color-border)', borderRadius:3, cursor:'pointer', marginBottom:8 }} />
              <div style={{ display:'flex', gap:6, marginBottom:8 }}>
                <label style={{ fontSize:10, display:'flex', alignItems:'center', gap:4, cursor:'pointer' }}>
                  <input type="checkbox" checked={brushEraser} onChange={e=>setBrushEraser(e.target.checked)} />Eraser
                </label>
                <label style={{ fontSize:10, display:'flex', alignItems:'center', gap:4, cursor:'pointer' }}>
                  <input type="checkbox" checked={brushSoft} onChange={e=>setBrushSoft(e.target.checked)} />Soft edge
                </label>
              </div>
              <button onClick={brushUndo} disabled={brushUndoStack.length===0}
                style={{ width:'100%', padding:'5px', fontSize:10, background:'transparent', border:'1px solid var(--color-border)', color:'var(--color-text-primary)', borderRadius:3, cursor:'pointer', opacity:brushUndoStack.length>0?1:0.4 }}>
                ↩ Undo (Ctrl+Z)
              </button>
              <button onClick={() => { const bc=getBrushCanvas(); if(bc){const ctx=bc.getContext('2d')!;ctx.clearRect(0,0,bc.width,bc.height);} }}
                style={{ width:'100%', marginTop:4, padding:'5px', fontSize:10, background:'transparent', border:'1px solid #ef4444', color:'#ef4444', borderRadius:3, cursor:'pointer' }}>
                Clear Brush Layer
              </button>
            </div>
          )}

          {/* IMG-4-D: SHAPES */}
          {activeTool === 'shapes' && (
            <div>
              <div style={{ fontSize:12, fontWeight:600, marginBottom:8 }}>Shapes</div>
              <div style={{ display:'grid', gridTemplateColumns:'repeat(4,1fr)', gap:4, marginBottom:10 }}>
                {SHAPES.map(s => (
                  <button key={s.kind} onClick={()=>setNewShapeKind(s.kind)}
                    title={s.label}
                    style={{ padding:'6px 2px', fontSize:16, background:newShapeKind===s.kind?'var(--color-accent)':'var(--color-bg-elevated)', border:'1px solid var(--color-border)', borderRadius:4, cursor:'pointer' }}>
                    {s.icon}
                  </button>
                ))}
              </div>
              <div style={{ display:'flex', gap:6, marginBottom:6 }}>
                <div style={{ flex:1, fontSize:10, color:'var(--color-text-secondary)' }}>Fill
                  <input type="color" value={shapeFill} onChange={e=>setShapeFill(e.target.value)} style={{ width:'100%', height:22, border:'1px solid var(--color-border)', borderRadius:3, cursor:'pointer', display:'block', marginTop:2 }} /></div>
                <div style={{ flex:1, fontSize:10, color:'var(--color-text-secondary)' }}>Border
                  <input type="color" value={shapeStroke} onChange={e=>setShapeStroke(e.target.value)} style={{ width:'100%', height:22, border:'1px solid var(--color-border)', borderRadius:3, cursor:'pointer', display:'block', marginTop:2 }} /></div>
              </div>
              <label style={{ fontSize:10, color:'var(--color-text-secondary)', display:'flex', justifyContent:'space-between', marginBottom:2 }}>Border width <span>{shapeStrokeW}px</span></label>
              <input type="range" min={0} max={10} value={shapeStrokeW} onChange={e=>setShapeStrokeW(+e.target.value)} style={{ width:'100%', marginBottom:6 }} />
              <label style={{ fontSize:10, color:'var(--color-text-secondary)', display:'flex', justifyContent:'space-between', marginBottom:2 }}>Opacity <span>{Math.round(shapeOpacity*100)}%</span></label>
              <input type="range" min={0.1} max={1} step={0.05} value={shapeOpacity} onChange={e=>setShapeOpacity(+e.target.value)} style={{ width:'100%', marginBottom:6 }} />
              <div style={{ fontSize:10, color:'var(--color-accent)', marginTop:4 }}>
                Click and drag on the canvas to place a shape.
              </div>
              {shapeElements.length > 0 && (
                <button onClick={()=>setShapeElements([])} style={{ width:'100%', marginTop:6, padding:'5px', fontSize:10, background:'transparent', border:'1px solid #ef4444', color:'#ef4444', borderRadius:3, cursor:'pointer' }}>
                  Clear all shapes
                </button>
              )}
            </div>
          )}

          {/* IMG-4-E: ARROWS & LINES */}
          {activeTool === 'arrows' && (
            <div>
              <div style={{ fontSize:12, fontWeight:600, marginBottom:8 }}>Arrows & Lines</div>
              <label style={{ fontSize:10, color:'var(--color-text-secondary)', display:'block', marginBottom:3 }}>Color</label>
              <input type="color" value={arrowColor} onChange={e=>setArrowColor(e.target.value)} style={{ width:'100%', height:28, border:'1px solid var(--color-border)', borderRadius:3, cursor:'pointer', marginBottom:8 }} />
              <label style={{ fontSize:10, color:'var(--color-text-secondary)', display:'flex', justifyContent:'space-between', marginBottom:2 }}>Width <span>{arrowWidth}px</span></label>
              <input type="range" min={1} max={12} value={arrowWidth} onChange={e=>setArrowWidth(+e.target.value)} style={{ width:'100%', marginBottom:8 }} />
              <label style={{ fontSize:10, color:'var(--color-text-secondary)', display:'block', marginBottom:3 }}>Style</label>
              <select value={arrowStyle} onChange={e=>setArrowStyle(e.target.value as typeof arrowStyle)}
                style={{ width:'100%', background:'var(--color-bg-input)', color:'var(--color-text-primary)', border:'1px solid var(--color-border)', borderRadius:3, padding:'4px 6px', fontSize:11, marginBottom:8 }}>
                <option value="solid">Solid</option>
                <option value="dashed">Dashed</option>
              </select>
              <div style={{ display:'flex', gap:10, marginBottom:8 }}>
                <label style={{ fontSize:10, display:'flex', alignItems:'center', gap:4, cursor:'pointer' }}>
                  <input type="checkbox" checked={arrowStart} onChange={e=>setArrowStartFlag(e.target.checked)} />Arrow at start
                </label>
                <label style={{ fontSize:10, display:'flex', alignItems:'center', gap:4, cursor:'pointer' }}>
                  <input type="checkbox" checked={arrowEnd} onChange={e=>setArrowEndFlag(e.target.checked)} />Arrow at end
                </label>
              </div>
              <div style={{ fontSize:10, color:'var(--color-accent)' }}>Click and drag to draw an arrow or line.</div>
              {arrowElements.length > 0 && (
                <button onClick={()=>setArrowElements([])} style={{ width:'100%', marginTop:6, padding:'5px', fontSize:10, background:'transparent', border:'1px solid #ef4444', color:'#ef4444', borderRadius:3, cursor:'pointer' }}>
                  Clear all arrows
                </button>
              )}
            </div>
          )}

          {/* IMG-4-F: HIGHLIGHTS / BLUR */}
          {activeTool === 'highlights' && (
            <div>
              <div style={{ fontSize:12, fontWeight:600, marginBottom:8 }}>Highlights / Blur</div>
              <div style={{ display:'flex', gap:4, marginBottom:10 }}>
                {(['highlight','blur','redact'] as const).map(m => (
                  <button key={m} onClick={()=>setHlMode(m)}
                    style={{ flex:1, padding:'5px 2px', fontSize:10, background:hlMode===m?'var(--color-accent)':'var(--color-bg-elevated)', color:hlMode===m?'#fff':'var(--color-text-primary)', border:'1px solid var(--color-border)', borderRadius:3, cursor:'pointer', textTransform:'capitalize' }}>
                    {m==='highlight'?'Highlight':m==='blur'?'Blur':'Redact'}
                  </button>
                ))}
              </div>
              {hlMode === 'highlight' && (
                <>
                  <label style={{ fontSize:10, color:'var(--color-text-secondary)', display:'block', marginBottom:3 }}>Color</label>
                  <input type="color" value={hlColor} onChange={e=>setHlColor(e.target.value)} style={{ width:'100%', height:28, border:'1px solid var(--color-border)', borderRadius:3, cursor:'pointer', marginBottom:8 }} />
                  <label style={{ fontSize:10, color:'var(--color-text-secondary)', display:'flex', justifyContent:'space-between', marginBottom:2 }}>Opacity <span>{Math.round(hlOpacity*100)}%</span></label>
                  <input type="range" min={0.1} max={1} step={0.05} value={hlOpacity} onChange={e=>setHlOpacity(+e.target.value)} style={{ width:'100%' }} />
                </>
              )}
              {hlMode === 'blur' && (
                <>
                  <label style={{ fontSize:10, color:'var(--color-text-secondary)', display:'flex', justifyContent:'space-between', marginBottom:2 }}>Blur amount <span>{hlBlur}px</span></label>
                  <input type="range" min={2} max={40} value={hlBlur} onChange={e=>setHlBlur(+e.target.value)} style={{ width:'100%' }} />
                </>
              )}
              {hlMode === 'redact' && <div style={{ fontSize:10, color:'var(--color-text-secondary)', marginTop:4 }}>Solid black redaction — drag to cover sensitive areas.</div>}
              <div style={{ fontSize:10, color:'var(--color-accent)', marginTop:8 }}>Click and drag on the canvas to add a region.</div>
              {highlightElements.length > 0 && (
                <button onClick={()=>setHighlightElements([])} style={{ width:'100%', marginTop:6, padding:'5px', fontSize:10, background:'transparent', border:'1px solid #ef4444', color:'#ef4444', borderRadius:3, cursor:'pointer' }}>
                  Clear all regions
                </button>
              )}
            </div>
          )}

          {/* IMG-4-I: AI TOOLS */}
          {activeTool === 'ai' && (
            <div>
              <div style={{ fontSize:12, fontWeight:600, marginBottom:8 }}>AI Tools</div>
              {/* IMG-4-I-1: GPU info */}
              {gpuInfo ? (
                <div style={{ fontSize:10, color: gpuInfo.has_cuda ? '#16a34a' : 'var(--color-text-secondary)', marginBottom:10, padding:'5px 8px', background:'var(--color-bg-elevated)', borderRadius:4, border:'1px solid var(--color-border)' }}>
                  {gpuInfo.has_cuda ? `🟢 ${gpuInfo.gpu_name} — ${gpuInfo.vram_gb.toFixed(1)} GB VRAM` : '⚪ No CUDA GPU — CPU mode'}
                </div>
              ) : (
                <div style={{ fontSize:10, color:'var(--color-text-secondary)', marginBottom:10 }}>Detecting GPU…</div>
              )}

              {/* IMG-4-I-2: Remove Background — bundled, everyone */}
              <div style={{ marginBottom:10, padding:'8px', background:'var(--color-bg-elevated)', borderRadius:6, border:'1px solid var(--color-border)' }}>
                <div style={{ fontSize:11, fontWeight:600, marginBottom:4 }}>✂ Remove Background</div>
                <div style={{ fontSize:10, color:'var(--color-text-secondary)', marginBottom:6 }}>U2Net · CPU · ~1-3s · Works for everyone</div>
                <button onClick={handleRemoveBg} disabled={!imageUrl||aiRunning}
                  style={{ width:'100%', padding:'6px', background:'var(--color-accent)', border:'none', color:'#fff', borderRadius:4, cursor:'pointer', fontSize:11, opacity:!imageUrl||aiRunning?0.5:1 }}>
                  {aiRunning ? 'Processing…' : 'Remove Background'}
                </button>
              </div>

              {/* IMG-4-I-3: Upscale 2x — bundled, CPU */}
              <div style={{ marginBottom:10, padding:'8px', background:'var(--color-bg-elevated)', borderRadius:6, border:'1px solid var(--color-border)' }}>
                <div style={{ fontSize:11, fontWeight:600, marginBottom:4 }}>⬆ Upscale 2×</div>
                <div style={{ fontSize:10, color:'var(--color-text-secondary)', marginBottom:4 }}>
                  {imageW > 0 ? `${imageW}×${imageH} → ${imageW*2}×${imageH*2}` : 'LANCZOS fallback · CPU · ~5-10s'}
                </div>
                <button onClick={() => handleUpscale(2)} disabled={!imageUrl||aiRunning}
                  style={{ width:'100%', padding:'6px', background:'#16a34a', border:'none', color:'#fff', borderRadius:4, cursor:'pointer', fontSize:11, opacity:!imageUrl||aiRunning?0.5:1 }}>
                  Upscale 2×
                </button>
              </div>

              {/* IMG-4-I-4: Upscale 4x — gated */}
              <div style={{ marginBottom:10, padding:'8px', background:'var(--color-bg-elevated)', borderRadius:6, border:'1px solid var(--color-border)', opacity: gpuInfo?.has_cuda && (gpuInfo?.vram_gb ?? 0) >= 4 ? 1 : 0.6 }}>
                <div style={{ fontSize:11, fontWeight:600, marginBottom:4 }}>⬆⬆ Upscale 4×</div>
                <div style={{ fontSize:10, color:'var(--color-text-secondary)', marginBottom:4 }}
                  title="Requires 4 GB VRAM — your GPU has insufficient VRAM for this model">
                  Real-ESRGAN · {gpuInfo?.has_cuda && (gpuInfo?.vram_gb ?? 0) >= 4 ? '✅ Available' : `🔒 Requires 4 GB VRAM (you have ${gpuInfo?.vram_gb.toFixed(1) ?? 0} GB)`}
                </div>
                {modelStatus['realesrgan_x4']?.downloaded
                  ? <button onClick={() => handleUpscale(4)} disabled={!imageUrl||aiRunning||!(gpuInfo?.has_cuda&&(gpuInfo?.vram_gb??0)>=4)}
                      style={{ width:'100%', padding:'6px', background:'#16a34a', border:'none', color:'#fff', borderRadius:4, cursor:'pointer', fontSize:11 }}>Upscale 4×</button>
                  : <button onClick={() => handleDownloadModel('realesrgan_x4')}
                      style={{ width:'100%', padding:'6px', background:'transparent', border:'1px solid var(--color-border)', color:'var(--color-text-primary)', borderRadius:4, cursor:'pointer', fontSize:10 }}
                      title="Download ~64 MB model for 4× upscaling">
                      ⬇ Download (~64 MB){downloadProgress['realesrgan_x4'] > 0 ? ` ${downloadProgress['realesrgan_x4']}%` : ''}
                    </button>
                }
              </div>

              {/* IMG-4-I-5/6: Inpainting / Text-to-Image — gated */}
              {[
                { label:'🎨 AI Inpainting', desc:'Remove objects', vram:8, model:'inpainting' },
                { label:'🖼 Text-to-Image', desc:'Generate from prompt', vram:8, model:'texttoimage' },
              ].map(item => (
                <div key={item.model} style={{ marginBottom:8, padding:'7px 8px', background:'var(--color-bg-elevated)', borderRadius:6, border:'1px solid var(--color-border)', opacity:0.6 }}>
                  <div style={{ fontSize:11, fontWeight:600 }}>{item.label}</div>
                  <div style={{ fontSize:10, color:'var(--color-text-secondary)' }}
                    title={`Requires ${item.vram} GB VRAM — not available on your GPU`}>
                    🔒 Requires {item.vram} GB VRAM (you have {gpuInfo?.vram_gb.toFixed(1) ?? 0} GB)
                  </div>
                </div>
              ))}
            </div>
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

      {/* IMG-2-4: Screen capture overlay — shows full screenshot, user drags to select region */}
      {captureScreenUrl && (
        <div style={{ position:'fixed', inset:0, zIndex:9999, background:'rgba(0,0,0,0.85)', display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center', gap:12 }}>
          <div style={{ fontSize:13, color:'#fff', marginBottom:4 }}>Screen captured — use crop controls to select region, then click Apply</div>
          <img src={captureScreenUrl} alt="Screen capture"
            style={{ maxWidth:'80vw', maxHeight:'70vh', border:'2px solid var(--color-accent)', borderRadius:4 }} />
          <div style={{ display:'flex', gap:10 }}>
            <button onClick={applyCaptureRegion}
              style={{ background:'var(--color-accent)', border:'none', color:'#fff', padding:'8px 20px', borderRadius:6, cursor:'pointer', fontSize:13 }}>
              ✓ Open in Editor
            </button>
            <button onClick={() => setCaptureScreenUrl(null)}
              style={{ background:'transparent', border:'1px solid #fff', color:'#fff', padding:'8px 20px', borderRadius:6, cursor:'pointer', fontSize:13 }}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Hidden export canvas */}
      <canvas ref={exportCanvasRef} style={{ display:'none' }} />
    </div>
  );
};

export default PictureEditorWorkspace;
