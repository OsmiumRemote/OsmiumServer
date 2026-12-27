PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS wiki_revisions (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT NOT NULL,
    revision TEXT NOT NULL,
    blob TEXT NOT NULL,
    title TEXT NOT NULL,
    markdown TEXT NOT NULL,
    summary TEXT NOT NULL,
    created INTEGER NOT NULL,
    actor INTEGER,
    UNIQUE(slug,revision)
);
CREATE INDEX IF NOT EXISTS wiki_revisions_order ON wiki_revisions(slug,seq DESC);
CREATE TABLE IF NOT EXISTS wiki_pages (
    slug TEXT PRIMARY KEY,
    current INTEGER NOT NULL REFERENCES wiki_revisions(seq)
);
CREATE TABLE IF NOT EXISTS wiki_credits (
    seq INTEGER NOT NULL REFERENCES wiki_revisions(seq) ON DELETE CASCADE,
    github_id INTEGER NOT NULL,
    login TEXT NOT NULL,
    PRIMARY KEY(seq,github_id)
);
CREATE INDEX IF NOT EXISTS wiki_credit_users ON wiki_credits(github_id,seq);
CREATE TABLE IF NOT EXISTS wiki_avatars (
    github_id INTEGER PRIMARY KEY,
    image TEXT CHECK(length(image)<=22000),
    refresh INTEGER NOT NULL,
    expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS wiki_proposals (
    id TEXT PRIMARY KEY,
    slug TEXT NOT NULL,
    title TEXT NOT NULL,
    base TEXT NOT NULL,
    markdown TEXT NOT NULL,
    summary TEXT NOT NULL,
    actor INTEGER NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('pending','queued','publishing','published','conflict','rejected','cancelled')),
    reason TEXT,
    created INTEGER NOT NULL,
    reviewed INTEGER,
    reviewer INTEGER,
    revision TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    due INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS wiki_proposals_user ON wiki_proposals(actor,created DESC);
CREATE INDEX IF NOT EXISTS wiki_proposals_review ON wiki_proposals(status,due,created);
CREATE UNIQUE INDEX IF NOT EXISTS wiki_proposals_pending ON wiki_proposals(actor,slug) WHERE status IN ('pending','queued','publishing');
CREATE UNIQUE INDEX IF NOT EXISTS wiki_proposals_outbound ON wiki_proposals(slug) WHERE status IN ('queued','publishing');
CREATE TABLE IF NOT EXISTS wiki_notes (
    id TEXT PRIMARY KEY,
    slug TEXT NOT NULL,
    revision TEXT NOT NULL,
    first_line INTEGER NOT NULL CHECK(first_line>=2),
    last_line INTEGER NOT NULL CHECK(last_line BETWEEN first_line AND first_line+59),
    payload TEXT NOT NULL,
    actor INTEGER NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('pending','private','shared','resolved','rejected','cancelled')),
    version INTEGER NOT NULL DEFAULT 1,
    created INTEGER NOT NULL,
    reviewer INTEGER,
    reviewed INTEGER,
    reason TEXT,
    FOREIGN KEY(slug, revision) REFERENCES wiki_revisions(slug, revision)
);
CREATE INDEX IF NOT EXISTS wiki_notes_user ON wiki_notes(actor,created DESC,id);
CREATE INDEX IF NOT EXISTS wiki_notes_queue ON wiki_notes(status,created DESC,id);
CREATE INDEX IF NOT EXISTS wiki_notes_editor ON wiki_notes(slug,status,created DESC,id);
CREATE TABLE IF NOT EXISTS wiki_note_exports (
    note TEXT PRIMARY KEY REFERENCES wiki_notes(id) ON DELETE CASCADE,
    state TEXT NOT NULL CHECK(state IN ('queued','sending','published','failed')),
    body TEXT,
    comment INTEGER,
    due INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,
    CHECK((state='published' AND comment IS NOT NULL AND comment>0 AND body IS NULL) OR (state<>'published' AND body IS NOT NULL AND comment IS NULL))
);
CREATE INDEX IF NOT EXISTS wiki_note_exports_due ON wiki_note_exports(state,due);
CREATE TABLE IF NOT EXISTS wiki_note_resolutions (
    proposal TEXT PRIMARY KEY REFERENCES wiki_proposals(id) ON DELETE CASCADE,
    note TEXT NOT NULL REFERENCES wiki_notes(id) ON DELETE CASCADE,
    version INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS wiki_state (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
