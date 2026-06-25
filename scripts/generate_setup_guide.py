"""
generate_setup_guide.py
Generates the More AI by Trier OS v1.0.7 Setup & Onboarding Guide PDF.
Run: python scripts/generate_setup_guide.py
Output: docs/More_AI_Setup_Guide_v1.0.7.pdf
"""

import os
from reportlab.lib.pagesizes import letter
from reportlab.lib.units import inch
from reportlab.lib.colors import HexColor, white, black
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
from reportlab.lib.enums import TA_LEFT, TA_CENTER, TA_JUSTIFY
from reportlab.platypus import (
    SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle,
    PageBreak, HRFlowable, KeepTogether
)
from reportlab.platypus.flowables import Flowable

# ── Brand colors ──────────────────────────────────────────────────────────────
DARK_BG    = HexColor("#0f1117")
ACCENT     = HexColor("#6c63ff")
ACCENT2    = HexColor("#a78bfa")
LIGHT_TEXT = HexColor("#e2e8f0")
DIM_TEXT   = HexColor("#94a3b8")
SURFACE    = HexColor("#1e2130")
SUCCESS    = HexColor("#22c55e")
WARNING    = HexColor("#f59e0b")
ERROR      = HexColor("#ef4444")
STEP_BG    = HexColor("#1a1d2e")
TIP_BG     = HexColor("#1e2a3a")
TIP_BORDER = HexColor("#3b82f6")

OUTPUT_DIR = os.path.join(os.path.dirname(os.path.dirname(__file__)), "docs")
OUTPUT_FILE = os.path.join(OUTPUT_DIR, "More_AI_Setup_Guide_v1.0.7.pdf")

os.makedirs(OUTPUT_DIR, exist_ok=True)

# ── Styles ────────────────────────────────────────────────────────────────────
def make_styles():
    s = {}

    s["title"] = ParagraphStyle("title",
        fontName="Helvetica-Bold", fontSize=28, leading=34,
        textColor=white, alignment=TA_CENTER, spaceAfter=6)

    s["subtitle"] = ParagraphStyle("subtitle",
        fontName="Helvetica", fontSize=13, leading=18,
        textColor=ACCENT2, alignment=TA_CENTER, spaceAfter=4)

    s["version"] = ParagraphStyle("version",
        fontName="Helvetica", fontSize=10, leading=14,
        textColor=DIM_TEXT, alignment=TA_CENTER, spaceAfter=0)

    s["h1"] = ParagraphStyle("h1",
        fontName="Helvetica-Bold", fontSize=18, leading=24,
        textColor=ACCENT2, spaceBefore=18, spaceAfter=8)

    s["h2"] = ParagraphStyle("h2",
        fontName="Helvetica-Bold", fontSize=13, leading=18,
        textColor=white, spaceBefore=12, spaceAfter=6)

    s["h3"] = ParagraphStyle("h3",
        fontName="Helvetica-Bold", fontSize=11, leading=15,
        textColor=ACCENT2, spaceBefore=8, spaceAfter=4)

    s["body"] = ParagraphStyle("body",
        fontName="Helvetica", fontSize=10, leading=15,
        textColor=LIGHT_TEXT, alignment=TA_JUSTIFY, spaceAfter=6)

    s["bullet"] = ParagraphStyle("bullet",
        fontName="Helvetica", fontSize=10, leading=15,
        textColor=LIGHT_TEXT, leftIndent=18, firstLineIndent=-12,
        spaceAfter=4)

    s["step_num"] = ParagraphStyle("step_num",
        fontName="Helvetica-Bold", fontSize=22, leading=26,
        textColor=ACCENT, alignment=TA_CENTER)

    s["step_title"] = ParagraphStyle("step_title",
        fontName="Helvetica-Bold", fontSize=13, leading=17,
        textColor=white)

    s["step_body"] = ParagraphStyle("step_body",
        fontName="Helvetica", fontSize=10, leading=15,
        textColor=LIGHT_TEXT, spaceAfter=4)

    s["code"] = ParagraphStyle("code",
        fontName="Courier", fontSize=9, leading=13,
        textColor=ACCENT2, backColor=DARK_BG,
        leftIndent=10, rightIndent=10, spaceAfter=4)

    s["tip_title"] = ParagraphStyle("tip_title",
        fontName="Helvetica-Bold", fontSize=10, leading=14,
        textColor=TIP_BORDER, spaceAfter=2)

    s["tip_body"] = ParagraphStyle("tip_body",
        fontName="Helvetica", fontSize=9, leading=13,
        textColor=LIGHT_TEXT)

    s["warn_title"] = ParagraphStyle("warn_title",
        fontName="Helvetica-Bold", fontSize=10, leading=14,
        textColor=WARNING, spaceAfter=2)

    s["req_label"] = ParagraphStyle("req_label",
        fontName="Helvetica-Bold", fontSize=10, leading=14,
        textColor=ACCENT2)

    s["req_value"] = ParagraphStyle("req_value",
        fontName="Helvetica", fontSize=10, leading=14,
        textColor=LIGHT_TEXT)

    s["toc_entry"] = ParagraphStyle("toc_entry",
        fontName="Helvetica", fontSize=10, leading=16,
        textColor=LIGHT_TEXT, leftIndent=6)

    s["toc_num"] = ParagraphStyle("toc_num",
        fontName="Helvetica-Bold", fontSize=10, leading=16,
        textColor=ACCENT)

    s["footer"] = ParagraphStyle("footer",
        fontName="Helvetica", fontSize=8, leading=11,
        textColor=DIM_TEXT, alignment=TA_CENTER)

    s["feature_title"] = ParagraphStyle("feature_title",
        fontName="Helvetica-Bold", fontSize=10, leading=14,
        textColor=white)

    s["feature_body"] = ParagraphStyle("feature_body",
        fontName="Helvetica", fontSize=9, leading=13,
        textColor=DIM_TEXT)

    return s

ST = make_styles()


# ── Helper flowables ──────────────────────────────────────────────────────────

class ColorRect(Flowable):
    def __init__(self, width, height, color, radius=6):
        self.width = width
        self.height = height
        self.color = color
        self.radius = radius
    def draw(self):
        self.canv.setFillColor(self.color)
        self.canv.roundRect(0, 0, self.width, self.height, self.radius, fill=1, stroke=0)


def tip_box(title, text, border_color=TIP_BORDER, bg=TIP_BG):
    inner = [
        Paragraph(title, ST["tip_title"]),
        Paragraph(text, ST["tip_body"]),
    ]
    t = Table([[inner]], colWidths=[6.4*inch])
    t.setStyle(TableStyle([
        ("BACKGROUND", (0,0), (-1,-1), bg),
        ("LEFTPADDING",  (0,0), (-1,-1), 12),
        ("RIGHTPADDING", (0,0), (-1,-1), 12),
        ("TOPPADDING",   (0,0), (-1,-1), 8),
        ("BOTTOMPADDING",(0,0), (-1,-1), 8),
        ("LINEAFTER", (0,0), (0,-1), 0, border_color),  # right border trick via left
        ("LINEBEFORE", (0,0), (0,-1), 4, border_color),
        ("ROUNDEDCORNERS", [4]),
    ]))
    return t


def warn_box(title, text):
    return tip_box(title, text, border_color=WARNING, bg=HexColor("#231a00"))


def step_block(num, title, *paragraphs):
    num_cell = [Paragraph(str(num), ST["step_num"])]
    content_cell = [Paragraph(title, ST["step_title"])]
    for p in paragraphs:
        content_cell.append(Spacer(1, 3))
        content_cell.append(Paragraph(p, ST["step_body"]))

    t = Table([[num_cell, content_cell]],
              colWidths=[0.55*inch, 5.85*inch])
    t.setStyle(TableStyle([
        ("BACKGROUND",   (0,0), (-1,-1), STEP_BG),
        ("VALIGN",       (0,0), (-1,-1), "TOP"),
        ("LEFTPADDING",  (0,0), (-1,-1), 10),
        ("RIGHTPADDING", (0,0), (-1,-1), 14),
        ("TOPPADDING",   (0,0), (-1,-1), 10),
        ("BOTTOMPADDING",(0,0), (-1,-1), 10),
        ("ROUNDEDCORNERS", [6]),
    ]))
    return t


def section_rule():
    return HRFlowable(width="100%", thickness=1, color=SURFACE, spaceAfter=6)


def bullet(text):
    return Paragraph(f"<bullet>•</bullet>  {text}", ST["bullet"])


def sp(h=6):
    return Spacer(1, h)


# ── Cover page ────────────────────────────────────────────────────────────────
def cover_page():
    items = []

    # Dark background panel
    cover_bg = Table([[""]], colWidths=[7*inch], rowHeights=[2.8*inch])
    cover_bg.setStyle(TableStyle([
        ("BACKGROUND", (0,0), (-1,-1), DARK_BG),
        ("ROUNDEDCORNERS", [10]),
    ]))
    items.append(cover_bg)
    items.append(Spacer(1, -2.8*inch))  # overlay

    items.append(sp(30))
    items.append(Paragraph("More AI by Trier OS", ST["title"]))
    items.append(sp(4))
    items.append(Paragraph("Setup &amp; Onboarding Guide", ST["subtitle"]))
    items.append(sp(6))
    items.append(Paragraph("Version 1.0.7  •  Windows 10/11 (64-bit)", ST["version"]))
    items.append(sp(40))

    # Accent divider
    items.append(HRFlowable(width="60%", thickness=2, color=ACCENT,
                             hAlign="CENTER", spaceAfter=20))

    items.append(Paragraph(
        "Your complete local AI creation platform — runs entirely on your machine.<br/>"
        "No subscriptions. No cloud. Your data never leaves.",
        ParagraphStyle("tagline", fontName="Helvetica", fontSize=11, leading=16,
                       textColor=DIM_TEXT, alignment=TA_CENTER)))

    items.append(sp(30))

    # Feature strip
    features = [
        ["💬 Chat", "🎵 Music", "🎤 Voice", "🌐 Translate"],
        ["Local LLM AI", "AI Composition", "Clone &amp; Change", "100+ Languages"],
    ]
    ft = Table(features, colWidths=[1.6*inch]*4)
    ft.setStyle(TableStyle([
        ("FONTNAME",    (0,0), (-1,0), "Helvetica-Bold"),
        ("FONTSIZE",    (0,0), (-1,0), 14),
        ("FONTNAME",    (0,1), (-1,1), "Helvetica"),
        ("FONTSIZE",    (0,1), (-1,1), 9),
        ("TEXTCOLOR",   (0,0), (-1,0), white),
        ("TEXTCOLOR",   (0,1), (-1,1), DIM_TEXT),
        ("ALIGN",       (0,0), (-1,-1), "CENTER"),
        ("TOPPADDING",  (0,0), (-1,-1), 6),
        ("BOTTOMPADDING",(0,0), (-1,-1), 6),
    ]))
    items.append(ft)

    items.append(sp(40))
    items.append(Paragraph(
        "Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.",
        ST["footer"]))

    items.append(PageBreak())
    return items


# ── Table of contents ─────────────────────────────────────────────────────────
def toc_page():
    items = []
    items.append(Paragraph("Table of Contents", ST["h1"]))
    items.append(section_rule())
    items.append(sp(8))

    toc = [
        ("1", "System Requirements", "3"),
        ("2", "Downloading the Installer", "4"),
        ("3", "Running the Installer", "4"),
        ("4", "First Launch &amp; Onboarding", "5"),
        ("5", "Starting the Local AI Server (Ollama)", "6"),
        ("6", "Downloading Your First AI Model", "7"),
        ("7", "Feature Overview", "8"),
        ("8", "Settings &amp; Configuration", "10"),
        ("9", "Troubleshooting", "11"),
        ("10", "Getting Help", "12"),
    ]

    for num, title, page in toc:
        row = Table(
            [[Paragraph(num, ST["toc_num"]),
              Paragraph(title, ST["toc_entry"]),
              Paragraph(page, ST["toc_entry"])]],
            colWidths=[0.4*inch, 5.6*inch, 0.4*inch]
        )
        row.setStyle(TableStyle([
            ("ALIGN",        (2,0), (2,0), "RIGHT"),
            ("TOPPADDING",   (0,0), (-1,-1), 4),
            ("BOTTOMPADDING",(0,0), (-1,-1), 4),
            ("LEFTPADDING",  (0,0), (-1,-1), 4),
        ]))
        items.append(row)
        items.append(HRFlowable(width="100%", thickness=0.5,
                                color=SURFACE, spaceAfter=0))

    items.append(PageBreak())
    return items


# ── Section 1: System Requirements ───────────────────────────────────────────
def section_requirements():
    items = []
    items.append(Paragraph("1. System Requirements", ST["h1"]))
    items.append(section_rule())
    items.append(sp(4))

    reqs = [
        ("Operating System", "Windows 10 or Windows 11 (64-bit)"),
        ("Processor", "Intel Core i5 / AMD Ryzen 5 or newer (2018+)"),
        ("RAM", "8 GB minimum — 16 GB recommended for running multiple AI features"),
        ("Storage", "5 GB free for the application + additional space for AI models\n(models range from 1 GB to 8 GB each and are downloaded on demand)"),
        ("GPU (Optional)", "NVIDIA GPU with 6+ GB VRAM strongly recommended for fast AI.\nCPU-only mode works but is significantly slower."),
        ("Internet", "Required only to download AI model weights after install.\nAll AI processing runs locally — no cloud connection needed."),
        ("WebView2", "Included automatically by the installer if not present."),
    ]

    for label, value in reqs:
        row = Table(
            [[Paragraph(label, ST["req_label"]),
              Paragraph(value.replace("\n", "<br/>"), ST["req_value"])]],
            colWidths=[1.7*inch, 4.7*inch]
        )
        row.setStyle(TableStyle([
            ("BACKGROUND",   (0,0), (-1,-1), STEP_BG),
            ("TOPPADDING",   (0,0), (-1,-1), 7),
            ("BOTTOMPADDING",(0,0), (-1,-1), 7),
            ("LEFTPADDING",  (0,0), (-1,-1), 10),
            ("RIGHTPADDING", (0,0), (-1,-1), 10),
            ("VALIGN",       (0,0), (-1,-1), "TOP"),
        ]))
        items.append(row)
        items.append(sp(3))

    items.append(sp(8))
    items.append(tip_box(
        "💡  No Python or Technical Knowledge Required",
        "Everything is bundled inside the installer. You do not need to install Python, "
        "pip, Visual C++, or any other development tools. Just run the installer and go."
    ))
    return items


# ── Section 2 & 3: Download & Install ────────────────────────────────────────
def section_install():
    items = []
    items.append(sp(16))
    items.append(Paragraph("2. Downloading the Installer", ST["h1"]))
    items.append(section_rule())
    items.append(sp(4))

    items.append(Paragraph(
        "Download the latest installer from the official GitHub Releases page:",
        ST["body"]))
    items.append(sp(4))
    items.append(Paragraph(
        "https://github.com/DougTrier/MoreAI/releases/latest",
        ST["code"]))
    items.append(sp(8))

    items.append(Paragraph("Two installer formats are available:", ST["body"]))
    items.append(sp(4))

    formats = [
        ["File", "Format", "Recommended For"],
        ["More AI by Trier OS_1.0.7_x64-setup.exe", "NSIS Installer", "Most users — simple next-next-finish"],
        ["More AI by Trier OS_1.0.7_x64_en-US.msi", "MSI Package", "IT administrators / enterprise deployment"],
    ]
    ft = Table(formats, colWidths=[3.0*inch, 1.4*inch, 2.0*inch])
    ft.setStyle(TableStyle([
        ("BACKGROUND",   (0,0), (-1,0), ACCENT),
        ("TEXTCOLOR",    (0,0), (-1,0), white),
        ("FONTNAME",     (0,0), (-1,0), "Helvetica-Bold"),
        ("FONTSIZE",     (0,0), (-1,-1), 9),
        ("FONTNAME",     (0,1), (-1,-1), "Helvetica"),
        ("TEXTCOLOR",    (0,1), (-1,-1), LIGHT_TEXT),
        ("BACKGROUND",   (0,1), (-1,-1), STEP_BG),
        ("ROWBACKGROUNDS", (0,1), (-1,-1), [STEP_BG, SURFACE]),
        ("TOPPADDING",   (0,0), (-1,-1), 6),
        ("BOTTOMPADDING",(0,0), (-1,-1), 6),
        ("LEFTPADDING",  (0,0), (-1,-1), 8),
        ("RIGHTPADDING", (0,0), (-1,-1), 8),
        ("GRID",         (0,0), (-1,-1), 0.5, SURFACE),
    ]))
    items.append(ft)

    items.append(sp(16))
    items.append(Paragraph("3. Running the Installer", ST["h1"]))
    items.append(section_rule())
    items.append(sp(4))

    steps = [
        (1, "Locate the downloaded file",
         "Open your Downloads folder and find the More AI setup file."),
        (2, "Run as Administrator (recommended)",
         "Right-click the installer and select Run as administrator. "
         "This ensures the application installs correctly for your user account."),
        (3, "Follow the installer prompts",
         "Click Next through the setup wizard. The default installation location "
         "is recommended. The installer will place a shortcut on your Desktop and "
         "in the Start Menu under More AI by Trier OS."),
        (4, "WebView2 Runtime",
         "If WebView2 is not already on your system, the installer will download "
         "and install it automatically. This is a Microsoft component required for "
         "the application interface — it only happens once."),
        (5, "Wait for completion",
         "Installation typically takes 1-3 minutes. A progress bar will be shown. "
         "Do not close the installer window during this step."),
        (6, "Launch the application",
         "Click Finish or locate More AI by Trier OS in the Start Menu / Desktop "
         "shortcut and double-click to launch."),
    ]

    for num, title, body in steps:
        items.append(KeepTogether([step_block(num, title, body), sp(6)]))

    items.append(sp(4))
    items.append(warn_box(
        "⚠  Windows SmartScreen Warning",
        "Windows may show a blue SmartScreen dialog saying 'Windows protected your PC.' "
        "This is normal for new applications that have not yet accumulated enough downloads "
        "for Microsoft's reputation system. Click 'More info' and then 'Run anyway' to proceed. "
        "More AI does not connect to the internet except to download AI model weights."
    ))

    items.append(PageBreak())
    return items


# ── Section 4: First Launch ───────────────────────────────────────────────────
def section_first_launch():
    items = []
    items.append(Paragraph("4. First Launch &amp; Onboarding", ST["h1"]))
    items.append(section_rule())
    items.append(sp(4))

    items.append(Paragraph(
        "The first time More AI launches, it runs a one-time setup sequence to configure "
        "your environment. This takes about 30–60 seconds and only happens once.",
        ST["body"]))
    items.append(sp(10))

    items.append(Paragraph("What happens automatically:", ST["h2"]))
    items.append(bullet("The application extracts the bundled Python runtime to your user profile."))
    items.append(bullet("GPU detection runs — if an NVIDIA GPU is found, the faster CUDA version of PyTorch is installed automatically."))
    items.append(bullet("Ollama (the local AI server) is detected and configured."))
    items.append(bullet("Default governance and safety settings are initialized."))
    items.append(sp(10))

    items.append(Paragraph("The Onboarding Screen", ST["h2"]))
    items.append(Paragraph(
        "After the automatic setup, the onboarding wizard guides you through three short steps:",
        ST["body"]))
    items.append(sp(6))

    ob_steps = [
        ("Step 1: Local AI Setup",
         "The app detects whether Ollama is installed on your machine. "
         "If it is not installed, click Install Ollama — the app downloads and installs "
         "it silently in the background. If Ollama is already installed, click Start Ollama "
         "to launch the local AI server."),
        ("Step 2: Download a Model",
         "Navigate to Settings → Local LLM and download a model. "
         "Recommended starting models:\n"
         "• llama3.2:3b — fast, good for most tasks (2 GB)\n"
         "• mistral — balanced quality and speed (4 GB)\n"
         "• llama3.1:8b — high quality, requires 8+ GB VRAM (5 GB)\n"
         "Click the model name to begin downloading. A progress bar will appear."),
        ("Step 3: Start Chatting",
         "Once a model downloads, click Start Chatting from the onboarding screen "
         "or navigate to the Chat tab in the left sidebar. Your first local AI conversation "
         "is ready."),
    ]

    for title, body in ob_steps:
        items.append(Paragraph(title, ST["h3"]))
        for line in body.split("\n"):
            if line.startswith("•"):
                items.append(bullet(line[2:]))
            else:
                items.append(Paragraph(line, ST["body"]))
        items.append(sp(6))

    items.append(tip_box(
        "💡  GPU Acceleration",
        "If you have an NVIDIA GPU, the onboarding screen includes a button to upgrade "
        "PyTorch to the CUDA version. This makes AI generation 5–20x faster. The upgrade "
        "downloads approximately 2 GB and only needs to happen once."
    ))

    return items


# ── Section 5: Ollama Server ──────────────────────────────────────────────────
def section_ollama():
    items = []
    items.append(sp(16))
    items.append(Paragraph("5. Starting the Local AI Server (Ollama)", ST["h1"]))
    items.append(section_rule())
    items.append(sp(4))

    items.append(Paragraph(
        "More AI uses Ollama as its local AI inference engine. Ollama must be running "
        "for Chat and any feature that uses a local language model.",
        ST["body"]))
    items.append(sp(8))

    items.append(Paragraph("Starting and Stopping Ollama", ST["h2"]))
    items.append(Paragraph(
        "The Start/Stop button is in the top-right area of the application header on "
        "the Chat, IDE, and relevant tabs. Look for the button labeled "
        "Start Local Server or Stop Local Server.",
        ST["body"]))
    items.append(sp(6))

    items.append(bullet("Click Start Local Server to start Ollama. A green indicator will appear when it is ready."))
    items.append(bullet("Click Stop Local Server to shut it down when you are finished. This frees up memory."))
    items.append(bullet("The server starts quickly (5–15 seconds) on subsequent launches since Ollama is already installed."))
    items.append(sp(10))

    items.append(Paragraph("Ollama Not Installed?", ST["h2"]))
    items.append(Paragraph(
        "If you skipped the onboarding step, you can install Ollama at any time from "
        "Settings → Local LLM. The app will download and install it silently — "
        "no browser or external website required.",
        ST["body"]))
    items.append(sp(8))

    items.append(tip_box(
        "💡  Ollama Runs Locally",
        "Ollama is a free, open-source local AI server. When started by More AI, it listens "
        "on localhost port 11434 and is not accessible from the internet. All conversation "
        "data stays on your machine."
    ))

    items.append(PageBreak())
    return items


# ── Section 6: Downloading Models ────────────────────────────────────────────
def section_models():
    items = []
    items.append(Paragraph("6. Downloading Your First AI Model", ST["h1"]))
    items.append(section_rule())
    items.append(sp(4))

    items.append(Paragraph(
        "AI models are large files (1–8 GB) that are downloaded on demand and cached locally. "
        "You only download a model once — it is stored in your Ollama models folder and "
        "available immediately on future launches.",
        ST["body"]))
    items.append(sp(10))

    items.append(Paragraph("How to Download a Model", ST["h2"]))

    dl_steps = [
        (1, "Go to Settings → Local LLM",
         "Click the Settings gear icon in the sidebar and select the Local LLM section."),
        (2, "Browse the model catalogue",
         "A list of recommended models is shown with descriptions, sizes, and capability ratings."),
        (3, "Click Download next to a model",
         "A progress bar shows download progress. Typical download speeds depend on "
         "your internet connection. A 4 GB model takes roughly 5–10 minutes on a 100 Mbps connection."),
        (4, "Model loads automatically",
         "Once downloaded, the model appears in the model selector in the Chat tab. "
         "Select it from the dropdown and start chatting."),
    ]

    for num, title, body in dl_steps:
        items.append(KeepTogether([step_block(num, title, body), sp(6)]))

    items.append(sp(8))

    items.append(Paragraph("Recommended Starting Models", ST["h2"]))

    models = [
        ["Model", "Size", "Best For", "VRAM"],
        ["llama3.2:3b", "2 GB", "Quick answers, low-end hardware", "4 GB+"],
        ["mistral", "4 GB", "Balanced quality and speed", "6 GB+"],
        ["llama3.1:8b", "5 GB", "High quality responses", "8 GB+"],
        ["codellama", "4 GB", "Code generation and review", "6 GB+"],
        ["phi3:mini", "2 GB", "Very fast, limited context", "4 GB+"],
    ]

    mt = Table(models, colWidths=[1.8*inch, 0.7*inch, 2.5*inch, 1.0*inch])
    mt.setStyle(TableStyle([
        ("BACKGROUND",   (0,0), (-1,0), ACCENT),
        ("TEXTCOLOR",    (0,0), (-1,0), white),
        ("FONTNAME",     (0,0), (-1,0), "Helvetica-Bold"),
        ("FONTSIZE",     (0,0), (-1,-1), 9),
        ("FONTNAME",     (0,1), (-1,-1), "Helvetica"),
        ("TEXTCOLOR",    (0,1), (-1,-1), LIGHT_TEXT),
        ("ROWBACKGROUNDS", (0,1), (-1,-1), [STEP_BG, SURFACE]),
        ("TOPPADDING",   (0,0), (-1,-1), 6),
        ("BOTTOMPADDING",(0,0), (-1,-1), 6),
        ("LEFTPADDING",  (0,0), (-1,-1), 8),
        ("RIGHTPADDING", (0,0), (-1,-1), 8),
        ("GRID",         (0,0), (-1,-1), 0.5, SURFACE),
    ]))
    items.append(mt)

    return items


# ── Section 7: Feature Overview ───────────────────────────────────────────────
def section_features():
    items = []
    items.append(sp(16))
    items.append(Paragraph("7. Feature Overview", ST["h1"]))
    items.append(section_rule())
    items.append(sp(4))

    items.append(Paragraph(
        "More AI by Trier OS includes a full suite of local AI tools accessible from "
        "the left sidebar. All features run on your machine — no internet connection required "
        "after the initial model download.",
        ST["body"]))
    items.append(sp(10))

    features = [
        ("💬  Chat", "7861",
         "Converse with any Ollama local model. Supports multi-turn conversations, "
         "conversation history, export to Markdown, and multiple simultaneous model "
         "instances. Requires Ollama to be running."),
        ("🎵  Music Studio", "7861",
         "Generate original AI music from text prompts using ACE-Step. Describe a genre, "
         "mood, and instruments and the AI composes a full track. Supports MP3 export, "
         "custom LoRA styles, and AI-assisted lyric writing."),
        ("🎤  Voice Studio", "7864",
         "Save voice profiles for Music tab reference conditioning. XTTS speech "
         "generation is unavailable until a reviewed python_voice_env.zip runtime "
         "is bundled. The Voice Changer page is a local passthrough demo."),
        ("🌐  Translation", "7868",
         "Translate text and documents between 100+ languages using local Argos Translate "
         "models. No internet required. Supports batch document translation and history."),
        ("📄  Doc Extractor", "7869",
         "Extract structured data from PDF, Word, and image documents into Excel spreadsheets. "
         "AI reads tables, forms, and text and exports clean, formatted data."),
        ("📧  DMARC Analyzer", "7873",
         "Analyze email domain security (DMARC, SPF, DKIM) locally. Paste a domain and get "
         "a full reputation report without sending data to external services."),
        ("⚙️  IDE / Coding", "—",
         "A built-in AI coding assistant with multi-file editing, agent workflows, "
         "GitHub Copilot integration, and a command palette. Supports all major languages."),
        ("🧠  Brain (Orchestrator)", "—",
         "The Central Brain orchestrates tasks across all tabs — describe what you want "
         "and the AI routes the work to the right tools automatically."),
    ]

    for title, port, desc in features:
        cell_title = Paragraph(title, ST["feature_title"])
        cell_desc  = Paragraph(desc, ST["feature_body"])
        t = Table([[cell_title], [cell_desc]],
                  colWidths=[6.4*inch])
        t.setStyle(TableStyle([
            ("BACKGROUND",    (0,0), (-1,-1), STEP_BG),
            ("LEFTPADDING",   (0,0), (-1,-1), 12),
            ("RIGHTPADDING",  (0,0), (-1,-1), 12),
            ("TOPPADDING",    (0,0), (0,0),  8),
            ("BOTTOMPADDING", (0,-1), (0,-1), 8),
            ("TOPPADDING",    (0,1), (0,1),  2),
            ("LINEBEFORE",    (0,0), (0,-1), 3, ACCENT),
        ]))
        items.append(KeepTogether([t, sp(5)]))

    items.append(PageBreak())
    return items


# ── Section 8: Settings ───────────────────────────────────────────────────────
def section_settings():
    items = []
    items.append(Paragraph("8. Settings &amp; Configuration", ST["h1"]))
    items.append(section_rule())
    items.append(sp(4))

    settings_sections = [
        ("Local LLM",
         "Install Ollama, download and manage models, set the models storage path, "
         "and sync models to the model registry."),
        ("API Keys",
         "Add API keys for external AI providers (OpenAI, Anthropic, OpenRouter, "
         "Groq, etc.) to use cloud models alongside local ones."),
        ("Services",
         "View real-time status of all running AI servers. Kill zombie processes "
         "left from previous sessions. Monitor VRAM usage per service."),
        ("Governance",
         "Configure AI safety boundaries, execution profiles, and autonomy levels. "
         "More AI ships with a default governance pack that prevents harmful outputs."),
        ("Appearance",
         "Choose between Dark (default), Light, and High Contrast themes. "
         "Change the application language (10+ languages supported)."),
        ("HuggingFace Token",
         "Required for downloading gated models (FLUX.1-dev, Stable Diffusion 3.5, etc.). "
         "Get a free token at huggingface.co → Settings → Access Tokens."),
    ]

    for title, desc in settings_sections:
        items.append(Paragraph(title, ST["h3"]))
        items.append(Paragraph(desc, ST["body"]))
        items.append(sp(4))

    items.append(sp(6))
    items.append(tip_box(
        "💡  OpenRouter — Free Cloud Models",
        "OpenRouter provides access to many AI models for free or at very low cost. "
        "Add your OpenRouter API key in Settings → API Keys to use GPT-4o, Claude, "
        "Gemini, and others alongside your local Ollama models."
    ))

    return items


# ── Section 9: Troubleshooting ────────────────────────────────────────────────
def section_troubleshooting():
    items = []
    items.append(sp(16))
    items.append(Paragraph("9. Troubleshooting", ST["h1"]))
    items.append(section_rule())
    items.append(sp(4))

    issues = [
        ("Chat says 'Model unreachable'",
         "Ollama is not running. Click Start Local Server in the header. "
         "If it does not start, go to Settings → Services and check the Ollama status."),
        ("The app window is blank or white",
         "WebView2 may need to be reinstalled. Download the WebView2 Runtime from "
         "microsoft.com/edge/webview2 and run the installer."),
        ("Music / Voice generation does nothing",
         "The Python AI server for that feature may not have started. Wait 30 seconds "
         "after first use for the server to initialize. A loading indicator will appear. "
         "Check Settings → Services if it remains stuck."),
        ("Model download stuck at 0%",
         "Check your internet connection. If Ollama is running, try stopping and "
         "restarting it via the header button, then retry the download."),
        ("Application is very slow",
         "Without a GPU, AI generation runs on the CPU and can be 10–50x slower. "
         "Use smaller models (3b or fewer parameters). Consider a GPU upgrade."),
        ("Windows says the app is 'not safe'",
         "This is a SmartScreen warning for new unsigned apps. Click 'More info' then "
         "'Run anyway'. The app does not connect to external servers during normal use."),
        ("'Port already in use' error",
         "A previous session left an AI server running. Go to Settings → Services "
         "and click Kill next to any occupied port, then try again."),
        ("Application won't start after an update",
         "Delete the app data folder at C:\\Users\\[YourName]\\AppData\\Roaming\\com.trieross.more-ai\\ "
         "and relaunch. Note: this clears your conversation history and settings."),
    ]

    for title, body in issues:
        items.append(KeepTogether([
            Paragraph(title, ST["h3"]),
            Paragraph(body, ST["body"]),
            sp(4),
        ]))

    return items


# ── Section 10: Getting Help ──────────────────────────────────────────────────
def section_help():
    items = []
    items.append(sp(12))
    items.append(Paragraph("10. Getting Help", ST["h1"]))
    items.append(section_rule())
    items.append(sp(4))

    items.append(Paragraph(
        "More AI includes a built-in Manual accessible from the sidebar (the book icon). "
        "The Manual covers every feature in detail with step-by-step instructions "
        "and is available in 10 languages.",
        ST["body"]))
    items.append(sp(10))

    items.append(Paragraph("In-App Resources", ST["h2"]))
    items.append(bullet("Manual — full feature documentation (Settings → Manual or the book icon in the sidebar)"))
    items.append(bullet("Validation Report — diagnoses configuration issues (Settings → Governance → Run Validation)"))
    items.append(sp(10))

    items.append(Paragraph("External Resources", ST["h2"]))
    items.append(bullet("GitHub Issues: https://github.com/DougTrier/MoreAI/issues"))
    items.append(bullet("Ollama Documentation: https://ollama.com/library"))
    items.append(bullet("OpenRouter Models: https://openrouter.ai/models"))
    items.append(sp(12))

    items.append(HRFlowable(width="100%", thickness=1, color=SURFACE, spaceAfter=12))

    items.append(Paragraph(
        "More AI by Trier OS  •  Version 1.0.7  •  Windows 10/11 64-bit<br/>"
        "Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.",
        ST["footer"]))

    return items


# ── Page template (header/footer on every page) ───────────────────────────────
def on_page(canvas, doc):
    canvas.saveState()
    w, h = letter

    # Full page dark background
    canvas.setFillColor(DARK_BG)
    canvas.rect(0, 0, w, h, fill=1, stroke=0)

    # Top bar
    canvas.setFillColor(DARK_BG)
    canvas.rect(0, h - 0.45*inch, w, 0.45*inch, fill=1, stroke=0)
    canvas.setFillColor(ACCENT)
    canvas.rect(0, h - 0.48*inch, w, 0.03*inch, fill=1, stroke=0)
    canvas.setFillColor(white)
    canvas.setFont("Helvetica-Bold", 8)
    canvas.drawString(0.5*inch, h - 0.3*inch, "More AI by Trier OS")
    canvas.setFillColor(DIM_TEXT)
    canvas.setFont("Helvetica", 8)
    canvas.drawRightString(w - 0.5*inch, h - 0.3*inch, "Setup & Onboarding Guide  •  v1.0.7")

    # Bottom bar
    canvas.setFillColor(SURFACE)
    canvas.rect(0, 0, w, 0.4*inch, fill=1, stroke=0)
    canvas.setFillColor(DIM_TEXT)
    canvas.setFont("Helvetica", 8)
    canvas.drawString(0.5*inch, 0.15*inch, "Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.")
    canvas.drawRightString(w - 0.5*inch, 0.15*inch, f"Page {doc.page}")

    canvas.restoreState()


def on_first_page(canvas, doc):
    canvas.saveState()
    w, h = letter
    canvas.setFillColor(DARK_BG)
    canvas.rect(0, 0, w, h, fill=1, stroke=0)
    canvas.restoreState()


# ── Build ─────────────────────────────────────────────────────────────────────
def build():
    doc = SimpleDocTemplate(
        OUTPUT_FILE,
        pagesize=letter,
        leftMargin=0.75*inch,
        rightMargin=0.75*inch,
        topMargin=0.65*inch,
        bottomMargin=0.55*inch,
        title="More AI by Trier OS — Setup & Onboarding Guide",
        author="Doug Trier / Trier OS",
        subject="Installation and first-run guide for More AI by Trier OS v1.0.7",
    )

    story = []
    story += cover_page()
    story += toc_page()
    story += section_requirements()
    story += section_install()
    story += section_first_launch()
    story += section_ollama()
    story += section_models()
    story += section_features()
    story += section_settings()
    story += section_troubleshooting()
    story += section_help()

    doc.build(story,
              onFirstPage=on_first_page,
              onLaterPages=on_page)

    size_mb = os.path.getsize(OUTPUT_FILE) / (1024*1024)
    print(f"Generated: {OUTPUT_FILE}  ({size_mb:.1f} MB)")


if __name__ == "__main__":
    build()
