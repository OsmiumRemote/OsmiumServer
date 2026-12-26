PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS feedback_people (
    uid TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL UNIQUE REFERENCES users(id),
    display_name TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS feedback_sessions (
    sid TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    grant_data TEXT NOT NULL,
    draft TEXT,
    draft_until INTEGER NOT NULL,
    expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS feedback_sessions_expiry ON feedback_sessions(expires);
CREATE TABLE IF NOT EXISTS feedback_topics (
    topic INTEGER PRIMARY KEY REFERENCES discussions(id) ON DELETE CASCADE,
    platform TEXT NOT NULL,
    version TEXT NOT NULL,
    state TEXT NOT NULL,
    updated INTEGER NOT NULL,
    diagnostics TEXT,
    purge_at INTEGER
);
CREATE INDEX IF NOT EXISTS feedback_topics_order ON feedback_topics(updated DESC,topic DESC);
CREATE TABLE IF NOT EXISTS feedback_changes (
    id INTEGER PRIMARY KEY,
    topic INTEGER NOT NULL REFERENCES feedback_topics(topic) ON DELETE CASCADE,
    actor INTEGER NOT NULL REFERENCES users(id),
    state TEXT NOT NULL,
    created INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS feedback_change_topic ON feedback_changes(topic, id);
CREATE TABLE IF NOT EXISTS feedback_stars (
    user_id INTEGER NOT NULL REFERENCES users(id),
    topic INTEGER NOT NULL REFERENCES feedback_topics(topic) ON DELETE CASCADE,
    PRIMARY KEY (user_id,topic)
);
CREATE TABLE IF NOT EXISTS feedback_supplements (
    post INTEGER PRIMARY KEY REFERENCES posts(id) ON DELETE CASCADE,
    diagnostics TEXT,
    purge_at INTEGER
);
CREATE INDEX IF NOT EXISTS feedback_supplement_expiry ON feedback_supplements(purge_at);
CREATE TABLE IF NOT EXISTS feedback_staff_posts (
    post INTEGER PRIMARY KEY REFERENCES posts(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS feedback_notifications (
    post INTEGER PRIMARY KEY REFERENCES posts(id) ON DELETE CASCADE,
    topic INTEGER NOT NULL REFERENCES feedback_topics(topic) ON DELETE CASCADE,
    recipient TEXT NOT NULL,
    author TEXT NOT NULL,
    due INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS feedback_mail_due ON feedback_notifications(due);
CREATE TABLE IF NOT EXISTS feedback_counters (
    bucket TEXT PRIMARY KEY,
    hits INTEGER NOT NULL,
    expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS feedback_sync (
    key TEXT PRIMARY KEY,
    value INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS feedback_submissions (
    nonce TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    result TEXT NOT NULL,
    expires INTEGER NOT NULL
);
