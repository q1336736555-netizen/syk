import asyncio
from contextlib import closing
import json
import sqlite3
import sys

from fastapi.testclient import TestClient
import pytest

from backend import config, database, main
from backend.database import connect, get_research_db, init_db
from backend.deidentify import scrub_text, sealed_case, sealed_cohort
from backend.seed import BUILTIN_PANELS, seed


@pytest.mark.parametrize(("pasted", "identifier", "kind"), [
    ("联系电话 +86 138-1234-5678，今日复查", "138-1234-5678", "手机号"),
    ("身份证 11010519491231002X。", "11010519491231002X", "身份证"),
    ("散落的 110105199001010012 应当屏蔽", "110105199001010012", "身份证"),
    ("转至 hospital_no: HJ-91-5512 复查", "HJ-91-5512", "住院号"),
    ("门诊号：ＡＢ００３１２；CEA 6", "ＡＢ００３１２", "住院号"),
    ("患者姓名：陈筱雯；CEA 6", "陈筱雯", "姓名"),
    ("Patient name: Jane Smith; CEA 6", "Jane Smith", "姓名"),
    ("姓名: 林 小桐；CEA 6", "林 小桐", "姓名"),
    ("电子邮箱 demo.onco+review@example.org", "demo.onco+review@example.org", "邮箱"),
    ("出生日期：1992年03月10日，随访 2026-05-03", "1992年03月10日", "出生日期"),
    ("DOB: 1989/03/11; CT today", "1989/03/11", "出生日期"),
    ("Date of birth: 03/11/1989", "03/11/1989", "出生日期"),
])
def test_generic_scrubbing_without_any_pii_mapping(db, pasted, identifier, kind):
    clean, report = scrub_text(db, pasted)
    assert identifier not in clean
    assert f"[已脱敏-{kind}]" in clean
    assert identifier not in str(report)
    assert scrub_text(db, pasted) == (clean, report)
    assert scrub_text(db, clean)[0] == clean


def test_preserve_unrelated_clinical_text_and_replacement_counts(client, db):
    line = "－→ CEA 31.2；Cr 77 µmol/L； WBC 3.2×10⁹/L；分期ⅢB。"
    assert scrub_text(db, line) == (line, [])
    result = client.post("/api/cases", json={"diagnosis": "肺癌", "pii": {
        "patient_name": "曾秋榕", "hospital_no": "HX00437", "contact": "内线分机甲", "id_last4": "492X",
    }})
    assert result.status_code == 201
    words = ["曾秋榕", "ＨＸ００４３７", "曾秋榕", "内线分机甲", "492x"]
    clean, report = scrub_text(db, line + " ".join(words))
    assert clean.startswith(line)
    assert all(word not in clean for word in words)
    assert sum(x["count"] for x in report) == 5
    assert {x["original_type"]: x["count"] for x in report}["姓名"] == 2
    assert not any(word in str(report) for word in words)
    # Historical notes still contain prior identifiers after an edit or local PII clear.
    path = f"/api/cases/{result.json()['id']}"
    assert client.put(path, json={"pii": {"patient_name": "曾秋云"}}).is_success
    assert client.put(path, json={"pii": None}).is_success
    assert scrub_text(db, "曾秋云 曾秋榕")[0] == "[已脱敏-姓名] [已脱敏-姓名]"
    assert all(isinstance(row[0], bytes) and len(row[0]) == 32
               for row in db.execute("SELECT digest FROM redaction_tokens"))


def test_outbound_reads_and_nested_fields(client, db, monkeypatch):
    secrets = ["林慕桐", "ADMIT-X4841", "呼叫转接四七", "18803456789", "fixture@example.test"]
    pasted = " ".join(secrets)
    result = client.post("/api/cases", json={"diagnosis": pasted, "tags": [pasted], "biomarkers": [pasted],
        "pii": dict(zip(("patient_name", "hospital_no", "contact"), secrets[:3]))})
    case_id = result.json()["id"]
    assert client.post(f"/api/cases/{case_id}/regimens", json={
        "regimen_name": pasted, "start_date": "2026-03-02", "drugs": [{"name": pasted}],
        "adverse_events": [{"term": "乏力", "grade": 1, "note": pasted}],
    }).is_success
    assert client.post(f"/api/cases/{case_id}/notes", json={
        "note_date": "2026-04-02", "content": pasted, "title": pasted,
    }).is_success
    assert client.post(f"/api/cases/{case_id}/labs/batch", json={"measured_date": "2026-04-02",
        "labs": [{"indicator_name": pasted, "value_text": pasted}]}).is_success
    blocked = get_research_db(db)
    with pytest.raises(sqlite3.DatabaseError):
        blocked.execute("SELECT patient_name FROM patient_pii").fetchall()
    with pytest.raises(sqlite3.DatabaseError):
        blocked.execute("SELECT count(*) FROM cases JOIN patient_pii ON cases.id=case_id").fetchone()

    observed = []
    original_connect = database.connect
    def recording_connection(path):
        conn = original_connect(path)
        conn.set_trace_callback(observed.append)
        return conn
    monkeypatch.setattr(database, "connect", recording_connection)
    results = [sealed_case(blocked, case_id), sealed_cohort(blocked, [case_id])]
    for endpoint, body in [
        ("export/preview", {"mode": "wide", "indicators": [pasted]}),
        ("export/preview", {"mode": "longitudinal", "case_ids": [case_id]}),
        ("agent/deidentify-preview", {"text": pasted, "case_id": case_id}),
        ("agent/deidentify-preview", {"text": pasted, "include_context": "cohort"}),
        ("agent/extract", {"text": "2026-03-02 CEA 12 " + pasted, "provider_id": "kimi"}),
    ]:
        res = client.post("/api/" + endpoint, json=body)
        assert res.status_code == 200
        results.append(res.json())
    results.append(client.get("/api/analytics/overview").json())
    wire = json.dumps(results, ensure_ascii=False)
    assert all(secret not in wire for secret in secrets)
    assert all(key not in wire for key in ("patient_name", "hospital_no", "contact",
                                            "id_last4", "attachment_path", "name_masked"))
    assert observed and all("patient_pii" not in query.lower() for query in observed)


def test_administrative_labels_in_custom_data_and_date_collisions(client, db):
    case = client.post("/api/cases", json={
        "diagnosis": "测试", "diagnosis_date": "2026-02-14", "pii": {"id_last4": "2026"},
    }).json()
    generic = {"measured_date": "2026-02-14", "panel_name": "自定义"}
    assert client.post(f"/api/cases/{case['id']}/labs/batch", json={**generic, "labs": [
        {"indicator_name": "患者姓名", "value_text": "未建映射的姓名"},
        {"indicator_name": "hospital_no", "value_text": "UNREGISTERED-IDENTIFIER"},
    ]}).is_success
    core = sealed_case(db, case["id"])
    assert not core["lab_records"] and core["diagnosis_date"] == "2026-02-14"
    preview = client.post("/api/export/preview", json={
        "case_ids": [case["id"]], "indicators": ["hospital_no", "患者姓名", "CEA"]}).json()
    assert "hospital_no_first" not in preview["columns"] and "患者姓名_first" not in preview["columns"]
    assert scrub_text(db, "证件尾号 2026；复诊 2026-02-14")[0].endswith("复诊 2026-02-14")


def test_database_seed_identity_defaults_and_idempotency(client, paths, db):
    assert paths.db.is_file()
    assert all(path.is_dir() for path in (paths.attachments, paths.exports, paths.backups))
    assert db.execute("PRAGMA foreign_keys").fetchone()[0] == 1
    assert db.execute("PRAGMA journal_mode").fetchone()[0] == "wal"
    cases = client.get("/api/cases", params={"sort": "code_asc"}).json()
    assert [r["case_code"] for r in cases] == [f"ONC-2026-{i:04d}" for i in range(1, 5)]
    for case in cases:
        assert "虚构示例" in case["tags"]
        detail = client.get("/api/cases/" + str(case["id"])).json()
        assert detail["regimens"] and any(r["adverse_events_json"] for r in detail["regimens"])
        assert len({r["measured_date"] for r in detail["lab_records"] if r["indicator_name"] == "WBC"}) == 6
        assert detail["latest_recist"] and len(detail["clinical_notes"]) >= 2
    templates = client.get("/api/templates").json()
    assert {r["indicator_name"] for r in templates} == {t[0] for ts in BUILTIN_PANELS.values() for t in ts}
    assert client.delete("/api/cases/4").is_success
    assert client.put("/api/agent/providers/local_qwen", json={"model_name": "local-changed"}).is_success
    before = db.execute("SELECT count(*) FROM lab_records").fetchone()[0]
    init_db(db)
    seed(db)
    assert db.execute("SELECT count(*) FROM cases").fetchone()[0] == 3
    assert db.execute("SELECT count(*) FROM lab_records").fetchone()[0] == before
    assert db.execute("SELECT model_name FROM model_providers WHERE id='local_qwen'").fetchone()[0] == "local-changed"


def test_paths_dev_and_frozen_and_schema_version(tmp_path, monkeypatch):
    assert config.portable_root() == config.Path(config.__file__).resolve().parents[1]
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    monkeypatch.setattr(sys, "executable", str(tmp_path / "OncoVault.exe"))
    monkeypatch.setattr(sys, "_MEIPASS", str(tmp_path / "bundle"), raising=False)
    assert config.portable_root() == tmp_path
    assert config.frontend_dist() == tmp_path / "bundle" / "frontend" / "dist"
    with closing(connect(tmp_path / "future.db")) as conn:
        conn.execute("PRAGMA user_version=9999")
        with pytest.raises(RuntimeError, match="newer"):
            init_db(conn)
        assert not list(conn.execute("SELECT name FROM sqlite_schema WHERE type='table'"))


def test_filtered_oncology_analytics_and_censoring(client):
    lung = client.get("/api/analytics/overview", params={"cancer_type": "肺癌"}).json()
    assert lung["total_cases"] == lung["evaluable_cases"] == 2
    assert lung["orr_count"] == lung["dcr_count"] == 2
    assert lung["pfs"]["progressed"] == 1 and lung["pfs"]["censored"] == 1
    assert lung["pfs"]["median_days"] == 168
    series = next(s for s in lung["lab_trends"] if s["indicator_name"] == "CEA")
    assert len(series["points"]) == 6
    assert [p["date"] for p in series["points"]] == sorted(p["date"] for p in series["points"])
    empty = client.get("/api/analytics/overview", params={"status": "completed"}).json()
    assert empty["orr"] is None and empty["pfs"]["median_days"] is None


def test_loopback_only_cors_and_portable_spa(tmp_path, monkeypatch):
    dist = tmp_path / "test-static"
    dist.mkdir()
    (dist / "index.html").write_text("<title>Static integration fixture</title>", encoding="utf-8")
    monkeypatch.setattr(main, "frontend_dist", lambda: dist)
    with TestClient(main.create_app(tmp_path / "data"), base_url="http://localhost") as local:
        for origin in main.VITE_ORIGINS:
            response = local.options("/api/cases", headers={
                "Origin": origin, "Access-Control-Request-Method": "POST"})
            assert response.status_code == 200
            assert response.headers["access-control-allow-origin"] == origin
        assert local.get("/api/health").json()["status"] == "ok"
        assert local.get("/api/health", headers={"Host": "external.invalid"}).status_code == 403
        assert local.post("/api/backup/create", headers={"Origin": "https://external.invalid"}).status_code == 403
        assert local.get("/api/missing").status_code == 404
        assert local.get("/missing.js").status_code == 404
        assert "Static integration fixture" in local.get("/cases/1").text


def test_backup_waits_for_readers_and_drains_before_new_requests():
    async def run():
        gate = main.RequestGate()
        order = []
        async def work(label, exclusive):
            async with gate.hold(exclusive):
                order.append(label)
        async with gate.hold(False):
            backup = asyncio.create_task(work("restore", True))
            await asyncio.sleep(0)
            read = asyncio.create_task(work("case", False))
            await asyncio.sleep(0)
            assert not order
        await asyncio.gather(backup, read)
        assert order == ["restore", "case"]
    asyncio.run(run())


def test_per_launch_token_mode(tmp_path):
    app = main.create_app(tmp_path / "data", require_local_token=True)
    with TestClient(app) as local:
        token = app.state.local_token
        assert local.get("/api/cases").status_code == 401
        assert local.get("/api/cases", headers={"X-OncoVault-Token": token}).is_success
    with TestClient(app) as restarted:
        assert restarted.get("/api/cases", headers={"X-OncoVault-Token": token}).status_code == 401


def test_second_server_cannot_interfere_with_restore(client, paths):
    with pytest.raises(RuntimeError, match="Another OncoVault server"):
        with TestClient(main.create_app(paths.data)):
            pass
    assert client.get("/api/health").is_success
