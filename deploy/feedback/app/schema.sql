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
CREATE TABLE IF NOT EXISTS feedback_suggestions (
    topic INTEGER PRIMARY KEY REFERENCES feedback_topics(topic) ON DELETE CASCADE,
    category TEXT NOT NULL CHECK(category IN ('feature','improvement'))
);
CREATE INDEX IF NOT EXISTS feedback_suggestions_category ON feedback_suggestions(category,topic DESC);
CREATE TABLE IF NOT EXISTS feedback_featured (
    topic INTEGER PRIMARY KEY REFERENCES feedback_topics(topic) ON DELETE CASCADE,
    actor INTEGER NOT NULL REFERENCES users(id),
    created INTEGER NOT NULL,
    archived INTEGER
);
CREATE INDEX IF NOT EXISTS feedback_featured_order ON feedback_featured(created DESC,topic DESC);
CREATE TABLE IF NOT EXISTS feedback_suspensions (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    actor INTEGER NOT NULL REFERENCES users(id),
    created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS feedback_mentions (
    post INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    topic INTEGER NOT NULL REFERENCES feedback_topics(topic) ON DELETE CASCADE,
    recipient INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created INTEGER NOT NULL,
    due INTEGER,
    attempts INTEGER NOT NULL DEFAULT 0,
    day INTEGER,
    notified INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(post,recipient)
);
CREATE INDEX IF NOT EXISTS feedback_mentions_recipient ON feedback_mentions(recipient,post DESC);
CREATE INDEX IF NOT EXISTS feedback_mentions_due ON feedback_mentions(due) WHERE due IS NOT NULL;
CREATE TABLE IF NOT EXISTS feedback_doc_refs (
    post INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    slug TEXT NOT NULL,
    PRIMARY KEY(post,slug)
);
CREATE INDEX IF NOT EXISTS feedback_doc_backlinks ON feedback_doc_refs(slug,post DESC);
CREATE VIRTUAL TABLE IF NOT EXISTS feedback_search USING fts5(title,body,tokenize='trigram');
CREATE TRIGGER IF NOT EXISTS feedback_search_removed AFTER DELETE ON feedback_topics
BEGIN
    DELETE FROM feedback_search WHERE rowid=OLD.topic;
END;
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
CREATE TABLE IF NOT EXISTS feedback_log_objects (
    id TEXT PRIMARY KEY,
    parts INTEGER NOT NULL CHECK(parts BETWEEN 1 AND 4),
    expires INTEGER NOT NULL,
    sid TEXT REFERENCES feedback_sessions(sid) ON DELETE CASCADE,
    topic INTEGER REFERENCES feedback_topics(topic) ON DELETE CASCADE,
    post INTEGER REFERENCES feedback_supplements(post) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS feedback_logs_expiry ON feedback_log_objects(expires);
CREATE INDEX IF NOT EXISTS feedback_logs_session ON feedback_log_objects(sid);
CREATE INDEX IF NOT EXISTS feedback_logs_topic ON feedback_log_objects(topic);
CREATE INDEX IF NOT EXISTS feedback_logs_post ON feedback_log_objects(post);
CREATE TABLE IF NOT EXISTS feedback_log_removals (
    id TEXT PRIMARY KEY,
    parts INTEGER NOT NULL,
    due INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS feedback_log_removals_due ON feedback_log_removals(due);
CREATE TRIGGER IF NOT EXISTS feedback_logs_deleted AFTER DELETE ON feedback_log_objects
BEGIN
    INSERT OR IGNORE INTO feedback_log_removals(id,parts) VALUES(OLD.id,OLD.parts);
END;
CREATE TABLE IF NOT EXISTS feedback_reply_links (
    post INTEGER PRIMARY KEY REFERENCES posts(id) ON DELETE CASCADE,
    topic INTEGER NOT NULL REFERENCES feedback_topics(topic) ON DELETE CASCADE,
    parent INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    CHECK (parent < post)
);
CREATE INDEX IF NOT EXISTS feedback_reply_children ON feedback_reply_links(parent,topic,post);
CREATE INDEX IF NOT EXISTS feedback_reply_topic ON feedback_reply_links(topic);
CREATE TABLE IF NOT EXISTS feedback_reactions (
    post INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    topic INTEGER NOT NULL REFERENCES feedback_topics(topic) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK(kind IN ('like','dislike','laugh','celebrate','confused','heart','rocket','eyes','clown')),
    PRIMARY KEY (post,kind,user_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS feedback_reaction_users ON feedback_reactions(user_id);
CREATE INDEX IF NOT EXISTS feedback_reaction_topic ON feedback_reactions(topic,post,kind);
CREATE TABLE IF NOT EXISTS feedback_staff_posts (
    post INTEGER PRIMARY KEY REFERENCES posts(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS feedback_github (
    post INTEGER PRIMARY KEY REFERENCES posts(id) ON DELETE CASCADE,
    url TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    thumbnail TEXT
);
CREATE TABLE IF NOT EXISTS feedback_github_links (
    post INTEGER NOT NULL REFERENCES feedback_github(post) ON DELETE CASCADE,
    position INTEGER NOT NULL CHECK(position BETWEEN 1 AND 4),
    url TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    thumbnail TEXT,
    PRIMARY KEY(post,position)
);
CREATE TABLE IF NOT EXISTS feedback_images (
    id TEXT PRIMARY KEY,
    owner INTEGER NOT NULL REFERENCES users(id),
    sid TEXT,
    post INTEGER REFERENCES posts(id) ON DELETE CASCADE,
    position INTEGER NOT NULL DEFAULT 0,
    state TEXT NOT NULL CHECK(state IN ('draft','pending','approved','rejected','unavailable')),
    payload TEXT,
    bytes INTEGER NOT NULL,
    created INTEGER NOT NULL,
    due INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS feedback_images_post ON feedback_images(post,position);
CREATE INDEX IF NOT EXISTS feedback_images_staging ON feedback_images(owner,created) WHERE payload IS NOT NULL;
CREATE INDEX IF NOT EXISTS feedback_images_due ON feedback_images(state,due) WHERE payload IS NOT NULL;
CREATE TABLE IF NOT EXISTS feedback_image_removals (
    id TEXT PRIMARY KEY,
    due INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS feedback_image_removals_due ON feedback_image_removals(due);
CREATE TRIGGER IF NOT EXISTS feedback_images_deleted AFTER DELETE ON feedback_images
WHEN OLD.state IN ('pending','approved','unavailable')
BEGIN
    INSERT OR IGNORE INTO feedback_image_removals(id) VALUES(OLD.id);
END;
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
