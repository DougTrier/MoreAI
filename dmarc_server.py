import os
import sys
import gzip
import zipfile
import tempfile
import xml.etree.ElementTree as ET
import socket
import json
from datetime import datetime
from pydantic import BaseModel
from fastapi import FastAPI, UploadFile, File, HTTPException
import uvicorn
import dns.resolver
from ipwhois import IPWhois

app = FastAPI()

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

# Vendor IP matching heuristics
def detect_vendor(ip_address, reverse_dns):
    if reverse_dns:
        rdns = reverse_dns.lower()
        if 'google.com' in rdns:
            return "Google Workspace"
        elif 'protection.outlook.com' in rdns or 'outbound.protection.outlook.com' in rdns:
            return "Microsoft 365"
        elif 'mcsv.net' in rdns:
            return "Mailchimp"
        elif 'sendgrid.net' in rdns:
            return "SendGrid"
        elif 'amazonses.com' in rdns:
            return "Amazon SES"
        elif 'exacttarget.com' in rdns:
            return "Salesforce"
    return None

class ParseRuaRequest(BaseModel):
    file_path: str

@app.get("/")
def health_check():
    return {"status": "ok", "service": "dmarc_server"}

@app.post("/parse_rua")
async def parse_rua(file: UploadFile = File(...)):
    contents = await file.read()
    filename = file.filename.lower()
    
    # Decompress if needed
    if filename.endswith(".gz"):
        try:
            xml_data = gzip.decompress(contents)
        except Exception as e:
            raise HTTPException(status_code=400, detail=f"Failed to decompress gz: {str(e)}")
    elif filename.endswith(".zip"):
        try:
            with tempfile.NamedTemporaryFile(delete=False) as tmp:
                tmp.write(contents)
                tmp_path = tmp.name
            with zipfile.ZipFile(tmp_path, 'r') as z:
                # Get the first file in the zip
                first_file = z.namelist()[0]
                xml_data = z.read(first_file)
            os.remove(tmp_path)
        except Exception as e:
            raise HTTPException(status_code=400, detail=f"Failed to decompress zip: {str(e)}")
    else:
        xml_data = contents

    try:
        root = ET.fromstring(xml_data)
        
        # Report Metadata
        report_metadata = root.find("report_metadata")
        org_name = report_metadata.findtext("org_name")
        report_id = report_metadata.findtext("report_id")
        date_range = report_metadata.find("date_range")
        begin = date_range.findtext("begin")
        end = date_range.findtext("end")
        
        # Policy Published
        policy_published = root.find("policy_published")
        domain = policy_published.findtext("domain")
        policy_p = policy_published.findtext("p")
        policy_sp = policy_published.findtext("sp")
        policy_pct = policy_published.findtext("pct")
        policy_adkim = policy_published.findtext("adkim")
        policy_aspf = policy_published.findtext("aspf")
        
        records = []
        for record in root.findall("record"):
            row = {}
            row_elem = record.find("row")
            if row_elem is not None:
                row["source_ip"] = row_elem.findtext("source_ip")
                row["count"] = int(row_elem.findtext("count", "0"))
                policy_evaluated = row_elem.find("policy_evaluated")
                if policy_evaluated is not None:
                    row["disposition"] = policy_evaluated.findtext("disposition")
                    row["dkim_result"] = policy_evaluated.findtext("dkim")
                    row["spf_result"] = policy_evaluated.findtext("spf")
                    row["dmarc_pass"] = (row["dkim_result"] == "pass" or row["spf_result"] == "pass")
            
            identifiers = record.find("identifiers")
            if identifiers is not None:
                row["header_from"] = identifiers.findtext("header_from")
                row["envelope_from"] = identifiers.findtext("envelope_from")
                
            auth_results = record.find("auth_results")
            if auth_results is not None:
                dkim = auth_results.find("dkim")
                if dkim is not None:
                    row["dkim_domain"] = dkim.findtext("domain")
                spf = auth_results.find("spf")
                if spf is not None:
                    row["spf_domain"] = spf.findtext("domain")
            records.append(row)
            
        return {
            "report_id": report_id,
            "org_name": org_name,
            "domain": domain,
            "begin": begin,
            "end": end,
            "policy": {
                "p": policy_p,
                "sp": policy_sp,
                "pct": policy_pct,
                "adkim": policy_adkim,
                "aspf": policy_aspf
            },
            "records": records
        }
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Failed to parse XML: {str(e)}")

import os
import zipfile
import gzip
import imaplib
import email

class ParseRuaBatchRequest(BaseModel):
    folder_path: str

@app.post("/parse_rua_batch")
def parse_rua_batch(req: ParseRuaBatchRequest):
    reports = []
    processed = 0
    failed = 0
    if not os.path.exists(req.folder_path):
        return {"status": "error", "error": "Folder not found"}
        
    for filename in os.listdir(req.folder_path):
        filepath = os.path.join(req.folder_path, filename)
        xml_content = None
        try:
            if filename.endswith(".zip"):
                with zipfile.ZipFile(filepath, 'r') as z:
                    for name in z.namelist():
                        if name.endswith(".xml"):
                            xml_content = z.read(name)
                            break
            elif filename.endswith(".gz"):
                with gzip.open(filepath, 'rb') as f:
                    xml_content = f.read()
            elif filename.endswith(".xml"):
                with open(filepath, 'rb') as f:
                    xml_content = f.read()
                    
            if xml_content:
                parsed = parse_rua(xml_content)
                reports.append(parsed)
                processed += 1
            else:
                failed += 1
        except Exception as e:
            print(f"Failed to parse {filename}: {e}")
            failed += 1
            
    return {"status": "ok", "processed": processed, "failed": failed, "reports": reports}

class FetchImapRequest(BaseModel):
    host: str
    port: int
    user: str
    password: str
    folder: str
    since_date: str | None = None

@app.post("/fetch_imap")
def fetch_imap(req: FetchImapRequest):
    try:
        mail = imaplib.IMAP4_SSL(req.host, req.port)
        mail.login(req.user, req.password)
        mail.select(req.folder)

        search_criteria = 'ALL'
        if req.since_date:
            search_criteria = f'(SINCE "{req.since_date}")'

        status, messages = mail.search(None, search_criteria)
        if status != 'OK':
            return {"status": "error", "error": "Failed to search mailbox"}

        saved_paths = []
        os.makedirs("rua_downloads", exist_ok=True)

        for num in messages[0].split():
            typ, data = mail.fetch(num, '(RFC822)')
            for response_part in data:
                if isinstance(response_part, tuple):
                    msg = email.message_from_bytes(response_part[1])
                    for part in msg.walk():
                        if part.get_content_maintype() == 'multipart':
                            continue
                        if part.get('Content-Disposition') is None:
                            continue
                        
                        filename = part.get_filename()
                        if filename and (filename.endswith('.zip') or filename.endswith('.gz') or filename.endswith('.xml')):
                            filepath = os.path.join("rua_downloads", filename)
                            with open(filepath, 'wb') as f:
                                f.write(part.get_payload(decode=True))
                            saved_paths.append(filepath)

        mail.logout()
        return {"status": "ok", "fetched": len(saved_paths), "saved_paths": saved_paths}
    except Exception as e:
        return {"status": "error", "error": str(e)}

class SummarizeRequest(BaseModel):
    records_json: list
    ai_model_config: dict

class AnalyzeRequest(BaseModel):
    domain: str
    records: list   # dmarc_records rows: {source_ip, count, dmarc_pass, spf_result, dkim_result}
    sources: list   # dmarc_sources rows: {source_ip, vendor_name, is_authorized, total_count, pass_count, fail_count}
    dns: dict       # latest dmarc_dns_snapshots: {spf_record, dmarc_record, dkim_selectors, spf_lookup_depth}


def _parse_dmarc_tags(dmarc_record: str) -> dict:
    """Parse tag=value pairs from a DMARC TXT record string."""
    tags = {}
    if not dmarc_record:
        return tags
    for part in dmarc_record.split(';'):
        part = part.strip()
        if '=' in part:
            k, _, v = part.partition('=')
            tags[k.strip().lower()] = v.strip()
    return tags


def _run_analysis(domain: str, records: list, sources: list, dns: dict) -> dict:
    findings = []
    summary_lines = []

    dmarc_record = dns.get('dmarc_record') or ''
    spf_record = dns.get('spf_record') or ''
    dkim_selectors = dns.get('dkim_selectors') or []
    spf_lookup_depth = dns.get('spf_lookup_depth') or 0

    dmarc_tags = _parse_dmarc_tags(dmarc_record)
    current_policy = dmarc_tags.get('p', 'none') if dmarc_record else 'none'
    current_pct = int(dmarc_tags.get('pct', '100') or '100')
    has_rua = 'rua' in dmarc_tags

    # --- Message volume metrics ---
    total_messages = sum(r.get('count', 1) for r in records)
    passed_messages = sum(r.get('count', 1) for r in records if r.get('dmarc_pass') == True)
    pass_rate = (passed_messages / total_messages * 100) if total_messages > 0 else 0.0

    # --- Rule 1: No DMARC record ---
    if not dmarc_record:
        issue = f"No DMARC record found for {domain}. Your domain is completely unprotected."
        fix = f"Add a TXT record at _dmarc.{domain}: v=DMARC1; p=none; rua=mailto:dmarc@{domain};"
        findings.append({"severity": "critical", "issue": issue, "fix": fix})
        summary_lines.append(f"[CRITICAL] {issue}\n  → {fix}")

    # --- Rule 2: No SPF record ---
    if not spf_record:
        issue = f"No SPF record found for {domain}."
        fix = f"Add a TXT record at {domain}: v=spf1 include:_spf.google.com ~all (adjust includes for your mail providers)"
        findings.append({"severity": "critical", "issue": issue, "fix": fix})
        summary_lines.append(f"[CRITICAL] {issue}\n  → {fix}")

    # --- Rule 3: SPF lookup depth > 10 (RFC permerror) ---
    if spf_lookup_depth > 10:
        issue = f"SPF lookup depth is {spf_lookup_depth}, which exceeds the RFC 7208 limit of 10 (permerror)."
        fix = "Flatten SPF includes using a service like dmarcian or manually replace include: chains with direct IP ranges."
        findings.append({"severity": "critical", "issue": issue, "fix": fix})
        summary_lines.append(f"[CRITICAL] {issue}\n  → {fix}")

    # --- Rule 4: SPF lookup depth 8-10 (warning) ---
    elif 8 <= spf_lookup_depth <= 10:
        issue = f"SPF lookup depth is {spf_lookup_depth} (limit is 10). You are close to the RFC permerror threshold."
        fix = "Remove or merge unnecessary include: directives before you add any more mail providers."
        findings.append({"severity": "warning", "issue": issue, "fix": fix})
        summary_lines.append(f"[WARNING] {issue}\n  → {fix}")

    # --- Rule 5: No DKIM selectors ---
    if not dkim_selectors:
        issue = "No DKIM selectors found for this domain."
        fix = "Enable DKIM signing in your mail provider's admin console and publish the selector TXT record under <selector>._domainkey." + domain
        findings.append({"severity": "high", "issue": issue, "fix": fix})
        summary_lines.append(f"[HIGH] {issue}\n  → {fix}")

    # --- Rule 6: DMARC missing rua= ---
    if dmarc_record and not has_rua:
        issue = "Your DMARC record is missing the rua= reporting address. You will not receive aggregate reports."
        fix = f"Add rua=mailto:dmarc@{domain} to your DMARC record so receivers send you aggregate reports."
        findings.append({"severity": "warning", "issue": issue, "fix": fix})
        summary_lines.append(f"[WARNING] {issue}\n  → {fix}")

    # --- Rules 7-8: Pass rate ---
    if total_messages > 0:
        if pass_rate < 70:
            failing_ips = sorted(
                [r for r in records if not r.get('dmarc_pass')],
                key=lambda r: r.get('count', 1),
                reverse=True
            )[:5]
            ip_list = ', '.join(r.get('source_ip', '?') for r in failing_ips if r.get('source_ip'))
            issue = f"DMARC pass rate is critically low at {pass_rate:.1f}% ({passed_messages}/{total_messages} messages). Top failing IPs: {ip_list or 'n/a'}."
            fix = "Investigate and authorize all legitimate senders before advancing policy. Do NOT move to p=quarantine/reject yet."
            findings.append({"severity": "critical", "issue": issue, "fix": fix})
            summary_lines.append(f"[CRITICAL] {issue}\n  → {fix}")
        elif pass_rate < 95:
            issue = f"DMARC pass rate is {pass_rate:.1f}% ({passed_messages}/{total_messages} messages). Target is ≥95% before advancing policy."
            fix = "Identify and fix remaining failing senders (check the Senders tab). Keep monitoring before moving to p=quarantine."
            findings.append({"severity": "high", "issue": issue, "fix": fix})
            summary_lines.append(f"[HIGH] {issue}\n  → {fix}")

    # --- Rule 9: Unauthorized sources ---
    unauthorized = [s for s in sources if not s.get('is_authorized') and (s.get('total_count') or 0) > 0]
    if unauthorized:
        top5 = unauthorized[:5]
        ip_list = ', '.join(s.get('source_ip', '?') for s in top5)
        issue = f"{len(unauthorized)} unauthorized sender(s) detected sending mail from your domain: {ip_list}."
        fix = "Review each IP in the Senders tab. Authorize legitimate ones; block or investigate unknown ones."
        findings.append({"severity": "high", "issue": issue, "fix": fix})
        summary_lines.append(f"[HIGH] {issue}\n  → {fix}")

    # --- Rule 10: Active spoofing (supersedes rule 9 for bad actors) ---
    spoofers = [s for s in sources if not s.get('is_authorized') and (s.get('total_count') or 0) >= 50 and (s.get('pass_count') or 0) == 0]
    if spoofers:
        ip_list = ', '.join(s.get('source_ip', '?') for s in spoofers[:5])
        issue = f"Active spoofing detected from {len(spoofers)} source(s) with ≥50 messages and 0 passes: {ip_list}."
        fix = "Move to p=quarantine immediately to protect recipients. These IPs are likely spoofing your domain."
        findings.append({"severity": "critical", "issue": issue, "fix": fix})
        summary_lines.append(f"[CRITICAL] {issue}\n  → {fix}")

    # --- Rule 11: Forwarding pattern ---
    forwarding = [r for r in records if r.get('spf_result') == 'fail' and r.get('dkim_result') == 'pass']
    if forwarding:
        fwd_volume = sum(r.get('count', 1) for r in forwarding)
        issue = f"Forwarding pattern detected: {fwd_volume} message(s) where SPF fails but DKIM passes. These are likely legitimate forwarded emails."
        fix = "Do not advance to p=reject until DKIM is verified on all key senders. Forwarded mail will fail SPF by design."
        findings.append({"severity": "info", "issue": issue, "fix": fix})
        summary_lines.append(f"[INFO] {issue}\n  → {fix}")

    # --- Rule 12: No records yet (new config) ---
    if total_messages == 0 and dmarc_record:
        issue = "No DMARC aggregate records received yet. This is normal for a new configuration."
        fix = "Wait 24-48 hours for receivers to start sending reports. Ensure rua= is set correctly in your DMARC record."
        findings.append({"severity": "info", "issue": issue, "fix": fix})
        summary_lines.append(f"[INFO] {issue}\n  → {fix}")

    # Determine if there are any critical/high issues
    critical_or_high = any(f['severity'] in ('critical', 'high') for f in findings)
    ready_to_advance = False

    # --- Rules 13-16: Advancement readiness ---
    if not critical_or_high and total_messages > 0:
        if current_policy == 'none' and pass_rate >= 95:
            next_record = f"v=DMARC1; p=quarantine; rua=mailto:dmarc@{domain}; pct=10;"
            issue = f"Ready to advance from p=none to p=quarantine. Pass rate is {pass_rate:.1f}% with no critical issues."
            fix = f"Update your _dmarc.{domain} TXT record to: {next_record}"
            findings.append({"severity": "ready", "issue": issue, "fix": fix})
            summary_lines.append(f"[READY] {issue}\n  → {fix}")
            ready_to_advance = True

        elif current_policy == 'quarantine' and current_pct < 100 and pass_rate >= 95:
            new_pct = min(current_pct * 2, 100)
            next_record = f"v=DMARC1; p=quarantine; rua=mailto:dmarc@{domain}; pct={new_pct};"
            issue = f"Ready to increase quarantine pct from {current_pct}% to {new_pct}%. Pass rate is {pass_rate:.1f}%."
            fix = f"Update your _dmarc.{domain} TXT record to: {next_record}"
            findings.append({"severity": "ready", "issue": issue, "fix": fix})
            summary_lines.append(f"[READY] {issue}\n  → {fix}")
            ready_to_advance = True

        elif current_policy == 'quarantine' and current_pct == 100 and pass_rate >= 98:
            next_record = f"v=DMARC1; p=reject; rua=mailto:dmarc@{domain}; pct=100;"
            issue = f"Ready to advance from p=quarantine (pct=100) to p=reject. Pass rate is {pass_rate:.1f}%."
            fix = f"Update your _dmarc.{domain} TXT record to: {next_record}"
            findings.append({"severity": "ready", "issue": issue, "fix": fix})
            summary_lines.append(f"[READY] {issue}\n  → {fix}")
            ready_to_advance = True

        elif current_policy == 'reject' and pass_rate >= 99:
            issue = f"Fully protected. Policy is p=reject with a {pass_rate:.1f}% pass rate. No action needed."
            fix = "Continue monitoring aggregate reports for new senders or DNS changes."
            findings.append({"severity": "info", "issue": issue, "fix": fix})
            summary_lines.append(f"[INFO] {issue}\n  → {fix}")

    if not findings:
        summary_lines.append("[INFO] No issues detected. Continue monitoring your DMARC reports regularly.")

    return {
        "summary_text": "\n".join(summary_lines),
        "findings": findings,
        "pass_rate": round(pass_rate, 2),
        "total_messages": total_messages,
        "current_policy": current_policy,
        "current_pct": current_pct,
        "ready_to_advance": ready_to_advance,
    }


@app.post("/analyze")
def analyze(req: AnalyzeRequest):
    return _run_analysis(req.domain, req.records, req.sources, req.dns)


@app.post("/summarize")
def summarize(req: SummarizeRequest):
    # Delegate to the new analyze logic for backward compatibility.
    # Reconstruct a minimal records/sources/dns shape from the old request.
    records = []
    for r in req.records_json:
        records.append({
            "source_ip": r.get("source_ip"),
            "count": r.get("count", 1),
            "dmarc_pass": r.get("dmarc_pass", False),
            "spf_result": r.get("spf_result", ""),
            "dkim_result": r.get("dkim_result", ""),
        })
    result = _run_analysis(domain="unknown", records=records, sources=[], dns={})
    # Also return the old field names so any callers using the old shape still work.
    result["executive_summary"] = result["summary_text"].split("\n")[0] if result["summary_text"] else ""
    result["technical_summary"] = f"Pass rate: {result['pass_rate']:.1f}% over {result['total_messages']} messages."
    result["top_issues"] = [f["issue"] for f in result["findings"] if f["severity"] in ("critical", "high")]
    result["recommendations"] = [f["fix"] for f in result["findings"]]
    result["suggested_dns_records"] = []
    return result

class GenerateDnsRecordRequest(BaseModel):
    domain: str
    target_policy_level: str
    pct: int

@app.post("/generate_dns_record")
def generate_dns_record(req: GenerateDnsRecordRequest):
    return {
        "dmarc_record": f"v=DMARC1; p={req.target_policy_level}; rua=mailto:dmarc@{req.domain}; pct={req.pct};",
        "spf_flattened": None,
        "dkim_keys": None,
        "warnings": ["Ensure all legitimate senders are authenticated before moving to p=reject."] if req.target_policy_level == "reject" else []
    }

class CheckDnsRequest(BaseModel):
    domain: str

@app.post("/check_dns")
def check_dns(req: CheckDnsRequest):
    domain = req.domain
    results = {
        "spf_record": None,
        "dmarc_record": None,
        "dkim_selectors": [],
        "mx_records": [],
        "bimi_record": None,
        "mta_sts_policy": None,
        "tls_rpt_record": None,
        "spf_lookup_depth": 0
    }
    
    resolver = dns.resolver.Resolver()
    resolver.timeout = 3
    resolver.lifetime = 3

    # SPF
    try:
        answers = resolver.resolve(domain, 'TXT')
        for rdata in answers:
            txt = b"".join(rdata.strings).decode('utf-8')
            if txt.startswith("v=spf1"):
                results["spf_record"] = txt
                results["spf_lookup_depth"] = txt.count("include:") + txt.count("redirect=")
    except Exception:
        pass
        
    # DMARC
    try:
        answers = resolver.resolve(f"_dmarc.{domain}", 'TXT')
        for rdata in answers:
            txt = b"".join(rdata.strings).decode('utf-8')
            if txt.startswith("v=DMARC1"):
                results["dmarc_record"] = txt
    except Exception:
        pass

    # MX
    try:
        answers = resolver.resolve(domain, 'MX')
        for rdata in answers:
            results["mx_records"].append({"preference": rdata.preference, "exchange": str(rdata.exchange)})
    except Exception:
        pass

    # Common DKIM Selectors
    selectors_to_check = ["google", "mail", "selector1", "selector2", "k1", "default"]
    for sel in selectors_to_check:
        try:
            answers = resolver.resolve(f"{sel}._domainkey.{domain}", 'TXT')
            for rdata in answers:
                txt = b"".join(rdata.strings).decode('utf-8')
                if txt.startswith("v=DKIM1"):
                    results["dkim_selectors"].append({"selector": sel, "record": txt})
        except Exception:
            pass
            
    # BIMI
    try:
        answers = resolver.resolve(f"_bimi.{domain}", 'TXT')
        for rdata in answers:
            txt = b"".join(rdata.strings).decode('utf-8')
            if txt.startswith("v=BIMI1"):
                results["bimi_record"] = txt
    except Exception:
        pass

    # MTA-STS
    try:
        answers = resolver.resolve(f"_mta-sts.{domain}", 'TXT')
        for rdata in answers:
            txt = b"".join(rdata.strings).decode('utf-8')
            if txt.startswith("v=STSv1"):
                results["mta_sts_policy"] = txt
    except Exception:
        pass

    # TLS-RPT
    try:
        answers = resolver.resolve(f"_smtp._tls.{domain}", 'TXT')
        for rdata in answers:
            txt = b"".join(rdata.strings).decode('utf-8')
            if txt.startswith("v=TLSRPTv1"):
                results["tls_rpt_record"] = txt
    except Exception:
        pass
        
    return results

class EnrichIpRequest(BaseModel):
    source_ip: str

@app.post("/enrich_ip")
def enrich_ip(req: EnrichIpRequest):
    ip = req.source_ip
    rdns = None
    asn = None
    asn_org = None
    country = None

    try:
        rdns = socket.gethostbyaddr(ip)[0]
    except Exception:
        pass

    try:
        obj = IPWhois(ip)
        res = obj.lookup_rdap(depth=1)
        asn = res.get("asn")
        asn_org = res.get("asn_description")
        country = res.get("asn_country_code")
    except Exception:
        pass

    vendor = detect_vendor(ip, rdns)

    return {
        "source_ip": ip,
        "reverse_dns": rdns,
        "asn": asn,
        "asn_org": asn_org,
        "vendor_name": vendor,
        "country": country
    }

class ScoreReputationRequest(BaseModel):
    dmarc_pass_rate: float
    policy_level: str # "none", "quarantine", "reject"
    spf_alignment_rate: float
    dkim_alignment_rate: float
    has_unknown_sources: bool
    spf_lookup_limit_risk: bool
    dns_missing: bool
    new_suspicious_source: bool

@app.post("/score_reputation")
def score_reputation(req: ScoreReputationRequest):
    policy_scores = {"none": 0.0, "quarantine": 0.5, "reject": 1.0}
    policy_score = policy_scores.get(req.policy_level.lower(), 0.0)
    
    score = (req.dmarc_pass_rate * 40.0) \
          + (policy_score * 20.0) \
          + (req.spf_alignment_rate * 15.0) \
          + (req.dkim_alignment_rate * 15.0) \
          + ((0.0 if req.has_unknown_sources else 1.0) * 10.0)
          
    if req.new_suspicious_source:
        score -= 5.0
    if req.spf_lookup_limit_risk:
        score -= 5.0
    if req.dns_missing:
        score -= 10.0
        
    return {"score": max(0.0, min(100.0, score))}

if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=7873)
