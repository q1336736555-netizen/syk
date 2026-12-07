"""Treatments, measurements, timeline notes and local clinical attachments."""

from pathlib import Path
from sqlite3 import Connection
from uuid import uuid4

from fastapi import APIRouter, Depends, File, HTTPException, Request, Response, UploadFile
from fastapi.responses import FileResponse

from ..attachments import (
    MAX_ATTACHMENT_BYTES, MEDIA_TYPES, existing_attachment, valid_attachment_header,
    valid_attachment_name,
)
from ..database import now
from ..schemas import (
    LabBatch, LabCreate, LabUpdate, NoteCreate, NoteUpdate, RecordId, RegimenCreate, RegimenUpdate,
)
from .records import fetch, insert, merged, update, write_db

router = APIRouter()


def require_case(conn, case_id):
    if not conn.execute("SELECT 1 FROM cases WHERE id = ?", (case_id,)).fetchone():
        raise HTTPException(404, "Case not found")


def touch_case(conn, case_id):
    conn.execute("UPDATE cases SET updated_at = ? WHERE id = ?", (now(), case_id))


def insert_regimen(conn, case_id, model: RegimenCreate):
    row = insert(conn, "regimens", {**model.model_dump(), "case_id": case_id, "created_at": now()})
    touch_case(conn, case_id)
    return row


def lab_values(conn, model: LabCreate):
    values = model.model_dump()
    # An explicit reference range or unit belongs to the reporting laboratory.
    # Use template defaults for omitted fields only, keeping both bounds in the same unit.
    if {"unit", "ref_low", "ref_high"} - model.model_fields_set:
        template = conn.execute(
            """SELECT unit, ref_low, ref_high FROM indicator_templates
               WHERE panel_name = ? AND indicator_name = ? COLLATE NOCASE""",
            (model.panel_name, model.indicator_name),
        ).fetchone()
        if template and (not model.unit or model.unit == template["unit"]):
            for key in ("unit", "ref_low", "ref_high"):
                if key not in model.model_fields_set:
                    values[key] = template[key]
    low, high, value = values["ref_low"], values["ref_high"], values["value_num"]
    if low is not None and high is not None and low > high:
        raise HTTPException(422, "ref_low exceeds ref_high")
    if value is not None and (low is not None or high is not None):
        if low is not None and value < low:
            values["flag"] = "low"
        elif high is not None and value > high:
            values["flag"] = "high"
        else:
            values["flag"] = "normal"
    return values


def insert_lab(conn, case_id, model: LabCreate):
    values = {**lab_values(conn, model), "case_id": case_id, "created_at": now()}
    row = insert(conn, "lab_records", values)
    touch_case(conn, case_id)
    return row


def insert_note(conn, case_id, model: NoteCreate):
    stamp = now()
    values = {**model.model_dump(), "case_id": case_id, "created_at": stamp, "updated_at": stamp}
    row = insert(conn, "clinical_notes", values)
    touch_case(conn, case_id)
    return row


def delete_event(conn, table, record_id):
    row = fetch(conn, table, record_id)
    conn.execute(f"DELETE FROM {table} WHERE id = ?", (record_id,))
    touch_case(conn, row["case_id"])
    return Response(status_code=204)


@router.post("/cases/{case_id}/regimens", status_code=201)
def add_regimen(case_id: RecordId, body: RegimenCreate, conn: Connection = Depends(write_db)):
    require_case(conn, case_id)
    return insert_regimen(conn, case_id, body)


@router.put("/regimens/{regimen_id}")
def edit_regimen(regimen_id: RecordId, body: RegimenUpdate, conn: Connection = Depends(write_db)):
    current = fetch(conn, "regimens", regimen_id)
    changes = body.model_dump(exclude_unset=True)
    if changes.get("end_date") == "" and current["end_date"] and "is_active" not in changes:
        changes["is_active"] = True
    regimen = merged(RegimenCreate, current, changes)
    touch_case(conn, current["case_id"])
    return update(conn, "regimens", regimen_id, regimen.model_dump())


@router.delete("/regimens/{regimen_id}", status_code=204)
def remove_regimen(regimen_id: RecordId, conn: Connection = Depends(write_db)):
    return delete_event(conn, "regimens", regimen_id)


@router.post("/cases/{case_id}/labs/batch", status_code=201)
def add_labs(case_id: RecordId, body: LabBatch, conn: Connection = Depends(write_db)):
    require_case(conn, case_id)
    return [insert_lab(conn, case_id, lab) for lab in body.labs]


@router.put("/labs/{lab_id}")
def edit_lab(lab_id: RecordId, body: LabUpdate, conn: Connection = Depends(write_db)):
    current = fetch(conn, "lab_records", lab_id)
    changes = body.model_dump(exclude_unset=True)
    if any(key in changes and changes[key] != current[key] for key in ("panel_name", "indicator_name", "unit")):
        for key in ("ref_low", "ref_high", "flag"):
            current.pop(key)
        if "indicator_name" in changes and "unit" not in changes:
            current.pop("unit")
    if changes.keys() & {"value_num", "ref_low", "ref_high"} and "flag" not in changes:
        current.pop("flag", None)
    lab = merged(LabCreate, current, changes)
    touch_case(conn, current["case_id"])
    return update(conn, "lab_records", lab_id, lab_values(conn, lab))


@router.delete("/labs/{lab_id}", status_code=204)
def remove_lab(lab_id: RecordId, conn: Connection = Depends(write_db)):
    return delete_event(conn, "lab_records", lab_id)


def attachment_folder(request):
    paths = request.app.state.paths
    folder = paths.attachments
    if folder.is_symlink() or folder.is_junction() or folder.resolve() != paths.data.resolve() / "attachments":
        raise HTTPException(404, "Attachment directory not found")
    return folder


def check_note_attachment(request, name):
    if name and not existing_attachment(attachment_folder(request), name):
        raise HTTPException(422, "Attachment not found")


@router.post("/cases/{case_id}/notes", status_code=201)
def add_note(case_id: RecordId, body: NoteCreate, request: Request, conn: Connection = Depends(write_db)):
    require_case(conn, case_id)
    check_note_attachment(request, body.attachment_path)
    return insert_note(conn, case_id, body)


@router.put("/notes/{note_id}")
def edit_note(note_id: RecordId, body: NoteUpdate, request: Request, conn: Connection = Depends(write_db)):
    current = fetch(conn, "clinical_notes", note_id)
    note = merged(NoteCreate, current, body.model_dump(exclude_unset=True))
    check_note_attachment(request, note.attachment_path)
    touch_case(conn, current["case_id"])
    return update(conn, "clinical_notes", note_id, {**note.model_dump(), "updated_at": now()})


@router.delete("/notes/{note_id}", status_code=204)
def remove_note(note_id: RecordId, conn: Connection = Depends(write_db)):
    return delete_event(conn, "clinical_notes", note_id)


@router.post("/cases/{case_id}/attachments", status_code=201)
def add_attachment(
    case_id: RecordId, request: Request, file: UploadFile = File(...), conn: Connection = Depends(write_db)
):
    require_case(conn, case_id)
    original_name = file.filename or ""
    if not valid_attachment_name(original_name):
        raise HTTPException(422, "Invalid attachment filename or extension")
    header = file.file.read(16)
    if not valid_attachment_header(original_name, header):
        raise HTTPException(415, "Attachment content does not match the file format")
    name = uuid4().hex + Path(original_name).suffix.lower()
    dest = attachment_folder(request) / name
    with dest.open("xb") as out:
        try:
            out.write(header)
            size = len(header)
            while block := file.file.read(128 * 1024):
                size += len(block)
                if size > MAX_ATTACHMENT_BYTES:
                    raise HTTPException(413, "Attachment exceeds the size limit")
                out.write(block)
        except BaseException:
            out.close()
            dest.unlink(missing_ok=True)
            raise
    return {"attachment_path": name, "filename": name}


@router.get("/attachments/{filename:path}")
def get_attachment(filename: str, request: Request):
    path = existing_attachment(attachment_folder(request), filename)
    if not path:
        raise HTTPException(404, "Attachment not found")
    return FileResponse(path, media_type=MEDIA_TYPES[path.suffix.lower()], headers={
        "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox",
    })
