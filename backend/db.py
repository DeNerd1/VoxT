"""SQLite storage. One small file: data/voxt.db (created automatically)."""
from __future__ import annotations
import sqlite3
import time
from pathlib import Path

SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name  TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    password_salt TEXT NOT NULL,
    lang          TEXT NOT NULL DEFAULT 'en-US',
    speech_rate   REAL NOT NULL DEFAULT 1.0,
    gemini_key    TEXT NOT NULL DEFAULT '',
    created_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
    token      TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS contacts (
    owner_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    contact_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (owner_id, contact_id)
);
CREATE INDEX IF NOT EXISTS idx_contacts_contact ON contacts(contact_id);

CREATE TABLE IF NOT EXISTS calls (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    caller_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    callee_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    caller_lang TEXT NOT NULL,
    callee_lang TEXT NOT NULL,
    status      TEXT NOT NULL,   -- ringing | answered | ended | missed | declined | cancelled | failed
    started_at  INTEGER NOT NULL,
    answered_at INTEGER,
    ended_at    INTEGER
);
CREATE INDEX IF NOT EXISTS idx_calls_caller ON calls(caller_id, started_at);
CREATE INDEX IF NOT EXISTS idx_calls_callee ON calls(callee_id, started_at);

CREATE TABLE IF NOT EXISTS call_messages (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    call_id    INTEGER NOT NULL REFERENCES calls(id) ON DELETE CASCADE,
    sender_id  INTEGER NOT NULL,
    client_id  TEXT NOT NULL,
    text       TEXT NOT NULL,
    lang       TEXT NOT NULL,
    translated TEXT,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_msgs_call ON call_messages(call_id, id);

-- Contacts are mutual: an accepted connection stores a row in each direction.
CREATE TABLE IF NOT EXISTS contact_requests (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    from_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    to_id       INTEGER REFERENCES users(id) ON DELETE CASCADE,  -- NULL if no such user
    to_username TEXT NOT NULL COLLATE NOCASE,                    -- what the sender typed
    hidden      INTEGER NOT NULL DEFAULT 0,  -- 1: never shown to the receiver (no such user,
                                             -- requests off, blocked, or declined)
    created_at  INTEGER NOT NULL,
    UNIQUE (from_id, to_username)
);
CREATE INDEX IF NOT EXISTS idx_requests_to ON contact_requests(to_id);

CREATE TABLE IF NOT EXISTS invites (
    code       TEXT PRIMARY KEY,
    owner_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    used_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
    used_at    INTEGER,
    revoked    INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_invites_owner ON invites(owner_id);

CREATE TABLE IF NOT EXISTS blocks (
    blocker_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    blocked_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (blocker_id, blocked_id)
);
"""

SCHEMA_VERSION = 2


def migrate(conn) -> None:
    version = conn.execute("PRAGMA user_version").fetchone()[0]
    cols = {r[1] for r in conn.execute("PRAGMA table_info(users)")}
    if "allow_requests" not in cols:
        conn.execute("ALTER TABLE users ADD COLUMN allow_requests INTEGER NOT NULL DEFAULT 1")
    if version < 2:
        # Version 1 let anyone add anyone. Keep only connections both people made;
        # one-way adds become pending requests the other person can accept.
        t = now()
        conn.execute(
            "INSERT OR IGNORE INTO contact_requests (from_id, to_id, to_username, created_at) "
            "SELECT c.owner_id, c.contact_id, u.username, c.created_at FROM contacts c JOIN users u ON u.id = c.contact_id "
            "WHERE NOT EXISTS (SELECT 1 FROM contacts r WHERE r.owner_id = c.contact_id AND r.contact_id = c.owner_id)")
        conn.execute(
            "DELETE FROM contacts WHERE NOT EXISTS "
            "(SELECT 1 FROM contacts r WHERE r.owner_id = contacts.contact_id AND r.contact_id = contacts.owner_id)")
    conn.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")
    conn.execute("DELETE FROM invites WHERE expires_at < ? AND used_by IS NULL", (now() - 30 * 86400,))


def now() -> int:
    return int(time.time())


class Database:
    def __init__(self, path: Path):
        path.parent.mkdir(parents=True, exist_ok=True)
        self.conn = sqlite3.connect(path, check_same_thread=False, isolation_level=None)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA foreign_keys = ON")
        self.conn.execute("PRAGMA journal_mode = WAL")
        self.conn.executescript(SCHEMA)
        migrate(self.conn)
        # Calls left "ringing"/"answered" by a server restart can never finish now.
        self.conn.execute(
            "UPDATE calls SET status = CASE status WHEN 'answered' THEN 'ended' ELSE 'failed' END, "
            "ended_at = COALESCE(ended_at, ?) WHERE status IN ('ringing', 'answered')", (now(),))
        self.conn.execute("DELETE FROM sessions WHERE expires_at < ?", (now(),))

    def one(self, sql, args=()):
        row = self.conn.execute(sql, args).fetchone()
        return dict(row) if row else None

    def all(self, sql, args=()):
        return [dict(r) for r in self.conn.execute(sql, args).fetchall()]

    def run(self, sql, args=()):
        cur = self.conn.execute(sql, args)
        return cur.lastrowid, cur.rowcount
