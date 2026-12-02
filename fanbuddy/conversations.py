import sqlite3
from contextlib import closing
from pathlib import Path

from fastapi import HTTPException

CACHE = Path(__file__).resolve().parent / "cache"
CACHE.mkdir(exist_ok=True)
DATABASE = CACHE / "fanbuddy.sqlite3"

ENTRY_FIELDS = "id, prompt, reply, COALESCE(thread_id, id) AS thread_id"
THREAD_FILTER = "(id = ? OR thread_id = ?)"


def connect():
    connection = sqlite3.connect(DATABASE)
    connection.row_factory = sqlite3.Row
    return connection


def initialize_storage():
    with closing(connect()) as connection, connection:
        connection.execute("BEGIN IMMEDIATE")
        connection.execute(
            "CREATE TABLE IF NOT EXISTS history "
            "(id INTEGER PRIMARY KEY, prompt TEXT NOT NULL, reply TEXT NOT NULL, thread_id INTEGER)"
        )
        columns = {column["name"] for column in connection.execute("PRAGMA table_info(history)")}
        if "thread_id" not in columns:
            connection.execute("ALTER TABLE history ADD COLUMN thread_id INTEGER")
        if "title" not in columns:
            connection.execute("ALTER TABLE history ADD COLUMN title TEXT")
        if "updated_at" not in columns:
            connection.execute("ALTER TABLE history ADD COLUMN updated_at TEXT")
        connection.execute("CREATE INDEX IF NOT EXISTS history_thread ON history(thread_id)")
        connection.execute(
            "CREATE TABLE IF NOT EXISTS history_sequence (singleton INTEGER PRIMARY KEY, last_id INTEGER NOT NULL)"
        )
        connection.execute(
            "INSERT OR IGNORE INTO history_sequence SELECT 1, COALESCE(MAX(id), 0) FROM history"
        )


initialize_storage()


def history():
    with closing(connect()) as connection:
        return [dict(row) for row in connection.execute(
            f"SELECT {ENTRY_FIELDS} FROM history AS root WHERE root.thread_id IS NULL "
            "ORDER BY COALESCE((SELECT MAX(turn.id) FROM history AS turn "
            "WHERE turn.thread_id = root.id), root.id) DESC LIMIT 30"
        )]


def summaries():
    with closing(connect()) as connection:
        return [dict(row) for row in connection.execute(
            "SELECT root.id AS thread_id, root.prompt, root.title, root.updated_at "
            "FROM history AS root WHERE root.thread_id IS NULL "
            "ORDER BY COALESCE((SELECT MAX(turn.id) FROM history AS turn "
            "WHERE turn.thread_id = root.id), root.id) DESC"
        )]


def rename_thread(thread_id: int, title: str):
    with closing(connect()) as connection, connection:
        updated = connection.execute(
            "UPDATE history SET title = ? WHERE id = ? AND thread_id IS NULL",
            (title, thread_id),
        )
        if not updated.rowcount:
            raise HTTPException(404, "找不到这段会话。")


def thread_history(thread_id: int):
    with closing(connect()) as connection:
        rows = connection.execute(
            f"SELECT {ENTRY_FIELDS} FROM history WHERE {THREAD_FILTER} ORDER BY id",
            (thread_id, thread_id),
        ).fetchall()
    if not rows or rows[0]["thread_id"] != thread_id:
        raise HTTPException(404, "找不到这段会话。")
    return [dict(row) for row in rows]


def delete_thread(thread_id: int):
    with closing(connect()) as connection, connection:
        deleted = connection.execute(
            "DELETE FROM history WHERE thread_id = ? OR (id = ? AND thread_id IS NULL)",
            (thread_id, thread_id),
        )
        if not deleted.rowcount:
            raise HTTPException(404, "找不到这段会话。")


def recent_turns(thread_id):
    recent = []
    with closing(connect()) as connection:
        if thread_id is not None:
            root = connection.execute(
                "SELECT id FROM history WHERE id = ? AND thread_id IS NULL", (thread_id,)
            ).fetchone()
            if root is None:
                raise HTTPException(404, "找不到这段会话。")
            recent = connection.execute(
                f"SELECT id, prompt, reply FROM history WHERE {THREAD_FILTER} "
                "ORDER BY id DESC LIMIT 12", (thread_id, thread_id),
            ).fetchall()

    return recent


def save_turn(prompt, reply, thread_id, recent):
    with closing(connect()) as connection, connection:
        connection.execute("BEGIN IMMEDIATE")
        if recent:
            latest = connection.execute(
                f"SELECT MAX(id) FROM history WHERE {THREAD_FILTER}", (thread_id, thread_id)
            ).fetchone()[0]
            if latest != recent[0]["id"]:
                raise HTTPException(409, "会话已有新回复，请刷新后重试。")
        connection.execute("UPDATE history_sequence SET last_id = last_id + 1 WHERE singleton = 1")
        entry_id = connection.execute("SELECT last_id FROM history_sequence WHERE singleton = 1").fetchone()[0]
        connection.execute(
            "INSERT INTO history (id, prompt, reply, thread_id) VALUES (?, ?, ?, ?)",
            (entry_id, prompt, reply, thread_id),
        )
        connection.execute(
            "UPDATE history SET updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?",
            (thread_id or entry_id,),
        )
        return {"id": entry_id, "prompt": prompt, "reply": reply,
                "thread_id": thread_id or entry_id}
