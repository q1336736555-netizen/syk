"""Research export, local full backup/restore, and Explorer integration."""

import os
import sqlite3
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, ConfigDict

from ..database import get_research_db
from ..exporter import (
    ExportRequest, InvalidBackup, build_dataset, create_backup, restore_backup, write_export,
)


router = APIRouter()
DB = Annotated[sqlite3.Connection, Depends(get_research_db)]


@router.post("/export/preview")
def export_preview(options: ExportRequest, db: DB):
    dataset = build_dataset(db, options)
    return {**dataset, "rows": dataset["rows"][:20]}


@router.post("/export/download")
def export_download(options: ExportRequest, request: Request, db: DB):
    dataset = build_dataset(db, options)
    try:
        file = write_export(request.app.state.paths.exports, options, dataset)
    except ValueError as error:
        raise HTTPException(422, str(error)) from error
    media_type = {
        "csv": "text/csv; charset=utf-8",
        "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    }[options.format]
    return FileResponse(file, media_type=media_type, filename=file.name)


@router.post("/backup/create")
def backup_create(request: Request):
    try:
        file = create_backup(request.app.state.paths)
    except (ValueError, OSError, sqlite3.DatabaseError) as error:
        raise HTTPException(409, "Could not create a consistent local backup.") from error
    return FileResponse(file, media_type="application/zip", filename=file.name)


@router.post("/backup/restore")
def backup_restore(request: Request, file: UploadFile):
    try:
        restore_backup(request.app.state.paths, file.file)
    except InvalidBackup as error:
        raise HTTPException(422, str(error)) from error
    except (OSError, sqlite3.DatabaseError) as error:
        raise HTTPException(409, "Restore could not complete. Check available space and file access.") from error
    return {"restored": True}


class FolderRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    folder: Literal["exports", "backups"]


@router.post("/system/open-folder")
def open_folder(options: FolderRequest, request: Request):
    if os.name != "nt":
        raise HTTPException(501, "Opening Explorer requires Windows.")
    paths = request.app.state.paths
    folder = paths.exports if options.folder == "exports" else paths.backups
    try:
        os.startfile(str(folder), "open")
    except OSError as error:
        raise HTTPException(503, "Windows Explorer could not open the folder.") from error
    return {"opened": options.folder}
