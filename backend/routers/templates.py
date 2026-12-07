from sqlite3 import Connection

from fastapi import APIRouter, Depends, Response

from ..database import get_db
from ..schemas import RecordId, TemplateCreate
from .records import decode, fetch, insert, write_db

router = APIRouter()


@router.get("/templates")
def list_templates(panel_name: str | None = None, conn: Connection = Depends(get_db)):
    query = "SELECT * FROM indicator_templates"
    params = ()
    if panel_name is not None:
        query += " WHERE panel_name = ?"
        params = (panel_name,)
    return [decode(row) for row in conn.execute(
        query + " ORDER BY panel_name, sort_order, id", params
    )]


@router.post("/templates", status_code=201)
def add_template(body: TemplateCreate, conn: Connection = Depends(write_db)):
    return insert(conn, "indicator_templates", {**body.model_dump(), "is_builtin": 0})


@router.delete("/templates/{template_id}", status_code=204)
def delete_template(template_id: RecordId, conn: Connection = Depends(write_db)):
    fetch(conn, "indicator_templates", template_id)
    conn.execute("DELETE FROM indicator_templates WHERE id = ?", (template_id,))
    return Response(status_code=204)
