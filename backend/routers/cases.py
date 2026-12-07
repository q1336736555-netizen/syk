"""Local clinical browsing and the explicit, isolated PII editing surface."""

from datetime import date
import json
from sqlite3 import Connection
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Response

from ..database import get_db, now
from ..deidentify import index_case_pii
from ..schemas import CaseCreate, CaseUpdate, CollectionCreate, CollectionUpdate, PII, RecordId, Status
from .records import decode, fetch, insert, read_db, update, write_db

router = APIRouter()

CARD_QUERY = """
SELECT c.*, col.name AS collection_name,
   CASE WHEN length(p.patient_name) > 1 THEN substr(p.patient_name, 1, 1) || '*'
        WHEN length(p.patient_name) = 1 THEN '*' ELSE '' END AS name_masked,
   (coalesce(p.patient_name,'') || coalesce(p.contact,'') || coalesce(p.hospital_no,'')
     || coalesce(p.id_last4,'')) != '' AS has_pii,
   (SELECT json_group_array(regimen_name) FROM (
       SELECT regimen_name FROM regimens
       WHERE case_id = c.id AND is_active = 1 ORDER BY start_date DESC, id DESC
   )) AS active_regimens,
   coalesce((SELECT assessment FROM (
       SELECT recist AS assessment, measured_date AS day, 2 AS src, id FROM lab_records
           WHERE case_id = c.id AND recist != ''
       UNION ALL SELECT recist, note_date, 3, id FROM clinical_notes
           WHERE case_id = c.id AND recist != ''
   ) ORDER BY day DESC, src DESC, id DESC LIMIT 1),
   (SELECT best_response FROM regimens WHERE case_id = c.id AND best_response != ''
    ORDER BY start_date DESC, id DESC LIMIT 1), '') AS latest_recist
FROM cases c LEFT JOIN collections col ON col.id = c.collection_id
LEFT JOIN patient_pii p ON c.id = p.case_id
"""


def pii_fields(conn, case_id):
    row = conn.execute(
        "SELECT patient_name, hospital_no, contact, id_last4 FROM patient_pii WHERE case_id = ?",
        (case_id,),
    ).fetchone()
    return dict(row) if row else PII().model_dump()


def store_pii(conn, case_id, changes):
    full = {**pii_fields(conn, case_id), **changes} if changes is not None else PII().model_dump()
    if any(full.values()):
        conn.execute("""
            INSERT INTO patient_pii (case_id, patient_name, hospital_no, contact, id_last4, updated_at)
            VALUES (:case_id,:patient_name,:hospital_no,:contact,:id_last4,:updated_at)
            ON CONFLICT(case_id) DO UPDATE SET patient_name=excluded.patient_name,
                hospital_no=excluded.hospital_no, contact=excluded.contact,
                id_last4=excluded.id_last4, updated_at=excluded.updated_at
        """, {**full, "case_id": case_id, "updated_at": now()})
    else:
        conn.execute("DELETE FROM patient_pii WHERE case_id = ?", (case_id,))
    index_case_pii(conn, case_id, full)


def card(conn, row, include_pii):
    result = decode(row)
    result["has_pii"] = bool(result["has_pii"])
    result["active_regimens"] = json.loads(result["active_regimens"])
    if include_pii:
        result["pii"] = pii_fields(conn, row["id"])
    return result


@router.get("/cases")
def list_cases(
    q: str = "", collection_id: RecordId | None = None, status: Status | None = None,
    cancer_type: str = "", tag: str = "", starred: bool | None = None,
    sort: Literal["updated_desc", "code_asc", "created_desc"] = "updated_desc",
    include_pii: bool = False, conn: Connection = Depends(read_db),
):
    conditions = []
    params = {}
    for key, value in {
        "collection_id": collection_id, "status": status, "cancer_type": cancer_type,
        "starred": starred,
    }.items():
        if value is not None and value != "":
            conditions.append(f"c.{key} = :{key}")
            params[key] = value
    if tag:
        conditions.append("EXISTS (SELECT 1 FROM json_each(c.tags) WHERE value = :tag)")
        params["tag"] = tag
    if q.strip():
        # instr treats wildcard characters in medical text literally.
        conditions.append("""(
            instr(lower(c.case_code || ' ' || c.diagnosis || ' ' || c.cancer_type || ' ' ||
                c.biomarkers || ' ' || c.tags || ' ' || c.summary), lower(:q)) > 0
            OR EXISTS (SELECT 1 FROM regimens WHERE case_id = c.id AND
                instr(lower(regimen_name || ' ' || drugs_json), lower(:q)) > 0)
            OR EXISTS (SELECT 1 FROM clinical_notes WHERE case_id = c.id AND
                instr(lower(title || ' ' || content), lower(:q)) > 0)
        )""")
        params["q"] = q.strip()
    ordering = {"updated_desc": "c.updated_at DESC", "code_asc": "c.case_code",
                "created_desc": "c.created_at DESC"}[sort]
    where = " WHERE " + " AND ".join(conditions) if conditions else ""
    rows = conn.execute(CARD_QUERY + where + " ORDER BY " + ordering + ", c.id DESC", params)
    return [card(conn, row, include_pii) for row in rows]


def case_detail(conn, case_id, include_pii=False):
    row = conn.execute(CARD_QUERY + " WHERE c.id = ?", (case_id,)).fetchone()
    if row is None:
        raise HTTPException(404, "Case not found")
    detail = card(conn, row, include_pii)
    for table, day in (("regimens", "start_date"), ("lab_records", "measured_date"),
                       ("clinical_notes", "note_date")):
        detail[table] = [decode(event) for event in conn.execute(
            f"SELECT * FROM {table} WHERE case_id = ? ORDER BY {day} DESC, id DESC", (case_id,)
        )]
    diagnosis = date.fromisoformat(detail["diagnosis_date"]) if detail["diagnosis_date"] else None
    detail["days_since_diagnosis"] = (date.today() - diagnosis).days if diagnosis else None
    detail["available_indicators"] = sorted({lab["indicator_name"] for lab in detail["lab_records"]})
    return detail


@router.get("/cases/{case_id}")
def get_case(case_id: RecordId, include_pii: bool = False, conn: Connection = Depends(read_db)):
    return case_detail(conn, case_id, include_pii)


def next_case_identifiers(conn):
    # AUTOINCREMENT's high-water mark survives deletion. Reserve the corresponding
    # ID and skip any codes explicitly assigned in advance by a clinician.
    prefix = f"ONC-{date.today().year}-"
    last = conn.execute("SELECT seq FROM sqlite_sequence WHERE name='cases'").fetchone()
    candidate = last[0] + 1 if last else 1
    while candidate <= 2**63 - 1:
        code = f"{prefix}{candidate:04d}"
        if not conn.execute("SELECT 1 FROM cases WHERE case_code=?", (code,)).fetchone():
            return {"id": candidate, "case_code": code}
        candidate += 1
    raise HTTPException(409, "Case identifier space exhausted")


@router.post("/cases", status_code=201)
def add_case(body: CaseCreate, conn: Connection = Depends(write_db)):
    values = body.model_dump(exclude={"pii"})
    if not values["case_code"]:
        values.update(next_case_identifiers(conn))
    stamp = now()
    case_id = insert(conn, "cases", {**values, "created_at": stamp, "updated_at": stamp})["id"]
    if body.pii:
        store_pii(conn, case_id, body.pii.model_dump())
    return case_detail(conn, case_id)


@router.put("/cases/{case_id}")
def edit_case(case_id: RecordId, body: CaseUpdate, conn: Connection = Depends(write_db)):
    fetch(conn, "cases", case_id)
    changes = body.model_dump(exclude_unset=True)
    if "case_code" in changes and not changes["case_code"]:
        raise HTTPException(422, "case_code cannot be cleared")
    if "pii" in changes:
        store_pii(conn, case_id, changes.pop("pii"))
    update(conn, "cases", case_id, {**changes, "updated_at": now()})
    return case_detail(conn, case_id)


@router.delete("/cases/{case_id}", status_code=204)
def delete_case(case_id: RecordId, conn: Connection = Depends(write_db)):
    fetch(conn, "cases", case_id)
    conn.execute("DELETE FROM agent_messages WHERE session_scope = ?", (f"case:{case_id}",))
    conn.execute("DELETE FROM cases WHERE id = ?", (case_id,))
    return Response(status_code=204)


@router.get("/collections")
def collections(conn: Connection = Depends(get_db)):
    return [dict(row) for row in conn.execute("""
        SELECT col.*, (SELECT count(*) FROM cases WHERE collection_id = col.id) AS case_count
        FROM collections col ORDER BY col.name, col.id
    """)]


@router.post("/collections", status_code=201)
def add_collection(body: CollectionCreate, conn: Connection = Depends(write_db)):
    return insert(conn, "collections", {**body.model_dump(), "created_at": now()})


@router.put("/collections/{collection_id}")
def edit_collection(collection_id: RecordId, body: CollectionUpdate, conn: Connection = Depends(write_db)):
    return update(conn, "collections", collection_id, body.model_dump(exclude_unset=True))


@router.delete("/collections/{collection_id}", status_code=204)
def delete_collection(collection_id: RecordId, conn: Connection = Depends(write_db)):
    fetch(conn, "collections", collection_id)
    conn.execute("DELETE FROM collections WHERE id = ?", (collection_id,))
    return Response(status_code=204)
