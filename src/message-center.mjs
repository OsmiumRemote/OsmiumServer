import MarkdownIt from "markdown-it";

export const messageCenterPath = "/api/message-center";
export const accountMessagePath = "/api/account/message-center";
const pageSize = 30;
const markdown = new MarkdownIt("commonmark", { html: false, linkify: false, maxNesting: 12 });
const forbidden = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u;

export function parseMessageId(value) {
  if (typeof value === "number") return Number.isSafeInteger(value) && value > 0 ? value : null;
  if (typeof value !== "string" || !/^[1-9]\d{0,15}$/.test(value)) return null;
  return parseMessageId(Number(value));
}

function httpsLink(value) {
  if (!value || value.length > 2048) return undefined;
  try {
    const parsed = new URL(value);
    if (parsed.protocol === "https:" && parsed.hostname && !parsed.username && !parsed.password) return parsed.href;
  } catch {
  }
}

function inlineRuns(tokens) {
  const runs = [];
  let bold = 0;
  let italic = 0;
  let link;
  for (const token of tokens) {
    switch (token.type) {
      case "strong_open": bold++; break;
      case "strong_close": bold--; break;
      case "em_open": italic++; break;
      case "em_close": italic--; break;
      case "link_open": link = httpsLink(token.attrGet("href")); break;
      case "link_close": link = undefined; break;
      case "softbreak":
      case "hardbreak":
        runs.push({ text: "\n" });
        break;
      case "image": {
        const image = httpsLink(token.attrGet("src"));
        if (image || token.content) runs.push({ text: token.content, ...(image && { image }) });
        break;
      }
      case "text":
      case "code_inline":
        if (token.content) runs.push({
          text: token.content,
          ...(bold > 0 && { bold: true }),
          ...(italic > 0 && { italic: true }),
          ...(token.type === "code_inline" && { code: true }),
          ...(link && { link })
        });
        break;
    }
  }
  return runs;
}

function renderMarkdown(source) {
  const blocks = [];
  const lists = [];
  let quoteDepth = 0;
  let heading = 0;
  let marker;
  for (const token of markdown.parse(source, {})) {
    switch (token.type) {
      case "heading_open": heading = Number(token.tag.slice(1)); break;
      case "heading_close": heading = 0; break;
      case "blockquote_open": quoteDepth++; break;
      case "blockquote_close": quoteDepth--; break;
      case "bullet_list_open": lists.push({ next: null }); break;
      case "ordered_list_open": lists.push({ next: Number(token.attrGet("start") ?? 1) }); break;
      case "ordered_list_close":
      case "bullet_list_close": lists.pop(); break;
      case "list_item_open": {
        const list = lists.at(-1);
        marker = list.next === null ? "-" : `${list.next++}.`;
        break;
      }
      case "list_item_close": marker = undefined; break;
      case "fence":
      case "code_block":
        blocks.push({ kind: "code", runs: [{ text: token.content.replace(/\n$/, "") }] });
        break;
      case "hr":
        blocks.push({ kind: "rule", runs: [] });
        break;
      case "inline": {
        const runs = inlineRuns(token.children ?? []);
        if (runs.length) blocks.push({
          kind: heading ? "heading" : quoteDepth ? "quote" : "paragraph",
          ...(heading && { level: heading }),
          ...(lists.length && { indent: lists.length }),
          ...(marker && { marker }),
          runs
        });
        marker = undefined;
        break;
      }
    }
  }
  const text = blocks.flatMap(block => block.runs.map(run => run.text).join("")).join(" ").replace(/\s+/g, " ").trim();
  if ((!text && !blocks.some(block => block.runs.some(run => run.image))) || blocks.length > 240 ||
      blocks.reduce((total, block) => total + block.runs.length, 0) > 1000) return null;
  const serialized = JSON.stringify(blocks);
  if (Buffer.byteLength(serialized) > 128 * 1024) return null;
  return { blocks: serialized, preview: Array.from(text).slice(0, 180).join("") };
}

export function normalizeMessageChange(input) {
  if (input?.action === "visibility") {
    const id = parseMessageId(input.id);
    return id && Number.isSafeInteger(input.revision) && input.revision > 0 && typeof input.enabled === "boolean"
      ? { action: "visibility", id, revision: input.revision, enabled: input.enabled } : null;
  }
  if (input?.action !== "create" && input?.action !== "edit") return null;
  if (typeof input.title !== "string" || typeof input.markdown !== "string") return null;
  const title = input.title.trim();
  const source = input.markdown.trim();
  if (!title || title.length > 120 || /[\r\n\t]/u.test(title) || forbidden.test(title) || !title.isWellFormed() ||
      !source || source.length > 12000 || Buffer.byteLength(source) > 24000 || forbidden.test(source) || !source.isWellFormed() ||
      !renderMarkdown(source)) return null;
  const value = { action: input.action, title, markdown: source };
  if (input.action === "create") return value;
  const id = parseMessageId(input.id);
  return id && Number.isSafeInteger(input.revision) && input.revision > 0 ? { ...value, id, revision: input.revision } : null;
}

function summary(row) {
  return { id: row.id, title: row.title, preview: row.preview, publishedAt: row.created_at };
}

export function createMessageCenter(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS account_deleted_announcements (
    uid TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    message_id INTEGER NOT NULL REFERENCES message_center(id) ON DELETE CASCADE,
    PRIMARY KEY(uid,message_id)
  ) WITHOUT ROWID`);
  const visible = `enabled=1 AND NOT EXISTS (SELECT 1 FROM account_deleted_announcements d
    WHERE d.uid=? AND d.message_id=message_center.id)`;
  const inbox = db.prepare(`SELECT id,title,preview,created_at FROM message_center
    WHERE ${visible} AND id < ? ORDER BY id DESC LIMIT ?`);
  const accountLatest = db.prepare(`SELECT id FROM message_center WHERE ${visible} ORDER BY id DESC LIMIT 1`);
  const accountDetail = db.prepare(`SELECT id,title,preview,created_at,blocks FROM message_center WHERE ${visible} AND id=?`);
  const remove = db.prepare(`INSERT OR IGNORE INTO account_deleted_announcements(uid,message_id)
    SELECT ?,id FROM message_center WHERE id=? AND enabled=1`);
  const removed = db.prepare("SELECT 1 FROM account_deleted_announcements WHERE uid=? AND message_id=?");
  const list = db.prepare(`SELECT id,title,preview,created_at FROM message_center
    WHERE enabled=1 AND id < ? ORDER BY id DESC LIMIT ?`);
  const latest = db.prepare("SELECT id FROM message_center WHERE enabled=1 ORDER BY id DESC LIMIT 1");
  const detail = db.prepare("SELECT id,title,preview,created_at,blocks FROM message_center WHERE enabled=1 AND id=?");
  const adminList = db.prepare(`SELECT id,title,preview,created_at,enabled,revision FROM message_center
    WHERE id < ? ORDER BY id DESC LIMIT ?`);
  const adminDetail = db.prepare("SELECT id,title,markdown,enabled,revision FROM message_center WHERE id=?");
  const insert = db.prepare(`INSERT INTO message_center(title,preview,markdown,blocks,created_at) VALUES(?,?,?,?,?)`);
  const edit = db.prepare(`UPDATE message_center SET title=?,preview=?,markdown=?,blocks=?,revision=revision+1
    WHERE id=? AND revision=?`);
  const visibility = db.prepare(`UPDATE message_center SET enabled=?,revision=revision+1 WHERE id=? AND revision=?`);
  const exists = db.prepare("SELECT 1 FROM message_center WHERE id=?");

  function readPage(before, includeHidden = false) {
    const rows = (includeHidden ? adminList : list).all(before ?? Number.MAX_SAFE_INTEGER, pageSize + 1);
    const items = rows.slice(0, pageSize).map(row => ({
      ...summary(row),
      ...(includeHidden && { enabled: Boolean(row.enabled), revision: row.revision })
    }));
    return { items, nextBefore: rows.length > pageSize ? items.at(-1).id : null };
  }

  function listForAccount(exchange, userId, cursor, now, options) {
    const bounds = cursor === null ? [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER] :
      cursor.split(":").map(parseMessageId);
    if (bounds.length !== 2 || !bounds.every(Boolean)) return null;
    const [publicBefore, shareBefore] = bounds;
    const announcements = inbox.all(userId, publicBefore, pageSize + 1).map(summary);
    const shares = exchange.notifications(userId, shareBefore, now, pageSize + 1, options);
    const items = [];
    let i = 0, j = 0;
    while (items.length < pageSize && (i < announcements.length || j < shares.length)) {
      const takeShare = j < shares.length &&
        (i === announcements.length || shares[j].publishedAt >= announcements[i].publishedAt);
      items.push(takeShare ? shares[j++] : announcements[i++]);
    }
    const next = i < announcements.length || j < shares.length;
    const publicBound = i ? announcements[i - 1].id : publicBefore;
    const shareBound = j ? -shares[j - 1].id : shareBefore;
    return { items, nextCursor: next ? publicBound + ":" + shareBound : null,
      latestId: accountLatest.get(userId)?.id ?? 0, latestShareId: shares.length ? -shares[0].id : 0 };
  }

  function apply(change) {
    const { action, id, title, markdown: source, revision, enabled } = change;
    if (action === "visibility") {
      if (!exists.get(id)) return { status: 404 };
      return visibility.run(Number(enabled), id, revision).changes ? { status: 200, id } : { status: 409 };
    }
    const formatted = renderMarkdown(source);
    if (!formatted) return { status: 400 };
    const blocks = formatted.blocks;
    if (action === "create") {
      const row = insert.run(title, formatted.preview || title, source, blocks, Date.now());
      return { status: 201, id: Number(row.lastInsertRowid) };
    }
    if (action !== "edit" || !exists.get(id)) return { status: 404 };
    return edit.run(title, formatted.preview || title, source, blocks, id, revision).changes ? { status: 200, id } : { status: 409 };
  }

  return {
    list(before) {
      return { ...readPage(before), latestId: latest.get()?.id ?? 0 };
    },
    listForAccount,
    getForAccount(userId, id) {
      const row = accountDetail.get(userId, id);
      return row ? { ...summary(row), blocks: JSON.parse(row.blocks) } : null;
    },
    deleteForAccount(userId, id) {
      return Boolean(remove.run(userId, id).changes || removed.get(userId, id));
    },
    listForAdmin(before) {
      return readPage(before, true);
    },
    getForAdmin(id) {
      return adminDetail.get(id) ?? null;
    },
    get(id) {
      const row = detail.get(id);
      return row ? { ...summary(row), blocks: JSON.parse(row.blocks) } : null;
    },
    apply
  };
}
