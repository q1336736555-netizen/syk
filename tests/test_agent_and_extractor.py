import json
from functools import partial

import httpx
import pytest

from backend import llm_client
from backend.database import get_db


def mock_provider(monkeypatch, handler):
    transport = httpx.MockTransport(handler)
    monkeypatch.setattr(llm_client.httpx, "AsyncClient", partial(httpx.AsyncClient, transport=transport))


def sse_records(response):
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/event-stream")
    records = []
    for record in response.text.strip().split("\n\n"):
        event, data = record.splitlines()
        records.append((event.removeprefix("event: "), json.loads(data.removeprefix("data: "))))
    return records


def test_providers_keys_activation_and_badges(client):
    rows = client.get("/api/agent/providers").json()
    assert {p["id"] for p in rows} == {"local_qwen", "kimi", "deepseek", "custom"}
    assert [p["id"] for p in rows if p["is_active"]] == ["local_qwen"]
    path = "/api/agent/providers/custom"
    secret = "demo-key-abcd1234"
    r = client.put(path, json={"is_active": True, "base_url": "https://example.test/v1/",
                               "api_key": secret, "is_local": True})
    assert r.status_code == 200
    updated = r.json()
    assert updated["is_active"] and not updated["is_local"]
    assert "云端" in updated["privacy_badge"] and updated["has_api_key"]
    assert secret not in r.text and updated["api_key"].endswith("1234")
    for key in ("", updated["api_key"]):
        assert client.put(path, json={"api_key": key}).json()["api_key"] == updated["api_key"]
    local = client.put(path, json={"base_url": "http://[::1]:11434/v1"}).json()
    assert local["is_local"] and "纯本地" in local["privacy_badge"]
    rows = client.get("/api/agent/providers").json()
    assert [p["id"] for p in rows if p["is_active"]] == ["custom"]


@pytest.mark.parametrize("url", ["file:///C:/data", "https://user:secret@example.test/v1",
                                 "http://localhost:11434/v1#fragment", "https://host/v1?k=key",
                                 "http://localhost\\@example.test/", "http:///empty"])
def test_provider_rejects_invalid_urls(client, url):
    response = client.put("/api/agent/providers/custom", json={"base_url": url})
    assert response.status_code == 422


def test_ollama_tags_and_openai_compatible_discovery(client, monkeypatch):
    paths = []

    def respond(req):
        paths.append(req.url.path)
        if req.url.port == 11434:
            return httpx.Response(200, json={"models": [{"name": "qwen3:8b"}]})
        if req.url.path == "/api/tags":
            return httpx.Response(404)
        return httpx.Response(200, json={"data": [{"id": "custom-qwen"}]})

    mock_provider(monkeypatch, respond)
    assert client.post("/api/agent/providers/local_qwen/test").json()["models"] == ["qwen3:8b"]
    assert client.post("/api/agent/providers/custom/test").json()["models"] == ["custom-qwen"]
    assert paths == ["/api/tags", "/api/tags", "/v1/models"]


def test_cloud_preview_chat_history_and_isolation(client, monkeypatch):
    canaries = ("胡静宜", "HX-9281647", "13012345678", "private@example.test")
    case = client.post("/api/cases", json={
        "diagnosis": "肺腺癌", "summary": "随访 " + canaries[0],
        "pii": {"patient_name": canaries[0], "hospital_no": canaries[1], "contact": canaries[2]},
    }).json()
    case_id = case["id"]
    scope = f"case:{case_id}"
    sent = []

    def respond(req):
        assert req.headers["Authorization"] == "Bearer testing-remote-123"
        assert req.url.host == "api.deepseek.com"
        wire = json.loads(req.content)
        assert wire["stream"] is True
        sent.append(wire)
        data = ('data: {"choices":[{"delta":{"content":"已"}}]}\n\n'
                ': heartbeat\n\n'
                'data: {"choices":[{"delta":{"content":"记录"},"finish_reason":"stop"}]}\n\n'
                'data: [DONE]\n\n')
        return httpx.Response(200, text=data)

    mock_provider(monkeypatch, respond)
    client.put("/api/agent/providers/deepseek", json={"api_key": "testing-remote-123"})
    params = {"provider_id": "deepseek", "session_scope": scope, "include_context": "case",
              "case_id": case_id}
    user_text = " ".join(canaries)
    preview = client.post("/api/agent/deidentify-preview", json={"text": user_text, **params}).json()
    assert preview["replacements"]
    assert sent == []
    chat = client.post("/api/agent/chat", json={"message": user_text, **params})
    records = sse_records(chat)
    assert [name for name, _ in records] == ["preview", "delta", "delta", "done"]
    assert records[0][1]["payload"] == preview["payload"] == sent[0]
    assert "肺腺癌" in preview["context_preview"]
    assert records[-1][1]["content"] == "已记录"
    history = client.get("/api/agent/messages", params={"session_scope": scope}).json()
    assert [r["role"] for r in history] == ["user", "assistant"]
    assert history[0]["content"] == preview["sanitized_text"]
    assert all(p not in json.dumps([sent, history, preview], ensure_ascii=False) for p in canaries)
    assert client.get("/api/agent/messages").json() == []
    client.post("/api/agent/chat", json={"message": "继续", **params})
    assert {"role": "assistant", "content": "已记录"} in sent[-1]["messages"]
    assert client.delete("/api/agent/messages", params={"session_scope": scope}).json()["deleted"] == 4


def test_cohort_and_context_scope_validation(client):
    single = client.post("/api/agent/deidentify-preview", json={
        "text": "随访", "include_context": "cohort", "cohort_case_ids": [2, 4]})
    rows = json.loads(single.json()["context_preview"])
    assert {r["case_code"] for r in rows} == {"ONC-2026-0002", "ONC-2026-0004"}
    assert client.post("/api/agent/chat", json={"message": "hi", "case_id": 1,
                        "session_scope": "case:2"}).status_code == 422
    assert client.post("/api/agent/chat", json={"message": "hi", "include_context": "case"}).status_code == 422
    assert client.get("/api/agent/messages", params={"session_scope": "all"}).status_code == 422


def test_chat_failure_is_actionable_and_body_is_private(client, monkeypatch):
    def broken(req):
        return httpx.Response(503, text="raw private upstream diagnostic")

    mock_provider(monkeypatch, broken)
    path = "/api/agent/chat"
    for provider, diagnostic in [("kimi", "API Key"), ("local_qwen", "503")]:
        r = client.post(path, json={"message": "述病史", "provider_id": provider})
        last = sse_records(r)[-1]
        assert last[0] == "error" and diagnostic in last[1]["message"]
        assert "raw private" not in r.text
    assert not client.get("/api/agent/messages").json()


def test_abrupt_eof_is_error_and_does_not_persist_partial_history(client, monkeypatch):
    mock_provider(monkeypatch, lambda req: httpx.Response(
        200, text='data: {"choices":[{"delta":{"content":"局部"}}]}\n\n'))
    assert sse_records(client.post("/api/agent/chat", json={"message": "综述"}))[-1][0] == "error"
    assert not client.get("/api/agent/messages").json()


def test_no_database_transaction_during_model_call_and_non_streamed_reply(client, db, monkeypatch):
    client.app.dependency_overrides[get_db] = lambda: db

    def respond(req):
        assert not db.in_transaction
        assert json.loads(req.content)["stream"] is False
        return httpx.Response(200, json={"choices": [{"message": {"content": "随访"}}]})

    mock_provider(monkeypatch, respond)
    result = client.post("/api/agent/chat", json={"message": "摘要", "case_id": 2,
                         "include_context": "case", "stream": False})
    assert result.json() == {"content": "随访"}
    assert not db.in_transaction


def test_offline_extraction_multiple_dates_recist_ae_and_units():
    text = ("2026年2月1日 奥希替尼80mg，CEA：18.2 ng/mL，CYFRA 21-1 5.3 ng/mL，WBC 3.2×10^9/L，"
            "ANC 1.1，Hb 88 g/L，PLT 105，皮疹 G1，无恶心，RECIST PR。"
            "2026/03/02 CA 19-9 45，ALT 39，AST 35，血肌酐 78，TSH 5.8，FT4 13，"
            "cTnI <0.01 ng/mL，CRP 0.8 mg/dL。影像疾病稳定。PD-L1 TPS 65%。")
    draft = llm_client.offline_extract(text)
    labs = {r["indicator_name"]: r for r in draft["labs"]}
    assert set(labs) == {"CEA", "CYFRA21-1", "WBC", "ANC", "Hb", "PLT", "CA19-9", "ALT",
                          "AST", "Cr", "TSH", "FT4", "cTnI", "CRP"}
    assert labs["CEA"]["value_num"] == 18.2 and labs["CEA"]["measured_date"] == "2026-02-01"
    assert labs["Cr"]["measured_date"] == "2026-03-02" and labs["Cr"]["value_num"] == 78
    assert labs["cTnI"]["value_num"] is None and labs["cTnI"]["value_text"] == "<0.01"
    assert labs["CRP"]["unit"] == "mg/dL" and labs["CRP"]["ref_high"] is None
    assert [n["recist"] for n in draft["notes"]] == ["PR", "SD"]
    drug = draft["regimens"][0]
    assert drug["regimen_name"] == "奥希替尼"
    assert drug["adverse_events_json"] == [{"term": "皮疹", "grade": 1}]


def test_extractor_does_not_turn_biomarkers_into_recist():
    text = "ER(-),PR(-),PR 70%,PD-L1 TPS 65%。Cr 56，CRP 2.1，未见疾病进展，拟用奥希替尼。"
    draft = llm_client.offline_extract(text)
    assert draft["regimens"] == []
    assert [n["recist"] for n in draft["notes"]] == [""]
    assert all(lab["measured_date"] == "" for lab in draft["labs"])
    assert draft == llm_client.offline_extract(text)


def test_cbc_variants_ranges_recist_labels_and_unattributed_ae():
    text = ("2026.04.12 白细胞（WBC）↓3.2 x10⁹/L，中性粒细胞绝对计数 1.5~1.7，"
            "HGB:88g/L, CR 67 μmol/L, RECIST v1.1: cr。"
            "2026.04.13 出现2级皮疹，未用卡铂。")
    draft = llm_client.offline_extract(text)
    labs = {r["indicator_name"]: r for r in draft["labs"]}
    assert labs["WBC"]["unit"] == "×10^9/L" and labs["WBC"]["ref_low"] == 3.5
    assert labs["ANC"]["value_num"] is None and labs["ANC"]["value_text"] == "1.5~1.7"
    assert labs["Hb"]["value_num"] == 88 and labs["Cr"]["value_num"] == 67
    assert [n["recist"] for n in draft["notes"]] == ["CR", ""]
    assert "皮疹 G2" in draft["notes"][1]["title"] and not draft["regimens"]


def test_unreachable_model_falls_back_and_dated_draft_commits_atomically(client, monkeypatch):
    def unavailable(req):
        raise httpx.ConnectError("offline", request=req)

    mock_provider(monkeypatch, unavailable)
    raw = ("2026-06-01 卡铂 + 培美曲塞，WBC 2.0，RECIST SD。"
           "2026-07-01 CEA 7.5，PR，电话 13812345678")
    body = {"case_id": 1, "text": raw}
    r = client.post("/api/agent/extract", json=body)
    result = r.json()
    assert r.status_code == 200 and result["source"] == "offline" and "13812345678" not in r.text
    before = client.get("/api/cases/1").json()
    draft = result["extracted"]
    copy = {**draft, "notes": [*draft["notes"], {"note_date": "2026-02-30", "title": "x", "content": "x"}]}
    assert client.post("/api/cases/1/commit-extracted", json=copy).status_code == 422
    assert client.get("/api/cases/1").json()["regimens"] == before["regimens"]
    commit = client.post("/api/cases/1/commit-extracted", json=draft)
    assert commit.status_code == 200 and commit.json() == {"regimens": 1, "labs": 2, "notes": 2}
    detail = client.get("/api/cases/1").json()
    new_labs = [lab for lab in detail["lab_records"] if lab["id"] not in
                {r["id"] for r in before["lab_records"]}]
    assert {lab["flag"] for lab in new_labs} == {"low", "high"}
    assert client.post("/api/agent/extract", json={**body, "use_offline_fallback": False}).status_code == 503


@pytest.mark.parametrize("model_reply,expected_source", [
    (json.dumps({"regimens": [], "labs": [{"indicator_name": "ALT", "value_num": 12,
        "measured_date": "2026-02-01"}], "notes": []}), "llm"),
    ("not JSON", "offline"),
    ('{"regimens":[],"labs":[],"notes":[],"patient_name":"PII"}', "offline"),
    ('{"regimens":[],"labs":[{"measured_date":"2026-02-33","indicator_name":"ALT","value_num":12}],"notes":[]}', "offline"),
])
def test_structured_extraction_wire_and_validation(client, monkeypatch, model_reply, expected_source):
    def respond(req):
        wire = json.loads(req.content)
        assert wire["response_format"]["type"] == "json_object"
        assert "JSON Schema" in wire["messages"][0]["content"]
        assert "13812345678" not in wire["messages"][1]["content"]
        return httpx.Response(200, json={"choices": [{"message": {"content": model_reply}}]})

    mock_provider(monkeypatch, respond)
    result = client.post("/api/agent/extract", json={"text": "2026-02-01 ALT 12，13812345678"}).json()
    assert result["source"] == expected_source and result["extracted"]["labs"][0]["value_num"] == 12
