"""Outbound data boundary and keyed lookup. This module cannot load the plaintext PII table."""

from collections import Counter, defaultdict
import hashlib
import hmac
import json
import re
import sqlite3
import unicodedata

from fastapi import HTTPException


PII_KINDS = {
    "patient_name": "姓名", "hospital_no": "住院号", "contact": "联系方式",
    "id_last4": "证件尾号",
}
PATTERNS = [
    ("出生日期", re.compile(
        r"(?:出生(?:日期|年月日?|时间)?|生[日辰]|date\s+of\s+birth|\bDOB\b)"
        r"[\s\"':：=为]*(?P<value>\d{4}年(?:\s*\d{1,2}月(?:\s*\d{1,2}日?)?)?|"
        r"\d{4}[-./]\d{1,2}(?:[-./]\d{1,2})?|\d{1,2}[-./]\d{1,2}[-./]\d{4}|\d{8}|\d{4})", re.I)),
    ("身份证", re.compile(r"(?<!\d)(?P<value>[1-9]\d{16}[\dXx])(?!\d)")),
    ("邮箱", re.compile(r"(?<![a-z0-9.!#$%&'*+/=?^_{|}~-])"
                      r"(?P<value>[a-z0-9.!#$%&'*+/=?^_{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+)", re.I)),
    ("手机号", re.compile(r"(?<!\d)(?P<value>(?:(?:\+?86)[ -]?)?1[3-9]\d[ -]?\d{4}[ -]?\d{4})(?!\d)")),
    ("住院号", re.compile(
        r"(?:住院(?:号码?|编号|ID)|入院(?:号|编号)|门诊号|病[历案](?:号码?|编号)|就诊(?:号|卡号)|"
        r"患者(?:编号|ID)|医保(?:卡号|号)|hospital[_\s]*(?:no\.?|number|id)|\bMRN\b)"
        r"[\s\"':：=#为]*(?P<value>[A-Z0-9][A-Z0-9_./-]*)", re.I)),
    ("身份证", re.compile(
        r"(?:身份证(?:件)?(?:号码?|后四位|末四位|尾号)?|证件(?:号码?|尾号)|id_last4)"
        r"[\s\"':：=#为]*(?P<value>[A-Z0-9*][A-Z0-9* -]{2,20})", re.I)),
    ("姓名", re.compile(
        r"(?:患者姓名|病人姓名|姓名|patient[_\s]+name|\bname(?=\s*[:=])|(?:患者|病人|patient)(?=\s*[:：])|"
        r"(?:患者|病人)(?=[\u3400-\u9fff]{2,4}[\s,，;；。、]))"
        r"[\s\"':：=为]*(?P<value>[\u3400-\u9fff·]{1,12}(?:[ \t]+[\u3400-\u9fff·]{1,4}){0,2}|"
        r"[A-Z][A-Z'.-]*(?:[ \t]+[A-Z][A-Z'.-]*){0,4})", re.I)),
    ("联系方式", re.compile(
        r"(?:联系方式|联系电话|紧急联系人|微信(?:号|ID)|\bcontact\b|\bwechat\b)"
        r"[\s\"':：=为]*(?P<value>[A-Z0-9][A-Z0-9@._+-]*|[\u3400-\u9fff·]{1,12})", re.I)),
]


def _norm(value: str) -> str:
    return unicodedata.normalize("NFKC", value)


def is_pii_label(label: str) -> bool:
    name = re.sub(r"[\s_.:：-]+", "", _norm(label)).casefold()
    return name in {
        "姓名", "患者姓名", "病人姓名", "住院号", "病历号", "病案号", "就诊号", "门诊号", "入院号",
        "身份证", "身份证号", "身份证号码", "证件尾号", "出生日期", "出生年月", "生日",
        "电话", "手机号", "手机号码", "联系地址", "联系方式", "联系电话", "邮箱", "微信号",
        "patientname", "name", "hospitalno", "hospitalid", "hospitalnumber", "mrn", "contact",
        "idlast4", "dob", "dateofbirth", "nationalid", "phone", "mobile", "email", "patientpii",
    }


def _digest(key: bytes, value: str) -> bytes:
    return hmac.digest(key, value.casefold().encode("utf-8"), hashlib.sha256)


def index_case_pii(conn: sqlite3.Connection, case_id: int, pii: dict) -> None:
    """Keep previous keyed fingerprints too: an older note can still contain an old identifier."""
    key = conn.execute("SELECT secret FROM redaction_key WHERE id=1").fetchone()[0]
    entries = []
    for field, kind in PII_KINDS.items():
        value = _norm(pii.get(field) or "").strip()
        if value:
            entries.append((case_id, kind, len(value), _digest(key, value)))
    conn.executemany("INSERT OR IGNORE INTO redaction_tokens VALUES (?, ?, ?, ?)", entries)


class Shield:
    def __init__(self, conn: sqlite3.Connection):
        self.key = conn.execute("SELECT secret FROM redaction_key WHERE id=1").fetchone()[0]
        self.tokens = defaultdict(dict)
        for width, digest, kind in conn.execute("SELECT width, digest, kind FROM redaction_tokens ORDER BY kind"):
            if kind in PII_KINDS.values():
                self.tokens[width][digest] = kind

    def scrub(self, text: str) -> tuple[str, list[dict]]:
        original = text
        text = _norm(original)
        offsets = None
        if original != text:
            # Shape-fold for matching, but keep original clinical units, punctuation and Markdown.
            # Compatibility characters can expand, e.g. a single full-width unit glyph.
            offsets = []
            pieces = []
            start = 0
            for end in range(1, len(original) + 1):
                if end < len(original) and unicodedata.combining(original[end]):
                    continue
                piece = _norm(original[start:end])
                pieces.append(piece)
                offsets.extend([(start, end)] * len(piece))
                start = end
            text = "".join(pieces)
        spans = []
        for kind, pattern in PATTERNS:
            for hit in pattern.finditer(text):
                spans.append((*hit.span("value"), kind))
        for width, tokens in self.tokens.items():
            for start in range(len(text) - width + 1):
                kind = tokens.get(_digest(self.key, text[start:start + width]))
                if kind is not None:
                    # A four-digit document suffix can coincide with the year in every
                    # observation date or with the numeric segment of a research case code.
                    if kind == "证件尾号" and (
                        (start and text[start - 1] in "0123456789-/.") or
                        (start + width < len(text) and text[start + width] in "0123456789-/.")
                    ):
                        continue
                    spans.append((start, start + width, kind))
        # Merge overlapping matches. Dropping a partially overlapping match can expose its suffix.
        if offsets is not None:
            spans = [(offsets[start][0], offsets[end - 1][1], kind) for start, end, kind in spans]
        regions = []
        for start, end, kind in sorted(spans, key=lambda span: (span[0], -span[1])):
            if regions and start < regions[-1][1]:
                regions[-1][1] = max(regions[-1][1], end)
            else:
                regions.append([start, end, kind])
        parts, counts, last = [], Counter(), 0
        for start, end, kind in regions:
            parts.extend((original[last:start], f"[已脱敏-{kind}]"))
            counts[kind] += 1
            last = end
        parts.append(original[last:])
        return "".join(parts), [
            {"original_type": kind, "placeholder": f"[已脱敏-{kind}]", "count": count}
            for kind, count in counts.items()
        ]

    def clean(self, value):
        if isinstance(value, str):
            return self.scrub(value)[0]
        if isinstance(value, list):
            return [self.clean(item) for item in value]
        if isinstance(value, dict):
            return {key: self.clean(item) for key, item in value.items()}
        return value


def scrub_text(conn, text: str, case_ids=None):
    # A pasted note for one case can mention another patient, including in global chat.
    return Shield(conn).scrub(text)


CORE = ("id,case_code,collection_id,starred,status,gender,age,diagnosis,cancer_type,stage,"
        "pathology,biomarkers,ecog_ps,diagnosis_date,last_followup_date,tags,summary")
EVENTS = (
    ("regimens", "id,line_of_therapy,category,regimen_name,drugs_json,start_date,end_date,cycles,"
     "best_response,is_active,stop_reason,adverse_events_json,notes", "start_date"),
    ("lab_records", "id,measured_date,panel_name,indicator_name,value_num,value_text,unit,"
     "ref_low,ref_high,flag,recist,notes", "measured_date"),
    ("clinical_notes", "id,note_date,note_type,title,content,recist", "note_date"),
)
JSON_ARRAYS = {"drugs_json": ("name", "dose", "frequency"),
               "adverse_events_json": ("term", "grade", "note")}


def _decode_array(raw: str) -> list:
    try:
        values = json.loads(raw or "[]")
    except (ValueError, TypeError):
        return []
    return values if isinstance(values, list) else []


def _sealed(conn, case_id: int, shield: Shield) -> dict:
    row = conn.execute(f"SELECT {CORE} FROM cases WHERE id=?", (case_id,)).fetchone()
    if row is None:
        raise HTTPException(404, "病例不存在")
    core = dict(row)
    for key in ("biomarkers", "tags"):
        core[key] = [v for v in _decode_array(core[key]) if isinstance(v, str)]
    for table, columns, by_date in EVENTS:
        records = []
        for event in conn.execute(f"SELECT {columns} FROM {table} WHERE case_id=? ORDER BY {by_date},id", (case_id,)):
            record = dict(event)
            if table == "lab_records" and is_pii_label(record["indicator_name"]):
                continue
            if table == "clinical_notes" and is_pii_label(record["title"]):
                continue
            for key, allowed in JSON_ARRAYS.items():
                if key in record:
                    record[key] = [
                        {k: v for k, v in entry.items() if k in allowed and isinstance(v, (str, int, float))}
                        for entry in _decode_array(record[key]) if isinstance(entry, dict)
                    ]
            records.append(record)
        core[table] = records
    return shield.clean(core)


def sealed_case(conn: sqlite3.Connection, case_id: int) -> dict:
    return _sealed(conn, case_id, Shield(conn))


def sealed_cohort(conn: sqlite3.Connection, case_ids=None) -> list[dict]:
    ids = ([row[0] for row in conn.execute("SELECT id FROM cases ORDER BY case_code")]
           if case_ids is None else dict.fromkeys(case_ids))
    shield = Shield(conn)
    return [_sealed(conn, case_id, shield) for case_id in ids]
