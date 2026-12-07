import base64
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from urllib.parse import quote

import pytest

from backend.attachments import valid_attachment_name


def create(client, url, data):
    response = client.post("/api/" + url, json=data)
    assert response.status_code == 201, response.text
    return response.json()


def test_case_collection_filters_and_sparse_updates(client):
    folder = create(client, "collections", {"name": "前瞻队列", "description": "初始"})
    folder_url = f"/api/collections/{folder['id']}"
    assert client.put(folder_url, json={"color": "#CD34ef"}).json()["description"] == "初始"
    assert client.post("/api/collections", json={"name": "前瞻队列"}).status_code == 409
    case = create(client, "cases", {
        "diagnosis": "肺腺癌", "collection_id": folder["id"], "cancer_type": "肺癌", "gender": "女",
        "biomarkers": ["EGFR L858R"], "tags": ["术后随访"], "status": "follow_up", "starred": True,
        "ecog_ps": 1, "diagnosis_date": "2026-01-05",
        "pii": {"patient_name": "岑星辰", "hospital_no": "HQ-5127", "contact": "x@example.cn"},
    })
    case_url = f"/api/cases/{case['id']}"
    assert case["case_code"].startswith(f"ONC-{date.today().year}-")
    assert case["name_masked"] == "岑*" and case["has_pii"] and "pii" not in case
    assert case["days_since_diagnosis"] == (date.today() - date(2026, 1, 5)).days
    query = dict(q="l858r", collection_id=folder["id"], tag="术后随访", cancer_type="肺癌",
                 status="follow_up", starred="true", sort="code_asc")
    cards = client.get("/api/cases", params=query).json()
    assert [card["id"] for card in cards] == [case["id"]]
    assert "x@example.cn" not in str(cards)
    for override in ({"tag": "术后"}, {"starred": "false"}, {"q": "%_"}, {"status": "completed"}):
        assert client.get("/api/cases", params={**query, **override}).json() == []
    assert client.get("/api/cases", params={"sort": "bad"}).status_code == 422
    assert client.put(case_url, json={"pii": {"contact": "新联络方式"}, "age": 61}).is_success
    revealed = client.get(case_url, params={"include_pii": True}).json()
    assert revealed["pii"] == {"patient_name": "岑星辰", "hospital_no": "HQ-5127", "contact": "新联络方式",
                               "id_last4": ""}
    assert revealed["biomarkers"] == ["EGFR L858R"] and revealed["ecog_ps"] == 1
    assert client.put(case_url, json={"collection_id": 888888, "pii": None}).status_code == 422
    assert client.get(case_url).json()["has_pii"]  # Entire update rolled back.
    assert client.put(case_url, json={"pii": None, "ecog_ps": None}).json()["has_pii"] is False
    assert client.delete(folder_url).status_code == 204
    assert client.get(case_url).json()["collection_id"] is None
    assert client.delete(case_url).status_code == 204
    assert client.get(case_url).status_code == 404
    assert client.delete(folder_url).status_code == 404


@pytest.mark.parametrize("data", [
    {"diagnosis": " "}, {"diagnosis": "病理", "ecog_ps": 6}, {"diagnosis": "病理", "age": -1},
    {"diagnosis": "病理", "diagnosis_date": "2026-02-30"}, {"diagnosis": "病理", "status": "in progress"},
    {"diagnosis": "病理", "hospital_no": "outside-isolated-pii"},
])
def test_invalid_case_rejected(client, data):
    assert client.post("/api/cases", json=data).status_code == 422


def test_generate_case_codes_under_concurrent_writes(client):
    def add(i):
        result = client.post("/api/cases", json={"diagnosis": f"并行病例{i}"})
        assert result.status_code == 201, result.text
        return result.json()["case_code"]

    with ThreadPoolExecutor(max_workers=4) as pool:
        codes = list(pool.map(add, range(8)))
    assert len(set(codes)) == len(codes)
    assert client.post("/api/cases", json={"diagnosis": "重复", "case_code": codes[0]}).status_code == 409
    last = create(client, "cases", {"diagnosis": "已归档"})
    assert client.delete(f"/api/cases/{last['id']}").status_code == 204
    replacement = create(client, "cases", {"diagnosis": "新病例"})
    assert replacement["case_code"] != last["case_code"]


def test_sqlite_integer_and_lab_input_bounds(client):
    assert client.get(f"/api/cases/{2**64}").status_code == 422
    assert client.get("/api/cases", params={"collection_id": 2**64}).status_code == 422
    for invalid_value in (True, "NaN", "Infinity", {"value": 4}):
        result = client.post("/api/cases/1/labs/batch", json={"measured_date": "2026-01-05", "labs": [
            {"indicator_name": "CEA", "value_num": invalid_value},
        ]})
        assert result.status_code == 422, result.text


def test_regimen_note_metrics_search_cascade(client, db):
    case_id = create(client, "cases", {"diagnosis": "独立病例"})["id"]
    case = f"cases/{case_id}"
    regimen = create(client, case + "/regimens", {
        "start_date": "2026-01-20", "regimen_name": "试验方案甲", "category": "联合方案", "best_response": "PR",
        "drugs": [{"name": "演示药甲", "dose": "100mg", "frequency": "qd"}],
        "adverse_events": [{"term": "皮疹", "grade": 1}],
    })
    assert regimen["adverse_events_json"][0]["grade"] == 1 and regimen["drugs_json"][0]["name"] == "演示药甲"
    regimen_url = f"/api/regimens/{regimen['id']}"
    assert client.put(regimen_url, json={"end_date": "2025-01-01"}).status_code == 422
    assert client.put(regimen_url, json={"end_date": "2026-02-01", "cycles": 3}).json()["is_active"] is False
    assert client.put(regimen_url, json={"end_date": ""}).json()["is_active"] is True
    note = create(client, case + "/notes", {
        "note_date": "2026-03-20", "note_type": "imaging", "title": "疗效记录",
        "content": "**支持性记录甲**", "recist": "SD",
    })
    note_url = f"/api/notes/{note['id']}"
    assert client.put(note_url, json={"recist": "CR"}).json()["content"] == "**支持性记录甲**"
    for search in ("演示药甲", "支持性记录甲"):
        cards = client.get("/api/cases", params={"q": search}).json()
        assert [card["id"] for card in cards] == [case_id]
        assert cards[0]["active_regimens"] == ["试验方案甲"] and cards[0]["latest_recist"] == "CR"
    assert client.get("/api/" + case).json()["clinical_notes"][0]["recist"] == "CR"
    assert client.delete(note_url).status_code == 204
    assert client.delete(note_url).status_code == 404
    assert client.get("/api/" + case).json()["latest_recist"] == "PR"
    assert client.delete(regimen_url).status_code == 204
    create(client, case + "/notes", {"note_date": "2026-01-01", "title": "记录", "content": "草稿"})
    create(client, case + "/regimens", {"start_date": "2026-01-01", "regimen_name": "试验方案乙"})
    create(client, case + "/labs/batch", {"measured_date": "2026-01-01", "labs": [
        {"indicator_name": "CEA", "value_num": 6},
    ]})
    client.delete("/api/" + case)
    for table in ("lab_records", "clinical_notes", "regimens", "patient_pii"):
        assert db.execute(f"SELECT count(*) FROM {table} WHERE case_id=?", (case_id,)).fetchone()[0] == 0
    assert client.post("/api/" + case + "/regimens", json={
        "start_date": "2026-01-01", "regimen_name": "试验方案甲",
    }).status_code == 404


def test_lab_templates_reference_intervals_and_atomic_batch(client):
    templates = client.get("/api/templates").json()
    assert {"CEA", "WBC", "ANC", "TSH", "FT4", "cTnI", "靶病灶总径"} <= {
        item["indicator_name"] for item in templates if item["is_builtin"]
    }
    template = {"panel_name": "独立实验室", "indicator_name": "测试指标", "ref_low": 2, "ref_high": 5, "unit": "mg/L"}
    user_template = create(client, "templates", template)
    assert user_template["is_builtin"] is False
    assert client.get("/api/templates", params={"panel_name": "独立实验室"}).json() == [user_template]
    assert client.post("/api/templates", json=template).status_code == 409
    assert client.post("/api/templates", json={**template, "ref_high": 1}).status_code == 422
    cid = create(client, "cases", {"diagnosis": "实验室病例"})["id"]
    url = f"cases/{cid}/labs/batch"
    rows = [{"indicator_name": "测试指标", "value_num": v} for v in (1, 2, 5, 6)]
    common = {"measured_date": "2026-01-05", "panel_name": "独立实验室"}
    labs = create(client, url, {**common, "records": rows})
    assert [lab["flag"] for lab in labs] == ["low", "normal", "normal", "high"]
    assert all(lab["unit"] == "mg/L" and lab["ref_high"] == 5 for lab in labs)
    lab_url = f"/api/labs/{labs[0]['id']}"
    updated = client.put(lab_url, json={"value_num": 99}).json()
    assert updated["flag"] == "high" and updated["ref_low"] == 2
    assert client.put(lab_url, json={"unit": "μg/L"}).json()["ref_low"] is None
    assert client.put(lab_url, json={"unit": "mg/L"}).json()["ref_high"] == 5
    assert client.put(lab_url, json={"ref_low": 8}).status_code == 422
    failed = client.post("/api/" + url, json={**common, "labs": [rows[0], {**rows[1], "ref_low": 8}]})
    assert failed.status_code == 422
    assert len(client.get(f"/api/cases/{cid}").json()["lab_records"]) == 4
    text_lab = create(client, url, {**common, "items": [
        {"indicator_name": "影像", "value_text": "病灶缩小", "recist": "PR"},
    ]})[0]
    assert text_lab["value_num"] is None
    assert set(client.get(f"/api/cases/{cid}").json()["available_indicators"]) == {"测试指标", "影像"}
    assert client.delete(lab_url).status_code == 204
    assert client.delete(lab_url).status_code == 404
    assert client.delete(f"/api/templates/{user_template['id']}").status_code == 204


def test_latest_assessment_survives_later_regimen_stop(client):
    case = create(client, "cases", {"diagnosis": "影像复评病例"})
    url = f"cases/{case['id']}"
    therapy = create(client, url + "/regimens", {
        "start_date": "2026-01-01", "regimen_name": "一线方案", "best_response": "PR",
    })
    assert client.get("/api/" + url).json()["latest_recist"] == "PR"
    create(client, url + "/notes", {
        "note_date": "2026-02-01", "note_type": "imaging", "title": "复评", "content": "稳定", "recist": "SD",
    })
    create(client, url + "/labs/batch", {"measured_date": "2026-03-01", "labs": [
        {"panel_name": "影像评估", "indicator_name": "靶病灶总径", "value_num": 55, "recist": "PD"},
    ]})
    assert client.put(f"/api/regimens/{therapy['id']}", json={"end_date": "2026-03-02"}).is_success
    assert client.get("/api/" + url).json()["latest_recist"] == "PD"
    assert client.get("/api/cases", params={"q": case["case_code"]}).json()[0]["latest_recist"] == "PD"


@pytest.mark.parametrize("name", [
    "../lab.pdf", "sub/file.png", "C:\\Windows\\file.pdf", "..\\file.pdf", "NUL.pdf", "con .png",
    "file.png:stream.pdf", "%2e%2e%2ffile.pdf", ".hidden.pdf", "file.svg", "file.pdf.", "AUX.pdf",
])
def test_unsafe_attachment_basenames(name):
    assert not valid_attachment_name(name)


def test_attachment_roundtrip_and_traversal_rejection(client, paths, monkeypatch):
    cid = create(client, "cases", {"diagnosis": "影像病例"})["id"]
    url = f"/api/cases/{cid}/attachments"
    png = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j5XkAAAAASUVORK5CYII=")
    sent = client.post(url, files={"file": ("临床影像.png", png, "image/png")})
    assert sent.status_code == 201, sent.text
    name = sent.json()["attachment_path"]
    assert valid_attachment_name(name) and "临床影像" not in name
    fetched = client.get(f"/api/attachments/{name}")
    assert fetched.content == png and fetched.headers["content-type"] == "image/png"
    assert (paths.attachments / name).read_bytes() == png
    note = {"note_date": "2026-01-01", "title": "影像", "content": "CT", "attachment_path": name}
    create(client, f"cases/{cid}/notes", note)
    for filename in ("missing.pdf", "../oncovault.db", "C:\\temp\\file.pdf"):
        assert client.post(f"/api/cases/{cid}/notes", json={**note, "attachment_path": filename}).status_code == 422
    for filename in ("..\\oncovault.db", "../oncovault.db", name + ":evil.png", "%2e%2e%2fsecret.pdf"):
        assert client.get("/api/attachments/" + quote(filename, safe="")).status_code == 404
    assert client.post(url, files={"file": ("../bad.pdf", b"%PDF-1.4", "application/pdf")}).status_code == 422
    assert client.post(url, files={"file": ("bad.png", b"<html>bad</html>", "image/png")}).status_code == 415
    monkeypatch.setattr("backend.routers.events.MAX_ATTACHMENT_BYTES", 20)
    assert client.post(url, files={"file": ("big.png", png, "image/png")}).status_code == 413
    assert list(paths.attachments.iterdir()) == [paths.attachments / name]
