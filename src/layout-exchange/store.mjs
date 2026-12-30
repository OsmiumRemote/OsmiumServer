import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, randomUUID } from "node:crypto";
import { openLayoutModeration } from "./moderation.mjs";
import { openLoginAlerts } from "../login-alerts.mjs";
import { maxIconBytes, readLayoutIcon } from "./image.mjs";
import { sqliteTransaction } from "../storage-records.mjs";
import { encodeTouchLayouts, validTouchLayoutId, TOUCH_LAYOUT_MAX_BYTES } from "../touch-layouts.mjs";

const dayMs = 86_400_000;
const limits = { share: 1000, code: 50, market: 5 };
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const present = value => typeof value === "string" && uuid.test(value);
const dayOf = now => Math.floor((now + 8 * 3_600_000) / dayMs);
const hasUnsafeText = value => /[\p{Cc}\p{Bidi_Control}]/u.test(value);
const mailTries = 4;
const sharePrefix = Buffer.from("OSMshare2");
const pageSize = 20;

const normalize = value => value.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();

function boundedText(value, limit) {
  return typeof value === "string" && [...value].length <= limit && Buffer.byteLength(value) <= 4 * limit;
}

function fingerprint(layout) {
  const keys = layout.buttons.map(button => [
    button.id, button.label, button.action, button.keyLabel, button.comboLabels, button.mouseButton, button.stickLabels,
    Boolean(button.sprintShift), Boolean(button.stickAsWheel), Boolean(button.toggle), Boolean(button.aimDrag),
    button.x, button.y, button.size, button.opacity
  ]);
  return createHash("sha256").update(JSON.stringify(keys)).digest("hex");
}

export const submissionBodyLimit = TOUCH_LAYOUT_MAX_BYTES + Math.ceil(maxIconBytes / 3) * 4 + 4096;

export class LayoutExchangeError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

function requireInput(condition, status = 400, code = "INVALID_INPUT") {
  if (!condition) throw new LayoutExchangeError(status, code);
}

export function readListingId(value) {
  requireInput(present(value));
  return value;
}

export function readListingCursor(value) {
  if (value === null) return Number.MAX_SAFE_INTEGER;
  const number = Number(value);
  requireInput(/^\d{1,16}$/.test(value) && Number.isSafeInteger(number) && number > 0);
  return number;
}

function listingQuery(value, limit = 80) {
  if (value === null) return "";
  requireInput(boundedText(value, limit) && !hasUnsafeText(value));
  const normalized = normalize(value);
  requireInput(boundedText(normalized, limit));
  return normalized;
}

export function readLayoutSubmission(input, bytes, validateEmail) {
  requireInput(input && typeof input === "object" && !Array.isArray(input));
  const { kind, requestId, layout } = input;
  requireInput(kind === "share" || kind === "code" || kind === "market");
  requireInput(typeof requestId === "string" && /^[a-zA-Z0-9_-]{22,64}$/.test(requestId));
  const fields = kind === "code" ? ["kind", "requestId", "layout"] : kind === "share" ? ["kind", "requestId", "layout", "email", "source"] :
    ["kind", "requestId", "layout", "game", "description", "icon", "listingId", "revision"];
  requireInput(Object.keys(input).every(key => fields.includes(key)));
  const encoded = encodeTouchLayouts([layout]);
  requireInput(!encoded.error, encoded.error === "size" ? 413 : 400,
    encoded.error === "size" ? "PAYLOAD_TOO_LARGE" : "INVALID_INPUT");
  requireInput(layout.buttons.length && ![layout.name, ...layout.buttons.flatMap(button =>
    [button.label, button.keyLabel, ...button.comboLabels, ...button.stickLabels])].some(hasUnsafeText));
  requireInput(Buffer.byteLength(encoded.json) - layout.id.length + 43 <= TOUCH_LAYOUT_MAX_BYTES + 2,
    413, "PAYLOAD_TOO_LARGE");
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (kind === "code") return { kind, requestId, layout, digest };
  if (kind === "share") {
    requireInput(input.source == null || validTouchLayoutId(input.source));
    return { kind, requestId, layout, digest, email: validateEmail(input.email), source: input.source ?? null };
  }
  requireInput(boundedText(input.game, 80) && !hasUnsafeText(input.game));
  const game = input.game.normalize("NFKC").trim().replace(/\s+/gu, " ");
  requireInput(boundedText(normalize(game), 80) && /[\p{L}\p{N}]/u.test(game));
  requireInput(typeof input.description === "string");
  const description = input.description.trim();
  requireInput([...description].length <= 300 && Buffer.byteLength(description) <= 1200 &&
    !hasUnsafeText(description.replaceAll("\n", "")));
  requireInput(input.icon == null || (typeof input.icon === "string" &&
    input.icon.length <= Math.ceil(maxIconBytes / 3) * 4));
  const { listingId, revision } = input;
  requireInput((listingId === undefined && revision === undefined) ||
    (present(listingId) && Number.isSafeInteger(revision) && revision >= 0));
  return { kind, requestId, layout, digest, game, description, icon: input.icon ?? null, listingId, revision };
}

export function openLayoutExchange(db, accountStorage, secret, mail, runtime = {}, reviews = null) {
  const key = Buffer.from(hkdfSync("sha256", secret, "Osmium Layout Exchange", "contents-v1", 32));
  const { rejectedText, rejectedButtons, rejectedSubmission } = openLayoutModeration();
  let timer;
  if (!runtime.ready) initialize();
  function initialize() {
    db.exec(`
      CREATE TABLE IF NOT EXISTS layout_exchange_captcha (
        uid TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, device TEXT NOT NULL, scope TEXT NOT NULL,
        id TEXT NOT NULL, digest TEXT NOT NULL, expires INTEGER NOT NULL, PRIMARY KEY(uid, device, scope, id)
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS layout_exchange_captcha_expires ON layout_exchange_captcha(expires);
      CREATE TABLE IF NOT EXISTS layout_exchange_submissions (
        uid TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, id TEXT NOT NULL, digest TEXT NOT NULL,
        kind TEXT NOT NULL, day INTEGER NOT NULL, listing TEXT, result_status TEXT, PRIMARY KEY(uid,id)
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS layout_exchange_submissions_quota ON layout_exchange_submissions(uid,kind,day);
      CREATE INDEX IF NOT EXISTS layout_exchange_submissions_day ON layout_exchange_submissions(day);
      CREATE TABLE IF NOT EXISTS layout_exchange_codes (
        digest TEXT PRIMARY KEY, sender TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        recipient TEXT REFERENCES users(id) ON DELETE CASCADE, copy TEXT NOT NULL, payload BLOB, expires INTEGER NOT NULL
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS layout_exchange_codes_expires ON layout_exchange_codes(expires);
      CREATE TABLE IF NOT EXISTS layout_exchange_shares (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
        sender TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        recipient TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        address_hash TEXT NOT NULL, payload BLOB, created INTEGER NOT NULL, expires INTEGER NOT NULL,
        accepted INTEGER, next_mail INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0,
        listing TEXT REFERENCES layout_exchange_listings(id) ON DELETE SET NULL
      );
      CREATE INDEX IF NOT EXISTS layout_exchange_shares_inbox ON layout_exchange_shares(recipient,accepted,seq);
      CREATE INDEX IF NOT EXISTS layout_exchange_shares_expires ON layout_exchange_shares(expires);
      CREATE INDEX IF NOT EXISTS layout_exchange_shares_mail ON layout_exchange_shares(next_mail) WHERE next_mail > 0;
      CREATE TABLE IF NOT EXISTS layout_exchange_listings (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
        author TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        payload BLOB NOT NULL, icon BLOB, status TEXT NOT NULL CHECK (status IN ('published','rejected')),
        created INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 0, reviewed INTEGER NOT NULL DEFAULT 0,
        fingerprint TEXT NOT NULL,
        uses INTEGER NOT NULL DEFAULT 0, shares INTEGER NOT NULL DEFAULT 0,
        score INTEGER GENERATED ALWAYS AS (2 * uses + shares) VIRTUAL
      );
      CREATE INDEX IF NOT EXISTS layout_exchange_listings_public ON layout_exchange_listings(status,score DESC,seq DESC);
      CREATE INDEX IF NOT EXISTS layout_exchange_listings_author ON layout_exchange_listings(author,seq);
      CREATE TABLE IF NOT EXISTS layout_exchange_copies (
        uid TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, copy TEXT NOT NULL,
        listing TEXT NOT NULL REFERENCES layout_exchange_listings(id) ON DELETE CASCADE,
        PRIMARY KEY(uid,copy)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS layout_exchange_engagement (
        listing TEXT NOT NULL REFERENCES layout_exchange_listings(id) ON DELETE CASCADE,
        uid TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, action TEXT NOT NULL,
        PRIMARY KEY(listing,uid,action)
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS layout_exchange_likes
        ON layout_exchange_engagement(listing) WHERE action='like';
      CREATE INDEX IF NOT EXISTS layout_exchange_favorites
        ON layout_exchange_engagement(uid,listing) WHERE action='favorite';
      CREATE TABLE IF NOT EXISTS layout_exchange_catalog (
        seq INTEGER PRIMARY KEY REFERENCES layout_exchange_listings(seq) ON DELETE CASCADE,
        game_key TEXT NOT NULL, game TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS layout_exchange_game ON layout_exchange_catalog(game_key,seq);
      CREATE VIRTUAL TABLE IF NOT EXISTS layout_exchange_search USING fts5(text, tokenize='trigram');
      CREATE TRIGGER IF NOT EXISTS layout_exchange_remove_search AFTER DELETE ON layout_exchange_catalog BEGIN
        DELETE FROM layout_exchange_search WHERE rowid=old.seq;
      END;
    `);

    sqliteTransaction(db, () => {
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='account_notices'").get()) {
        db.exec(`CREATE TABLE account_notices (
          seq INTEGER PRIMARY KEY AUTOINCREMENT, recipient TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          kind TEXT NOT NULL, ref TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL,
          is_read INTEGER NOT NULL DEFAULT 0, UNIQUE(kind,ref)
        );
        CREATE INDEX account_notices_recipient ON account_notices(recipient,seq DESC);
        CREATE INDEX account_notices_expiry ON account_notices(expires);
        CREATE TRIGGER account_notices_share_removed AFTER DELETE ON layout_exchange_shares BEGIN
          DELETE FROM account_notices WHERE kind='layout_share' AND ref=old.id;
        END;`);
        db.prepare(`INSERT INTO account_notices(seq,recipient,kind,ref,created,expires)
          SELECT seq,recipient,'layout_share',id,created,expires FROM layout_exchange_shares
          WHERE substr(payload,1,?)=?`).run(sharePrefix.length, sharePrefix);
      }
      if (!db.prepare("PRAGMA table_info(account_notices)").all().some(column => column.name === "is_read")) {
        db.exec("ALTER TABLE account_notices ADD COLUMN is_read INTEGER NOT NULL DEFAULT 0");
      }
      db.exec("CREATE INDEX IF NOT EXISTS account_notices_unread ON account_notices(recipient,seq DESC) WHERE is_read=0");
      if (!db.prepare("PRAGMA table_info(layout_exchange_submissions)").all().some(column => column.name === "result_status")) {
        db.exec("ALTER TABLE layout_exchange_submissions ADD COLUMN result_status TEXT");
      }
      if (!db.prepare("PRAGMA table_info(layout_exchange_listings)").all().some(column => column.name === "reviewed")) {
        db.exec("ALTER TABLE layout_exchange_listings ADD COLUMN reviewed INTEGER NOT NULL DEFAULT 0");
        db.exec("UPDATE layout_exchange_listings SET reviewed=1 WHERE revision>0");
      }
      db.exec(`
        WITH missing AS (
          SELECT c.listing,count(*) AS total FROM layout_exchange_copies c
          WHERE c.copy='market-' || c.listing AND NOT EXISTS (
            SELECT 1 FROM layout_exchange_engagement e WHERE e.listing=c.listing AND e.uid=c.uid AND e.action='use'
          ) GROUP BY c.listing
        )
        UPDATE layout_exchange_listings SET uses=uses+missing.total
          FROM missing WHERE layout_exchange_listings.id=missing.listing;
        INSERT OR IGNORE INTO layout_exchange_engagement(listing,uid,action)
          SELECT listing,uid,'use' FROM layout_exchange_copies WHERE copy='market-' || listing;
      `);
    });

    runtime.ready = true;
  }

  function seal(context, value) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(Buffer.from(context));
    const body = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]);
  }

  function open(context, raw) {
    const bytes = Buffer.from(raw);
    const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
    cipher.setAAD(Buffer.from(context));
    cipher.setAuthTag(bytes.subarray(12, 28));
    return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString("utf8"));
  }

  const loginAlerts = openLoginAlerts(db, secret, seal, open);
  const submission = db.prepare("SELECT digest, listing, result_status FROM layout_exchange_submissions WHERE uid=? AND id=?");
  const count = db.prepare("SELECT count(*) AS n FROM layout_exchange_submissions WHERE uid=? AND kind=? AND day=?");
  const grant = db.prepare("SELECT digest,expires FROM layout_exchange_captcha WHERE uid=? AND device=? AND scope=? AND id=?");
  const dropGrant = db.prepare("DELETE FROM layout_exchange_captcha WHERE uid=? AND device=? AND scope=? AND id=?");
  const getListing = db.prepare("SELECT * FROM layout_exchange_listings WHERE id=?");
  const listingMeta = db.prepare("SELECT id,author,status,fingerprint,revision,uses FROM layout_exchange_listings WHERE id=?");
  const dropListing = db.prepare("DELETE FROM layout_exchange_listings WHERE id=? AND author=?");
  const getShare = db.prepare("SELECT * FROM layout_exchange_shares WHERE id=? AND recipient=? AND expires>?");
  const shareSender = db.prepare("SELECT username_enc,CASE WHEN has_email=1 THEN email_enc END AS email_enc FROM users WHERE id=? AND locked=0");
  const noticeList = db.prepare(`SELECT n.seq,n.kind,n.ref,n.created,n.is_read,s.id,s.payload,s.accepted FROM account_notices n
    LEFT JOIN layout_exchange_shares s ON n.kind='layout_share' AND s.id=n.ref AND s.recipient=n.recipient
    WHERE n.recipient=? AND n.seq<? AND n.expires>? AND (n.kind<>'login_ip' OR ?)
      AND (n.kind='login_ip' OR ?) AND (n.kind<>'feedback_mention' OR ?) AND (n.kind<>'mail_rejected' OR ?)
      ORDER BY n.seq DESC LIMIT ?`);
  const lastNotice = db.prepare("SELECT seq FROM account_notices WHERE recipient=? AND expires>? ORDER BY seq DESC LIMIT 1");
  const lastUnread = db.prepare(`SELECT seq FROM account_notices WHERE recipient=? AND seq>? AND expires>? AND is_read=0
    AND (kind<>'login_ip' OR ?) AND (kind='login_ip' OR ?) AND (kind<>'feedback_mention' OR ?)
    AND (kind<>'mail_rejected' OR ?) ORDER BY seq DESC LIMIT 1`);
  const addMention = db.prepare(`INSERT OR IGNORE INTO account_notices(recipient,kind,ref,created,expires)
    SELECT ?,'feedback_mention',?,?,? WHERE NOT EXISTS (
      SELECT 1 FROM account_notices WHERE kind='feedback_mention' AND (ref=? OR ref GLOB ?)
    )`);
  const readNotice = db.prepare(`UPDATE account_notices SET is_read=1
    WHERE recipient=? AND seq=? AND expires>? AND is_read=0`);
  const hasReadNotice = db.prepare("SELECT 1 FROM account_notices WHERE recipient=? AND seq=? AND expires>? AND is_read=1");
  const noticeDetail = db.prepare(`SELECT n.seq,n.kind,n.created,n.expires,n.ref,s.id,s.sender,s.payload,s.accepted,u.avatar_enc
    FROM account_notices n LEFT JOIN layout_exchange_shares s
    ON n.kind='layout_share' AND s.id=n.ref AND s.recipient=n.recipient
    LEFT JOIN users u ON u.id=s.sender
    WHERE n.recipient=? AND n.seq=? AND n.expires>?`);
  const activeUser = db.prepare("SELECT 1 FROM users WHERE id=? AND locked=0");
  const publicPublisher = db.prepare("SELECT id,username_enc,avatar_enc FROM users WHERE id=? AND locked=0");
  const findCopy = db.prepare("SELECT listing FROM layout_exchange_copies WHERE uid=? AND copy=?");
  const putCopy = db.prepare("INSERT OR IGNORE INTO layout_exchange_copies VALUES(?,?,?)");
  const replacementCopies = db.prepare(`SELECT copy FROM layout_exchange_copies
    WHERE uid=? AND listing=? AND copy GLOB ? ORDER BY copy DESC`);
  const addEngagement = db.prepare("INSERT OR IGNORE INTO layout_exchange_engagement VALUES(?,?,?)");
  const removeEngagement = db.prepare("DELETE FROM layout_exchange_engagement WHERE listing=? AND uid=? AND action=?");
  const engagement = db.prepare(`SELECT
    (SELECT count(*) FROM layout_exchange_engagement WHERE listing=? AND action='like') AS likes,
    EXISTS(SELECT 1 FROM layout_exchange_engagement WHERE listing=? AND uid=? AND action='like') AS liked,
    EXISTS(SELECT 1 FROM layout_exchange_engagement WHERE listing=? AND uid=? AND action='favorite') AS favorite`);
  const addUse = db.prepare("UPDATE layout_exchange_listings SET uses=uses+1 WHERE id=?");
  const addShare = db.prepare("UPDATE layout_exchange_listings SET shares=shares+1 WHERE id=?");

  function privateCode(uid, input) {
    const token = createHmac("sha256", key)
      .update(JSON.stringify(["private-layout-v1", uid, input.requestId, input.digest]))
      .digest().subarray(0, 16).toString("base64url");
    return "OS-" + token;
  }

  function savePrivateCode(uid, input, now) {
    const code = privateCode(uid, input);
    const digest = createHash("sha256").update(code).digest("hex");
    const copy = "share-" + randomUUID();
    const payload = seal("code:" + uid + ":" + digest, input.layout);
    db.prepare("INSERT INTO layout_exchange_codes(digest,sender,copy,payload,expires) VALUES(?,?,?,?,?)")
      .run(digest, uid, copy, payload, now + 7 * dayMs);
    return { code };
  }

  function redeemPrivateCode(uid, code, now) {
    requireInput(typeof code === "string" && /^OS-[a-zA-Z0-9_-]{22}$/.test(code));
    const digest = createHash("sha256").update(code).digest("hex");
    const row = db.prepare("SELECT * FROM layout_exchange_codes WHERE digest=? AND expires>?").get(digest, now);
    requireInput(row && row.sender !== uid && activeUser.get(row.sender) &&
      (!row.recipient || row.recipient === uid), 404, "NOT_FOUND");
    if (row.recipient === uid) return { id: row.copy };
    const layout = open("code:" + row.sender + ":" + digest, row.payload);
    requireInput(!rejectedButtons(layout), 422, "LAYOUT_BUTTON_TEXT_REJECTED");
    return accountStorage.importLayout(uid, { ...layout, id: row.copy }, () => {
      const claimed = db.prepare("UPDATE layout_exchange_codes SET recipient=?,payload=NULL WHERE digest=? AND recipient IS NULL")
        .run(uid, digest);
      requireInput(claimed.changes === 1, 404, "NOT_FOUND");
    });
  }

  function checkSubmission(auth, input, now) {
    const previous = submission.get(auth.userId, input.requestId);
    if (previous) {
      requireInput(previous.digest === input.digest, 409, "CONCURRENT_OPERATION");
      if (input.kind === "code") return { result: { code: privateCode(auth.userId, input) } };
      return { result: result(previous.listing, previous.result_status) };
    }
    if (input.kind !== "market") requireInput(!rejectedButtons(input.layout), 422, "LAYOUT_BUTTON_TEXT_REJECTED");
    if (input.listingId) {
      const target = listingMeta.get(input.listingId);
      requireInput(target?.author === auth.userId, 404, "NOT_FOUND");
      requireInput(target.revision === input.revision && iconState(target) !== "pending", 409, "CONCURRENT_OPERATION");
    }
    requireInput(count.get(auth.userId, input.kind, dayOf(now)).n < limits[input.kind], 429,
      input.kind !== "market" ? "LAYOUT_SHARE_DAILY_LIMIT" : "LAYOUT_MARKET_DAILY_LIMIT");
    const proof = grant.get(auth.userId, auth.deviceId, auth.scope, input.requestId);
    return { allowed: proof?.expires > now && proof.digest === input.digest };
  }

  function allowSubmission(payload, now) {
    requireInput(activeUser.get(payload.userId), 403, "FORBIDDEN");
    if (submission.get(payload.userId, payload.requestId)) return;
    db.prepare(`INSERT INTO layout_exchange_captcha VALUES(?,?,?,?,?,?)
      ON CONFLICT(uid,device,scope,id) DO UPDATE SET digest=excluded.digest,expires=excluded.expires`)
      .run(payload.userId, payload.deviceId, payload.scope, payload.requestId, payload.digest, now + 120_000);
  }

  function result(id, status) {
    if (!id) return {};
    const listing = listingMeta.get(id);
    requireInput(listing, 404, "NOT_FOUND");
    return { id, status: status ?? listing.status };
  }

  function sealShare(id, uid, content) {
    return Buffer.concat([sharePrefix, seal("share2:" + uid + ":" + id, content)]);
  }

  function readShare(row, uid) {
    const raw = Buffer.from(row.payload);
    if (!raw.subarray(0, sharePrefix.length).equals(sharePrefix)) {
      return { layout: open("share:" + row.id, raw) };
    }
    return open("share2:" + uid + ":" + row.id, raw.subarray(sharePrefix.length));
  }

  function latestNotice(uid, now) {
    return lastNotice.get(uid, now)?.seq ?? 0;
  }

  function latestUnreadNotice(uid, through, now, options) {
    const includeLogin = !options || Boolean(options.language);
    return lastUnread.get(uid, through, now, Number(includeLogin), Number(!options?.securityOnly),
      Number(!options || options.feedbackMentions === true), Number(!options || options.mailDelivery === true))?.seq ?? 0;
  }

  function markNoticeRead(uid, seq, now) {
    if (readNotice.run(uid, seq, now).changes) return true;
    return hasReadNotice.get(uid, seq, now) ? false : null;
  }

  function recordMention(uid, topic, post, now, issueNumber) {
    const key = createHmac("sha256", secret).update("feedback-mention:" + uid + ":" + post).digest("hex");
    const base = topic + ":" + post + ":" + key;
    const ref = issueNumber ? base + ":" + issueNumber : base;
    return Boolean(addMention.run(uid, ref, now, now + 90 * dayMs, base, base + ":*").changes);
  }

  function mentionMessage(row, language, detail = false) {
    const [topic, post, , issueNumber] = row.ref.split(":");
    const number = issueNumber ? "#" + issueNumber : "F-" + topic;
    const english = language === "en";
    const title = english ? "You were mentioned in Feedback" : "有人在反馈社区提到了你";
    const preview = english ? "You were mentioned in a reply to feedback " + number + "." :
      "你在反馈" + number + "的回复中被提及。";
    const summary = { id: -row.seq, kind: "feedback_mention", publishedAt: row.created, title, preview };
    if (!detail) return summary;
    const link = "https://feedback.osmium.org.cn/d/" + topic + "?post=" + post;
    return { ...summary, blocks: [
      { kind: "paragraph", runs: [{ text: preview }] },
      { kind: "paragraph", runs: [{ text: english ? "View reply" : "查看回复", link }] }
    ] };
  }

  function recordMailRejection(uid, mailbox, now) {
    const ref = createHmac("sha256", secret).update("mail-rejected:" + uid + ":" + Math.floor(now / 3600000)).digest("hex");
    return Boolean(db.prepare(`INSERT OR IGNORE INTO account_notices(recipient,kind,ref,created,expires)
      SELECT id,'mail_rejected',?,?,? FROM users WHERE id=? AND email_hmac=? AND has_email=1 AND locked=0`)
      .run(ref, now, now + 30 * dayMs, uid, mailbox).changes);
  }

  function mailRejection(row, language) {
    const title = language === "en" ? "Email delivery rejected" : "通知邮件被拒收";
    const preview = language === "en" ? "Your mail server rejected an Osmium notification. Check your email settings or contact your provider. (5008)" :
      "收件服务器拒收了一封Osmium通知邮件。请检查邮箱设置或联系邮箱服务商。错误码5008。";
    return { id: -row.seq, kind: "mail_rejected", title, preview, publishedAt: row.created };
  }

  function notifications(uid, before, now, limit, { language, securityOnly, feedbackMentions, mailDelivery } = {}) {
    return noticeList.all(uid, before, now, Number(Boolean(language)), Number(!securityOnly), Number(feedbackMentions === true),
      Number(mailDelivery === true), limit).map(row => {
      const read = Boolean(row.is_read);
      if (row.kind === "mail_rejected") return { ...mailRejection(row, language), read };
      if (row.kind === "login_ip") return { ...loginAlerts.message(uid, row, language), read };
      if (row.kind === "feedback_mention") return { ...mentionMessage(row, language), read };
      if (row.kind === "avatar_rejected" || row.kind === "layout_icon_rejected") return { id: -row.seq, kind: row.kind, publishedAt: row.created, read };
      const { notice } = readShare(row, uid);
      return { id: -row.seq, publishedAt: row.created, layoutName: notice.name, accepted: row.accepted !== null, read };
    });
  }

  function notification(uid, seq, now, { language, securityOnly, feedbackMentions, mailDelivery } = {}) {
    const row = noticeDetail.get(uid, seq, now);
    if (row?.kind === "login_ip") return loginAlerts.message(uid, row, language, true);
    if (securityOnly) return null;
    if (row?.kind === "mail_rejected" && mailDelivery) {
      const message = mailRejection(row, language);
      return { ...message, blocks: [{ kind: "paragraph", runs: [{ text: message.preview }] }] };
    }
    if (row?.kind === "feedback_mention") return feedbackMentions ? mentionMessage(row, language, true) : null;
    if (row?.kind === "avatar_rejected" || row?.kind === "layout_icon_rejected") return { kind: row.kind, publishedAt: row.created };
    if (!row?.payload) return null;
    const { notice } = readShare(row, uid);
    if (!notice || notice.sender !== row.sender) return null;
    return { ...notice, avatar: row.avatar_enc, publishedAt: row.created, accepted: row.accepted !== null, expiresAt: row.expires };
  }

  function deleteNotification(uid, seq, now) {
    return sqliteTransaction(db, () => {
      const row = noticeDetail.get(uid, seq, now);
      if (!row) return false;
      if (row.kind === "layout_share" && row.payload) {
        const { layout } = readShare(row, uid);
        const payload = layout ? sealShare(row.id, uid, { layout }) : null;
        db.prepare("UPDATE layout_exchange_shares SET payload=? WHERE id=? AND recipient=?").run(payload, row.id, uid);
      }
      return Boolean(db.prepare("DELETE FROM account_notices WHERE recipient=? AND seq=?").run(uid, seq).changes);
    });
  }

  function share(input, uid, hash, now) {
    const receiver = db.prepare("SELECT id FROM users WHERE email_hmac=? AND has_email=1 AND locked=0").get(hash);
    if (!receiver || receiver.id === uid) return;
    const fromCopy = input.source && findCopy.get(uid, input.source)?.listing;
    const candidate = fromCopy || (input.source?.startsWith("market-") && input.source.slice(7));
    const original = candidate && listingMeta.get(candidate);
    const listing = original?.status === "published" &&
      original.fingerprint === fingerprint(input.layout) ? original.id : null;
    const id = randomUUID();
    const profile = shareSender.get(uid);
    const notice = { sender: uid, username: profile.username_enc, email: profile.email_enc, name: input.layout.name };
    const payload = sealShare(id, receiver.id, { layout: input.layout, notice });
    db.prepare(`INSERT INTO layout_exchange_shares (id,sender,recipient,address_hash,payload,created,expires,next_mail,listing)
      VALUES(?,?,?,?,?,?,?,?,?)`).run(id, uid, receiver.id, hash, payload, now, now + 30 * dayMs, now, listing);
    db.prepare(`INSERT INTO account_notices(recipient,kind,ref,created,expires)
      VALUES(?,'layout_share',?,?,?)`).run(receiver.id, id, now, now + 30 * dayMs);
    return receiver.id;
  }

  function indexListing(seq, { layout, game, description }) {
    const gameKey = normalize(game);
    const canonical = db.prepare("SELECT game FROM layout_exchange_catalog WHERE game_key=? ORDER BY seq LIMIT 1")
      .get(gameKey)?.game ?? game;
    db.prepare("INSERT INTO layout_exchange_catalog VALUES(?,?,?)").run(seq, gameKey, canonical);
    db.prepare("INSERT INTO layout_exchange_search(rowid,text) VALUES(?,?)")
      .run(seq, normalize([layout.name, game, description].join(" ")));
  }

  function iconState(row) {
    return reviews?.status(row.author, "layout_icon", row.id)?.state;
  }

  function visibleStatus(row, view) {
    if (view !== "mine" && view !== "review") return row.status;
    const image = iconState(row);
    if (image === "pending" || image === "unavailable") return image;
    if (image === "rejected" && view === "mine" && row.status === "published") return "icon_rejected";
    return row.status;
  }

  function replaceListing(id, author, revision, content, icon) {
    const row = getListing.get(id);
    const updated = db.prepare(`UPDATE layout_exchange_listings
      SET payload=?,icon=?,status='published',revision=revision+1,reviewed=0,fingerprint=?
      WHERE id=? AND author=? AND revision=?`).run(seal("listing:" + id, content),
      icon && seal("icon:" + id, icon), fingerprint(content.layout), id, author, revision);
    requireInput(updated.changes, 409, "CONCURRENT_OPERATION");
    db.prepare("DELETE FROM layout_exchange_catalog WHERE seq=?").run(row.seq);
    indexListing(row.seq, content);
  }

  function completeIcon(job, state, output) {
    const listing = listingMeta.get(job.subject);
    if (!listing || listing.author !== job.owner) return;
    if (state === "approved") {
      const { content, revision } = job.context;
      const prefix = "data:image/png;base64,";
      const icon = output?.startsWith(prefix) && readLayoutIcon(output.slice(prefix.length));
      requireInput(icon && activeUser.get(job.owner) && !rejectedSubmission(content));
      replaceListing(listing.id, job.owner, revision, content, icon);
    }
    db.prepare(`UPDATE layout_exchange_submissions SET result_status=?
      WHERE uid=? AND listing=? AND result_status='pending'`)
      .run(state === "approved" ? "published" : state, job.owner, listing.id);
  }

  function publish(input, uid, now) {
    const icon = input.icon === null ? null : readLayoutIcon(input.icon);
    requireInput(input.icon === null || icon !== null);
    const { layout, game, description } = input;
    const content = { layout, game, description };
    const status = rejectedSubmission(input) ? "rejected" : icon ? "pending" : "published";
    const id = input.listingId ?? randomUUID();
    if (!input.listingId) {
      const inserted = db.prepare(`INSERT INTO layout_exchange_listings(id,author,payload,status,created,fingerprint)
        VALUES(?,?,?,?,?,?)`).run(id, uid, seal("listing:" + id, content),
        status === "published" ? "published" : "rejected", now, fingerprint(layout));
      if (status === "published") indexListing(inserted.lastInsertRowid, content);
    } else if (status === "published") {
      reviews?.remove(uid, "layout_icon", id);
      replaceListing(id, uid, input.revision, content, null);
    }
    if (status === "pending") {
      requireInput(reviews?.enqueue(uid, "layout_icon", "data:image/png;base64," + icon, now, id,
        { content, revision: input.revision ?? 0 }), 503, "SERVICE_QUOTA_EXCEEDED");
    }
    return { id, status };
  }

  function submit(auth, input, emailHash, now, notify) {
    let recipient;
    const response = sqliteTransaction(db, () => {
      const check = checkSubmission(auth, input, now);
      if (check.result) return check.result;
      requireInput(activeUser.get(auth.userId) && check.allowed, 403, "CAPTCHA_FAILED");
      const publication = input.kind === "market" ? publish(input, auth.userId, now) : null;
      if (input.kind === "share") recipient = share(input, auth.userId, emailHash, now);
      const resultStatus = publication?.status === "pending" || input.listingId && publication?.status === "rejected"
        ? publication.status : null;
      db.prepare("INSERT INTO layout_exchange_submissions(uid,id,digest,kind,day,listing,result_status) VALUES(?,?,?,?,?,?,?)")
        .run(auth.userId, input.requestId, input.digest, input.kind, dayOf(now), publication?.id ?? null,
          resultStatus);
      dropGrant.run(auth.userId, auth.deviceId, auth.scope, input.requestId);
      if (input.kind === "code") return savePrivateCode(auth.userId, input, now);
      return publication ?? {};
    });
    if (recipient) notify?.(recipient);
    return response;
  }

  function describeEngagement(id, uid) {
    const { likes, liked, favorite } = engagement.get(id, id, uid, id, uid);
    return { likes, liked: Boolean(liked), favorite: Boolean(favorite) };
  }

  function publisher(id) {
    return publicPublisher.get(id);
  }

  function describeListing(row, uid, detailed = false, view = "market") {
    const { layout, game, description } = open("listing:" + row.id, row.payload);
    const item = { id: row.id, name: layout.name, game, description, createdAt: row.created, status: visibleStatus(row, view),
      uses: row.uses, shares: row.shares, ...(uid && { author: row.author, ...describeEngagement(row.id, uid) }) };
    return detailed ? { ...item, layout, icon: row.icon ? open("icon:" + row.id, row.icon) : null,
      revision: row.revision } : item;
  }

  function page(view, uid, before, now, reviewFilter = null) {
    const limit = pageSize;
    let rows, describe;
    if (view === "inbox") {
      rows = db.prepare(`SELECT seq,id,payload,created FROM layout_exchange_shares
        WHERE recipient=? AND accepted IS NULL AND expires>? AND seq<? ORDER BY seq DESC LIMIT ?`)
        .all(uid, now, before, limit + 1);
      describe = row => ({ id: row.id, name: readShare(row, uid).layout.name, createdAt: row.created });
    } else {
      const selection = "SELECT seq,id,author,payload,status,created,uses,shares FROM layout_exchange_listings WHERE seq<?";
      const predicates = {
        mine: [" AND author=?", uid],
        review: reviewFilter === "unreviewed" ? [" AND reviewed=0"] :
          [" AND (? IS NULL OR status=?)", reviewFilter, reviewFilter]
      };
      requireInput(Object.hasOwn(predicates, view));
      const [predicate, ...params] = predicates[view];
      rows = db.prepare(selection + predicate + " ORDER BY seq DESC LIMIT ?").all(before, ...params, limit + 1);
      describe = row => describeListing(row, uid, false, view);
    }
    const selected = rows.slice(0, limit);
    return { items: selected.map(describe), next: rows.length > limit ? String(selected.at(-1).seq) : null };
  }

  function marketPage(search, game, cursor, uid, favorites) {
    const query = listingQuery(search);
    const gameKey = listingQuery(game);
    const exactId = query.startsWith("market-") ? findCopy.get(uid, query)?.listing ?? query.slice(7) : query;
    let beforeScore = Number.MAX_SAFE_INTEGER;
    let beforeSequence = Number.MAX_SAFE_INTEGER;
    if (cursor !== null) {
      requireInput(/^\d{1,16}-\d{1,16}$/.test(cursor));
      [beforeScore, beforeSequence] = cursor.split("-").map(Number);
      requireInput(Number.isSafeInteger(beforeScore) && Number.isSafeInteger(beforeSequence) && beforeSequence > 0);
    }
    const where = ["m.status='published'", "(m.score,m.seq)<(?,?)"];
    const parameters = [beforeScore, beforeSequence];
    if (favorites) {
      where.push("m.id IN (SELECT listing FROM layout_exchange_engagement WHERE uid=? AND action='favorite')");
      parameters.push(uid);
    }
    if (gameKey) {
      where.push("c.game_key=?");
      parameters.push(gameKey);
    }
    if (present(exactId)) {
      where.push("m.id=?");
      parameters.push(exactId);
    } else if (query) {
      if ([...query].length >= 3) {
        where.push("m.seq IN (SELECT rowid FROM layout_exchange_search WHERE layout_exchange_search MATCH ?)");
        parameters.push('"' + query.replaceAll('"', '""') + '"');
      } else {
        where.push("m.seq IN (SELECT rowid FROM layout_exchange_search WHERE instr(text,?)>0)");
        parameters.push(query);
      }
    }
    const rows = db.prepare(`SELECT m.seq,m.score,m.id,m.author,m.payload,m.status,m.created,m.uses,m.shares
      FROM layout_exchange_listings m JOIN layout_exchange_catalog c ON c.seq=m.seq WHERE ${where.join(" AND ")}
      ORDER BY m.score DESC,m.seq DESC LIMIT ?`).all(...parameters, pageSize + 1);
    const selected = rows.slice(0, pageSize);
    const last = selected.at(-1);
    return { items: selected.map(row => describeListing(row, uid)),
      next: rows.length > pageSize ? last.score + "-" + last.seq : null };
  }

  function games(search, cursor) {
    const query = listingQuery(search);
    const before = listingQuery(cursor);
    const rows = db.prepare(`SELECT game_key AS id,min(game) AS name,count(*) AS total FROM layout_exchange_catalog
      WHERE game_key>? AND (?='' OR instr(game_key,?)>0) GROUP BY game_key ORDER BY game_key LIMIT ?`)
      .all(before, query, query, pageSize + 1);
    const selected = rows.slice(0, pageSize);
    return { items: selected, next: rows.length > pageSize ? selected.at(-1).id : null };
  }

  function detail(view, uid, id, now) {
    if (view === "inbox") {
      const row = getShare.get(id, uid, now);
      requireInput(row?.payload && row.accepted === null, 404, "NOT_FOUND");
      const { layout } = readShare(row, uid);
      return { id, name: layout.name, layout, createdAt: row.created };
    }
    const row = getListing.get(id);
    requireInput(row && (view === "review" || (view === "market" && row.status === "published") ||
      (view === "mine" && row.author === uid)), 404, "NOT_FOUND");
    return describeListing(row, uid, true, view);
  }

  function setEngagement(uid, id, action, enabled) {
    requireInput((action === "like" || action === "favorite") && typeof enabled === "boolean");
    return sqliteTransaction(db, () => {
      requireInput(activeUser.get(uid), 403, "FORBIDDEN");
      const listing = listingMeta.get(id);
      requireInput(listing?.status === "published", 404, "NOT_FOUND");
      if (enabled) addEngagement.run(id, uid, action);
      else removeEngagement.run(id, uid, action);
      return { ...describeEngagement(id, uid), uses: listing.uses };
    });
  }

  function deleteListing(uid, id) {
    requireInput(activeUser.get(uid), 403, "FORBIDDEN");
    return sqliteTransaction(db, () => {
      requireInput(dropListing.run(id, uid).changes, 404, "NOT_FOUND");
      reviews?.remove(uid, "layout_icon", id);
      return { id };
    });
  }

  async function marketCopy(uid, id, row, layout, revision) {
    const matches = saved => saved?.name === layout.name && fingerprint(saved) === row.fingerprint;
    const legacy = "market-" + id;
    if (matches(await accountStorage.getItem("layout", uid, legacy))) return legacy;
    const original = "market-" + createHash("sha256").update(id).update(row.fingerprint)
      .update(layout.name).digest("hex").slice(0, 36);
    // Keep the 43-character ID budget. A revision suffix orders replacements for the same preset.
    const prefix = original.slice(0, -12) + "-";
    const candidates = replacementCopies.all(uid, id, prefix + "*");
    candidates.push({ copy: original });
    let available;
    for (const { copy } of candidates) {
      const saved = await accountStorage.getItem("layout", uid, copy);
      if (matches(saved)) return copy;
      if (!saved) available ??= copy;
    }
    if (available) return available;
    const next = prefix + revision.toString(36).padStart(11, "0");
    return await accountStorage.getItem("layout", uid, next) ? null : next;
  }

  async function importLayout(view, uid, id, now, authorized) {
    requireInput(activeUser.get(uid), 403, "FORBIDDEN");
    if (view === "code") {
      requireInput(authorized(), 401, "ACCOUNT_AUTH_REQUIRED");
      return redeemPrivateCode(uid, id, now);
    }
    if (view === "market") {
      const row = getListing.get(id);
      requireInput(row?.status === "published", 404, "NOT_FOUND");
      const { layout } = open("listing:" + id, row.payload);
      requireInput(!rejectedButtons(layout), 422, "LAYOUT_BUTTON_TEXT_REJECTED");
      let copy;
      for (let attempt = 0; ; attempt++) {
        const revision = accountStorage.revision(uid);
        copy = await marketCopy(uid, id, row, layout, revision);
        requireInput(authorized(), 401, "ACCOUNT_AUTH_REQUIRED");
        requireInput(activeUser.get(uid), 403, "FORBIDDEN");
        requireInput(listingMeta.get(id)?.revision === row.revision, 409, "CONCURRENT_OPERATION");
        if (accountStorage.revision(uid) === revision) break;
        // A parallel import or edit won the race. Read it once before reporting a conflict.
        requireInput(attempt === 0, 409, "CONCURRENT_OPERATION");
      }
      requireInput(copy, 409, "CONCURRENT_OPERATION");
      const imported = accountStorage.importLayout(uid, { ...layout, id: copy }, () => {
        putCopy.run(uid, copy, id);
        recordUse(id, uid);
      });
      return { ...imported, uses: listingMeta.get(id).uses };
    }
    requireInput(view === "inbox");
    const row = getShare.get(id, uid, now);
    requireInput(row, 404, "NOT_FOUND");
    if (row.accepted !== null) return { id: "share-" + id };
    const { layout, notice } = readShare(row, uid);
    requireInput(!rejectedButtons(layout), 422, "LAYOUT_BUTTON_TEXT_REJECTED");
    const copy = "share-" + id;
    return accountStorage.importLayout(uid, { ...layout, id: copy }, () => {
      const keep = notice && db.prepare("SELECT 1 FROM account_notices WHERE recipient=? AND kind='layout_share' AND ref=?").get(uid, id);
      const receipt = keep ? sealShare(id, uid, { notice }) : null;
      db.prepare("UPDATE layout_exchange_shares SET accepted=?,payload=?,next_mail=0 WHERE id=? AND recipient=?")
        .run(now, receipt, id, uid);
      if (row.listing) {
        putCopy.run(uid, copy, row.listing);
        if (addEngagement.run(row.listing, uid, "share").changes) addShare.run(row.listing);
      }
    });
  }

  function recordUse(listing, uid) {
    if (addEngagement.run(listing, uid, "use").changes) addUse.run(listing);
  }

  function markUsed(uid, id, layout) {
    const link = findCopy.get(uid, id);
    const listing = link && listingMeta.get(link.listing);
    if (listing?.status !== "published" || fingerprint(layout) !== listing.fingerprint) return;
    sqliteTransaction(db, () => recordUse(listing.id, uid));
  }

  function review(id, revision, status) {
    requireInput(["published", "rejected"].includes(status) && Number.isSafeInteger(revision) && revision >= 0);
    const row = getListing.get(id);
    requireInput(row, 404, "NOT_FOUND");
    const image = iconState(row);
    requireInput(image !== "pending" && (status !== "published" || row.status === "published" ||
      !image || image === "approved"), 409, "CONCURRENT_OPERATION");
    const update = db.prepare("UPDATE layout_exchange_listings SET status=?,revision=revision+1,reviewed=1 WHERE id=? AND revision=?")
      .run(status, id, revision);
    requireInput(update.changes, 409, "CONCURRENT_OPERATION");
    if (row.status !== status) {
      if (status === "published") indexListing(row.seq, open("listing:" + id, row.payload));
      else db.prepare("DELETE FROM layout_exchange_catalog WHERE seq=?").run(row.seq);
    }
    return { status, revision: revision + 1 };
  }

  async function sendPending() {
    const now = Date.now();
    const rows = db.prepare(`UPDATE layout_exchange_shares SET tries=tries+1,next_mail=?
      WHERE seq IN (SELECT seq FROM layout_exchange_shares WHERE next_mail>0 AND next_mail<=?
        AND expires>? AND tries<? ORDER BY next_mail LIMIT 4)
      RETURNING seq,recipient,address_hash,tries`).all(now + 5 * 60_000, now, now, mailTries);
    for (const row of rows) {
      let next = 0;
      try {
        const account = db.prepare("SELECT email_enc FROM users WHERE id=? AND email_hmac=? AND has_email=1 AND locked=0")
          .get(row.recipient, row.address_hash);
        if (account && db.prepare("SELECT 1 FROM layout_exchange_shares WHERE seq=? AND accepted IS NULL").get(row.seq)) {
          await mail(row.recipient, account.email_enc);
        }
      } catch {
        if (row.tries < mailTries) next = Date.now() + 60_000 * 2 ** row.tries;
        else console.warn("[LayoutExchange] Share notification delivery failed");
      }
      db.prepare("UPDATE layout_exchange_shares SET next_mail=? WHERE seq=? AND accepted IS NULL").run(next, row.seq);
    }
  }

  function prune(now) {
    db.prepare("DELETE FROM layout_exchange_captcha WHERE expires<=?").run(now);
    db.prepare("DELETE FROM layout_exchange_submissions WHERE day<?").run(dayOf(now) - 2);
    db.prepare("DELETE FROM layout_exchange_codes WHERE expires<=?").run(now);
    db.prepare("DELETE FROM layout_exchange_shares WHERE expires<=?").run(now);
    db.prepare("DELETE FROM account_notices WHERE expires<=?").run(now);
    loginAlerts.prune(now);
  }

  function maintain() {
    if (runtime.delivery) return;
    const now = Date.now();
    if (now >= (runtime.maintainAt ?? 0)) {
      runtime.maintainAt = now + 60_000;
      try { prune(now); } catch { console.error("[LayoutExchange] Maintenance failed"); }
    }
    runtime.delivery = sendPending().catch(() => console.error("[LayoutExchange] Notification queue failed"))
      .finally(() => { runtime.delivery = null; });
  }

  function start() {
    timer = setInterval(maintain, 3000).unref();
  }

  return { loginAlerts, rejectedText, rejectedButtons, completeIcon, checkSubmission, allowSubmission, submit, notifications, notification, deleteNotification, page, marketPage, games, detail, publisher, setEngagement,
    latestNotice, latestUnreadNotice, markNoticeRead, recordMention, recordMailRejection,
    deleteListing, importLayout, markUsed, review, start, maintain,
    async close() {
      clearInterval(timer);
      await runtime.delivery;
    } };
}
