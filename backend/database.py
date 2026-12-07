from collections.abc import Iterator
from contextlib import closing, contextmanager
from datetime import datetime, timezone
from pathlib import Path
import secrets
import sqlite3

from fastapi import Depends, Request

from .config import Paths


SCHEMA_VERSION = 1
SCHEMA = """
CREATE TABLE IF NOT EXISTS collections (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE,
    color TEXT DEFAULT '#0f766e', description TEXT DEFAULT '', created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS cases (
    id INTEGER PRIMARY KEY AUTOINCREMENT, case_code TEXT NOT NULL UNIQUE,
    collection_id INTEGER REFERENCES collections(id) ON DELETE SET NULL,
    starred INTEGER DEFAULT 0, status TEXT NOT NULL DEFAULT 'in_treatment',
    gender TEXT DEFAULT '', age INTEGER, diagnosis TEXT NOT NULL, cancer_type TEXT DEFAULT '',
    stage TEXT DEFAULT '', pathology TEXT DEFAULT '', biomarkers TEXT DEFAULT '[]',
    ecog_ps INTEGER, diagnosis_date TEXT DEFAULT '', last_followup_date TEXT DEFAULT '',
    tags TEXT DEFAULT '[]', summary TEXT DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS patient_pii (
    case_id INTEGER PRIMARY KEY REFERENCES cases(id) ON DELETE CASCADE,
    patient_name TEXT DEFAULT '', hospital_no TEXT DEFAULT '', contact TEXT DEFAULT '',
    id_last4 TEXT DEFAULT '', updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS regimens (
    id INTEGER PRIMARY KEY AUTOINCREMENT, case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
    line_of_therapy TEXT DEFAULT '一线', category TEXT DEFAULT '靶向治疗', regimen_name TEXT NOT NULL,
    drugs_json TEXT DEFAULT '[]', start_date TEXT NOT NULL, end_date TEXT DEFAULT '',
    cycles INTEGER DEFAULT 1, best_response TEXT DEFAULT '', is_active INTEGER DEFAULT 1,
    stop_reason TEXT DEFAULT '', adverse_events_json TEXT DEFAULT '[]', notes TEXT DEFAULT '',
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS lab_records (
    id INTEGER PRIMARY KEY AUTOINCREMENT, case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
    measured_date TEXT NOT NULL, panel_name TEXT DEFAULT '肿瘤标志物',
    indicator_name TEXT NOT NULL, value_num REAL, value_text TEXT DEFAULT '', unit TEXT DEFAULT '',
    ref_low REAL, ref_high REAL, flag TEXT DEFAULT 'normal', recist TEXT DEFAULT '',
    notes TEXT DEFAULT '', created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS clinical_notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT, case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
    note_date TEXT NOT NULL, note_type TEXT NOT NULL DEFAULT 'progress', title TEXT NOT NULL,
    content TEXT NOT NULL, recist TEXT DEFAULT '', attachment_path TEXT DEFAULT '',
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS indicator_templates (
    id INTEGER PRIMARY KEY AUTOINCREMENT, panel_name TEXT NOT NULL, indicator_name TEXT NOT NULL,
    unit TEXT DEFAULT '', ref_low REAL, ref_high REAL, sort_order INTEGER DEFAULT 0,
    is_builtin INTEGER DEFAULT 1, UNIQUE(panel_name, indicator_name)
);
CREATE TABLE IF NOT EXISTS model_providers (
    id TEXT PRIMARY KEY, display_name TEXT NOT NULL, base_url TEXT NOT NULL,
    api_key TEXT DEFAULT '', model_name TEXT NOT NULL, is_local INTEGER DEFAULT 0,
    is_active INTEGER DEFAULT 0, temperature REAL DEFAULT 0.3, extra_json TEXT DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS agent_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT, session_scope TEXT NOT NULL, role TEXT NOT NULL,
    content TEXT NOT NULL, provider_id TEXT DEFAULT '', model_name TEXT DEFAULT '',
    deidentified_context_preview TEXT DEFAULT '', extracted_payload_json TEXT DEFAULT '',
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS redaction_key (
    id INTEGER PRIMARY KEY CHECK(id = 1), secret BLOB NOT NULL CHECK(length(secret) = 32)
);
CREATE TABLE IF NOT EXISTS redaction_tokens (
    case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
    kind TEXT NOT NULL, width INTEGER NOT NULL CHECK(width > 0), digest BLOB NOT NULL,
    PRIMARY KEY(case_id, kind, width, digest)
);
CREATE INDEX IF NOT EXISTS idx_case_collection ON cases(collection_id);
CREATE INDEX IF NOT EXISTS idx_regimen_case ON regimens(case_id, start_date);
CREATE INDEX IF NOT EXISTS idx_lab_trend ON lab_records(case_id, indicator_name, measured_date);
CREATE INDEX IF NOT EXISTS idx_note_case ON clinical_notes(case_id, note_date);
CREATE INDEX IF NOT EXISTS idx_agent_scope ON agent_messages(session_scope, id);
"""


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="microseconds")


@contextmanager
def data_owner(paths: Paths):
    """Coordinate the DB and attachments across separately launched server processes."""
    for directory in (paths.data, paths.runtime):
        paths.check_path(directory)
        directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    lock = paths.runtime / "instance.lock"
    paths.check_path(lock)
    # A separate SQLite lock file supplies a crash-released, portable OS lock;
    # it never takes a lock on the clinical database or enters its backups.
    with closing(sqlite3.connect(lock, timeout=0)) as owner:
        try:
            owner.execute("BEGIN EXCLUSIVE")
        except sqlite3.OperationalError as exc:
            if exc.sqlite_errorcode in (sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED):
                raise RuntimeError("Another OncoVault server is using this data directory") from exc
            raise
        yield


def connect(db_path: Path) -> sqlite3.Connection:
    conn = sqlite3.connect(db_path, timeout=15, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys=ON")
    conn.execute("PRAGMA trusted_schema=OFF")
    if conn.execute("PRAGMA journal_mode").fetchone()[0] != "wal":
        conn.execute("PRAGMA journal_mode=WAL")
    return conn


def rebuild_pii_index(conn: sqlite3.Connection) -> None:
    """Migration/restore only, inside the database owner's write transaction."""
    from .deidentify import index_case_pii
    for row in conn.execute("SELECT case_id,patient_name,hospital_no,contact,id_last4 FROM patient_pii"):
        index_case_pii(conn, row["case_id"], dict(row))


def init_db(conn: sqlite3.Connection) -> None:
    version = conn.execute("PRAGMA user_version").fetchone()[0]
    if version > SCHEMA_VERSION:
        raise RuntimeError("This database requires a newer version of OncoVault")
    with conn:
        conn.executescript("BEGIN IMMEDIATE;\n" + SCHEMA)
        columns = {row["name"] for row in conn.execute("PRAGMA table_info(patient_pii)")}
        if "id_last4" not in columns:
            conn.execute("ALTER TABLE patient_pii ADD COLUMN id_last4 TEXT DEFAULT ''")
        conn.execute("INSERT OR IGNORE INTO redaction_key VALUES (1, ?)", (secrets.token_bytes(32),))
        rebuild_pii_index(conn)
        conn.execute(f"PRAGMA user_version={SCHEMA_VERSION}")


def get_db(request: Request) -> Iterator[sqlite3.Connection]:
    conn = connect(request.app.state.paths.db)
    try:
        with conn:
            yield conn
    finally:
        conn.close()


def get_research_db(conn: sqlite3.Connection = Depends(get_db)) -> sqlite3.Connection:
    # SQLite enforces the boundary even if a future caller introduces a JOIN or a view.
    def authorize(action, table, column, database, trigger):
        if action == sqlite3.SQLITE_READ and (table or "").lower() == "patient_pii":
            return sqlite3.SQLITE_DENY
        return sqlite3.SQLITE_OK
    conn.set_authorizer(authorize)
    return conn
