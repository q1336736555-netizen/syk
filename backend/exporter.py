"""De-identified research datasets and complete, local disaster-recovery archives."""

import csv
import json
import os
import re
import shutil
import sqlite3
import stat
import time
import unicodedata
from collections import defaultdict
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Annotated, BinaryIO, Literal
from uuid import uuid4
from zipfile import BadZipFile, ZIP_DEFLATED, ZIP_STORED, ZipFile
from zlib import error as ZlibError

import httpx
from openpyxl import Workbook
from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from pydantic import BaseModel, ConfigDict, Field

from .attachments import MAX_ATTACHMENT_BYTES, valid_attachment_header, valid_attachment_name
from .config import Paths
from .database import rebuild_pii_index
from .deidentify import PII_KINDS, Shield, is_pii_label, sealed_cohort
from .llm_client import canonical_url
from .schemas import CaseCreate, CollectionCreate, LabCreate, NoteCreate, PII, RegimenCreate, TemplateCreate
from .seed import PROVIDERS


DatabaseId = Annotated[int, Field(gt=0, le=2**63 - 1)]


class ExportRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    case_ids: list[DatabaseId] | None = None
    collection_id: DatabaseId | None = None
    status: Literal["in_treatment", "follow_up", "completed", "lost_to_followup"] | None = None
    mode: Literal["wide", "longitudinal"] = "wide"
    indicators: list[str] = Field(default_factory=list, max_length=1000)
    format: Literal["xlsx", "csv"] = "xlsx"


BASELINE = [
    "case_code", "gender", "age", "cancer_type", "diagnosis", "stage", "pathology",
    "biomarkers", "ecog_ps", "diagnosis_date", "last_followup_date", "status", "tags",
]
EVENTS = [
    "event_date", "event_type", "regimen_name", "line_of_therapy", "category", "start_date",
    "end_date", "cycles", "is_active", "drugs", "adverse_events", "stop_reason",
    "panel_name", "indicator_name", "value_num", "value_text", "unit", "ref_low",
    "ref_high", "flag", "recist", "note_type", "title", "content",
]
RESPONSE_ORDER = ("CR", "PR", "SD", "PD", "NE")


def best_response(case: dict) -> str:
    observed = {r.get("best_response") for r in case["regimens"]}
    observed.update(r.get("recist") for r in case["lab_records"] + case["clinical_notes"])
    return next((response for response in RESPONSE_ORDER if response in observed), "")


def _baseline(case: dict) -> dict:
    row = {column: case.get(column) for column in BASELINE}
    for field in ("tags", "biomarkers"):
        row[field] = " | ".join(case.get(field) or [])
    return row


def _cohort(conn: sqlite3.Connection, options: ExportRequest) -> list[dict]:
    conditions = []
    values = []
    if options.case_ids is not None:
        # One bound JSON parameter also supports cohorts larger than SQLite's variable limit.
        conditions.append("id IN (SELECT value FROM json_each(?))")
        values.append(json.dumps(options.case_ids))
    for field in ("collection_id", "status"):
        value = getattr(options, field)
        if value is not None:
            conditions.append(f"{field} = ?")
            values.append(value)
    where = " WHERE " + " AND ".join(conditions) if conditions else ""
    ids = [r[0] for r in conn.execute("SELECT id FROM cases" + where + " ORDER BY case_code", values)]
    return sorted(sealed_cohort(conn, ids), key=lambda case: case["case_code"]) if ids else []


def _wide_plan(cases: list[dict], indicators: list[str]) -> list[tuple[str, str | None, str]]:
    # Incompatible units represent different numeric series. Never take a minimum
    # or maximum across e.g. mg/dL and µmol/L, even for the same indicator.
    units_by_name = defaultdict(set)
    for case in cases:
        for lab in case["lab_records"]:
            units_by_name[lab["indicator_name"]].add(lab.get("unit") or "")
    plan = []
    used = set()
    for name in indicators:
        units = sorted(units_by_name[name])
        for unit in units or [None]:
            label = f"{name} [{unit or 'unspecified'}]" if len(units) > 1 else name
            while label in used:
                label += "_"
            used.add(label)
            plan.append((name, unit, label))
    return plan


def _wide(case: dict, response: str, plan: list[tuple]) -> dict:
    row = _baseline(case)
    regimens = sorted(case["regimens"], key=lambda r: (r["start_date"], r.get("id", 0)))
    row.update(
        active_regimens=" | ".join(r["regimen_name"] for r in regimens if r["is_active"]),
        all_regimens=" | ".join(r["regimen_name"] for r in regimens),
        best_recist=response,
    )
    series = defaultdict(list)
    for lab in sorted(case["lab_records"], key=lambda r: (r["measured_date"], r.get("id", 0))):
        series[(lab["indicator_name"], lab.get("unit") or "")].append(lab)
    for name, unit, label in plan:
        labs = series[(name, unit)]
        values = [r["value_num"] for r in labs if r["value_num"] is not None]
        for index, suffix in ((0, "first"), (-1, "latest")):
            value = None
            if labs:
                item = labs[index]
                value = item["value_num"] if item["value_num"] is not None else item["value_text"]
            row[f"{label}_{suffix}"] = value
        row[f"{label}_min"] = min(values, default=None)
        row[f"{label}_max"] = max(values, default=None)
        row[f"{label}_unit"] = unit
    return row


def _events(case: dict, indicators: set[str]) -> list[dict]:
    baseline = _baseline(case)
    rows = []
    for regimen in case["regimens"]:
        fields = {
            key: regimen.get(key) for key in (
                "regimen_name", "line_of_therapy", "category", "start_date", "end_date",
                "cycles", "is_active", "stop_reason",
            )
        }
        for column in ("drugs", "adverse_events"):
            fields[column] = json.dumps(regimen.get(column + "_json", []), ensure_ascii=False)
        fields.update(recist=regimen["best_response"], content=regimen["notes"])
        rows.append(dict(baseline, **fields, event_date=regimen["start_date"], event_type="regimen_start"))
        if regimen.get("end_date"):
            rows.append(dict(baseline, **fields, event_date=regimen["end_date"], event_type="regimen_end"))
    for lab in case["lab_records"]:
        if is_pii_label(lab["indicator_name"]):
            continue
        if lab["indicator_name"] not in indicators and not lab.get("recist"):
            continue
        fields = {key: lab.get(key) for key in (
            "panel_name", "indicator_name", "value_num", "value_text", "unit",
            "ref_low", "ref_high", "flag", "recist",
        )}
        rows.append(dict(baseline, **fields, event_type="imaging" if lab.get("recist") else "lab",
                         event_date=lab["measured_date"], content=lab.get("notes", "")))
    for note in case["clinical_notes"]:
        fields = {key: note.get(key) for key in ("note_type", "title", "content", "recist")}
        rows.append(dict(baseline, **fields, event_type="note", event_date=note["note_date"]))
    return sorted(rows, key=lambda r: (r["event_date"], r["event_type"]))


def build_dataset(conn: sqlite3.Connection, options: ExportRequest) -> dict:
    # Snapshot all SELECTs at the same committed version, including the privacy index.
    if not conn.in_transaction:
        conn.execute("BEGIN")
    cases = _cohort(conn, options)
    # Only registered indicators and observed clinical series can become headers.
    # An arbitrary selector or a mislabeled identifier column cannot leave this boundary.
    observed = {r["indicator_name"] for c in cases for r in c["lab_records"]}
    if options.indicators:
        shield = Shield(conn)
        available = observed | {shield.scrub(row[0])[0] for row in conn.execute(
            "SELECT DISTINCT indicator_name FROM indicator_templates"
        )}
        selected = dict.fromkeys(shield.scrub(name.strip())[0] for name in options.indicators)
        indicators = [name for name in selected if name in available and not is_pii_label(name)]
    else:
        indicators = sorted(name for name in observed if not is_pii_label(name))
    responses = [best_response(case) for case in cases]
    evaluable = sum(r in RESPONSE_ORDER[:4] for r in responses)
    orr = sum(r in ("CR", "PR") for r in responses)
    dcr = sum(r in ("CR", "PR", "SD") for r in responses)
    if options.mode == "wide":
        plan = _wide_plan(cases, indicators)
        columns = BASELINE + ["active_regimens", "all_regimens", "best_recist"]
        columns += [f"{label}_{suffix}" for _, _, label in plan
                    for suffix in ("first", "latest", "min", "max", "unit")]
        rows = [_wide(case, response, plan) for case, response in zip(cases, responses)]
    else:
        columns = BASELINE + EVENTS
        selected = set(indicators)
        rows = [row for case in cases for row in _events(case, selected)]
    return {
        "columns": columns, "rows": rows,
        "summary": {
            "total_cases": len(cases), "total_rows": len(rows), "evaluable_cases": evaluable,
            "orr_count": orr, "dcr_count": dcr,
            "orr": orr / evaluable if evaluable else None,
            "dcr": dcr / evaluable if evaluable else None,
        },
    }


def _file_name(prefix: str, extension: str) -> str:
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    return f"{prefix}-{stamp}-{uuid4().hex}.{extension}"


def _cell(value, file_format: str):
    if not isinstance(value, str):
        return value
    value = ILLEGAL_CHARACTERS_RE.sub("", value)
    if file_format == "csv" and (value.lstrip().startswith(("=", "+", "-", "@"))
                                 or value.startswith(("\t", "\r", "\n"))):
        return "'" + value
    return value


def write_export(directory: Path, options: ExportRequest, dataset: dict) -> Path:
    columns = dataset["columns"]
    output = directory / _file_name(f"oncovault-{options.mode}", options.format)
    with TemporaryDirectory(dir=directory) as staging:
        temp = Path(staging) / output.name
        if options.format == "csv":
            with temp.open("w", encoding="utf-8-sig", newline="") as handle:
                writer = csv.writer(handle)
                writer.writerow([_cell(c, "csv") for c in columns])
                for row in dataset["rows"]:
                    writer.writerow([_cell(row.get(c), "csv") for c in columns])
        else:
            if len(columns) > 16384 or len(dataset["rows"]) >= 1048576:
                raise ValueError("Dataset exceeds Excel worksheet limits. Select CSV or a smaller cohort.")
            workbook = Workbook()
            sheet = workbook.active
            sheet.title = "科研宽表" if options.mode == "wide" else "纵向事件"
            widths = [0] * len(columns)
            def append(values, row_num):
                cells = [_cell(v, "xlsx") for v in values]
                if any(isinstance(v, str) and len(v) > 32767 for v in cells):
                    raise ValueError("A value exceeds Excel's cell length limit. Select CSV.")
                for idx, value in enumerate(cells):
                    cell = sheet.cell(row_num, idx + 1, value)
                    if isinstance(cell.value, str):
                        # Explicit string type retains the original research text, including '='.
                        cell.data_type = "s"
                    width = sum(2 if unicodedata.east_asian_width(c) in ("F", "W") else 1
                                for c in str(cell.value if cell.value is not None else "")[:64])
                    widths[idx] = min(52, max(widths[idx], width + 2))
                    if row_num == 1:
                        cell.font = Font(bold=True, color="FFFFFF")
                        cell.fill = PatternFill("solid", fgColor="0F766E")
                        cell.alignment = Alignment(vertical="center")
            append(columns, 1)
            for row_num, row in enumerate(dataset["rows"], 2):
                append([row.get(c) for c in columns], row_num)
            for i, width in enumerate(widths, 1):
                sheet.column_dimensions[get_column_letter(i)].width = max(10, width)
            sheet.row_dimensions[1].height = 24
            sheet.freeze_panes = "B2"
            sheet.auto_filter.ref = sheet.dimensions
            workbook.save(temp)
            workbook.close()
        os.replace(temp, output)
    return output


class InvalidBackup(ValueError):
    """The input is not a supported, complete OncoVault archive."""


MAX_ARCHIVE_BYTES = 8 * 1024**3
MAX_ARCHIVE_MEMBERS = 100_000


def _snapshot(source, destination):
    started = time.monotonic()
    def check_lock(status, remaining, total):
        if status in (sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED) and time.monotonic() - started > 10:
            raise sqlite3.OperationalError("Database is busy")
    source.backup(destination, pages=512, progress=check_lock)


def create_backup(paths: Paths) -> Path:
    destination = paths.backups / _file_name("oncovault-backup", "zip")
    with TemporaryDirectory(dir=paths.backups) as staging:
        folder = Path(staging)
        snapshot = folder / "oncovault.db"
        with closing(sqlite3.connect(paths.db)) as live, closing(sqlite3.connect(snapshot)) as copy:
            _snapshot(live, copy)
        bundle = folder / "archive.zip"
        with ZipFile(bundle, "w", ZIP_DEFLATED, compresslevel=4) as archive:
            archive.write(snapshot, "oncovault.db")
            archive.mkdir("attachments/")
            for path in sorted(paths.attachments.iterdir()):
                if (not valid_attachment_name(path.name) or path.is_symlink() or path.is_junction()
                        or not path.is_file() or path.resolve().parent != paths.attachments.resolve()):
                    raise ValueError("Unexpected entry in attachments directory")
                archive.write(path, f"attachments/{path.name}")
        os.replace(bundle, destination)
    return destination


def _unpack(upload: BinaryIO, folder: Path):
    upload.seek(0, 2)
    if upload.tell() > MAX_ARCHIVE_BYTES:
        raise InvalidBackup("Archive exceeds size limit")
    upload.seek(0)
    seen = set()
    attachments = folder / "attachments"
    attachments.mkdir()
    with ZipFile(upload) as archive:
        members = archive.infolist()
        size = sum(i.file_size for i in members)
        if len(members) > MAX_ARCHIVE_MEMBERS or size > min(MAX_ARCHIVE_BYTES, shutil.disk_usage(folder).free):
            raise InvalidBackup("Archive exceeds unpacking limits or available disk space")
        for info in members:
            name = info.orig_filename
            key = name.casefold()
            mode = stat.S_IFMT(info.external_attr >> 16)
            if (key in seen or name != info.filename or info.flag_bits & 1
                    or info.compress_type not in (ZIP_STORED, ZIP_DEFLATED)
                    or mode not in (0, stat.S_IFREG, stat.S_IFDIR)
                    or info.external_attr & 0x400):
                raise InvalidBackup("Unsupported or duplicate archive entry")
            seen.add(key)
            if name == "attachments/" and info.file_size == 0:
                continue
            if info.is_dir() or mode == stat.S_IFDIR:
                raise InvalidBackup("Unexpected directory entry")
            if name == "oncovault.db":
                target = folder / name
            elif name.startswith("attachments/") and valid_attachment_name(name[12:]):
                if info.file_size > MAX_ATTACHMENT_BYTES:
                    raise InvalidBackup("Attachment exceeds size limit")
                target = attachments / name[12:]
            else:
                raise InvalidBackup("Unexpected archive path")
            with archive.open(info) as src, target.open("xb") as dst:
                header = src.read(16)
                if target.parent == attachments and not valid_attachment_header(target.name, header):
                    raise InvalidBackup("Unsupported attachment content")
                dst.write(header)
                shutil.copyfileobj(src, dst, length=256 * 1024)
        if "oncovault.db" not in seen:
            raise InvalidBackup("Missing OncoVault database")


SQL_TOKEN = re.compile(r"""'(?:''|[^'])*'|"(?:""|[^"])*"|`[^`]*`|\[[^\]]*\]|--[^\r\n]*|/\*.*?\*/|[a-zA-Z0-9_]+|[^\s]""", re.S)
SQL_WORDS = frozenset("""
    create table index on primary key autoincrement unique references delete set null
    cascade default check length not if exists text integer blob real
""".split())


def _ddl(name, sql):
    if sql is None:
        return ()
    # Preserve quoted literals and comments as indivisible tokens. Whitespace
    # outside them and SQL keyword capitalization have no effect on this schema.
    tokens = [t.lower() if t.lower() in SQL_WORDS else t for t in SQL_TOKEN.findall(sql)]
    if name != "patient_pii" or "(" not in tokens or tokens[-1] != ")":
        return tuple(tokens)
    # The sole v1 migration added id_last4 with ALTER TABLE. Column order in
    # this table differs between migrated and new installations; all columns
    # are accessed by name. Preserve and compare the full definition of each.
    start = tokens.index("(")
    columns, current, depth = [], [], 0
    for token in tokens[start + 1:-1]:
        if token == "," and not depth:
            columns.append(tuple(current))
            current = []
            continue
        depth += (token == "(") - (token == ")")
        current.append(token)
    columns.append(tuple(current))
    return tuple(tokens[:start]), tuple(sorted(columns))


def _schema(conn):
    return [(kind, name, table, _ddl(name, sql)) for kind, name, table, sql in conn.execute(
        "SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY type, name"
    )]

def _validate_records(conn):
    # Use the same clinical field constraints as normal API entry. Schema/integrity
    # checks alone accept malformed JSON and non-numeric values in REAL columns.
    clinical_tables = {
        "collections": CollectionCreate, "cases": CaseCreate, "patient_pii": PII,
        "regimens": RegimenCreate, "lab_records": LabCreate, "clinical_notes": NoteCreate,
        "indicator_templates": TemplateCreate,
    }
    try:
        for table, model in clinical_tables.items():
            for row in conn.execute(f"SELECT * FROM {table}"):
                record = {k: row[k] for k in row.keys() if k in model.model_fields}
                for key in ("tags", "biomarkers", "adverse_events_json", "drugs_json"):
                    if key in record:
                        record[key] = json.loads(record[key])
                for key in ("is_active", "starred"):
                    if key in record and record[key] in (0, 1):
                        record[key] = bool(record[key])
                model.model_validate(record, strict=True)
    except (TypeError, ValueError, RecursionError) as error:
        raise InvalidBackup("Invalid clinical record in backup") from error
    providers = conn.execute("SELECT * FROM model_providers").fetchall()
    if ({r["id"] for r in providers} != {p[0] for p in PROVIDERS}
            or any(r["is_active"] not in (0, 1) for r in providers)
            or sum(r["is_active"] for r in providers) > 1):
        raise InvalidBackup("Invalid provider configuration in backup")
    for row in providers:
        if (any(not isinstance(row[key], str) or not row[key].strip()
                for key in ("display_name", "base_url", "model_name"))
                or not isinstance(row["api_key"], str)
                or any(not (32 < ord(char) < 127) for char in row["api_key"])
                or not isinstance(row["temperature"], (int, float))
                or not 0 <= row["temperature"] <= 2
                or row["is_local"] not in (0, 1)):
            raise InvalidBackup("Invalid provider configuration in backup")
        try:
            canonical_url(row["base_url"])
            extra = json.loads(row["extra_json"])
        except (httpx.InvalidURL, TypeError, ValueError, RecursionError) as error:
            raise InvalidBackup("Invalid provider configuration in backup") from error
        if not isinstance(extra, dict):
            raise InvalidBackup("Invalid provider configuration in backup")


def _validate_database(staged, live, attachments):
    staged.execute("PRAGMA trusted_schema=OFF")
    staged.setconfig(sqlite3.SQLITE_DBCONFIG_DEFENSIVE, True)
    if (_schema(staged) != _schema(live) or
            staged.execute("PRAGMA user_version").fetchone()[0] != live.execute("PRAGMA user_version").fetchone()[0]):
        raise InvalidBackup("Incompatible OncoVault database schema")
    if (staged.execute("PRAGMA integrity_check").fetchone()[0] != "ok"
            or staged.execute("PRAGMA foreign_key_check").fetchone() is not None):
        raise InvalidBackup("Inconsistent database")
    if staged.execute("SELECT 1 FROM redaction_key WHERE id=1 AND typeof(secret)='blob' AND length(secret)=32").fetchone() is None:
        raise InvalidBackup("Missing de-identification key")
    for kind, width_type, digest_type, size in staged.execute(
            "SELECT DISTINCT kind, typeof(width), typeof(digest), length(digest) FROM redaction_tokens"):
        if kind not in PII_KINDS.values() or (width_type, digest_type, size) != ("integer", "blob", 32):
            raise InvalidBackup("Invalid de-identification index")
    _validate_records(staged)
    for row in staged.execute("SELECT DISTINCT attachment_path FROM clinical_notes WHERE attachment_path <> ''"):
        if not isinstance(row[0], str) or not valid_attachment_name(row[0]) or not (attachments / row[0]).is_file():
            raise InvalidBackup("A clinical note references a missing or invalid attachment")
    # Index material is derived. Rebuild locally even if the archive contains an index.
    with staged:
        rebuild_pii_index(staged)


def _restore_journal(paths: Paths) -> Path:
    # The marker has no path payload. Every filesystem operation has a fixed local target.
    stage = paths.data / ".restore-staging"
    if stage.is_symlink() or stage.is_junction() or stage.resolve().parent != paths.data.resolve():
        raise InvalidBackup("Invalid restore staging directory")
    if stage.exists():
        allowed = {"oncovault.db", "oncovault.db-wal", "oncovault.db-shm", "oncovault.db-journal",
                   "attachments", "previous-attachments", "ready"}
        if not stage.is_dir() or any(
            item.name not in allowed or item.is_symlink() or item.is_junction()
            for item in stage.iterdir()
        ):
            raise InvalidBackup("Invalid restore journal")
    return stage


def _install_staged(paths, stage, staged, live):
    new_files = stage / "attachments"
    old_files = stage / "previous-attachments"
    if new_files.is_dir():
        if not old_files.exists():
            os.replace(paths.attachments, old_files)
        elif paths.attachments.exists():
            # Paths.create() may have recreated an empty directory after interruption.
            paths.attachments.rmdir()
        os.replace(new_files, paths.attachments)
    elif not old_files.is_dir() or not paths.attachments.is_dir():
        raise InvalidBackup("Incomplete restore journal")
    _snapshot(staged, live)


def recover_restore(paths: Paths) -> None:
    """Finish an interrupted restore before startup accesses clinical data."""
    stage = _restore_journal(paths)
    if not stage.exists():
        return
    marker = stage / "ready"
    if marker.exists():
        source = stage / "oncovault.db"
        if not source.is_file() or not paths.db.is_file() or not marker.is_file():
            raise InvalidBackup("Missing database in restore journal")
        pending = stage / "attachments"
        with closing(sqlite3.connect(source)) as staged, closing(sqlite3.connect(paths.db)) as live:
            staged.row_factory = sqlite3.Row
            _validate_database(staged, live, pending if pending.is_dir() else paths.attachments)
            _install_staged(paths, stage, staged, live)
        marker.unlink()
    # Without the marker, staging either never touched live data or fully committed.
    shutil.rmtree(stage)


def restore_backup(paths: Paths, upload: BinaryIO) -> None:
    # Caller holds the exclusive request gate. Keep both attachment generations
    # and the validated database until the SQLite destination transaction commits.
    recover_restore(paths)
    stage = _restore_journal(paths)
    stage.mkdir(mode=0o700)
    marker = stage / "ready"
    new_files = stage / "attachments"
    old_files = stage / "previous-attachments"
    try:
        try:
            _unpack(upload, stage)
        except (BadZipFile, EOFError, ZlibError, UnicodeError, NotImplementedError) as error:
            raise InvalidBackup("Invalid or corrupt ZIP archive") from error
        with closing(sqlite3.connect(stage / "oncovault.db")) as staged, closing(sqlite3.connect(paths.db)) as live:
            staged.row_factory = sqlite3.Row
            try:
                _validate_database(staged, live, new_files)
            except sqlite3.DatabaseError as error:
                raise InvalidBackup("Invalid OncoVault database") from error
            with marker.open("xb") as handle:
                handle.write(b"OncoVault restore v1\n")
                handle.flush()
                os.fsync(handle.fileno())
            try:
                _install_staged(paths, stage, staged, live)
            except BaseException:
                # No successful destination commit in this execution. Roll back
                # the file moves too; keep the journal if rollback itself fails.
                if old_files.is_dir():
                    if paths.attachments.exists():
                        os.replace(paths.attachments, new_files)
                    os.replace(old_files, paths.attachments)
                marker.unlink()
                raise
            marker.unlink()
    finally:
        if not marker.exists():
            shutil.rmtree(stage)
