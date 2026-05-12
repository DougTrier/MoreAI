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

@app.post("/summarize")
def summarize(req: SummarizeRequest):
    total_records = len(req.records_json)
    passed = sum(1 for r in req.records_json if r.get('dmarc_pass') == True)
    failed = total_records - passed
    pass_rate = (passed / total_records * 100) if total_records > 0 else 0

    return {
        "executive_summary": f"DMARC analysis complete. Evaluated {total_records} records with a {pass_rate:.1f}% pass rate.",
        "technical_summary": f"Of {total_records} sources, {failed} failed DMARC alignment. Monitor closely before enforcing p=reject.",
        "top_issues": [
            "Forwarded emails failing SPF alignment" if failed > 0 else "None"
        ],
        "recommendations": [
            "Wait 14 days before moving to p=quarantine" if pass_rate >= 95 else "Investigate failing sources before policy change",
            "Ensure all valid senders have DKIM configured"
        ],
        "suggested_dns_records": []
    }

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
