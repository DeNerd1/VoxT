/** Same tables as the Python server (backend/db.py), plus active_calls (live call state
 * must survive the Durable Object hibernating between messages). */
export const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    username       TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name   TEXT NOT NULL,
    password_hash  TEXT NOT NULL,
    password_salt  TEXT NOT NULL,
    password_iter  INTEGER NOT NULL DEFAULT 100000,
    lang           TEXT NOT NULL DEFAULT 'en-US',
    speech_rate    REAL NOT NULL DEFAULT 1.0,
    gemini_key     TEXT NOT NULL DEFAULT '',
    allow_requests INTEGER NOT NULL DEFAULT 1,
    created_at     INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
    token      TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS contacts (
    owner_id   INTEGER NOT NULL,
    contact_id INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (owner_id, contact_id)
);
CREATE INDEX IF NOT EXISTS idx_contacts_contact ON contacts(contact_id);
CREATE TABLE IF NOT EXISTS calls (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    caller_id   INTEGER NOT NULL,
    callee_id   INTEGER NOT NULL,
    caller_lang TEXT NOT NULL,
    callee_lang TEXT NOT NULL,
    status      TEXT NOT NULL,
    started_at  INTEGER NOT NULL,
    answered_at INTEGER,
    ended_at    INTEGER
);
CREATE INDEX IF NOT EXISTS idx_calls_caller ON calls(caller_id, started_at);
CREATE INDEX IF NOT EXISTS idx_calls_callee ON calls(callee_id, started_at);
CREATE TABLE IF NOT EXISTS call_messages (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    call_id    INTEGER NOT NULL,
    sender_id  INTEGER NOT NULL,
    client_id  TEXT NOT NULL,
    text       TEXT NOT NULL,
    lang       TEXT NOT NULL,
    translated TEXT,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_msgs_call ON call_messages(call_id, id);
CREATE TABLE IF NOT EXISTS contact_requests (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    from_id     INTEGER NOT NULL,
    to_id       INTEGER,
    to_username TEXT NOT NULL COLLATE NOCASE,
    hidden      INTEGER NOT NULL DEFAULT 0,
    created_at  INTEGER NOT NULL,
    UNIQUE (from_id, to_username)
);
CREATE INDEX IF NOT EXISTS idx_requests_to ON contact_requests(to_id);
CREATE TABLE IF NOT EXISTS invites (
    code       TEXT PRIMARY KEY,
    owner_id   INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    used_by    INTEGER,
    used_at    INTEGER,
    revoked    INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_invites_owner ON invites(owner_id);
CREATE TABLE IF NOT EXISTS blocks (
    blocker_id INTEGER NOT NULL,
    blocked_id INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (blocker_id, blocked_id)
);
CREATE TABLE IF NOT EXISTS active_calls (
    id            INTEGER PRIMARY KEY,
    caller_id     INTEGER NOT NULL,
    callee_id     INTEGER NOT NULL,
    caller_sid    TEXT NOT NULL,
    callee_sid    TEXT,
    answered      INTEGER NOT NULL DEFAULT 0,
    ring_deadline INTEGER NOT NULL
);
`;
