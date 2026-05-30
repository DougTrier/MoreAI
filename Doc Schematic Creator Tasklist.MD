# Doc / Schematic Creator Tasklist
*Owner: Doug Trier / Trier OS*
*Created: 2026-05-29*
*Target: New tab under Create — professional document AND technical schematic generation driven by AI conversation and real-world data fusion*

---

## PHILOSOPHY

Every document comes out professional every time. Every schematic is accurate, data-rich, and audit-ready.
The AI does the heavy lifting — the user drives the conversation, confirms the output, and exports.
Document type drives the entire UI — pick your type, the workspace transforms to match.
No manual data re-entry — profiles store who you are, scan files store what your network looks like, photos store what your site looks like. The AI connects them.

---

## SECTION 1 — Tab & Navigation

- [x] **DOC-1-1** Add "Doc Creator" tab to the Create dropdown, to the LEFT of Doc Extractor
- [x] **DOC-1-2** Rename combined tab area label: `Doc / Schematic Creator` with subtitle `Documents & Diagrams`
- [x] **DOC-1-3** Fix Create tab order: Music | Voice | Video Editor | Picture Editor | Grow Content | Doc / Schematic Creator | Doc Extractor
- [x] **DOC-1-4** Create `DocCreatorWorkspace.tsx` component and wire into `App.tsx`
- [x] **DOC-1-5** Add `doc_creator` to `MODEL_AWARE_TABS` set (Brain/model bar visible — AI is central)
- [x] **DOC-1-6** Add DugBee navigation intents: "open doc creator", "create a document", "make a schematic", "go to doc creator"
- [x] **DOC-1-7** Add Doc/Schematic Creator to UI map constant for agent awareness

---

## SECTION 2 — Profile System

Multi-profile with PIN protection. One profile per person or persona. Encrypted at rest.

- [x] **DOC-2-1** Profile selection screen — shown before workspace loads
  - Grid of profile tiles (avatar image or initials, name, role/title)
  - "No Profile" state: only option is "Create Profile"
  - "Add Profile" button always visible
- [x] **DOC-2-2** Create Profile flow:
  - Step 1: Personal info (First name, Last name, Title/Role, Company, Phone, Email, Address, City, State, Zip, Country)
  - Step 2: Professional info (Department, Website, LinkedIn URL, Professional bio — short paragraph)
  - Step 3: Avatar (upload photo or choose initials + color)
  - Step 4: Set 6-digit PIN (enter twice to confirm)
  - Step 5: Digital signature setup (see DOC-2-5)
  - Profile saved, encrypted in SQLite (`doc_profiles` table, migration 0300)
- [x] **DOC-2-3** PIN authentication
  - Select profile tile → PIN entry screen (6 large digit circles)
  - Argon2id hash comparison — PIN never stored plain
  - 3 failed attempts → 30-second lockout
  - "Forgot PIN" — shows security question or requires deleting and recreating profile
  - Session stays unlocked until user manually locks or app closes
- [x] **DOC-2-4** "Lock Profile" button in workspace header — re-locks without closing app
- [x] **DOC-2-5** Digital signature per profile — two methods:
  - **Draw**: canvas with pen tool, black ink on white, 400×150px, save when satisfied
  - **Upload**: import a scanned signature image (PNG/JPG, auto-cropped to signature area, background removed)
  - Stored encrypted in profile record
  - Placed in document via "Insert Signature" — user drags to position, resize handles
- [x] **DOC-2-6** Edit Profile — update any field, re-enter PIN to confirm changes
- [x] **DOC-2-7** Delete Profile — PIN required, confirmation dialog, all associated documents deleted

---

## SECTION 3 — Workspace Layout

Two-pane layout. Left pane = controls + AI chat. Right pane = live document preview.

- [x] **DOC-3-1** Left pane — contains (top to bottom):
  - Active profile card (avatar, name, title — compact)
  - Document type selector (dropdown — see Section 4)
  - Context-sensitive tool panel (changes based on document type)
  - Source material zone (drag/drop files, paste URLs)
  - Chat + Voice window (AI conversation)
- [x] **DOC-3-2** Right pane — live WYSIWYG document preview
  - Renders as close to final output as possible
  - Page size shown with margins visible
  - Scroll if document is multiple pages
  - Click any element to select and edit it
  - Highlight any text region → "Talk about this" bubble appears
- [x] **DOC-3-3** Resizable pane divider — user can drag to give more space to either pane
- [x] **DOC-3-4** Full-screen preview mode — collapse left pane to focus on document
- [x] **DOC-3-5** Mobile-aware layout note: desktop only, min width 1024px

---

## SECTION 4 — Document Type Selector

Single dropdown. Selection drives the entire workspace — tools, AI behavior, canvas, header fields.

- [x] **DOC-4-1** Dropdown groups and types:

  **Professional Documents**
  - Resume / CV
  - Cover Letter
  - Reference Letter
  - Recommendation Letter
  - Professional Bio

  **Business Documents**
  - Business Proposal
  - Project Brief
  - Business Plan
  - Meeting Notes / Minutes
  - Press Release
  - Invoice
  - NDA (Non-Disclosure Agreement)
  - Statement of Work (SOW)
  - RFP Response

  **Personal Documents**
  - Personal Letter
  - Postcard
  - Flyer
  - Certificate
  - Guide / How-To
  - Report

  **Technical / IT**
  - SOP (Standard Operating Procedure)
  - Technical Report
  - Network Documentation
  - Schematic (→ triggers full Schematic mode, see Section 7)

  **Schematics** *(Schematic mode — separate canvas)*
  - Server Rack Diagram
  - Network Topology
  - Floor Plan / Site Map
  - Electrical Panel
  - Cable Run Diagram
  - Process Flow / Plant Floor
  - Org Chart

- [x] **DOC-4-2** On type selection:
  - AI chat resets with type-appropriate greeting and first interview question
  - Tool panel in left pane transforms to show type-relevant controls
  - Right pane canvas switches to correct template/canvas style
  - Header fields update to match document type

---

## SECTION 5 — Document Mode (Resume, Letter, Report, etc.)

For all non-schematic document types.

### 5-A — AI Interview Mode

- [x] **DOC-5-A-1** On document type selection, AI opens with a type-specific first question
  - Resume: "Let's build your resume. Tell me about your most recent position — what was your title and what did you accomplish there?"
  - Proposal: "What problem does this proposal solve, and who is the client?"
  - SOP: "What process are we documenting? Walk me through it step by step."
- [x] **DOC-5-A-2** AI asks one question at a time, builds document live in right pane as answers come in
- [x] **DOC-5-A-3** Profile data auto-inserted — AI never asks for name, address, contact info already in profile
- [x] **DOC-5-A-4** Voice input — speak answers, AI transcribes and processes (uses existing DugBee TTS/STT)
- [x] **DOC-5-A-5** "Skip this question" button — moves to next, leaves section blank for later
- [x] **DOC-5-A-6** Interview progress indicator — "Step 3 of 8" so user knows how long the process is
- [x] **DOC-5-A-7** "I'm done with the interview" button — transitions to Refinement mode

### 5-B — Refinement Mode

- [x] **DOC-5-B-1** After interview, chat window shifts to refinement mode
  - Same chat interface, different AI behavior — now responds to targeted edits not broad questions
- [x] **DOC-5-B-2** Highlight any text in the document → floating "✏️ Talk about this" bubble appears
- [x] **DOC-5-B-3** Click bubble → chat window focuses on that section
  - AI knows exactly what is highlighted
  - User says "make this more confident" / "add a bullet about Python" / "shorten this paragraph"
  - AI updates ONLY the highlighted section — rest of document unchanged
- [x] **DOC-5-B-4** Click any element (image, table, chart) → shows element-specific edit options
- [x] **DOC-5-B-5** "Regenerate entire document" button — reruns full AI generation from scratch using same profile + interview answers

### 5-C — Tone & Style Controls

- [x] **DOC-5-C-1** Tone selector: Professional | Friendly | Formal | Persuasive | Technical | Conversational
- [x] **DOC-5-C-2** Font family (body): dropdown of clean, professional fonts
  - Default options: Calibri, Arial, Times New Roman, Georgia, Garamond, Helvetica, Roboto
- [x] **DOC-5-C-3** Font family (headings): separate dropdown, same options + Impact, Oswald
- [x] **DOC-5-C-4** Font size (body): 9–14pt
- [x] **DOC-5-C-5** Font size (headings): 14–36pt
- [x] **DOC-5-C-6** Line spacing: Single / 1.15 / 1.5 / Double / Custom
- [x] **DOC-5-C-7** Margins: Normal (1") / Narrow (0.5") / Wide (1.5") / Custom (per side: top/bottom/left/right)
- [x] **DOC-5-C-8** Page size: Letter (8.5×11) / A4 / Legal (8.5×14) / Ledger (11×17) / Half Letter (5.5×8.5) / Postcard (4×6) / Custom
- [x] **DOC-5-C-9** "Apply style" button — AI reformats entire document to match new settings
- [x] **DOC-5-C-10** Conversational style changes — say "use a wider margin" or "switch to Times New Roman" and AI applies it

### 5-D — Formatting Toolbar

- [x] **DOC-5-D-1** Standard formatting: Bold, Italic, Underline, Strikethrough
- [x] **DOC-5-D-2** Alignment: Left, Center, Right, Justified
- [x] **DOC-5-D-3** Lists: Bullet list, Numbered list, indent/outdent
- [x] **DOC-5-D-4** Heading styles: H1, H2, H3, Body, Caption
- [x] **DOC-5-D-5** Text color + highlight color pickers
- [x] **DOC-5-D-6** Insert horizontal rule / page break
- [x] **DOC-5-D-7** Undo / Redo (Ctrl+Z / Ctrl+Y) — 20-level stack for manual edits

### 5-E — Header, Footer & Page Setup

- [x] **DOC-5-E-1** Header section (top of every page):
  - Logo / banner image slot (drag and drop, auto-resized to fit)
  - Custom text (auto-populated from profile: name, company, contact)
  - Toggle: show header on first page only / all pages / all except first
- [x] **DOC-5-E-2** Footer section:
  - Auto-populated from profile (name, email, phone, website)
  - Custom text override
  - Page number slot (see DOC-5-E-3)
- [x] **DOC-5-E-3** Page numbers:
  - Style: "1" / "Page 1" / "1 of N" / "Page 1 of N" / Roman numerals (i, ii, iii) / None
  - Position: Bottom center / Bottom right / Bottom left / Top right / Top left
  - Start number: default 1, configurable
- [x] **DOC-5-E-4** Watermark:
  - Text watermark: DRAFT / CONFIDENTIAL / COPY / custom text
  - Opacity slider (10–80%)
  - Diagonal / Horizontal orientation
  - Font size (large / medium / small)
  - Image watermark: upload logo, set opacity, position (center / tile)

### 5-F — Insertable Elements

- [x] **DOC-5-F-1** Tables:
  - AI generates from conversation ("create a comparison table of these three options")
  - Manual: insert empty table, pick rows/columns
  - Style presets: plain / striped / bordered / minimal
  - Click any cell to edit; drag row/column borders to resize
- [x] **DOC-5-F-2** Charts (Chart.js rendered as SVG, embedded in document):
  - Bar chart, Line chart, Pie chart, Donut chart, Area chart
  - AI generates from data in conversation ("chart our Q1 revenue: Jan 42k, Feb 38k, Mar 51k")
  - Manual data entry grid if user wants to enter numbers directly
  - Color theme follows document accent color
- [x] **DOC-5-F-3** Flow diagrams (Mermaid.js rendered as SVG):
  - Flowchart, Sequence diagram, Gantt chart, Org chart, Mind map, ER diagram, Pie chart
  - AI generates Mermaid code from conversation ("draw an onboarding flowchart: application → interview → offer → start")
  - "Edit diagram code" toggle for power users who know Mermaid syntax
- [x] **DOC-5-F-4** Images:
  - Insert from disk (file picker)
  - Insert from clipboard
  - Insert from Picture Editor (bridge — opens current canvas as image)
  - Resize, position (inline / float left / float right / full width)
  - Caption field below image
- [x] **DOC-5-F-5** Digital signature:
  - "Insert Signature" button → places signature image from profile
  - Drag to position, resize handles
  - Signature line with printed name and date auto-added below
- [x] **DOC-5-F-6** QR code:
  - Generate from any URL or text
  - Insert as image element, resizable
  - Useful for linking to online versions, portfolios, company sites
- [x] **DOC-5-F-7** Page break — insert anywhere via toolbar or voice ("add a page break after this section")

### 5-G — Source Material Zone

- [x] **DOC-5-G-1** Drag and drop files into source zone: PDF, Word (.docx), TXT, CSV, Excel
- [x] **DOC-5-G-2** Paste URLs — AI fetches and reads the page content, uses as reference
  - Job posting URL → AI tailors resume to match language and keywords
  - Competitor document URL → AI uses as structural reference
- [x] **DOC-5-G-3** AI auto-summarizes source material: "I found a job posting for Senior Network Engineer at Acme Corp. I'll tailor your resume to emphasize network infrastructure experience."
- [x] **DOC-5-G-4** Multiple sources supported — each shows as a chip, click to remove
- [x] **DOC-5-G-5** Source material is reference only — AI reads it, does not copy it verbatim

### 5-H — AI Polish Pass

- [x] **DOC-5-H-1** "Review & Polish" button — second AI pass over the full document
  - Finds weak language ("responsible for" → "led and delivered")
  - Flags passive voice
  - Suggests adding quantification ("increased efficiency" → "increased efficiency by 30%")
  - Checks for inconsistent formatting (heading styles, bullet style)
- [x] **DOC-5-H-2** Polish suggestions shown as tracked changes — accept or reject individually
- [x] **DOC-5-H-3** "Accept All" / "Reject All" buttons
- [x] **DOC-5-H-4** Keyword match check (when job posting is in source material):
  - Highlights keywords from posting that appear in resume (green)
  - Highlights important keywords from posting that are MISSING (red)
  - Keyword match score: "Your resume matches 73% of the key terms in this job posting"

### 5-I — Version History

- [x] **DOC-5-I-1** Every export silently saves a version snapshot
- [x] **DOC-5-I-2** Version list panel: "Resume v1 — 2026-05-01", "Resume v2 — 2026-05-29"
- [x] **DOC-5-I-3** "Restore this version" — loads previous version into canvas
- [x] **DOC-5-I-4** Side-by-side diff view — compare two versions (highlighted additions in green, removals in red)
- [x] **DOC-5-I-5** Version notes — prompt "what changed in this version?" on each export, stored with snapshot

---

## SECTION 6 — Export & Save

- [x] **DOC-6-1** Export button — always opens Save As dialog (remembers last path)
- [x] **DOC-6-2** Format options:
  - **PDF** — print-ready, embedded fonts, preserves all formatting (primary format)
  - **Word (.docx)** — editable in Microsoft Word
  - **Rich Text (.rtf)** — compatible with most word processors
  - **HTML** — web-ready, styled with inline CSS
  - **Plain Text (.txt)** — clean text only, no formatting (for portals, LinkedIn, email paste)
  - **Markdown (.md)** — for developers and technical docs
- [x] **DOC-6-3** PDF options: include metadata (author, title from profile) / password-protect PDF / print quality (screen 72dpi / web 150dpi / print 300dpi)
- [x] **DOC-6-4** "Copy to clipboard" — copies full document text (plain text, no formatting)
- [x] **DOC-6-5** "Send to Doc Extractor" — exports and immediately opens in Doc Extractor for data extraction
- [x] **DOC-6-6** Last used export path remembered per profile in localStorage

---

## SECTION 7 — Schematic Mode

Activated when any Schematic type is selected from the dropdown. Full canvas workspace replaces document preview.

### 7-A — Schematic Canvas

- [x] **DOC-7-A-1** Canvas replaces right pane document view — infinite scrollable grid
- [x] **DOC-7-A-2** Grid background (dots or lines, toggleable, helps alignment)
- [x] **DOC-7-A-3** Zoom in/out (scroll wheel), fit-to-screen button, 100% zoom button
- [x] **DOC-7-A-4** Pan by holding spacebar + drag (standard design tool convention)
- [x] **DOC-7-A-5** Snap-to-grid toggle (default on)
- [x] **DOC-7-A-6** Mini-map in corner for large diagrams (shows overall layout, click to jump)
- [x] **DOC-7-A-7** Ruler on top and left edges (px / inches / mm, switchable)

### 7-B — Schematic Header Block

Auto-populated from profile. Appears at top of every schematic export.

- [x] **DOC-7-B-1** Fields in header block:
  - Company name + logo slot
  - Site Name (text field)
  - Site Code / Plant Code (text field — user-defined, e.g. "PLT-02", "CHI-DC-1")
  - Drawing Title
  - Drawing Number (auto-incremented per profile, editable)
  - Revision (Rev A → auto-bumps to Rev B on next export after changes)
  - Date (auto-filled, editable)
  - Author (from profile)
  - Reviewed By (optional)
  - Classification: Internal / Confidential / For Client / Public
- [x] **DOC-7-B-2** Header block visible at bottom of canvas (engineering drawing style)
- [x] **DOC-7-B-3** On export, header renders as title block in PDF border

### 7-C — Schematic Subtypes and Element Libraries

Each subtype loads a different element library in the left panel.

- [x] **DOC-7-C-1** **Server Rack Diagram**
  - 42U rack frame (standard) or custom U count
  - Elements: 1U server, 2U server, 4U server, patch panel (24-port, 48-port), switch (1U/2U), firewall, UPS (2U/4U), KVM, blank panel, cable management ring, PDU, shelf
  - Drag element from library → drops into next available U slot
  - Elements auto-stack from bottom (standard practice) or top (configurable)
  - Front view + Back view toggle on same rack

- [x] **DOC-7-C-2** **Network Topology**
  - Elements: Router, Switch (L2/L3), Firewall, Server, Workstation, Laptop, Printer, Access Point, IP Camera, NAS, Cloud (AWS/Azure/GCP icons), Internet (globe), VPN tunnel, VLAN boundary box
  - Connection lines: Ethernet (solid), Fiber (thick), Wireless (dashed), WAN (dotted)
  - Line labels: speed (1Gbps, 10Gbps), VLAN ID, circuit ID

- [x] **DOC-7-C-3** **Floor Plan / Site Map**
  - Elements: Room boundary, Wall, Door, Window, Workstation, Server rack, Access Point, IP Camera, Printer, Network jack, Power outlet, HVAC, Emergency exit
  - Background: import a floor plan image as a layer (PNG/PDF), trace over it
  - GPS-positioned mode: elements placed by coordinate (see Section 8 — Site Survey)

- [x] **DOC-7-C-4** **Electrical Panel**
  - Elements: Main breaker, Single-pole breaker, Double-pole breaker, GFCI breaker, Bus bar, Neutral bar, Ground bar
  - Panel label with address, voltage, amperage
  - Circuit directory auto-generates from placed breakers

- [x] **DOC-7-C-5** **Cable Run Diagram**
  - Elements: Patch panel port, Wall jack, Switch port, Server NIC
  - Connection lines labeled with: cable type (Cat5e/Cat6/Cat6A/Fiber/Coax), length (ft/m), color, run ID
  - Auto-generates cable schedule table

- [x] **DOC-7-C-6** **Process Flow / Plant Floor**
  - Elements: Machine, Conveyor, Station, Operator, Input/Output buffer, QC checkpoint, Fork, Join, Decision diamond, Start/End oval
  - Shapes match standard process flow notation

- [x] **DOC-7-C-7** **Org Chart**
  - AI generates from conversation: "Create an org chart: CEO → CTO, CFO, COO → (under CTO) VP Engineering, VP Product"
  - Drag to reorder, click to edit name/title
  - Profile photos can be added to each node

### 7-D — Per-Element Properties Panel

Click any element on the canvas → right panel (or floating panel) shows:

- [x] **DOC-7-D-1** Element label / display name (editable)
- [x] **DOC-7-D-2** Fill color picker (click to open color wheel + hex input)
- [x] **DOC-7-D-3** Border color + border width
- [x] **DOC-7-D-4** Tag field (freeform: "Core Switch", "Primary DC", "Decommission Q3")
- [x] **DOC-7-D-5** Site Code / Plant Code (inherits from header, overridable per element)
- [x] **DOC-7-D-6** Asset fields:
  - Make / Manufacturer
  - Model
  - Serial Number / Service Tag
  - Asset Tag / Asset ID
  - IP Address (primary)
  - Secondary IP
  - MAC Address
  - Hostname
  - OS / Firmware version
- [x] **DOC-7-D-7** Status: Active / Decommissioned / Planned / Unknown / Offline
  - Status drives automatic color coding (green/grey/blue/orange/red)
  - Status color override available
- [x] **DOC-7-D-8** Notes field — freeform text, appears in hover tooltip and appendix
- [x] **DOC-7-D-9** Photo reference — link to source photo (from site survey or manual attach)
- [x] **DOC-7-D-10** QR code generation — one-click generates QR encoding serial + location + asset tag
  - Print and physically affix to device
  - QR displayed in element corner (toggleable)
- [x] **DOC-7-D-11** Match status badge (from data fusion — see Section 8):
  - ✅ Confirmed match (photo service tag = CSV record)
  - 🟡 Probable match (hostname or visual match, no tag confirmation)
  - 🔴 Unmatched (in photo, not in any data source)
  - ⚪ Data only (in CSV, not found in any photo)

### 7-E — Layer System

- [x] **DOC-7-E-1** Three layer toggles (show/hide independently):
  - **Physical** — device placement, labels, rack positions, floor positions
  - **Network** — IP addresses, connection lines, VLANs, speeds
  - **Power** — power connections, UPS coverage, circuit assignments
- [x] **DOC-7-E-2** Each exported view can show any combination of layers
- [x] **DOC-7-E-3** "Export Physical View", "Export Network View", "Export Power View" — three PDFs from one schematic

### 7-F — Auto-Generated Appendices

- [x] **DOC-7-F-1** **Parts List / Bill of Materials** — auto-generated table from all elements with asset fields populated:
  - Item # | Make/Model | Serial # | Asset Tag | Location | Status | IP Address | Notes
  - Exportable as separate CSV
  - "Refresh" button regenerates from current canvas state
- [x] **DOC-7-F-2** **Cable Schedule** (Cable Run diagrams only) — run ID, from/to, type, length, color
- [x] **DOC-7-F-3** **Circuit Directory** (Electrical Panel only) — breaker # | amperage | room/area served
- [x] **DOC-7-F-4** **Change Log / Revision History** — populated on each export:
  - Rev | Date | Author | Description of changes
  - AI auto-summarizes what changed between revisions
- [x] **DOC-7-F-5** **Unmatched Devices Report** — devices found in photos but not in any data source (audit value)

---

## SECTION 8 — Site Survey & Data Fusion Engine

The most powerful feature. Connects real-world photos, GPS coordinates, and network scan data into a unified schematic.

### 8-A — Photo Import & Processing

- [x] **DOC-8-A-1** "Import Site Photos" button — multi-select photo upload (JPG/HEIC from phone)
- [x] **DOC-8-A-2** EXIF GPS extraction — reads latitude, longitude, altitude, compass heading from each photo
  - Shows GPS coordinates per photo
  - Flags photos with no GPS data (manual positioning required)
- [x] **DOC-8-A-3** VLM hardware identification per photo:
  - Identifies device type (server, switch, workstation, AP, camera, printer, etc.)
  - Identifies make/model where visible
  - Reads service tags, asset labels, barcodes, QR codes from photo
  - Barcode/QR fallback: ZBar library (CPU, lightweight, more accurate than VLM for barcodes)
  - Returns: { device_type, make, model, service_tag, confidence_score, photo_id }
- [x] **DOC-8-A-4** Processing progress shown per photo — "Analyzing IMG_0042.jpg… Dell PowerEdge R740 identified, service tag ABC1234 read ✅"
- [x] **DOC-8-A-5** Multi-photo rack support — front + back photos of same rack merged into one rack element

### 8-B — GPS Floor Plan Generation

- [x] **DOC-8-B-1** GPS bounding box computed from all photos (northernmost, southernmost, easternmost, westernmost)
- [x] **DOC-8-B-2** Canvas coordinate system established from bounding box (north = top, west = left)
- [x] **DOC-8-B-3** Each identified device placed on canvas at GPS-proportional position
- [x] **DOC-8-B-4** Compass heading used to orient device icon direction (AP pointing toward signal direction, camera facing direction)
- [x] **DOC-8-B-5** "Import floor plan image" — upload a building floor plan PNG/PDF as background layer, GPS positions overlay on top
- [x] **DOC-8-B-6** Manual position adjustment — drag any auto-placed device to correct position; GPS position retained in metadata

### 8-C — Network Scan Data Import

- [x] **DOC-8-C-1** "Import Network Scan" button — drop zone for scan output files
- [x] **DOC-8-C-2** Supported formats:
  - Datto RMM export (CSV)
  - Auvik export (CSV / JSON)
  - Nmap XML (`nmap -oX output.xml`)
  - Lansweeper CSV / Excel
  - SCCM / Intune export (CSV)
  - SolarWinds CSV
  - Spiceworks CSV
  - Simple IP list (TXT — one IP per line)
  - Generic CSV (AI auto-maps columns)
- [x] **DOC-8-C-3** AI column mapping — reads headers, maps to standard fields:
  - hostname, ip_address, mac_address, service_tag, os, last_seen, site, make, model
  - Shows mapping preview: "I found 'Serial Number' → service_tag, 'IPv4' → ip_address. Does this look right?"
  - User can correct any mapping before import
- [x] **DOC-8-C-4** Scan timestamp recorded — all data from this scan tagged with import date/time
- [x] **DOC-8-C-5** Multiple scans can be imported — tagged by date, AI uses most recent per device

### 8-D — Cross-Reference / Data Fusion

- [x] **DOC-8-D-1** Matching engine runs automatically after photos and scan data are both imported
- [x] **DOC-8-D-2** Match logic (in priority order):
  1. Service tag from photo barcode = service tag in CSV (exact match, highest confidence)
  2. Service tag from VLM photo reading = service tag in CSV (high confidence)
  3. Hostname visible in photo = hostname in CSV (medium confidence)
  4. MAC address from network (ARP) visible in photo = CSV MAC (medium confidence)
  5. Device type + location + approximate make = probable match (low confidence, flagged)
- [x] **DOC-8-D-3** Each matched element gets full data from CSV:
  - IP address, MAC address, hostname, OS, last seen timestamp, all CSV fields
- [x] **DOC-8-D-4** Match confidence badge on every element (✅ 🟡 🔴 ⚪ as defined in DOC-7-D-11)
- [x] **DOC-8-D-5** "Review matches" panel — walks through all elements one by one (Option C flow):
  - Shows photo thumbnail + identified data + CSV match (if found)
  - "Confirm" / "Reject match" / "Find correct match" options
  - User can manually select the correct CSV row if AI matched wrong
- [x] **DOC-8-D-6** Point-in-time record — each schematic stores the scan timestamp:
  - "At the time of this schematic (2026-05-29 14:32), this device had IP 192.168.10.45, MAC 00:1A:2B:3C:4D:5E, and was last seen 4 minutes prior."
  - This text stored in element notes and appears in the Parts List appendix

### 8-E — Audit Delta (Change Detection Between Schematics)

- [x] **DOC-8-E-1** "Compare with previous schematic" — select any two saved schematics of the same site
- [x] **DOC-8-E-2** Delta report generated:
  - 🆕 New devices — appear in new schematic, not in old
  - ❌ Removed devices — in old schematic, gone from new
  - 🔄 Changed — same service tag, different IP (DHCP reassignment or reconfiguration)
  - 📍 Moved — same device, meaningfully different GPS position
  - ✏️ Updated — same device, minor field changes (OS update, firmware, etc.)
- [x] **DOC-8-E-3** Delta report exported as a standalone PDF document
- [x] **DOC-8-E-4** Changes auto-added to the Change Log in the schematic header block
- [x] **DOC-8-E-5** "Unmanaged devices" report — in photo but not in any network scan across all imports (not managed by Datto/Auvik/etc. — potential shadow IT)

---

## SECTION 9 — Schematic Export

- [x] **DOC-9-1** Export formats for schematics:
  - **PDF** — print-ready, includes header block, appendices, all layers combined or separate
  - **SVG** — scalable vector, preserves all diagram elements, editable in Inkscape/Illustrator
  - **PNG** — flat image, high resolution (300dpi option)
  - **Draw.io XML** — import into Draw.io / diagrams.net for further editing
  - **Visio XML (.vsdx)** — import into Microsoft Visio
  - **CSV** — parts list / asset register only (no diagram)
- [x] **DOC-9-2** Layer export — choose which layers to include in each export
- [x] **DOC-9-3** "Export all views" — generates Physical, Network, and Power PDFs in one click (3 files)
- [x] **DOC-9-4** Page size for schematic export: Letter / A3 / A2 / A1 / A0 / Architectural D / Custom
- [x] **DOC-9-5** Revision bump prompt on export — "This is Rev A. Export as Rev B?" → updates header block
- [x] **DOC-9-6** Save As dialog — always opens, remembers last path per profile

---

## SECTION 10 — Python Backend (doc_server.py, port 7878)

- [x] **DOC-10-1** FastAPI server with endpoints: *(superseded — all AI handled by doc_creator_ai_message Rust command; exports handled by docx npm + browser print)*
  - `POST /interview` — accepts document type + profile + message history, returns next AI response + partial document JSON
  - `POST /refine` — accepts document JSON + highlighted section + instruction, returns updated section only
  - `POST /polish` — accepts full document, returns tracked-change suggestions
  - `POST /identify_hardware` — accepts image bytes, returns identified hardware list with confidence scores
  - `POST /extract_exif` — accepts image bytes, returns GPS lat/lon/heading/timestamp
  - `POST /parse_scan` — accepts CSV/XML bytes + format hint, returns normalized device list
  - `POST /match_devices` — accepts device list from photos + device list from scan, returns match results
  - `POST /render_mermaid` — accepts Mermaid code, returns SVG bytes
  - `POST /render_chart` — accepts Chart.js config JSON, returns SVG/PNG bytes
  - `POST /export_docx` — accepts document JSON, returns .docx bytes
  - `POST /export_pdf` — accepts document JSON, returns PDF bytes
  - `POST /export_rtf` — accepts document JSON, returns RTF bytes
  - `POST /decode_barcode` — accepts image bytes, returns decoded barcode/QR strings (ZBar)
- [x] **DOC-10-2** Server auto-starts when Doc Creator tab is opened *(N/A — no Python server needed)*
- [x] **DOC-10-3** SSE progress events for long operations *(handled by site-survey:progress Tauri events)*

---

## SECTION 11 — Rust Backend (doc_creator.rs)

- [x] **DOC-11-1** `start_doc_server(app)` — N/A: no Python server needed; AI via Rust commands
- [x] **DOC-11-2** `doc_server_health()` → bool — N/A: superseded by direct API calls
- [x] **DOC-11-3** Migration 0300: `doc_profiles` + `doc_documents` + `doc_versions` tables
- [x] **DOC-11-4** `doc_creator.rs`: Argon2id PIN hashing, AES-256-GCM profile encryption, full CRUD
- [x] **DOC-11-5** Migration 0301: `doc_schematics` table (id, profile_id, subtype, title, canvas_json, scan_data_json, site_code, revision, created_at, updated_at)
- [x] **DOC-11-6** Profile CRUD commands shipped: `create_doc_profile`, `list_doc_profiles`, `unlock_doc_profile`, `update_doc_profile`, `delete_doc_profile`, `save_doc_signature`, `get_doc_signature`
- [x] **DOC-11-7** Document commands shipped: `create_doc_document`, `save_doc_document`, `list_doc_documents`, `get_doc_document`, `delete_doc_document`, `list_doc_versions`, `restore_doc_version`, `doc_creator_ai_message`
- [x] **DOC-11-8** Schematic commands: `save_schematic`, `list_schematics`, `get_schematic`, `compare_schematics` — all in site_survey.rs
- [x] **DOC-11-9** Schematic commands: `create_schematic`, `save_schematic`, `list_schematics`, `get_schematic`, `export_schematic(format, layers, save_path)`
- [x] **DOC-11-10** Site survey commands: `import_site_photos(paths)`, `import_network_scan(path, format)`, `run_data_fusion(schematic_id)`, `compare_schematics(id_a, id_b)`

---

## SECTION 12 — Tooltips, Polish & DugBee Integration

- [x] **DOC-12-1** DugBee voice intents:
  - "open doc creator" / "create a document" / "make a resume"
  - "create a schematic" / "make a network diagram" / "draw a rack diagram"
  - "start a site survey"
- [x] **DOC-12-2** DugBee can answer questions about the active document: "how many pages is this?" / "what font am I using?"
- [x] **DOC-12-3** DugBee can trigger actions: "export this as PDF" / "run the polish pass" / "add a page break"
- [x] **DOC-12-4** All buttons have `title=` tooltips
- [x] **DOC-12-5** Confidence badges have explanatory tooltips (what ✅/🟡/🔴/⚪ means)
- [x] **DOC-12-6** Empty state guidance — when no document is open, show clear "Start here" options
- [x] **DOC-12-7** Onboarding flow for first-time use — brief 3-step walkthrough: Create Profile → Choose Document Type → Start Talking

---

## PRIORITY BUILD ORDER

| Phase | Items | What ships |
|---|---|---|
| P1 — Profile + Shell | DOC-2, DOC-3, DOC-4, DOC-11-3/4 | Multi-profile with PIN, workspace shell, type selector |
| P2 — Document Mode | DOC-5-A/B/C/D/E/F/G | Full AI interview + refinement, formatting, header/footer, insertable elements |
| P3 — Export | DOC-6 | PDF, Word, RTF, HTML, Plain Text export with Save As |
| P4 — Schematic Shell | DOC-7-A/B/C/D/E | Canvas, element libraries, per-element properties, layers |
| P5 — Schematic Export | DOC-9 | PDF, SVG, Draw.io, Visio export with revision bumping |
| P6 — Site Survey | DOC-8-A/B | Photo import, EXIF GPS, VLM hardware identification, floor plan generation |
| P7 — Data Fusion | DOC-8-C/D | Network scan import, cross-reference engine, match confidence |
| P8 — Audit Delta | DOC-8-E | Change detection between schematic versions |
| P9 — AI Polish | DOC-5-H, DOC-7-F | Polish pass, keyword matching, auto-appendices, change log |
| P10 — DugBee | DOC-12 | Voice integration, DugBee document awareness |

---

*Status legend:*
- `[ ]` Not started
- `[~]` In progress
- `[x]` Complete
