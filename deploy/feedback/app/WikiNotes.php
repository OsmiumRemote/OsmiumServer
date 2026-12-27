<?php
declare(strict_types=1);

require_once __DIR__.'/WikiNoteText.php';

trait WikiNotes
{
    private function noteId(mixed $id): string
    {
        if (!is_string($id) || !preg_match('/^[a-f0-9]{32}$/D', $id)) throw new FeedbackError(422, 'invalid');
        return $id;
    }

    private function suggestDocumentText(array $input): array
    {
        $this->rate('wiki-note', 12, 600);
        $this->rate('wiki-note-daily', 60, 86400);
        $slug = $this->documentSlug($input['slug'] ?? null);
        $revision = $input['revision'] ?? null;
        if (!is_string($revision) || !preg_match('/^[a-f0-9]{40}$/D', $revision)) throw new FeedbackError(422, 'invalid');
        $first = $input['first'] ?? null;
        $last = $input['last'] ?? null;
        $quote = $this->field($input, 'quote', 1, 600);
        $message = $this->field($input, 'message', 4, 1200);
        WikiNoteText::check($message);
        WikiNoteText::check($quote);
        $wiki = $this->documents();
        $current = $wiki->current($slug);
        if (!$current || $current['revision'] !== $revision) throw new FeedbackError(409, 'noteStale');
        WikiNoteText::selection($current['markdown'], $first, $last, $quote);
        $this->verifyDocumentRequest($input);
        $actor = $this->actor->id;
        $id = bin2hex(random_bytes(16));
        $payload = $this->bridge->seal('wiki-note:'.$id, ['quote' => $quote, 'message' => $message]);
        return $wiki->transaction(function () use ($wiki, $actor, $id, $slug, $revision, $first, $last, $payload, $quote, $message) {
            if (($wiki->current($slug)['revision'] ?? '') !== $revision) throw new FeedbackError(409, 'noteStale');
            $pending = $wiki->rows("SELECT id,payload FROM wiki_notes WHERE actor=? AND slug=? AND revision=?
                AND first_line=? AND last_line=? AND status='pending' ORDER BY created DESC LIMIT 60",
                [$actor, $slug, $revision, $first, $last]);
            foreach ($pending as $prior) {
                $data = $this->bridge->open('wiki-note:'.$prior['id'], $prior['payload']);
                if ($data['quote'] === $quote && $data['message'] === $message) return ['id' => $prior['id']];
            }
            $wiki->run("INSERT INTO wiki_notes(id,slug,revision,first_line,last_line,payload,actor,status,created)
                VALUES(?,?,?,?,?,?,?,'pending',?)", [$id, $slug, $revision, $first, $last, $payload, $actor, time()]);
            return ['id' => $id];
        });
    }

    public function documentNotes(array $params): array
    {
        if (!$this->actor) throw new FeedbackError(401, 'login');
        $scope = $params['scope'] ?? 'mine';
        $review = $scope === 'review';
        $editor = $scope === 'editor';
        if ($review && !$this->admin) throw new FeedbackError(403, 'denied');
        $page = $this->communityPage($params);
        $wiki = $this->documents();
        $where = [];
        $args = [];
        if ($review) {
            $state = $params['status'] ?? 'pending';
            if ($state === 'failed') {
                $where[] = "x.state='failed'";
            } else {
                if (!in_array($state, ['pending','private','shared','resolved','rejected'], true)) {
                    throw new FeedbackError(422, 'invalid');
                }
                $where[] = 'n.status=?';
                $args[] = $state;
            }
        } elseif ($editor) {
            $where[] = 'n.slug=?';
            $args[] = $this->documentSlug($params['slug'] ?? null);
            $where[] = $this->admin && isset($params['id']) ? "n.status IN ('private','shared')" : "n.status='shared'";
        } elseif ($scope === 'mine') {
            $where[] = 'n.actor=?';
            $args[] = $this->actor->id;
        } else throw new FeedbackError(422, 'invalid');
        if (isset($params['id'])) {
            $where[] = 'n.id=?';
            $args[] = $this->noteId($params['id']);
        }
        if ($scope !== 'mine') {
            $hidden = array_unique([...$this->blocked, ...$this->db->table('feedback_suspensions')->pluck('user_id')->all()]);
            if ($hidden) {
                $where[] = 'n.actor NOT IN (SELECT value FROM json_each(?))';
                $args[] = json_encode(array_values($hidden), JSON_THROW_ON_ERROR);
            }
        }
        $rows = $wiki->rows('SELECT n.*,r.title,r.markdown,x.state AS export_state,x.comment
            FROM wiki_notes n JOIN wiki_revisions r ON r.slug=n.slug AND r.revision=n.revision
            LEFT JOIN wiki_note_exports x ON x.note=n.id WHERE '.implode(' AND ', $where).
            ' ORDER BY n.created DESC,n.id LIMIT 11 OFFSET ?', [...$args, ($page-1)*10]);
        $visible = array_slice($rows, 0, 10);
        $authors = $review && $visible ? $this->db->table('feedback_people')->whereIn('user_id', array_column($visible, 'actor'))
            ->pluck('display_name', 'user_id')->all() : [];
        $current = [];
        $items = [];
        foreach ($visible as $row) {
            $id = $row['id'];
            $slug = $row['slug'];
            if (!array_key_exists($slug, $current)) $current[$slug] = $wiki->current($slug);
            $location = WikiNoteText::locate($row, $row['markdown'], $current[$slug]);
            $text = $this->bridge->open('wiki-note:'.$id, $row['payload']);
            $entry = [
                'id' => $id, 'title' => $row['title'], 'slug' => $slug, 'revision' => $row['revision'],
                'first' => $row['first_line'], 'last' => $row['last_line'], 'quote' => $text['quote'],
                'message' => $text['message'], 'created' => $row['created'], 'status' => $row['status'],
                'version' => $row['version'], 'current' => $current[$slug]['revision'] ?? null,
                'location' => $location, 'comment' => $row['comment']
            ];
            if ($review) {
                $entry['author'] = $authors[$row['actor']] ?? '';
                $entry['sync'] = $row['export_state'];
            }
            if (!$editor && $row['reason'] !== null) $entry['reason'] = $this->bridge->open('wiki-reason:'.$id, $row['reason']);
            $items[] = $entry;
        }
        return ['items' => $items, 'more' => count($rows) > 10];
    }

    private function reviewDocumentNote(array $input): array
    {
        $id = $this->noteId($input['id'] ?? null);
        $action = $input['action'] ?? null;
        $version = $input['version'] ?? null;
        $github = $input['github'] ?? false;
        if (!is_int($version) || $version < 1 || !is_bool($github) || ($github && $action !== 'share') ||
            !in_array($action, ['share','private','reject','resolve','cancel','github'], true)) {
            throw new FeedbackError(422, 'invalid');
        }
        if ($action !== 'cancel' && !$this->admin) throw new FeedbackError(403, 'denied');
        $this->rate('wiki-note-decision', 60, 60);
        $reason = null;
        if ($action === 'reject') {
            $message = $this->field($input, 'reason', 2, 160, false);
            WikiNoteText::check($message);
            $reason = $this->bridge->seal('wiki-reason:'.$id, $message);
        }
        $wiki = $this->documents();
        return $wiki->transaction(function () use ($wiki,$id,$action,$version,$github,$reason) {
            $note = $wiki->first('SELECT n.*,x.state AS exported FROM wiki_notes n
                LEFT JOIN wiki_note_exports x ON x.note=n.id WHERE n.id=?', [$id]);
            if (!$note || ($action === 'cancel' && $note['actor'] !== $this->actor->id)) throw new FeedbackError(404, 'missing');
            $from = $note['status'];
            $allowed = match ($action) {
                'cancel', 'private' => $from === 'pending',
                'share', 'reject' => in_array($from, ['pending', 'private'], true),
                'resolve' => in_array($from, ['shared','private'], true),
                'github' => ($from === 'shared' && $note['exported'] === null) ||
                    (in_array($from, ['shared','resolved'], true) && $note['exported'] === 'failed')
            };
            if (!$allowed || $note['version'] !== $version) throw new FeedbackError(409, 'noteConflict');
            if (in_array($action, ['share', 'github', 'private'], true)) {
                if ($this->suspended($note['actor']) || in_array($note['actor'], $this->blocked, true)) {
                    throw new FeedbackError(403, 'denied');
                }
                if (!$wiki->current($note['slug'])) throw new FeedbackError(409, 'noteStale');
            }
            $status = match ($action) {
                'share' => 'shared', 'github' => $from, 'private' => 'private', 'resolve' => 'resolved',
                'reject' => 'rejected', 'cancel' => 'cancelled'
            };
            if ($github || $action === 'github') {
                $payload = $this->bridge->open('wiki-note:'.$id, $note['payload']);
                $body = WikiNoteText::comment($note, $payload);
                $wiki->run("INSERT INTO wiki_note_exports(note,state,body) VALUES(?,'queued',?)
                    ON CONFLICT(note) DO UPDATE SET state='queued',attempts=0,due=0,body=excluded.body
                    WHERE wiki_note_exports.state='failed'", [$id, $body]);
            }
            $wiki->run('UPDATE wiki_notes SET status=?,reviewed=?,reviewer=?,reason=?,version=version+1 WHERE id=?',
                [$status, time(), $action === 'cancel' ? null : $this->actor->id, $reason, $id]);
            return ['status' => $status];
        });
    }

    private function linkDocumentNote(array $input, string $slug, string $proposal): void
    {
        if (!$this->admin) throw new FeedbackError(403, 'denied');
        $wiki = $this->documents();
        $id = $this->noteId($input['id'] ?? null);
        $note = $wiki->first("SELECT version FROM wiki_notes WHERE id=? AND slug=? AND status IN ('private','shared')", [$id,$slug]);
        if (!$note || $note['version'] !== ($input['version'] ?? null)) throw new FeedbackError(409, 'noteConflict');
        $wiki->run('INSERT INTO wiki_note_resolutions(proposal,note,version) VALUES(?,?,?)', [$proposal, $id, $note['version']]);
    }
}
