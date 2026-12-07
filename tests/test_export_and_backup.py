import codecs
import csv
import io
import json
import os
import sqlite3
from contextlib import closing
from zipfile import ZipFile

import pytest
from openpyxl import load_workbook

from backend import exporter
from backend.routers import export_backup


def _ok(response):
    assert response.is_success, response.text[:1000]
    return response.json()


@pytest.fixture
def research_case(client):
    folder = _ok(client.post("/api/collections", json={"name": "导出专用"}))
    case = _ok(client.post("/api/cases", json={
        "case_code": "RESEARCH-01", "diagnosis": "=fictional baseline",
        "age": 58, "gender": "女", "collection_id": folder["id"], "status": "follow_up",
        "pii": {"patient_name": "祁海桐", "hospital_no": "SPEC-001983", "contact": "18612345678"},
    }))
    base = f"/api/cases/{case['id']}"
    for date, value in [("2026-04-01", 4.0), ("2026-06-01", 5.0), ("2026-02-01", 8.0)]:
        _ok(client.post(f"{base}/labs/batch", json={
            "measured_date": date, "labs": [
                {"indicator_name": "CEA", "value_num": value, "unit": "ng/mL"},
                {"indicator_name": "Hb", "value_num": 134, "unit": "g/L"},
            ],
        }))
    for regimen in [
        {"regimen_name": "旧方案", "start_date": "2026-01-01", "end_date": "2026-03-01", "best_response": "SD"},
        {"regimen_name": "当前方案", "start_date": "2026-03-02", "best_response": "PR"},
    ]:
        _ok(client.post(f"{base}/regimens", json=regimen))
    _ok(client.post(f"{base}/notes", json={"note_date": "2026-06-01", "title": "影像随访", "recist": "CR",
                                           "content": "祁海桐 SPEC-001983，联系方式 18612345678。"}))
    return case, folder


def test_wide_first_latest_min_max_filters_and_stats(client, research_case):
    case, folder = research_case
    options = {"case_ids": [case["id"]], "collection_id": folder["id"],
               "status": "follow_up", "indicators": ["CEA", "CEA"]}
    preview = _ok(client.post("/api/export/preview", json=options))
    row, = preview["rows"]
    assert row["case_code"] == "RESEARCH-01"
    assert [row["CEA_" + k] for k in ["first", "latest", "min", "max"]] == [8, 5, 4, 8]
    assert row["CEA_unit"] == "ng/mL"
    assert row["best_recist"] == "CR"
    assert row["all_regimens"] == "旧方案 | 当前方案"
    assert row["active_regimens"] == "当前方案"
    assert preview["summary"] == {"total_cases": 1, "total_rows": 1, "evaluable_cases": 1,
                                  "orr_count": 1, "dcr_count": 1, "orr": 1, "dcr": 1}
    assert "Hb_first" not in preview["columns"]
    for changes in ({"case_ids": []}, {"status": "completed"}, {"collection_id": folder["id"] + 123}):
        empty = _ok(client.post("/api/export/preview", json=options | changes))
        assert empty["rows"] == []
        assert empty["summary"]["orr"] is None


def test_research_queries_cannot_read_pii(db, research_case):
    case, _ = research_case
    def authorize(action, table, column, database, origin):
        if action == sqlite3.SQLITE_READ and table == "patient_pii":
            return sqlite3.SQLITE_DENY
        return sqlite3.SQLITE_OK
    db.set_authorizer(authorize)
    try:
        data = exporter.build_dataset(db, exporter.ExportRequest(
            case_ids=[case["id"]], mode="longitudinal", indicators=["CEA"]))
    finally:
        db.set_authorizer(None)
        db.rollback()
    assert {r["event_type"] for r in data["rows"]} == {"lab", "note", "regimen_start", "regimen_end"}
    assert len([r for r in data["rows"] if r["event_type"] == "lab"]) == 3
    assert [r["event_date"] for r in data["rows"]] == sorted(r["event_date"] for r in data["rows"])
    encoded = json.dumps(data, ensure_ascii=False)
    for string in ("祁海桐", "SPEC-001983", "18612345678", "patient_name", "hospital_no", "contact",
                   "id_last4", "patient_pii", "attachment_path"):
        assert string not in encoded
    assert "[已脱敏-" in encoded


@pytest.mark.parametrize("mode", ["wide", "longitudinal"])
@pytest.mark.parametrize("file_format", ["xlsx", "csv"])
def test_files_roundtrip_bom_or_styles_and_local_copy(client, paths, research_case, mode, file_format):
    case, _ = research_case
    options = {"case_ids": [case["id"]], "mode": mode, "indicators": ["CEA"], "format": file_format}
    response = client.post("/api/export/download", json=options)
    assert response.status_code == 200
    filename = response.headers["content-disposition"].split('"')[1]
    assert (paths.exports / filename).read_bytes() == response.content
    if file_format == "xlsx":
        book = load_workbook(io.BytesIO(response.content))
        sheet = book.active
        rows = list(sheet.values)
        assert sheet.freeze_panes == "B2" and sheet.auto_filter.ref
        assert sheet["A1"].font.bold and sheet["A1"].fill.patternType == "solid"
        assert sheet.cell(2, rows[0].index("diagnosis") + 1).data_type == "s"
        assert rows[1][rows[0].index("diagnosis")] == "=fictional baseline"
        book.close()
    else:
        assert response.content.startswith(codecs.BOM_UTF8)
        rows = list(csv.reader(io.StringIO(response.content.decode("utf-8-sig"))))
        assert rows[1][rows[0].index("diagnosis")] == "'=fictional baseline"
    assert rows[1][rows[0].index("case_code")] == "RESEARCH-01"
    assert "patient_name" not in rows[0] and "hospital_no" not in rows[0]
    assert "祁海桐" not in str(rows)


def test_longitudinal_preview_row_limit_and_mixed_units(client, research_case):
    case, _ = research_case
    _ok(client.post(f"/api/cases/{case['id']}/labs/batch", json={
        "measured_date": "2026-07-01", "labs": [{"indicator_name": "CEA", "value_num": 100, "unit": "other"}],
    }))
    row, = _ok(client.post("/api/export/preview", json={"case_ids": [case["id"]], "indicators": ["CEA"]}))["rows"]
    assert row["CEA [ng/mL]_max"] == 8
    assert row["CEA [other]_max"] == 100
    preview = _ok(client.post("/api/export/preview", json={"mode": "longitudinal"}))
    assert len(preview["rows"]) == 20 < preview["summary"]["total_rows"]


def _zip(files):
    stream = io.BytesIO()
    with ZipFile(stream, "w") as archive:
        for name, data in files.items():
            archive.writestr(name, data)
    return stream.getvalue()


def _restore(client, content):
    return client.post("/api/backup/restore", files={"file": ("backup.zip", content, "application/zip")})


def test_backup_roundtrip_wal_attachments_and_privacy_index(client, paths, research_case, tmp_path):
    case, _ = research_case
    attachment = paths.attachments / "scan.pdf"
    original = b"%PDF-1.4\nexample deidentified imaging document"
    attachment.write_bytes(original)
    _ok(client.post(f"/api/cases/{case['id']}/notes", json={"note_date": "2026-07-01", "title": "Scan",
                "content": "MDT", "attachment_path": attachment.name}))
    response = client.post("/api/backup/create")
    assert response.status_code == 200, response.text[:100]
    filename = response.headers["content-disposition"].split('"')[1]
    assert (paths.backups / filename).read_bytes() == response.content
    with ZipFile(io.BytesIO(response.content)) as bundle:
        assert bundle.testzip() is None
        assert set(bundle.namelist()) == {"oncovault.db", "attachments/", "attachments/scan.pdf"}
        snapshot = tmp_path / "snapshot.db"
        snapshot.write_bytes(bundle.read("oncovault.db"))
    with closing(sqlite3.connect(snapshot)) as local_copy:
        assert local_copy.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
        assert local_copy.execute("SELECT patient_name FROM patient_pii WHERE case_id=?", (case["id"],)).fetchone()[0] == "祁海桐"
        # Exercise reconstruction of the lookup from a backup lacking derived entries.
        with local_copy:
            local_copy.execute("DELETE FROM redaction_tokens")
        local_copy.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    data = _zip({"attachments/scan.pdf": original, "oncovault.db": snapshot.read_bytes()})
    assert client.delete(f"/api/cases/{case['id']}").is_success
    attachment.write_bytes(b"%PDF-1.4\nnew content")
    (paths.attachments / "later.pdf").write_bytes(b"%PDF-1.7")
    assert _ok(_restore(client, data))["restored"]
    assert client.get(f"/api/cases/{case['id']}").is_success
    assert attachment.read_bytes() == original
    assert not (paths.attachments / "later.pdf").exists()
    result = _ok(client.post("/api/agent/deidentify-preview", json={"text": "记录：祁海桐"}))
    assert "祁海桐" not in result["sanitized_text"]


@pytest.mark.parametrize("bad_files", [
    {}, {"oncovault.db": b"not a database"},
    {"attachments/../outside.pdf": b"%PDF-x"}, {"attachments/a:b.pdf": b"%PDF-x"},
    {"attachments/missing-signature.pdf": b"data"}, {"other.db": b"x"},
    {"attachments/scan.pdf": b"%PDF-a", "attachments/SCAN.pdf": b"%PDF-b"},
])
def test_invalid_backup_preserves_active_data(client, paths, db, bad_files):
    expected = db.execute("SELECT count(*) FROM cases").fetchone()[0]
    attachment = paths.attachments / "original.pdf"
    attachment.write_bytes(b"%PDF-original")
    response = _restore(client, _zip(bad_files))
    assert response.status_code == 422, response.text
    assert attachment.read_bytes() == b"%PDF-original"
    assert db.execute("SELECT count(*) FROM cases").fetchone()[0] == expected


def test_rejects_unrelated_sqlite_and_missing_attachment(client, paths, tmp_path, research_case):
    case, _ = research_case
    unrelated = tmp_path / "other.db"
    with closing(sqlite3.connect(unrelated)) as conn:
        conn.execute("CREATE TABLE unrelated (id)")
    assert _restore(client, _zip({"oncovault.db": unrelated.read_bytes()})).status_code == 422
    (paths.attachments / "scan.pdf").write_bytes(b"%PDF-1.4")
    _ok(client.post(f"/api/cases/{case['id']}/notes", json={"note_date": "2026-07-01", "title": "Scan",
                "content": "MDT", "attachment_path": "scan.pdf"}))
    with ZipFile(io.BytesIO(client.post("/api/backup/create").content)) as archive:
        incomplete = _zip({"oncovault.db": archive.read("oncovault.db")})
    assert _restore(client, incomplete).status_code == 422
    assert (paths.attachments / "scan.pdf").exists()


@pytest.mark.parametrize("invalid_update", [
    "UPDATE cases SET biomarkers = 'broken-json'",
    "DELETE FROM model_providers WHERE id = 'kimi'",
    "UPDATE model_providers SET base_url = 'https://a:b@localhost/v1' WHERE id = 'kimi'",
    "UPDATE model_providers SET temperature = 9",
    "UPDATE model_providers SET api_key = X'01'",
    "UPDATE model_providers SET model_name = ''",
    "UPDATE lab_records SET value_num = 'unknown'",
    "DELETE FROM redaction_key",
    "CREATE VIEW unexpected AS SELECT case_code FROM cases",
])
def test_logically_invalid_backup_is_rejected(client, tmp_path, invalid_update):
    original = client.post("/api/backup/create")
    assert original.is_success
    copy = tmp_path / "edited.db"
    with ZipFile(io.BytesIO(original.content)) as bundle:
        copy.write_bytes(bundle.read("oncovault.db"))
    with closing(sqlite3.connect(copy)) as staged:
        with staged:
            staged.execute(invalid_update)
        staged.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    assert _restore(client, _zip({"oncovault.db": copy.read_bytes()})).status_code == 422
    assert len(_ok(client.get("/api/agent/providers"))) == 4


def test_restore_recognizes_migrated_v1_schema(client, research_case, tmp_path):
    case, _ = research_case
    archive = client.post("/api/backup/create")
    snapshot = tmp_path / "migrated.db"
    with ZipFile(io.BytesIO(archive.content)) as bundle:
        snapshot.write_bytes(bundle.read("oncovault.db"))
    with closing(sqlite3.connect(snapshot)) as conn:
        conn.executescript("""
            ALTER TABLE patient_pii RENAME TO saved_pii;
            create table patient_pii(
                case_id INTEGER PRIMARY KEY REFERENCES cases(id) ON DELETE CASCADE,
                patient_name TEXT DEFAULT '', hospital_no TEXT DEFAULT '',
                contact TEXT DEFAULT '', updated_at TEXT NOT NULL
            );
            ALTER TABLE patient_pii ADD COLUMN id_last4 TEXT DEFAULT '';
            INSERT INTO patient_pii(case_id, patient_name, hospital_no, contact, updated_at, id_last4)
              SELECT case_id, patient_name, hospital_no, contact, updated_at, id_last4 FROM saved_pii;
            DROP TABLE saved_pii;
        """)
        conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    assert _ok(_restore(client, _zip({"oncovault.db": snapshot.read_bytes()})))["restored"]
    restored = _ok(client.get(f"/api/cases/{case['id']}", params={"include_pii": True}))
    assert restored["pii"]["patient_name"] == "祁海桐"


def test_custom_indicator_cannot_make_identifier_columns(client, research_case):
    case, _ = research_case
    _ok(client.post(f"/api/cases/{case['id']}/labs/batch", json={
        "measured_date": "2026-07-01",
        "labs": [{"indicator_name": "patient_name", "value_text": "private identifier"}],
    }))
    for mode in ("wide", "longitudinal"):
        preview = _ok(client.post("/api/export/preview", json={
            "case_ids": [case["id"]], "indicators": ["patient_name", "CEA", "private selector"], "mode": mode,
        }))
        raw = json.dumps(preview)
        assert all(text not in raw for text in ("patient_name", "private identifier", "private selector"))


def test_restore_io_failure_rolls_back_attachments(client, paths, monkeypatch):
    file = paths.attachments / "scan.pdf"
    file.write_bytes(b"%PDF-old")
    backup = client.post("/api/backup/create")
    assert backup.is_success
    file.write_bytes(b"%PDF-new")
    def unavailable(source, dest):
        raise sqlite3.OperationalError("simulated unavailable destination")
    monkeypatch.setattr(exporter, "_snapshot", unavailable)
    assert _restore(client, backup.content).status_code == 409
    assert file.read_bytes() == b"%PDF-new"


@pytest.mark.parametrize("phase", ["ready", "old_moved", "new_moved", "db_committed"])
def test_recovery_finishes_interrupted_restore(tmp_path, phase):
    from fastapi.testclient import TestClient
    from backend.main import create_app

    with TestClient(create_app(tmp_path / "data")) as client:
        paths = client.app.state.paths
        file = paths.attachments / "original.pdf"
        file.write_bytes(b"%PDF-snapshot")
        archive = client.post("/api/backup/create")
        assert archive.is_success
        later = _ok(client.post("/api/cases", json={"diagnosis": "After snapshot"}))["id"]
    file.write_bytes(b"%PDF-later")
    stage = paths.data / ".restore-staging"
    stage.mkdir()
    exporter._unpack(io.BytesIO(archive.content), stage)
    (stage / "ready").write_bytes(b"OncoVault restore v1\n")
    if phase != "ready":
        os.replace(paths.attachments, stage / "previous-attachments")
    if phase in ("new_moved", "db_committed"):
        os.replace(stage / "attachments", paths.attachments)
    if phase == "db_committed":
        with closing(sqlite3.connect(stage / "oncovault.db")) as src, closing(sqlite3.connect(paths.db)) as dst:
            src.backup(dst)
    # Re-enter startup at each boundary, then check both generations through normal entry points.
    with TestClient(create_app(paths.data), base_url="http://127.0.0.1") as reopened:
        assert reopened.get(f"/api/cases/{later}").status_code == 404
        assert reopened.get("/api/attachments/original.pdf").content == b"%PDF-snapshot"
        assert not stage.exists()


def test_open_folder_allowlist(client, paths, monkeypatch):
    calls = []
    if export_backup.os.name == "nt":
        monkeypatch.setattr(export_backup.os, "startfile", lambda path, action: calls.append((path, action)))
        _ok(client.post("/api/system/open-folder", json={"folder": "exports"}))
        assert calls == [(str(paths.exports), "open")]
    assert client.post("/api/system/open-folder", json={"folder": "../"}).status_code == 422
