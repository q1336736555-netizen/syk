"""Clinical row operations. Table/column identifiers come from router code or schemas."""

import json
import sqlite3

from fastapi import Depends, HTTPException
from pydantic import ValidationError

from ..database import get_db


def read_db(conn: sqlite3.Connection = Depends(get_db)):
    if not conn.in_transaction:
        conn.execute("BEGIN")
    return conn


def write_db(conn: sqlite3.Connection = Depends(get_db, scope="function")):
    # Acquire the writer slot before reading fields for a partial update.
    if not conn.in_transaction:
        conn.execute("BEGIN IMMEDIATE")
    return conn


def decode(row):
    values = dict(row)
    for key in ("tags", "biomarkers", "drugs_json", "adverse_events_json"):
        if key in values:
            values[key] = json.loads(values[key] or "[]")
    for key in ("starred", "is_active", "is_builtin"):
        if key in values:
            values[key] = bool(values[key])
    return values


def bind(value):
    return json.dumps(value, ensure_ascii=False) if isinstance(value, (dict, list)) else value


def fetch(conn, table, record_id):
    row = conn.execute(f"SELECT * FROM {table} WHERE id = ?", (record_id,)).fetchone()
    if row is None:
        raise HTTPException(404, "Record not found")
    return decode(row)


def insert(conn, table, values):
    placeholders = ", ".join("?" for _ in values)
    cursor = execute_write(conn,
        f"INSERT INTO {table} ({', '.join(values)}) VALUES ({placeholders})",
        [bind(value) for value in values.values()],
    )
    return fetch(conn, table, cursor.lastrowid)


def update(conn, table, record_id, values):
    if values:
        columns = ", ".join(f"{key} = ?" for key in values)
        execute_write(conn,
            f"UPDATE {table} SET {columns} WHERE id = ?",
            [*(bind(value) for value in values.values()), record_id],
        )
    return fetch(conn, table, record_id)


def execute_write(conn, query, params):
    try:
        return conn.execute(query, params)
    except sqlite3.IntegrityError as exc:
        if exc.sqlite_errorname == "SQLITE_CONSTRAINT_FOREIGNKEY":
            raise HTTPException(422, "Referenced record does not exist") from exc
        raise HTTPException(409, "Record conflicts with existing clinical data") from exc


def merged(model, current, changes):
    values = {key: current[key] for key in model.model_fields if key in current}
    try:
        return model.model_validate({**values, **changes})
    except ValidationError as exc:
        raise HTTPException(422, exc.errors()[0]["msg"]) from exc
