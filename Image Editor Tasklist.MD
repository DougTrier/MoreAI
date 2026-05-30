# Image Editor Tasklist
*Owner: Doug Trier / Trier OS*
*Created: 2026-05-29*
*Target: Picture Editor tab under Create — simple, powerful, for everyone*

---

## PHILOSOPHY

Dead simple for everyone. No layer panels, no histogram, no scary pro UI.
Every tool is obvious. Results are instant. Adoption comes from not overwhelming people.

**UI Pattern:** Left sidebar of tool icons. Click a tool → right panel transforms to show
only the controls relevant to that tool. Nothing else visible. Clean.

**Element model:** Every placed item (text, shape, arrow, highlight) has an invisible ID.
Hover over any element → `×` appears → click to remove it. Nothing is burned in until export.
Freehand brush strokes use a traditional Ctrl+Z undo stack (pixels have no ID).

---

## SECTION 1 — Tab & Navigation

- [x] **IMG-1-1** Add "Picture Editor" tab to the Create dropdown, between Video Editor and Grow Content
  - Tab label: `Picture Editor` / subtitle: `Image Studio`
- [x] **IMG-1-2** Fix Create tab order: Music | Voice | Video Editor | Picture Editor | Grow Content | Doc Extractor
- [x] **IMG-1-3** Create `PictureEditorWorkspace.tsx` component and wire it into `App.tsx`
- [x] **IMG-1-4** Add `picture_editor` to `MODEL_AWARE_TABS` exclusion list (no Brain/model bar needed)

---

## SECTION 2 — Image Canvas & Sources

- [x] **IMG-2-1** Canvas area — displays the working image centered, zoom-to-fit by default
  - Show checkerboard pattern behind transparent areas (PNG with alpha)
  - Zoom in/out with scroll wheel; zoom % shown in footer
- [x] **IMG-2-2** Import from disk — file picker, accepts JPG / PNG / WEBP / BMP / GIF / TIFF
- [x] **IMG-2-3** Paste from clipboard — Ctrl+V anywhere in the editor loads clipboard image onto canvas
- [x] **IMG-2-4** Screen region capture — dedicated Capture button in Image Editor header
  - Hides the app window temporarily
  - User drags a selection rectangle over any part of the screen
  - Captured region drops straight into the canvas (no save dialog until export)
  - Uses Windows Graphics Capture API (already available via Tauri screenshot infra)
- [x] **IMG-2-5** Global camera icon — add a camera icon to the top BeeStrip next to the Record button
  - Captures the More AI window only (not full desktop)
  - Opens Save As dialog immediately (not routed to Image Editor)
  - Works on every screen in the app
- [x] **IMG-2-6** Pull frame from Video Editor — "Open in Picture Editor" button on the Video Editor preview
  - Exports current playhead frame as PNG → opens in Picture Editor
- [x] **IMG-2-7** New blank canvas — user picks dimensions or chooses a platform preset size

---

## SECTION 3 — Left Sidebar Tool Icons

One icon per tool. Clicking the icon activates the tool AND transforms the right panel.
Active tool icon is highlighted. Tooltip on hover names the tool.

- [x] **IMG-3-1** Sidebar shell — vertical icon strip, ~48px wide, icons with tooltips
- [x] **IMG-3-2** Tool icons (in order from top):
  - 🖱 Select / Move
  - ✂️ Crop
  - 🖌 Brush / Freehand
  - 🔷 Shapes
  - ➡️ Arrows & Lines
  - 🔦 Highlights / Blur
  - T  Text
  - 🎨 Adjustments (brightness, contrast, saturation, temperature)
  - ✨ AI Tools
  - 📐 Resize & Rotate

---

## SECTION 4 — Tool Panels (right panel content per tool)

### 4-A — Select / Move tool
- [x] **IMG-4-A-1** Click any placed element to select it (shows bounding box + handles)
- [x] **IMG-4-A-2** Drag selected element to reposition
- [x] **IMG-4-A-3** Drag corner handles to resize a placed element
- [x] **IMG-4-A-4** Hover over any element → show `×` remove button on the element (hover-to-remove pattern)
- [x] **IMG-4-A-5** Delete key removes selected element

### 4-B — Crop tool
- [x] **IMG-4-B-1** Freeform crop — drag handles on all 4 sides and corners
- [x] **IMG-4-B-2** "Crop For:" dropdown — platform presets (see Section 5 for full list)
  - Selecting a preset locks the aspect ratio and labels the crop box
- [x] **IMG-4-B-3** Custom ratio input — W : H fields
- [x] **IMG-4-B-4** "Apply Crop" button — trims the canvas to the selection
- [x] **IMG-4-B-5** "Auto-center subject" — shifts crop box toward the most visually active area (brightness/contrast heuristic)

### 4-C — Brush / Freehand tool
- [x] **IMG-4-C-1** Brush size slider (1–100px)
- [x] **IMG-4-C-2** Brush opacity slider (10%–100%)
- [x] **IMG-4-C-3** Color picker (color wheel + hex input + recent colors row)
- [x] **IMG-4-C-4** Eraser mode toggle (erases to transparent on PNG, to white on JPEG)
- [x] **IMG-4-C-5** Ctrl+Z / Ctrl+Y undo/redo for brush strokes (10-level stack)
- [x] **IMG-4-C-6** Soft brush toggle (feathered edges vs hard edge)

### 4-D — Shapes tool
- [x] **IMG-4-D-1** Shape picker grid — show all available shapes as clickable thumbnails:
  - Rectangle, Rounded rectangle, Circle/Ellipse, Triangle, Star (4pt, 5pt, 6pt),
    Arrow (single, double), Speech bubble, Heart, Checkmark, X/Cross, Line, Pentagon, Hexagon
- [x] **IMG-4-D-2** Fill color picker
- [x] **IMG-4-D-3** Border color + border width (0 = no border)
- [x] **IMG-4-D-4** Opacity slider
- [x] **IMG-4-D-5** Click canvas to place shape; drag to resize on placement
- [x] **IMG-4-D-6** Hover-to-remove: `×` appears when hovering placed shape

### 4-E — Arrows & Lines tool
- [x] **IMG-4-E-1** Line style: straight, curved, dashed
- [x] **IMG-4-E-2** Arrowhead: none, start, end, both
- [x] **IMG-4-E-3** Color picker + line width slider
- [x] **IMG-4-E-4** Click-drag on canvas to draw arrow/line
- [x] **IMG-4-E-5** Hover-to-remove on placed arrows

### 4-F — Highlights / Blur tool
- [x] **IMG-4-F-1** Mode selector: Highlight (color overlay) | Blur (pixelate/gaussian) | Redact (solid black)
- [x] **IMG-4-F-2** Highlight color picker + opacity slider
- [x] **IMG-4-F-3** Blur intensity slider (for blur/redact modes)
- [x] **IMG-4-F-4** Draw rectangle on canvas to apply effect to region
- [x] **IMG-4-F-5** Hover-to-remove on placed highlight/blur regions

### 4-G — Text tool
- [x] **IMG-4-G-1** Click canvas to place a text box
- [x] **IMG-4-G-2** Font family dropdown (system fonts: Arial, Georgia, Impact, Courier, + 5 web-safe)
- [x] **IMG-4-G-3** Font size (12–200px) + Bold / Italic / Underline toggles
- [x] **IMG-4-G-4** Text color picker + background color (transparent default)
- [x] **IMG-4-G-5** Alignment: left / center / right
- [x] **IMG-4-G-6** Text stays editable until export — double-click placed text to re-edit
- [x] **IMG-4-G-7** Hover-to-remove: `×` on hover for placed text boxes

### 4-H — Adjustments tool
- [x] **IMG-4-H-1** Brightness slider (-100 to +100), live preview
- [x] **IMG-4-H-2** Contrast slider (-100 to +100), live preview
- [x] **IMG-4-H-3** Saturation slider (-100 to +100), live preview
- [x] **IMG-4-H-4** Temperature slider (cool → warm), live preview
- [x] **IMG-4-H-5** Sharpness slider (0 to +100), live preview
- [x] **IMG-4-H-6** "Auto Enhance" button — one-click smart adjust (moderate boost to all sliders)
- [x] **IMG-4-H-7** "Reset All" button — returns all sliders to 0
- [x] **IMG-4-H-8** Adjustments are applied non-destructively until export

### 4-I — AI Tools panel
- [x] **IMG-4-I-1** Panel header shows current GPU / VRAM detected (e.g. "NVIDIA RTX 3060 — 12 GB VRAM")
  - If no GPU: "No compatible GPU — CPU mode"
- [x] **IMG-4-I-2** **Remove Background** (U2Net — bundled, CPU, everyone)
  - One-click button, ~1-3s
  - Output is PNG with transparent background
  - "Refine Edges" secondary button: fine-tune the mask with a brush
- [x] **IMG-4-I-3** **Upscale 2×** (Real-ESRGAN small — bundled, CPU, everyone)
  - One-click, ~5-10s on CPU
  - Shows output dimensions before running ("1024×768 → 2048×1536")
- [x] **IMG-4-I-4** **Upscale 4×** (Real-ESRGAN full — download required, 4GB+ VRAM)
  - Shows [Download ~64 MB] button if model not present
  - Grayed with tooltip if VRAM < 4GB: "Requires 4 GB VRAM — your GPU has X GB"
- [x] **IMG-4-I-5** **AI Inpainting / Object Remove** (download required, 8GB+ VRAM)
  - Grayed with tooltip if VRAM < 8GB
  - [Download ~500 MB] button if model not present
  - User brushes over area → AI fills it in
- [x] **IMG-4-I-6** **Text-to-Image Generate** (download required, 8GB+ VRAM)
  - Grayed with tooltip if VRAM < 8GB
  - [Download ~4 GB] button (FLUX Schnell quantized or SD 1.5)
  - Prompt field + Generate button → result placed on canvas as a new element
- [x] **IMG-4-I-7** Model download progress shown inline (progress bar, MB downloaded / total)
- [x] **IMG-4-I-8** All AI operations run in the background with a spinner; canvas stays interactive

### 4-J — Resize & Rotate tool
- [x] **IMG-4-J-1** Width / Height fields (px) with lock-aspect-ratio toggle (chain icon)
- [x] **IMG-4-J-2** Percentage resize (50%, 75%, 150%, 200%, custom %)
- [x] **IMG-4-J-3** Rotate: 90° left, 90° right, 180°, custom degrees (-360 to +360)
- [x] **IMG-4-J-4** Flip horizontal / Flip vertical
- [x] **IMG-4-J-5** DPI field (72 for screen, 150 for web, 300 for print)
- [x] **IMG-4-J-6** "Apply" confirms resize/rotate (non-reversible — warn if downsizing significantly)

---

## SECTION 5 — Platform Crop Presets ("Crop For:" dropdown)

Full dropdown list — grouped by category:

### Social Media — Profile Pictures
- [x] **IMG-5-1** Instagram Profile (1:1, 320×320)
- [x] **IMG-5-2** Facebook Profile (1:1, 180×180)
- [x] **IMG-5-3** Twitter / X Profile (1:1, 400×400)
- [x] **IMG-5-4** LinkedIn Profile (1:1, 400×400)
- [x] **IMG-5-5** YouTube Channel Icon (1:1, 800×800)
- [x] **IMG-5-6** TikTok Profile (1:1, 200×200)
- [x] **IMG-5-7** Pinterest Profile (1:1, 165×165)
- [x] **IMG-5-8** Snapchat Bitmoji (1:1, 320×320)
- [x] **IMG-5-9** Discord Avatar (1:1, 512×512)
- [x] **IMG-5-10** Reddit Avatar (1:1, 256×256)
- [x] **IMG-5-11** Twitch Profile (1:1, 600×600)
- [x] **IMG-5-12** GitHub Avatar (1:1, 500×500)
- [x] **IMG-5-13** Steam Avatar (1:1, 184×184)
- [x] **IMG-5-14** Xbox Gamerpic (1:1, 1080×1080)
- [x] **IMG-5-15** PlayStation Avatar (1:1, 256×256)
- [x] **IMG-5-16** Microsoft Account Picture (1:1, 448×448)
- [x] **IMG-5-17** Apple ID Photo (1:1, 256×256)
- [x] **IMG-5-18** Google Account Photo (1:1, 512×512)
- [x] **IMG-5-19** Zoom Profile (1:1, 400×400)
- [x] **IMG-5-20** Teams Profile (1:1, 648×648)

### Social Media — Banners & Covers
- [x] **IMG-5-21** Facebook Cover (205:78, 820×312)
- [x] **IMG-5-22** Twitter / X Header (3:1, 1500×500)
- [x] **IMG-5-23** LinkedIn Banner (4:1, 1584×396)
- [x] **IMG-5-24** YouTube Channel Art (16:9, 2560×1440)
- [x] **IMG-5-25** Twitch Offline Banner (16:9, 1920×1080)
- [x] **IMG-5-26** LinkedIn Company Cover (8:1, 1128×191)
- [x] **IMG-5-27** Steam Profile Background (16:9, 1920×1080)

### Content & Thumbnails
- [x] **IMG-5-28** YouTube Thumbnail (16:9, 1280×720)
- [x] **IMG-5-29** Instagram Post Square (1:1, 1080×1080)
- [x] **IMG-5-30** Instagram Post Portrait (4:5, 1080×1350)
- [x] **IMG-5-31** Instagram Story / TikTok (9:16, 1080×1920)
- [x] **IMG-5-32** Pinterest Pin (2:3, 1000×1500)
- [x] **IMG-5-33** Twitter / X Post Image (16:9, 1200×675)
- [x] **IMG-5-34** Facebook Post (1.91:1, 1200×630)
- [x] **IMG-5-35** LinkedIn Post Image (1.91:1, 1200×627)
- [x] **IMG-5-36** Open Graph / Link Preview (1.91:1, 1200×630)

### Professional & Print
- [x] **IMG-5-37** Business Card (3.5:2in, 1050×600 @300dpi)
- [x] **IMG-5-38** Resume / CV Headshot (passport, 35×45mm @300dpi)
- [x] **IMG-5-39** Email Signature Banner (3:1, 600×200)
- [x] **IMG-5-40** A4 Document Header (794×150 @96dpi)
- [x] **IMG-5-41** Letter Document Header (816×150 @96dpi)
- [x] **IMG-5-42** Presentation Slide 16:9 (1920×1080)
- [x] **IMG-5-43** Presentation Slide 4:3 (1024×768)

### Gaming
- [x] **IMG-5-44** Steam Capsule / Game Header (460×215)
- [x] **IMG-5-45** Itch.io Game Cover (630×500)
- [x] **IMG-5-46** Xbox Store Art (2:1, 1920×1080)
- [x] **IMG-5-47** Discord Server Banner (16:9, 960×540)
- [x] **IMG-5-48** Discord Server Icon (1:1, 512×512)

### Wallpapers
- [x] **IMG-5-49** Desktop Wallpaper 1080p (16:9, 1920×1080)
- [x] **IMG-5-50** Desktop Wallpaper 4K (16:9, 3840×2160)
- [x] **IMG-5-51** Desktop Wallpaper Ultrawide (21:9, 2560×1080)
- [x] **IMG-5-52** Phone Wallpaper (9:16, 1080×1920)
- [x] **IMG-5-53** Tablet Wallpaper (4:3, 2048×1536)

---

## SECTION 6 — Export & Save

- [x] **IMG-6-1** Export button — always opens Save As dialog (remembers last path in localStorage)
- [x] **IMG-6-2** Format picker in export dialog: PNG / JPEG / WEBP
  - PNG: preserves transparency
  - JPEG: quality slider (60–100%)
  - WEBP: quality slider (60–100%)
- [x] **IMG-6-3** "Convert to PNG (remove background)" shortcut — runs background removal then Save As in one click
- [x] **IMG-6-4** Copy to clipboard button — copies the current canvas as an image (no save dialog)
- [x] **IMG-6-5** "Open in Video Editor" — exports current canvas as PNG → loads it as an overlay in the Video Editor

---

## SECTION 7 — Python Backend (image_server.py, port 7871)

- [x] **IMG-7-1** FastAPI server with endpoints:
  - `POST /remove_background` — accepts image bytes, returns PNG with alpha
  - `POST /upscale` — accepts image bytes + scale factor, returns upscaled bytes
  - `POST /adjust` — accepts image bytes + adjustment params, returns adjusted bytes
  - `POST /inpaint` — accepts image bytes + mask bytes + prompt, returns inpainted bytes (gated by VRAM)
  - `POST /generate` — accepts prompt, returns generated image bytes (gated by VRAM)
  - `GET /models` — returns list of downloaded models + their status
  - `POST /download_model` — triggers model download with SSE progress
  - `GET /gpu_info` — returns gpu_name, vram_gb, has_cuda
- [x] **IMG-7-2** U2Net model bundled in installer (shipped in resources, extracted on first launch)
- [x] **IMG-7-3** Real-ESRGAN x2 model bundled in installer
- [x] **IMG-7-4** Real-ESRGAN x4, inpainting model, text-to-image model — downloaded on demand via in-app button
- [x] **IMG-7-5** Server auto-starts when Picture Editor tab is opened (same pattern as Music/Video servers)

---

## SECTION 8 — Rust Backend (image_editor.rs)

- [x] **IMG-8-1** `start_image_server(app)` — extract image_server.py, start Python server on port 7871
- [x] **IMG-8-2** `image_server_health()` → bool
- [x] **IMG-8-3** `remove_background(image_path) -> Result<String, String>` — returns PNG path
- [x] **IMG-8-4** `upscale_image(image_path, scale) -> Result<String, String>`
- [x] **IMG-8-5** `adjust_image(image_path, params_json) -> Result<String, String>`
- [x] **IMG-8-6** `get_gpu_info() -> GpuInfo` — name, vram_gb, has_cuda
- [x] **IMG-8-7** `screen_capture_region() -> Result<String, String>` — hides window, user selects region, returns temp PNG path
- [x] **IMG-8-8** `capture_app_window() -> Result<String, String>` — captures the More AI window, opens Save As

---

## SECTION 9 — Tooltips & Polish

- [x] **IMG-9-1** All sidebar tool icons have `title=` tooltips
- [x] **IMG-9-2** Grayed AI features show tooltip with exact VRAM requirement and current GPU info
- [x] **IMG-9-3** Download buttons show model size and estimated download time
- [x] **IMG-9-4** "Picture Editor" added to DugBee navigation intents ("open image editor", "go to picture editor")
- [x] **IMG-9-5** Picture Editor added to UI map constant for agent awareness

---

## PRIORITY BUILD ORDER

| Phase | Items | What ships |
|---|---|---|
| P1 — Shell + Core | IMG-1, IMG-2-1/2/3, IMG-3, IMG-4-A/B/G/H/J | Usable image editor: import, crop, text, adjust, resize |
| P2 — Drawing | IMG-4-C/D/E/F | Annotation: brush, shapes, arrows, highlights |
| P3 — AI (bundled) | IMG-7-1/2/3, IMG-8, IMG-4-I-1/2/3 | Background removal + 2× upscale, works for everyone |
| P4 — Capture | IMG-2-4/5/6/7 | Screen capture, global camera icon, Video Editor bridge |
| P5 — Platform Crops | IMG-5 (all) | Full "Crop For:" dropdown with 50+ presets |
| P6 — Export Polish | IMG-6 (all) | Format picker, copy to clipboard, open in Video Editor |
| P7 — AI (gated) | IMG-4-I-4/5/6 | Upscale 4×, inpainting, text-to-image for high VRAM users |

---

*Status legend:*
- `[ ]` Not started
- `[~]` In progress
- `[x]` Complete
