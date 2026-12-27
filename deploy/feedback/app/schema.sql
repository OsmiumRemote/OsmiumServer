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
CREATE TABLE IF NOT EXISTS feedback_git_links (
    id TEXT PRIMARY KEY,
    topic INTEGER NOT NULL REFERENCES feedback_topics(topic) ON DELETE CASCADE,
    actor INTEGER NOT NULL REFERENCES users(id),
    reviewer INTEGER REFERENCES users(id),
    kind TEXT NOT NULL CHECK(kind IN ('issue','pull')),
    automatic INTEGER NOT NULL CHECK(automatic IN (0,1)),
    number INTEGER,
    remote_id INTEGER,
    status TEXT NOT NULL CHECK(status IN ('requested','queued','active','failed')),
    title TEXT,
    remote_state TEXT CHECK(remote_state IN ('open','draft','closed','merged')),
    created INTEGER NOT NULL,
    checked INTEGER,
    refreshed INTEGER,
    remote_stamp INTEGER,
    due INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,
    failure TEXT,
    lease TEXT,
    lease_until INTEGER NOT NULL DEFAULT 0,
    CHECK(number BETWEEN 1 AND 2147483647 OR (number IS NULL AND automatic=1 AND kind='issue')),
    UNIQUE(topic,number)
);
CREATE UNIQUE INDEX IF NOT EXISTS feedback_git_auto ON feedback_git_links(topic) WHERE automatic=1;
CREATE INDEX IF NOT EXISTS feedback_git_due ON feedback_git_links(status,due,lease_until);
CREATE INDEX IF NOT EXISTS feedback_git_remote ON feedback_git_links(number);
CREATE INDEX IF NOT EXISTS feedback_git_primary_issue ON feedback_git_links(topic,automatic DESC,created,id)
    WHERE kind='issue' AND remote_id IS NOT NULL;
CREATE VIEW IF NOT EXISTS feedback_git_numbers AS
    SELECT topic,number FROM feedback_git_links AS l
    WHERE l.kind='issue' AND l.remote_id IS NOT NULL AND l.id=(
        SELECT chosen.id FROM feedback_git_links AS chosen
        WHERE chosen.topic=l.topic AND chosen.kind='issue' AND chosen.remote_id IS NOT NULL
        ORDER BY chosen.automatic DESC,chosen.created,chosen.id LIMIT 1
    );
CREATE TABLE IF NOT EXISTS feedback_git_origins (
    id TEXT PRIMARY KEY CHECK(length(id)=32),
    topic INTEGER NOT NULL,
    owner INTEGER NOT NULL,
    first_post INTEGER NOT NULL,
    created INTEGER NOT NULL,
    started INTEGER,
    number INTEGER UNIQUE,
    remote_id INTEGER UNIQUE,
    CHECK((number IS NULL)=(remote_id IS NULL))
);
CREATE INDEX IF NOT EXISTS feedback_git_origin_owner ON feedback_git_origins(owner,topic,first_post);
CREATE TABLE IF NOT EXISTS feedback_git_cleanup (
    id TEXT PRIMARY KEY REFERENCES feedback_git_origins(id),
    created INTEGER NOT NULL,
    due INTEGER NOT NULL DEFAULT 0,
    lease TEXT,
    lease_until INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,
    failure TEXT,
    done INTEGER
);
CREATE INDEX IF NOT EXISTS feedback_git_cleanup_due ON feedback_git_cleanup(due,lease_until) WHERE done IS NULL;
CREATE TABLE IF NOT EXISTS feedback_git_labels (
    link TEXT PRIMARY KEY REFERENCES feedback_git_links(id) ON DELETE CASCADE,
    labels TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS feedback_git_progress (
    link TEXT PRIMARY KEY REFERENCES feedback_git_links(id) ON DELETE CASCADE,
    done INTEGER NOT NULL,
    total INTEGER NOT NULL,
    milestone TEXT,
    assigned INTEGER NOT NULL,
    CHECK(done>=0 AND total>=done AND assigned IN (0,1))
);
CREATE TABLE IF NOT EXISTS feedback_git_messages (
    id INTEGER PRIMARY KEY,
    link TEXT NOT NULL REFERENCES feedback_git_links(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK(kind IN ('comment','review','line','description')),
    remote_id INTEGER NOT NULL,
    author TEXT NOT NULL,
    body TEXT NOT NULL,
    created INTEGER NOT NULL,
    updated INTEGER NOT NULL,
    seen TEXT NOT NULL,
    UNIQUE(link,kind,remote_id)
);
CREATE INDEX IF NOT EXISTS feedback_git_thread ON feedback_git_messages(link,created DESC,id DESC);
CREATE TABLE IF NOT EXISTS feedback_git_reactions (
    message INTEGER NOT NULL REFERENCES feedback_git_messages(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK(kind IN ('like','dislike','laugh','celebrate','confused','heart','rocket','eyes','clown')),
    PRIMARY KEY(message,kind,user_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS feedback_git_reactors ON feedback_git_reactions(user_id);
CREATE TABLE IF NOT EXISTS feedback_git_counts (
    link TEXT NOT NULL REFERENCES feedback_git_links(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK(kind IN ('description','comment','line')),
    remote_id INTEGER NOT NULL CHECK(remote_id>0),
    totals TEXT NOT NULL,
    seen TEXT NOT NULL,
    PRIMARY KEY(link,kind,remote_id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS feedback_git_votes (
    link TEXT NOT NULL REFERENCES feedback_git_links(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK(kind IN ('description','comment')),
    remote_id INTEGER NOT NULL CHECK(remote_id>0),
    emoji TEXT NOT NULL CHECK(emoji IN ('like','dislike','laugh','celebrate','confused','heart','rocket','eyes')),
    wanted INTEGER NOT NULL CHECK(wanted IN (0,1)),
    reaction INTEGER CHECK(reaction>0),
    revision TEXT NOT NULL,
    due INTEGER,
    attempts INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(link,kind,remote_id,emoji)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS feedback_git_votes_due ON feedback_git_votes(due,link) WHERE due IS NOT NULL;
CREATE TABLE IF NOT EXISTS feedback_git_outbox (
    id TEXT PRIMARY KEY,
    link TEXT NOT NULL REFERENCES feedback_git_links(id) ON DELETE CASCADE,
    post INTEGER REFERENCES posts(id) ON DELETE CASCADE,
    change_id INTEGER REFERENCES feedback_changes(id) ON DELETE CASCADE,
    reply INTEGER REFERENCES feedback_git_messages(id) ON DELETE SET NULL,
    created INTEGER NOT NULL,
    CHECK((post IS NULL) <> (change_id IS NULL)),
    UNIQUE(link,post),
    UNIQUE(link,change_id)
);
CREATE INDEX IF NOT EXISTS feedback_git_pending ON feedback_git_outbox(link,created);
CREATE INDEX IF NOT EXISTS feedback_git_post_pending ON feedback_git_outbox(post) WHERE post IS NOT NULL;
CREATE INDEX IF NOT EXISTS feedback_git_pending_replies ON feedback_git_outbox(link,created) WHERE post IS NOT NULL;
CREATE TABLE IF NOT EXISTS feedback_git_receipts (
    link TEXT NOT NULL REFERENCES feedback_git_links(id) ON DELETE CASCADE,
    post INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    reply INTEGER REFERENCES feedback_git_messages(id) ON DELETE SET NULL,
    comment INTEGER NOT NULL CHECK(comment>0),
    PRIMARY KEY (link,post),
    UNIQUE (link,comment)
);
CREATE INDEX IF NOT EXISTS feedback_git_receipts_post ON feedback_git_receipts(post);
CREATE TABLE IF NOT EXISTS feedback_git_comment_cleanup (
    id TEXT PRIMARY KEY CHECK(length(id)=32),
    link TEXT NOT NULL,
    topic INTEGER NOT NULL,
    post INTEGER NOT NULL,
    number INTEGER NOT NULL CHECK(number BETWEEN 1 AND 2147483647),
    kind TEXT NOT NULL CHECK(kind IN ('issue','pull')),
    remote_id INTEGER NOT NULL CHECK(remote_id>0),
    comment INTEGER UNIQUE CHECK(comment>0),
    created INTEGER NOT NULL,
    legacy INTEGER NOT NULL DEFAULT 0 CHECK(legacy IN (0,1)),
    requested INTEGER,
    due INTEGER,
    lease TEXT,
    lease_until INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,
    failure TEXT,
    done INTEGER,
    UNIQUE(link,post)
);
CREATE INDEX IF NOT EXISTS feedback_git_comment_due ON feedback_git_comment_cleanup(due,lease_until) WHERE done IS NULL;
CREATE INDEX IF NOT EXISTS feedback_git_comment_post ON feedback_git_comment_cleanup(topic,post);
CREATE TRIGGER IF NOT EXISTS feedback_git_remove_comment BEFORE DELETE ON posts
WHEN OLD.type='comment' AND OLD.number>1
BEGIN
    UPDATE feedback_git_comment_cleanup SET requested=unixepoch(),due=0
        WHERE topic=OLD.discussion_id AND post=OLD.id AND requested IS NULL AND done IS NULL;
END;
CREATE TABLE IF NOT EXISTS feedback_git_transitions (
    change_id INTEGER PRIMARY KEY REFERENCES feedback_changes(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    number INTEGER NOT NULL,
    remote_state TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS feedback_git_tokens (
    id TEXT PRIMARY KEY,
    expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS feedback_git_expiry ON feedback_git_tokens(expires);
CREATE TABLE IF NOT EXISTS feedback_git_imports (
    topic INTEGER PRIMARY KEY REFERENCES feedback_topics(topic) ON DELETE CASCADE,
    link TEXT NOT NULL UNIQUE REFERENCES feedback_git_links(id) ON DELETE CASCADE,
    remote_id INTEGER NOT NULL UNIQUE,
    number INTEGER NOT NULL UNIQUE,
    author TEXT NOT NULL,
    body TEXT NOT NULL,
    remote_stamp INTEGER NOT NULL,
    checked INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS feedback_git_absences (
    remote_id INTEGER PRIMARY KEY,
    number INTEGER NOT NULL,
    first_seen INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS feedback_git_snapshots (
    remote_id INTEGER PRIMARY KEY,
    digest TEXT NOT NULL CHECK(length(digest)=64)
);
CREATE TABLE IF NOT EXISTS feedback_git_people (
    github_id INTEGER PRIMARY KEY CHECK(github_id>0),
    login TEXT NOT NULL,
    name TEXT,
    avatar TEXT,
    refresh INTEGER NOT NULL DEFAULT 0,
    expires INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS feedback_git_people_refresh ON feedback_git_people(refresh);
CREATE TABLE IF NOT EXISTS feedback_git_authors (
    link TEXT NOT NULL REFERENCES feedback_git_links(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK(kind IN ('description','comment','line','review')),
    remote_id INTEGER NOT NULL,
    github_id INTEGER NOT NULL REFERENCES feedback_git_people(github_id),
    PRIMARY KEY(link,kind,remote_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS feedback_git_authors_people ON feedback_git_authors(github_id);
CREATE TRIGGER IF NOT EXISTS feedback_git_remove_author AFTER DELETE ON feedback_git_messages
BEGIN
    DELETE FROM feedback_git_authors WHERE link=OLD.link AND kind=OLD.kind AND remote_id=OLD.remote_id;
END;
CREATE TABLE IF NOT EXISTS feedback_git_excluded (
    remote_id INTEGER PRIMARY KEY,
    created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS feedback_git_deliveries (
    delivery TEXT PRIMARY KEY,
    digest TEXT NOT NULL UNIQUE,
    event TEXT NOT NULL,
    created INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS feedback_git_delivered ON feedback_git_deliveries(created);
CREATE TABLE IF NOT EXISTS feedback_git_retired_comments (
    remote_id INTEGER PRIMARY KEY,
    created INTEGER NOT NULL
);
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
CREATE TABLE IF NOT EXISTS feedback_files (
    id TEXT PRIMARY KEY,
    owner INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    sid TEXT,
    post INTEGER REFERENCES posts(id) ON DELETE CASCADE,
    position INTEGER NOT NULL DEFAULT 0,
    name TEXT NOT NULL,
    bytes INTEGER NOT NULL CHECK(bytes BETWEEN 1 AND 30000000),
    parts INTEGER NOT NULL CHECK(parts BETWEEN 1 AND 10),
    received INTEGER NOT NULL DEFAULT 0 CHECK(received BETWEEN 0 AND parts),
    checksums TEXT NOT NULL DEFAULT '[]',
    risky INTEGER NOT NULL DEFAULT 0,
    created INTEGER NOT NULL,
    busy_until INTEGER NOT NULL DEFAULT 0,
    expires INTEGER
);
CREATE INDEX IF NOT EXISTS feedback_files_post ON feedback_files(post);
CREATE INDEX IF NOT EXISTS feedback_files_expires ON feedback_files(expires);
CREATE INDEX IF NOT EXISTS feedback_files_owner ON feedback_files(owner,created);
CREATE TABLE IF NOT EXISTS feedback_file_removals (
    id TEXT PRIMARY KEY,
    part INTEGER NOT NULL DEFAULT 0,
    parts INTEGER NOT NULL,
    due INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS feedback_file_removals_due ON feedback_file_removals(due);
CREATE TRIGGER IF NOT EXISTS feedback_files_deleted AFTER DELETE ON feedback_files
BEGIN
    INSERT OR IGNORE INTO feedback_file_removals(id,parts,due)
        VALUES(OLD.id,MIN(OLD.parts,OLD.received + 1),OLD.busy_until);
END;
CREATE TABLE IF NOT EXISTS feedback_file_tickets (
    ticket TEXT PRIMARY KEY,
    file TEXT NOT NULL REFERENCES feedback_files(id) ON DELETE CASCADE,
    sid TEXT NOT NULL,
    expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS feedback_file_tickets_expiry ON feedback_file_tickets(expires);
CREATE TABLE IF NOT EXISTS feedback_file_transfers (
    id TEXT PRIMARY KEY,
    account INTEGER NOT NULL,
    peer TEXT NOT NULL,
    direction TEXT NOT NULL CHECK(direction IN ('upload','download')),
    bytes INTEGER NOT NULL,
    started INTEGER NOT NULL,
    active_until INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS feedback_file_active ON feedback_file_transfers(direction,active_until);
CREATE INDEX IF NOT EXISTS feedback_file_account ON feedback_file_transfers(account,direction,started);
CREATE INDEX IF NOT EXISTS feedback_file_history ON feedback_file_transfers(started);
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
