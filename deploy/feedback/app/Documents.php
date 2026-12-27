<?php
declare(strict_types=1);

require_once __DIR__.'/WikiStore.php';

trait Documents
{
    private ?WikiStore $wikiStore = null;

    private function documents(): WikiStore
    {
        return $this->wikiStore ??= new WikiStore();
    }

    private function documentSlug(mixed $slug): string
    {
        if (!WikiStore::validSlug($slug)) throw new FeedbackError(422, 'slug');
        return $slug;
    }

    public function documentIndex(array $params): array
    {
        $query = $params['q'] ?? '';
        if (!is_string($query) || mb_strlen($query) > 64) throw new FeedbackError(422, 'invalid');
        $query = trim($query);
        $page = $this->communityPage($params);
        $docs = $this->documents();
        $items = $docs->rows("SELECT p.slug,r.title,r.created,r.revision,p.section FROM wiki_directory p
            JOIN wiki_revisions r ON p.current=r.seq JOIN wiki_sections s ON s.id=p.section
            WHERE ?='' OR instr(lower(r.title),lower(?))>0 OR instr(p.slug,lower(?))>0 OR instr(lower(r.markdown),lower(?))>0
                OR instr(lower(s.title),lower(?))>0
            ORDER BY s.id='more',s.created,s.rowid,p.slug='guide' DESC,p.slug='community' DESC,
                p.slug='contributing' DESC,r.created DESC,p.slug LIMIT 31 OFFSET ?",
            [$query,$query,$query,$query,$query,($page-1)*30]);
        return ['items' => array_slice($items, 0, 30), 'more' => count($items)>30, 'sections' => $this->directorySections()];
    }

    private function localCredits(array $authors): array
    {
        if (!$authors) return [];
        $people = $this->visibleAuthors($this->db->table('feedback_people'), 'user_id')
            ->whereIn('user_id', array_unique($authors))->pluck('display_name', 'user_id')->all();
        $byId = [];
        foreach (array_chunk(array_keys($people), 26) as $batch) {
            $profiles = $this->authorProfiles($batch);
            foreach ($batch as $id) {
                $byId[$id] = ['name' => $people[$id], 'avatar' => $profiles['avatars']->{$id} ?? null,
                    'contributor' => $profiles['contributors']->{$id} ?? false, 'source' => 'community'];
            }
        }
        return $byId;
    }

    public function documentCredits(string $slug, array $params): array
    {
        $wiki = $this->documents();
        if (!$wiki->current($slug)) throw new FeedbackError(404, 'missing');
        $page = $this->communityPage($params);
        $private = $this->db->table('feedback_suspensions')->pluck('user_id')->all();
        $hidden = json_encode(array_values(array_unique([...$private, ...$this->blocked])), JSON_THROW_ON_ERROR);
        $rows = $wiki->rows("SELECT c.*,a.image FROM (
            SELECT actor,NULL AS github_id,NULL AS login,min(seq) AS first_edit
            FROM wiki_revisions WHERE slug=? AND actor IS NOT NULL AND actor NOT IN (SELECT value FROM json_each(?)) GROUP BY actor
            UNION ALL SELECT NULL,c.github_id,c.login,min(r.seq) FROM wiki_credits c JOIN wiki_revisions r ON r.seq=c.seq
            WHERE r.slug=? GROUP BY c.github_id
        ) AS c LEFT JOIN wiki_avatars a ON c.github_id=a.github_id AND a.expires>?
        ORDER BY c.first_edit,c.github_id LIMIT 25 OFFSET ?", [$slug,$hidden,$slug,time(),($page-1)*24]);
        $visible = array_slice($rows, 0, 24);
        $people = $this->localCredits(array_filter(array_column($visible, 'actor')));
        $list = [];
        foreach ($visible as $row) {
            if ($row['github_id']) {
                $list[] = ['source' => 'github', 'name' => $row['login'],
                    'avatar' => $row['image'],
                    'url' => 'https://github.com/'.$row['login']];
            } elseif (isset($people[$row['actor']])) {
                $list[] = $people[$row['actor']];
            }
        }
        return ['items' => $list, 'more' => count($rows)>24];
    }

    public function document(string $slug, array $params): array
    {
        $wiki = $this->documents();
        $current = $wiki->current($slug);
        if (!$current) throw new FeedbackError(404, 'missing');
        $revision = $params['revision'] ?? $current['revision'];
        if (!is_string($revision) || !preg_match('/^[a-f0-9]{40}$/D', $revision)) throw new FeedbackError(422, 'invalid');
        $row = $revision === $current['revision'] ? $current :
            $wiki->first('SELECT * FROM wiki_revisions WHERE slug=? AND revision=?', [$slug,$revision]);
        if (!$row) throw new FeedbackError(404, 'missing');
        $section = $wiki->first('SELECT section FROM wiki_directory WHERE slug=?', [$slug]);
        return ['slug' => $slug, 'title' => $row['title'], 'markdown' => $row['markdown'], 'created' => $row['created'],
            'revision' => $row['revision'], 'current' => $current['revision'], 'section' => $section['section'] ?? null];
    }

    public function documentHistory(string $slug, array $params): array
    {
        $page = $this->communityPage($params);
        $wiki = $this->documents();
        if (!$wiki->current($slug)) throw new FeedbackError(404, 'missing');
        $rows = $wiki->rows('SELECT seq,revision,created,summary,actor FROM wiki_revisions WHERE slug=? ORDER BY seq DESC LIMIT 21 OFFSET ?',
            [$slug,($page-1)*20]);
        $items = array_slice($rows, 0, 20);
        $people = $this->localCredits(array_filter(array_column($items, 'actor')));
        foreach ($items as &$row) {
            if ($row['actor'] !== null) {
                $row['authors'] = isset($people[$row['actor']]) ? [$people[$row['actor']]['name']] : [];
                if (!$row['authors']) $row['summary'] = '';
            } else {
                $row['authors'] = array_column($wiki->rows('SELECT login FROM wiki_credits WHERE seq=? ORDER BY github_id', [$row['seq']]), 'login');
            }
            unset($row['seq'], $row['actor']);
        }
        return ['items' => $items, 'more' => count($rows)>20];
    }

    public function documentRefs(string $slug, array $params): array
    {
        $page = $this->communityPage($params);
        if (!$this->documents()->current($slug)) throw new FeedbackError(404, 'missing');
        $items = $this->visibleAuthors($this->baseQuery(), 'p.user_id')
            ->leftJoin('feedback_git_numbers as n','n.topic','=','f.topic')
            ->join('posts as p', 'p.discussion_id', '=', 'f.topic')->join('feedback_doc_refs as ref', 'ref.post', '=', 'p.id')
            ->where('ref.slug', $slug)->whereNull('p.hidden_at')->where('p.is_private', 0)->where('p.type', 'comment')
            ->orderByDesc('p.id')->offset(($page-1)*10)->limit(11)->get(['f.topic','n.number as issueNumber','d.title','p.id as post']);
        return ['items' => $items->take(10)->values(), 'more' => count($items)>10];
    }

    private function documentLinks(string $text): array
    {
        preg_match_all('/\[\[(?:doc|文档):([a-z0-9-]{1,64})\]\]/u', $text, $matches);
        $slugs = array_unique($matches[1]);
        if (count($slugs) > 12) throw new FeedbackError(422, 'docsLimit');
        if (!$slugs) return [];
        return array_column($this->documents()->rows('SELECT slug FROM wiki_pages WHERE slug IN (SELECT value FROM json_each(?))',
            [json_encode(array_values($slugs), JSON_THROW_ON_ERROR)]), 'slug');
    }

    private function documentNames(array $posts): object
    {
        $slugs = $this->db->table('feedback_doc_refs')->whereIn('post', $posts)->distinct()->pluck('slug')->all();
        if (!$slugs) return new stdClass();
        return (object) array_column($this->documents()->rows('SELECT p.slug,r.title FROM wiki_pages p
            JOIN wiki_revisions r ON p.current=r.seq WHERE p.slug IN (SELECT value FROM json_each(?))',
            [json_encode($slugs, JSON_THROW_ON_ERROR)]), 'title', 'slug');
    }

    private function verifyDocumentRequest(array $input): void
    {
        $validation = $input['validation'] ?? null;
        if (!is_array($validation) || array_diff(array_keys($validation), ['lot_number','captcha_output','pass_token','gen_time','captcha_id'])) {
            throw new FeedbackError(403, 'captcha');
        }
        $check = $this->bridge->call('captcha', ['grant' => $this->grant, 'validation' => $validation]);
        if (($check['verified'] ?? null) !== true) throw new FeedbackError(403, 'captcha');
        $this->validateWrite($_SERVER['HTTP_X_CSRF_TOKEN'] ?? '');
    }

    private function propose(array $input): array
    {
        $this->rate('wiki-edit', 10, 600);
        $this->rate('wiki-daily', 50, 86400);
        $slug = $this->documentSlug($input['slug'] ?? '');
        $markdown = $this->field($input, 'markdown', 2, WikiStore::MAX_BYTES)."\n";
        $title = WikiStore::title($markdown);
        $summary = $this->field($input, 'summary', 2, 160, false);
        if (!$title || str_contains($markdown, "\u{00b7}") ||
            preg_match('/(?:gh[pousr]_|github_pat_|AKIA|sk-)[a-z0-9_-]{14,}/i', $markdown)) {
            throw new FeedbackError(422, 'document');
        }
        $base = $input['base'] ?? '';
        if (!is_string($base) || ($base !== '' && !preg_match('/^[0-9a-f]{40}$/D', $base))) throw new FeedbackError(422, 'invalid');
        if ($base !== '' && isset($input['section'])) throw new FeedbackError(403, 'denied');
        $section = $base === '' ? $this->sectionId($input['section'] ?? 'more') : null;
        $resolve = $input['resolveNote'] ?? null;
        if ($resolve !== null && (!$this->admin || !is_array($resolve))) throw new FeedbackError(403, 'denied');
        $this->verifyDocumentRequest($input);
        $wiki = $this->documents();
        $id = bin2hex(random_bytes(16));
        $now = time();
        $actor = $this->actor->id;
        $status = $this->admin ? 'queued' : 'pending';
        return $wiki->transaction(function () use ($slug,$title,$base,$markdown,$summary,$actor,$id,$wiki,$status,$now,$resolve,$section) {
            $current = $wiki->current($slug);
            if (($current['revision'] ?? '') !== $base) throw new FeedbackError(409, 'conflict');
            if (($current['markdown'] ?? '') === $markdown) throw new FeedbackError(422, 'unchanged');
            if ($wiki->first("SELECT id FROM wiki_proposals WHERE slug=? AND ((actor=? AND status='pending')
                OR status IN ('queued','publishing'))", [$slug,$actor])) throw new FeedbackError(409, 'pending');
            $wiki->run('INSERT INTO wiki_proposals(id,slug,title,base,markdown,summary,actor,status,created,reviewed,reviewer)
                VALUES(?,?,?,?,?,?,?,?,?,?,?)', [$id,$slug,$title,$base,$markdown,$summary,$actor,$status,$now,
                    $this->admin ? $now : null,$this->admin ? $actor : null]);
            if ($section !== null) $wiki->run('INSERT INTO wiki_proposal_sections(proposal,section) VALUES(?,?)', [$id,$section]);
            if ($resolve !== null) $this->linkDocumentNote($resolve, $slug, $id);
            return ['id' => $id, 'status' => $status];
        });
    }

    private function reviewDocument(array $input): array
    {
        $id = $input['id'] ?? '';
        $action = $input['decision'] ?? '';
        if (!is_string($id) || !preg_match('/^[a-f0-9]{32}$/D', $id) || !in_array($action,['approve','reject','cancel'],true)) {
            throw new FeedbackError(422, 'invalid');
        }
        if ($action !== 'cancel' && !$this->admin) throw new FeedbackError(403, 'denied');
        $reason = $action === 'reject' ? $this->field($input, 'reason', 2, 160, false) : null;
        $this->rate('wiki-review', 60, 60);
        $wiki = $this->documents();
        return $wiki->transaction(function () use ($wiki,$id,$action,$reason) {
            $change = $wiki->first("SELECT * FROM wiki_proposals WHERE id=? AND status='pending'", [$id]);
            if (!$change) throw new FeedbackError(409, 'conflict');
            if ($action === 'cancel' && $change['actor'] !== $this->actor->id) throw new FeedbackError(403, 'denied');
            $status = match ($action) {'cancel' => 'cancelled','approve' => 'queued','reject' => 'rejected'};
            if ($action === 'approve') {
                if ($this->suspended($change['actor'])) throw new FeedbackError(403, 'denied');
                $current = $wiki->current($change['slug']);
                if (($current['revision'] ?? '') !== $change['base']) throw new FeedbackError(409, 'conflict');
                if ($wiki->first("SELECT 1 FROM wiki_proposals WHERE slug=? AND status IN ('queued','publishing')",
                    [$change['slug']])) throw new FeedbackError(409, 'pending');
            }
            $wiki->run('UPDATE wiki_proposals SET status=?,reason=?,reviewed=?,reviewer=? WHERE id=?',
                [$status,$reason,time(),$this->actor->id,$id]);
            return ['status' => $status];
        });
    }

    public function proposals(array $params): array
    {
        if (!$this->actor) throw new FeedbackError(401, 'login');
        $review = ($params['review'] ?? '') === '1';
        if ($review && !$this->admin) throw new FeedbackError(403, 'denied');
        $wiki = $this->documents();
        $where = $review ? "status='pending'" : 'actor=?';
        $args = $review ? [] : [$this->actor->id];
        if (isset($params['id'])) {
            if (!is_string($params['id']) || !preg_match('/^[a-f0-9]{32}$/D',$params['id'])) throw new FeedbackError(422, 'invalid');
            $row = $wiki->first('SELECT id,slug,title,base,markdown,summary,status,reason,created,revision FROM wiki_proposals WHERE '.$where.' AND id=?',
                [...$args,$params['id']]);
            if (!$row) throw new FeedbackError(404, 'missing');
            $row['previous'] = $wiki->current($row['slug'])['markdown'] ?? '';
            $row['section'] = $wiki->first('SELECT section FROM wiki_proposal_sections WHERE proposal=?', [$row['id']])['section'] ?? null;
            return $row;
        }
        $page = $this->communityPage($params);
        $rows = $wiki->rows('SELECT id,slug,title,summary,status,reason,created,actor,
            (SELECT section FROM wiki_proposal_sections WHERE proposal=wiki_proposals.id) AS section FROM wiki_proposals WHERE '.$where.
            ' ORDER BY created DESC,id LIMIT 21 OFFSET ?', [...$args,($page-1)*20]);
        $items = array_slice($rows, 0, 20);
        $authors = $this->localCredits(array_column($items,'actor'));
        foreach ($items as &$item) {
            $item['author'] = $authors[$item['actor']]['name'] ?? '';
            unset($item['actor']);
        }
        return ['items' => $items, 'more' => count($rows)>20];
    }
}
