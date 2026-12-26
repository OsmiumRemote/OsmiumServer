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
CREATE TABLE IF NOT EXISTS wiki_state (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
