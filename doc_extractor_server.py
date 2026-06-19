# Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
# doc_extractor_server.py — Document-to-Excel extraction server — port 7872
# Launched by Rust doc_extractor.rs; communicate via HTTP on localhost only.

from __future__ import annotations
import hashlib
import io
import json
import os
import re
import sys
import uuid
from pathlib import Path
from typing import Any

import uvicorn
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

# ── Optional heavy imports (graceful fallback if missing) ──────────────────────
try:
    import fitz  # PyMuPDF
    HAS_PYMUPDF = True
except ImportError:
    HAS_PYMUPDF = False

try:
    import pytesseract
    from PIL import Image
    HAS_TESSERACT = True
except ImportError:
    HAS_TESSERACT = False

try:
    from pdf2image import convert_from_path
    HAS_PDF2IMAGE = True
except ImportError:
    HAS_PDF2IMAGE = False

try:
    from docx import Document as DocxDocument
    HAS_DOCX = True
except ImportError:
    HAS_DOCX = False

try:
    import openpyxl
    from openpyxl.styles import PatternFill, Font
    from openpyxl.utils import get_column_letter
    HAS_OPENPYXL = True
except ImportError:
    HAS_OPENPYXL = False

try:
    import anthropic
    HAS_ANTHROPIC = True
except ImportError:
    HAS_ANTHROPIC = False

app = FastAPI(title="Doc Extractor Server", version="1.0.0")

# CAT-5-002: Token auth middleware
import os as _os, sys as _sys
_SESSION_TOKEN = ""
for _i, _a in enumerate(_sys.argv):
    if _a == "--token" and _i + 1 < len(_sys.argv):
        _SESSION_TOKEN = _sys.argv[_i + 1]
        break

try:
    from starlette.middleware.base import BaseHTTPMiddleware
    from starlette.responses import Response as _SR
    class _TokenAuth(BaseHTTPMiddleware):
        async def dispatch(self, request, call_next):
            if _SESSION_TOKEN and request.headers.get("x-more-ai-token","") != _SESSION_TOKEN:
                return _SR("Unauthorized", status_code=401)
            return await call_next(request)
    app.add_middleware(_TokenAuth)
except Exception as exc:
    raise RuntimeError("Sidecar auth middleware is required") from exc
app.add_middleware(CORSMiddleware, allow_origins=["tauri://localhost", "http://tauri.localhost", "http://localhost:1420", "http://127.0.0.1:1420"], allow_methods=["*"], allow_headers=["*"])

# ── Color fills for confidence bands ──────────────────────────────────────────
FILL_GREEN  = PatternFill("solid", fgColor="C6EFCE") if HAS_OPENPYXL else None
FILL_YELLOW = PatternFill("solid", fgColor="FFEB9C") if HAS_OPENPYXL else None
FILL_RED    = PatternFill("solid", fgColor="FFC7CE") if HAS_OPENPYXL else None


# ── Models ────────────────────────────────────────────────────────────────────

class ParseRequest(BaseModel):
    file_path: str

class ScanFolderRequest(BaseModel):
    folder_path: str
    include_subfolders: bool = True
    extensions: list[str] = [".pdf", ".docx", ".txt", ".md", ".csv", ".xlsx", ".png", ".jpg", ".jpeg", ".tiff"]

class ReadSchemaRequest(BaseModel):
    excel_path: str

class ExtractRequest(BaseModel):
    document_text: str
    pages: list[dict]
    schema_fields: list[dict]
    document_type: str = "unknown"
    model_api_key: str = ""
    model_id: str = "claude-opus-4-7"
    few_shot_corrections: list[dict] = []

class VerifyRequest(BaseModel):
    document_text: str
    extraction_results: list[dict]

class WriteExcelRequest(BaseModel):
    excel_path: str
    output_path: str
    mode: str = "table"   # table|form
    rows: list[dict]      # [{file_name, fields: {name: {value, confidence}}}]
    schema_fields: list[dict]
    include_audit_sheet: bool = True
    include_confidence_comments: bool = False

class ClassifyRequest(BaseModel):
    text: str


# ── Helpers ───────────────────────────────────────────────────────────────────

def sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def quality_score_from_text(text: str) -> float:
    """Heuristic: ratio of printable chars in extracted text."""
    if not text:
        return 0.0
    printable = sum(1 for c in text if c.isprintable())
    return round(min(1.0, printable / max(len(text), 1)), 3)


def extract_pdf_text(file_path: str) -> tuple[list[dict], bool, float]:
    """Returns (pages, ocr_used, quality_score)."""
    pages = []
    ocr_used = False

    if HAS_PYMUPDF:
        doc = fitz.open(file_path)
        for i, page in enumerate(doc):
            text = page.get_text()
            pages.append({"page": i + 1, "text": text})
        doc.close()

        full_text = " ".join(p["text"] for p in pages)
        qs = quality_score_from_text(full_text)

        # Fall back to OCR if text layer is poor
        if qs < 0.5 and HAS_TESSERACT and HAS_PDF2IMAGE:
            pages = []
            images = convert_from_path(file_path)
            for i, img in enumerate(images):
                text = pytesseract.image_to_string(img)
                pages.append({"page": i + 1, "text": text})
            ocr_used = True
            full_text = " ".join(p["text"] for p in pages)
            qs = quality_score_from_text(full_text)

        return pages, ocr_used, qs

    # PyMuPDF not available — try OCR directly
    if HAS_TESSERACT and HAS_PDF2IMAGE:
        images = convert_from_path(file_path)
        for i, img in enumerate(images):
            text = pytesseract.image_to_string(img)
            pages.append({"page": i + 1, "text": text})
        ocr_used = True
        full_text = " ".join(p["text"] for p in pages)
        return pages, ocr_used, quality_score_from_text(full_text)

    raise RuntimeError("No PDF parser available. Install PyMuPDF: pip install pymupdf")


def extract_docx_text(file_path: str) -> tuple[list[dict], bool, float]:
    if not HAS_DOCX:
        raise RuntimeError("python-docx not installed: pip install python-docx")
    doc = DocxDocument(file_path)
    parts = []
    for para in doc.paragraphs:
        if para.text.strip():
            parts.append(para.text)
    for table in doc.tables:
        for row in table.rows:
            cells = [cell.text.strip() for cell in row.cells if cell.text.strip()]
            if cells:
                parts.append(" | ".join(cells))
    text = "\n".join(parts)
    pages = [{"page": 1, "text": text}]
    return pages, False, quality_score_from_text(text)


def extract_image_text(file_path: str) -> tuple[list[dict], bool, float]:
    if not HAS_TESSERACT:
        raise RuntimeError("pytesseract not installed: pip install pytesseract pillow")
    img = Image.open(file_path)
    text = pytesseract.image_to_string(img)
    pages = [{"page": 1, "text": text}]
    return pages, True, quality_score_from_text(text)


def extract_excel_text(file_path: str) -> tuple[list[dict], bool, float]:
    if not HAS_OPENPYXL:
        raise RuntimeError("openpyxl not installed: pip install openpyxl")
    wb = openpyxl.load_workbook(file_path, read_only=True, data_only=True)
    parts = []
    for sheet in wb.sheetnames:
        ws = wb[sheet]
        parts.append(f"[Sheet: {sheet}]")
        for row in ws.iter_rows(values_only=True):
            cells = [str(c) for c in row if c is not None]
            if cells:
                parts.append(" | ".join(cells))
    text = "\n".join(parts)
    pages = [{"page": 1, "text": text}]
    return pages, False, quality_score_from_text(text)


# ── Tier 1: Regex extraction ───────────────────────────────────────────────────

DATE_PATTERNS = [
    r'\b\d{1,2}[\/\-\.]\d{1,2}[\/\-\.]\d{2,4}\b',
    r'\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+\d{1,2},?\s+\d{4}\b',
]
CURRENCY_PATTERNS = [r'\$[\d,]+(?:\.\d{2})?', r'[\d,]+\.\d{2}\s*(?:USD|EUR|GBP)']
PHONE_PATTERNS    = [r'\+?1?\s*\(?\d{3}\)?[\s\-\.]\d{3}[\s\-\.]\d{4}']
EMAIL_PATTERNS    = [r'[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}']
ID_PATTERNS       = [r'\b[A-Z]{2,4}[\-\s]?\d{4,12}\b']

FIELD_TYPE_PATTERNS: dict[str, list[str]] = {
    "date":     DATE_PATTERNS,
    "currency": CURRENCY_PATTERNS,
    "phone":    PHONE_PATTERNS,
    "email":    EMAIL_PATTERNS,
    "id":       ID_PATTERNS,
}

def tier1_extract(text: str, field: dict) -> dict | None:
    """Regex-based deterministic extraction for typed fields."""
    hint  = (field.get("extraction_hint") or "").lower()
    fname = field.get("name", "").lower()
    ftype = field.get("type", "").lower()

    for type_key, patterns in FIELD_TYPE_PATTERNS.items():
        if type_key in ftype or type_key in hint or type_key in fname:
            for pat in patterns:
                m = re.search(pat, text, re.IGNORECASE)
                if m:
                    return {"value": m.group(0).strip(), "confidence": 1.0, "tier": "regex",
                            "evidence_text": m.group(0), "evidence_page": None}
    return None


# ── Tier 2: LLM extraction ────────────────────────────────────────────────────

def tier2_extract(text: str, schema_fields: list[dict], doc_type: str,
                   api_key: str, model_id: str, corrections: list[dict]) -> dict:
    """Call Claude with a schema-constrained prompt. Returns {field_name: {value, confidence, evidence}}."""
    if not api_key or not HAS_ANTHROPIC:
        return {}

    field_defs = []
    for f in schema_fields:
        desc = f.get("extraction_hint") or f.get("description") or f["name"]
        field_defs.append(f'  "{f["name"]}": <{f.get("type","text")}> — {desc}')

    few_shot = ""
    if corrections:
        examples = corrections[:5]
        few_shot = "\n\nRecent corrections (use as examples):\n"
        for ex in examples:
            few_shot += f'  Field "{ex["field_name"]}": was "{ex["original_value"]}" → correct is "{ex["corrected_value"]}"\n'

    prompt = f"""You are a precise data extraction assistant. Extract the following fields from the document below.

Document type: {doc_type}

Fields to extract:
{chr(10).join(field_defs)}
{few_shot}
Rules:
- For each field return the value EXACTLY as it appears in the document (copy verbatim).
- If a field is not found, return null — do NOT guess or infer.
- For each field also return a confidence float 0.0–1.0 and a short evidence_text snippet.
- Respond ONLY with valid JSON in this exact format:
{{
  "field_name": {{"value": "...", "confidence": 0.95, "evidence_text": "...", "evidence_page": 1}},
  ...
}}

Document text:
{text[:12000]}"""

    client = anthropic.Anthropic(api_key=api_key)
    try:
        msg = client.messages.create(
            model=model_id,
            max_tokens=2048,
            messages=[{"role": "user", "content": prompt}],
        )
        raw = msg.content[0].text.strip()
        if raw.startswith("```"):
            raw = re.sub(r"```(?:json)?", "", raw).strip().rstrip("`").strip()
        return json.loads(raw)
    except Exception as e:
        print(f"[doc_extractor] LLM extraction error: {e}", file=sys.stderr)
        return {}


# ── Tier 3: Validation ────────────────────────────────────────────────────────

def tier3_validate(field: dict, value: Any) -> float:
    """Returns 1.0 PASS, 0.5 WARN, 0.0 FAIL."""
    if value is None:
        return 0.5
    ftype = field.get("type", "").lower()
    sval  = str(value).strip()

    if ftype == "date":
        has_digit = any(c.isdigit() for c in sval)
        return 1.0 if has_digit else 0.0

    if ftype == "currency":
        cleaned = re.sub(r"[^\d.]", "", sval)
        try:
            float(cleaned)
            return 1.0
        except ValueError:
            return 0.0

    if ftype == "email":
        return 1.0 if re.match(r"[^@]+@[^@]+\.[^@]+", sval) else 0.0

    if ftype == "phone":
        digits = re.sub(r"\D", "", sval)
        return 1.0 if 7 <= len(digits) <= 15 else 0.0

    if ftype == "number" or ftype == "integer":
        cleaned = re.sub(r"[^\d.]", "", sval)
        try:
            float(cleaned)
            return 1.0
        except ValueError:
            return 0.0

    return 1.0  # text fields always pass validation


def composite_confidence(tier1_score: float, tier2_score: float, tier3_score: float,
                          ocr_quality: float, ambiguous: bool, has_correction: bool) -> float:
    score = (tier1_score * 0.4) + (tier2_score * 0.3) + (tier3_score * 0.3)
    if ocr_quality < 0.85:
        score *= 0.9
    if ambiguous:
        score -= 0.1
    if has_correction:
        score = min(1.0, score + 0.05)
    return round(max(0.0, min(1.0, score)), 4)


# ── Document classifier ───────────────────────────────────────────────────────

CLASSIFIER_KEYWORDS: dict[str, list[str]] = {
    "invoice":   ["invoice", "bill to", "amount due", "invoice number", "subtotal", "tax", "total due"],
    "receipt":   ["receipt", "paid", "thank you for", "change due", "transaction id"],
    "contract":  ["agreement", "whereas", "parties agree", "terms and conditions", "liability", "indemnify"],
    "report":    ["executive summary", "findings", "recommendations", "methodology", "conclusion"],
    "medical":   ["patient", "diagnosis", "prescription", "physician", "medical record", "dosage"],
    "legal":     ["plaintiff", "defendant", "court", "jurisdiction", "whereas", "affidavit"],
    "email":     ["from:", "to:", "subject:", "sent:", "cc:", "bcc:"],
    "form":      ["please fill", "check box", "signature", "date of birth", "ssn", "ein"],
}

def classify_document(text: str) -> str:
    lower = text.lower()
    scores: dict[str, int] = {}
    for doc_type, keywords in CLASSIFIER_KEYWORDS.items():
        scores[doc_type] = sum(1 for kw in keywords if kw in lower)
    best = max(scores, key=lambda k: scores[k])
    return best if scores[best] > 0 else "unknown"


# ── Endpoints ─────────────────────────────────────────────────────────────────

@app.get("/")
def health():
    return {"status": "ok", "service": "doc_extractor", "port": 7872}


@app.post("/classify")
def classify(req: ClassifyRequest):
    return {"document_type": classify_document(req.text)}


@app.post("/parse")
def parse(req: ParseRequest):
    path = req.file_path
    if not os.path.isfile(path):
        raise HTTPException(400, f"File not found: {path}")

    ext = Path(path).suffix.lower()
    try:
        if ext == ".pdf":
            pages, ocr_used, qs = extract_pdf_text(path)
        elif ext == ".docx":
            pages, ocr_used, qs = extract_docx_text(path)
        elif ext in (".xlsx", ".ods"):
            pages, ocr_used, qs = extract_excel_text(path)
        elif ext in (".png", ".jpg", ".jpeg", ".tiff", ".bmp"):
            pages, ocr_used, qs = extract_image_text(path)
        elif ext in (".txt", ".md", ".csv"):
            text = Path(path).read_text(encoding="utf-8", errors="replace")
            pages = [{"page": 1, "text": text}]
            ocr_used = False
            qs = quality_score_from_text(text)
        else:
            raise HTTPException(400, f"Unsupported extension: {ext}")
    except Exception as e:
        raise HTTPException(500, str(e))

    full_text = "\n\n".join(p["text"] for p in pages)
    doc_type  = classify_document(full_text)

    return {
        "metadata": {
            "file_name": Path(path).name,
            "extension": ext,
            "sha256": sha256_file(path),
            "size_bytes": os.path.getsize(path),
            "document_type": doc_type,
        },
        "pages": pages,
        "full_text": full_text,
        "ocr_used": ocr_used,
        "quality_score": qs,
    }


@app.post("/scan_folder")
def scan_folder(req: ScanFolderRequest):
    root = Path(req.folder_path)
    if not root.is_dir():
        raise HTTPException(400, f"Not a directory: {req.folder_path}")

    allowed = set(e.lower() for e in req.extensions)
    manifest = []
    pattern = "**/*" if req.include_subfolders else "*"

    for p in root.glob(pattern):
        if not p.is_file():
            continue
        if p.suffix.lower() not in allowed:
            continue
        try:
            stat = p.stat()
            manifest.append({
                "file_path":   str(p),
                "file_name":   p.name,
                "extension":   p.suffix.lower(),
                "size_bytes":  stat.st_size,
                "modified_at": stat.st_mtime,
                "sha256":      "",  # filled lazily by Rust to avoid blocking scan
            })
        except OSError:
            pass

    return {"files": manifest, "total": len(manifest)}


@app.post("/read_excel_schema")
def read_excel_schema(req: ReadSchemaRequest):
    if not HAS_OPENPYXL:
        raise HTTPException(500, "openpyxl not installed")
    if not os.path.isfile(req.excel_path):
        raise HTTPException(400, f"File not found: {req.excel_path}")

    wb = openpyxl.load_workbook(req.excel_path, read_only=True, data_only=True)
    ws = wb.active
    fields = []

    headers = []
    for cell in next(ws.iter_rows(max_row=1, values_only=True), []):
        headers.append(str(cell) if cell is not None else "")

    for col_idx, header in enumerate(headers):
        if not header:
            continue
        sample_values = []
        for row in ws.iter_rows(min_row=2, max_row=6, min_col=col_idx+1, max_col=col_idx+1, values_only=True):
            v = row[0]
            if v is not None:
                sample_values.append(str(v))

        inferred_type = "text"
        for sv in sample_values:
            if re.match(r"\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4}", sv):
                inferred_type = "date"; break
            if re.match(r"\$?[\d,]+\.\d{2}$", sv):
                inferred_type = "currency"; break
            if re.match(r"^\d+$", sv):
                inferred_type = "integer"; break

        fields.append({
            "name":    header,
            "type":    inferred_type,
            "required": False,
            "extraction_hint": "",
            "col_index": col_idx,
            "sample_values": sample_values[:3],
        })

    return {"fields": fields, "sheet_name": ws.title, "total_columns": len(fields)}


@app.post("/extract")
def extract(req: ExtractRequest):
    full_text = "\n\n".join(p.get("text", "") for p in req.pages)
    ocr_quality = 1.0

    results = []
    tier2_bulk = tier2_extract(
        full_text, req.schema_fields,
        req.document_type, req.model_api_key, req.model_id,
        req.few_shot_corrections
    ) if req.model_api_key else {}

    for field in req.schema_fields:
        fname = field["name"]

        # Tier 1 — regex
        t1 = tier1_extract(full_text, field)
        t1_score  = 1.0 if t1 else 0.0
        t1_value  = t1["value"] if t1 else None
        t1_evidence = t1["evidence_text"] if t1 else None

        # Tier 2 — LLM
        t2_data  = tier2_bulk.get(fname, {})
        t2_value = t2_data.get("value") if t2_data else None
        t2_score = float(t2_data.get("confidence", 0.0)) if t2_data else 0.0
        t2_evidence = t2_data.get("evidence_text") if t2_data else None
        t2_page  = t2_data.get("evidence_page") if t2_data else None

        # Choose best value
        chosen_value    = t1_value or t2_value
        chosen_evidence = t1_evidence or t2_evidence
        chosen_tier     = "regex" if t1_value else ("llm" if t2_value else "none")
        chosen_page     = t2_page

        # Tier 3 — validation
        t3_score = tier3_validate(field, chosen_value)

        # Composite confidence
        conf = composite_confidence(t1_score, t2_score, t3_score, ocr_quality,
                                     ambiguous=False, has_correction=False)

        results.append({
            "field_name":     fname,
            "value":          chosen_value,
            "confidence":     conf,
            "evidence_text":  chosen_evidence,
            "evidence_page":  chosen_page,
            "extraction_tier": chosen_tier,
        })

    return {"results": results, "document_type": req.document_type}


@app.post("/verify")
def verify(req: VerifyRequest):
    verified = []
    for result in req.extraction_results:
        value = result.get("value")
        if value and str(value).strip() and str(value).strip().lower() != "null":
            present = str(value).strip().lower() in req.document_text.lower()
            result["verified"] = present
            if not present:
                result["confidence"] = max(0.0, float(result.get("confidence", 0)) - 0.15)
        else:
            result["verified"] = False
        verified.append(result)
    return {"results": verified}


@app.post("/write_excel")
def write_excel(req: WriteExcelRequest):
    if not HAS_OPENPYXL:
        raise HTTPException(500, "openpyxl not installed")

    # Load template or create new workbook
    if os.path.isfile(req.excel_path):
        wb = openpyxl.load_workbook(req.excel_path)
    else:
        wb = openpyxl.Workbook()

    ws = wb.active

    if req.mode == "table":
        # One row per document — write headers if sheet is empty
        if ws.max_row == 0 or (ws.max_row == 1 and all(c.value is None for c in ws[1])):
            header_row = ["File Name"] + [f["name"] for f in req.schema_fields]
            ws.append(header_row)

        for row_data in req.rows:
            row_values = [row_data.get("file_name", "")]
            row_cells_info = [None]
            for field in req.schema_fields:
                fd = row_data.get("fields", {}).get(field["name"], {})
                val  = fd.get("value", "")
                conf = float(fd.get("confidence", 0.0))
                row_values.append(val if val is not None else "")
                row_cells_info.append(conf)
            ws.append(row_values)
            # Apply color fills
            last_row = ws.max_row
            for col_idx, conf in enumerate(row_cells_info):
                if conf is None:
                    continue
                cell = ws.cell(row=last_row, column=col_idx + 1)
                if conf >= 0.95:
                    cell.fill = FILL_GREEN
                elif conf >= 0.80:
                    cell.fill = FILL_YELLOW
                else:
                    cell.fill = FILL_RED

    elif req.mode == "form":
        # Fill specific cells by field name matching header positions
        header_map: dict[str, int] = {}
        for col in ws.iter_cols(min_row=1, max_row=1, values_only=False):
            for cell in col:
                if cell.value:
                    header_map[str(cell.value).strip()] = cell.column

        for row_data in req.rows:
            target_row = ws.max_row + 1
            for field in req.schema_fields:
                fname = field["name"]
                fd    = row_data.get("fields", {}).get(fname, {})
                val   = fd.get("value", "")
                conf  = float(fd.get("confidence", 0.0))
                col   = header_map.get(fname)
                if col:
                    cell = ws.cell(row=target_row, column=col, value=val)
                    if conf >= 0.95:
                        cell.fill = FILL_GREEN
                    elif conf >= 0.80:
                        cell.fill = FILL_YELLOW
                    else:
                        cell.fill = FILL_RED

    # Audit sheet
    if req.include_audit_sheet:
        audit_name = "_DocExtractAudit"
        if audit_name in wb.sheetnames:
            del wb[audit_name]
        ws_audit = wb.create_sheet(audit_name)
        ws_audit.sheet_state = "hidden"
        ws_audit.append(["File", "Field", "Value", "Confidence", "Evidence", "Page", "Tier"])
        for row_data in req.rows:
            for field in req.schema_fields:
                fname = field["name"]
                fd    = row_data.get("fields", {}).get(fname, {})
                ws_audit.append([
                    row_data.get("file_name", ""),
                    fname,
                    fd.get("value", ""),
                    fd.get("confidence", ""),
                    fd.get("evidence_text", ""),
                    fd.get("evidence_page", ""),
                    fd.get("extraction_tier", ""),
                ])

    wb.save(req.output_path)
    return {"output_path": req.output_path, "rows_written": len(req.rows)}


# ── Entry point ────────────────────────────────────────────────────────────────

if __name__ == "__main__":
    port = int(os.environ.get("DOC_EXTRACTOR_PORT", "7872"))
    uvicorn.run(app, host="127.0.0.1", port=port, log_level="warning")
