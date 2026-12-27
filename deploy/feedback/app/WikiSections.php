<?php
declare(strict_types=1);

trait WikiSections
{
    private const SECTION_ICONS = [
        'guide' => '指南', 'more' => '文件夹', 'desktop' => '电脑', 'phone' => '手机',
        'network' => '网络', 'server' => '服务器', 'cloud' => '云端', 'shield' => '安全',
        'key' => '密钥', 'keyboard' => '键盘', 'gamepad' => '游戏', 'audio' => '音频',
        'settings' => '设置', 'terminal' => '终端', 'code' => '开发', 'bulb' => '技巧',
        'tools' => '工具', 'community' => '社区'
    ];

    private function sectionRole(): string
    {
        if ($this->admin) return 'admin';
        if (!$this->actor) return 'guest';
        try {
            $result = $this->bridge->call('avatars', ['ids' => [$this->identity['uid']]]);
            $contributor = $result['contributors'][0] ?? null;
            if (is_bool($contributor)) return $contributor ? 'contributor' : 'member';
        } catch (FeedbackError) {
            return 'unavailable';
        }
        return 'unavailable';
    }

    private function directorySections(): array
    {
        return $this->documents()->rows("SELECT s.id,s.title,s.icon,coalesce(t.total,0) AS total
            FROM wiki_sections s LEFT JOIN (SELECT section,count(*) AS total FROM wiki_directory GROUP BY section) t
            ON s.id=t.section ORDER BY s.id='more',s.created,s.rowid");
    }

    private function sectionId(mixed $id): string
    {
        if (!is_string($id) || !WikiStore::validSlug($id) ||
            !$this->documents()->first('SELECT 1 FROM wiki_sections WHERE id=?', [$id])) {
            throw new FeedbackError(422, 'sectionMissing');
        }
        return $id;
    }

    private function sectionTitle(array $input): array
    {
        $raw = $this->field($input, 'title', 1, 24, false);
        $title = Normalizer::normalize($raw, Normalizer::FORM_C);
        if ($title === false || !preg_match('/\A[\p{L}\p{N}][\p{L}\p{N}\p{M}\p{Zs}_+#&.\/()（）-]{0,23}\z/u', $title)) {
            throw new FeedbackError(422, 'sectionTitle');
        }
        $title = trim(preg_replace('/\p{Zs}+/u', ' ', $title));
        $key = Normalizer::normalize($title, Normalizer::FORM_KC);
        if ($key === false) throw new FeedbackError(422, 'sectionTitle');
        WikiNoteText::check($key);
        return [$title, mb_convert_case(str_replace(' ', '', $key), MB_CASE_FOLD, 'UTF-8')];
    }

    private function createSection(array $request, int $now): void
    {
        $wiki = $this->documents();
        if ($wiki->first('SELECT 1 FROM wiki_sections WHERE canonical=?', [$request['canonical']])) {
            throw new FeedbackError(409, 'sectionExists');
        }
        if (!isset(self::SECTION_ICONS[$request['icon']])) throw new FeedbackError(422, 'sectionIcon');
        $wiki->run('INSERT INTO wiki_sections(id,title,canonical,icon,created) VALUES(?,?,?,?,?)',
            [$request['id'],$request['title'],$request['canonical'],$request['icon'],$now]);
    }

    private function submitSection(array $input): array
    {
        $this->rate('wiki-section', 10, 600);
        $this->rate('wiki-section-daily', 50, 86400);
        $role = $this->sectionRole();
        if ($role === 'unavailable') throw new FeedbackError(503, 'sectionRole');
        if (!in_array($role, ['admin','contributor'], true) ||
            ($input['intent'] ?? null) !== ($this->admin ? 'create' : 'request')) {
            throw new FeedbackError(403, 'denied');
        }
        [$title, $canonical] = $this->sectionTitle($input);
        $icon = $input['icon'] ?? null;
        if (!is_string($icon) || !isset(self::SECTION_ICONS[$icon])) throw new FeedbackError(422, 'sectionIcon');
        $summary = ($input['summary'] ?? '') === '' ? '' : $this->field($input, 'summary', 1, 160, false);
        WikiNoteText::check($summary);
        $wiki = $this->documents();
        $this->verifyDocumentRequest($input);
        $actor = $this->actor->id;
        $id = bin2hex(random_bytes(16));
        $sealed = $this->bridge->seal('section-summary:'.$id, $summary);
        return $wiki->transaction(function () use ($wiki,$actor,$id,$title,$canonical,$icon,$sealed) {
            $now = time();
            if (!$this->admin && $wiki->first('SELECT 1 FROM wiki_sections WHERE canonical=?', [$canonical])) {
                throw new FeedbackError(409, 'sectionExists');
            }
            $pending = $wiki->first("SELECT id FROM wiki_section_requests WHERE canonical=? AND status='pending'", [$canonical]);
            if ($pending && !$this->admin) throw new FeedbackError(409, 'sectionPending');
            if ($pending) {
                $reason = $this->bridge->seal('section-reason:'.$pending['id'], '管理员已直接创建同名分区。');
                $wiki->run("UPDATE wiki_section_requests SET status='rejected',reviewed=?,reviewer=?,reason=? WHERE id=?",
                    [$now,$actor,$reason,$pending['id']]);
            }
            $status = $this->admin ? 'approved' : 'pending';
            $wiki->run('INSERT INTO wiki_section_requests(id,actor,title,canonical,icon,summary,status,created,reviewed,reviewer)
                VALUES(?,?,?,?,?,?,?,?,?,?)', [$id,$actor,$title,$canonical,$icon,$sealed,$status,$now,
                    $this->admin ? $now : null,$this->admin ? $actor : null]);
            if ($this->admin) $this->createSection(compact('id','title','canonical','icon'), $now);
            return ['id' => $id, 'status' => $status];
        });
    }

    public function sectionRequests(array $params): array
    {
        if (!$this->actor) throw new FeedbackError(401, 'login');
        $scope = $params['scope'] ?? 'mine';
        if (!in_array($scope, ['mine','pending','history'], true)) throw new FeedbackError(422, 'invalid');
        $review = $scope !== 'mine';
        if ($review && !$this->admin) throw new FeedbackError(403, 'denied');
        $page = $this->communityPage($params);
        $args = [];
        if ($review) {
            $where = $scope === 'pending' ? "status='pending'" : "status IN ('approved','rejected')";
            $hidden = array_unique([...$this->blocked, ...$this->db->table('feedback_suspensions')->pluck('user_id')->all()]);
            if ($hidden) {
                $where .= ' AND actor NOT IN (SELECT value FROM json_each(?))';
                $args[] = json_encode(array_values($hidden), JSON_THROW_ON_ERROR);
            }
        } else {
            $where = 'actor=?';
            $args[] = $this->actor->id;
        }
        $rows = $this->documents()->rows('SELECT id,title,icon,summary,status,created,reviewed,actor,reason
            FROM wiki_section_requests WHERE '.$where.' ORDER BY created DESC,id LIMIT 11 OFFSET ?', [...$args,($page-1)*10]);
        $items = array_slice($rows, 0, 10);
        $people = $review && $items ? $this->db->table('feedback_people')->whereIn('user_id', array_column($items,'actor'))
            ->pluck('display_name','user_id')->all() : [];
        foreach ($items as &$item) {
            $item['summary'] = $this->bridge->open('section-summary:'.$item['id'], $item['summary']);
            if ($item['reason'] !== null) $item['reason'] = $this->bridge->open('section-reason:'.$item['id'], $item['reason']);
            if ($review) $item['author'] = $people[$item['actor']] ?? '';
            unset($item['actor']);
        }
        return ['items' => $items, 'more' => count($rows)>10, 'icons' => self::SECTION_ICONS];
    }

    private function reviewSection(array $input): array
    {
        $id = $input['id'] ?? null;
        $action = $input['decision'] ?? null;
        if (!is_string($id) || !preg_match('/^[0-9a-f]{32}$/D', $id) ||
            !in_array($action, ['approve','reject','cancel'], true)) throw new FeedbackError(422, 'invalid');
        if ($action !== 'cancel' && !$this->admin) throw new FeedbackError(403, 'denied');
        $this->rate('wiki-section-review', 60, 60);
        $reason = null;
        if ($action === 'reject') {
            $text = $this->field($input, 'reason', 2, 160, false);
            WikiNoteText::check($text);
            $reason = $this->bridge->seal('section-reason:'.$id, $text);
        }
        $wiki = $this->documents();
        return $wiki->transaction(function () use ($wiki,$id,$action,$reason) {
            $item = $wiki->first("SELECT * FROM wiki_section_requests WHERE id=? AND status='pending'", [$id]);
            if (!$item) throw new FeedbackError(409, 'sectionConflict');
            if ($action === 'cancel' && $item['actor'] !== $this->actor->id) throw new FeedbackError(403, 'denied');
            $now = time();
            $status = match ($action) {'approve'=>'approved','reject'=>'rejected','cancel'=>'cancelled'};
            if ($action === 'approve') {
                if ($this->suspended($item['actor']) || in_array($item['actor'], $this->blocked, true)) {
                    throw new FeedbackError(403, 'denied');
                }
                $this->createSection($item, $now);
            }
            $wiki->run('UPDATE wiki_section_requests SET status=?,reviewed=?,reviewer=?,reason=? WHERE id=?',
                [$status,$now,$action === 'cancel' ? null : $this->actor->id,$reason,$id]);
            return ['id' => $id, 'status' => $status];
        });
    }

    private function moveDocument(array $input): array
    {
        if (!$this->admin) throw new FeedbackError(403, 'denied');
        $this->rate('wiki-section-move', 30, 600);
        $slug = $this->documentSlug($input['slug'] ?? null);
        $from = $this->sectionId($input['from'] ?? null);
        $to = $this->sectionId($input['to'] ?? null);
        $revision = $input['revision'] ?? null;
        if ($from === $to || !is_string($revision) || !preg_match('/^[0-9a-f]{40}$/D', $revision)) {
            throw new FeedbackError(422, 'invalid');
        }
        $this->verifyDocumentRequest($input);
        $wiki = $this->documents();
        return $wiki->transaction(function () use ($wiki,$slug,$from,$to,$revision) {
            $entry = $wiki->first('SELECT d.section,r.revision FROM wiki_directory d
                JOIN wiki_revisions r ON r.seq=d.current WHERE d.slug=?', [$slug]);
            if (!$entry || $entry['section'] !== $from || $entry['revision'] !== $revision) {
                throw new FeedbackError(409, 'sectionConflict');
            }
            $wiki->run('INSERT INTO wiki_page_sections(slug,section,actor,changed) VALUES(?,?,?,?)
                ON CONFLICT(slug) DO UPDATE SET section=excluded.section,actor=excluded.actor,changed=excluded.changed',
                [$slug,$to,$this->actor->id,time()]);
            return ['section' => $to];
        });
    }
}
