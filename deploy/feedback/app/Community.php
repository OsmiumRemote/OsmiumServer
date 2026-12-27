<?php
declare(strict_types=1);

use Flarum\Group\Group;

trait Community
{
    private function suspended(int $user): bool
    {
        return $this->db->table('feedback_suspensions')->where('user_id', $user)->exists();
    }

    private function visibleAuthors($query, string $column)
    {
        $query->whereNotIn($column, $this->db->table('feedback_suspensions')->select('user_id'));
        if ($this->blocked) $query->whereIntegerNotInRaw($column, $this->blocked);
        return $query;
    }

    private function moderator(int $user): bool
    {
        return $this->db->table('group_user')->where('user_id', $user)->where('group_id', Group::ADMINISTRATOR_ID)->exists();
    }

    private function communityPage(array $params): int
    {
        $page = filter_var($params['page'] ?? 1, FILTER_VALIDATE_INT);
        if (!$page || $page < 1 || $page > 10000) throw new FeedbackError(422, 'invalid');
        return $page;
    }

    private function pageSize(array $params, int $default = 20, int $limit = 100): int
    {
        $size = filter_var($params['pageSize'] ?? $default,FILTER_VALIDATE_INT);
        if (!$size || $size<1 || $size>$limit) throw new FeedbackError(422,'invalid');
        return $size;
    }

    private function communityWindow($query, int $page, int $size): array
    {
        $total = (clone $query)->reorder()->count();
        $pages = max(1,(int)ceil($total/$size));
        $page = min($pages,$page);
        $query->offset(($page-1)*$size)->limit($size);
        return ['total'=>$total,'page'=>$page,'pageSize'=>$size,'totalPages'=>$pages,'more'=>$page<$pages];
    }

    private function personForAction(array $input): object
    {
        $id = $input['user'] ?? null;
        if (!is_int($id) || $id < 1 || $id === $this->actor->id || $this->moderator($id)) {
            throw new FeedbackError(403, 'denied');
        }
        $person = $this->db->table('feedback_people')->where('user_id', $id)->first();
        if (!$person) throw new FeedbackError(404, 'missing');
        return $person;
    }

    private function blockPerson(array $input): array
    {
        $this->rate('block', 20, 60);
        $person = $this->personForAction($input);
        $post = $this->visibleAuthors($this->baseQuery(), 'p.user_id')
            ->join('posts as p', 'p.discussion_id', '=', 'f.topic')->where('p.user_id', $person->user_id)
            ->where('p.type', 'comment')->whereNull('p.hidden_at')->where('p.is_private', 0)->exists();
        if (!$post) throw new FeedbackError(404, 'missing');
        $result = $this->bridge->call('block', ['grant' => $this->grant, 'target' => $person->uid]);
        if (($result['blocked'] ?? false) !== true) throw new FeedbackError(403, 'denied');
        return ['blocked' => true];
    }

    private function suspendPerson(array $input): array
    {
        if (!$this->admin) throw new FeedbackError(403, 'denied');
        $suspend = $input['suspended'] ?? null;
        if (!is_bool($suspend)) throw new FeedbackError(422, 'invalid');
        $this->rate('suspend', 30, 60);
        $person = $this->personForAction($input);
        $allowed = $this->bridge->call('suspend', ['grant' => $this->grant, 'target' => $person->uid]);
        if (($allowed['permitted'] ?? false) !== true) throw new FeedbackError(403, 'denied');
        $id = $person->user_id;
        $this->db->transaction(function () use ($suspend, $id, $person) {
            if ($this->moderator($id)) throw new FeedbackError(403, 'denied');
            if (!$suspend) {
                $this->db->table('feedback_suspensions')->where('user_id', $id)->delete();
                return;
            }
            $this->db->table('feedback_suspensions')->insertOrIgnore([
                'user_id' => $id, 'actor' => $this->actor->id, 'created' => time()
            ]);
            $this->db->table('feedback_sessions')->where('user_id', $id)->delete();
            $this->queueIssueRemoval($id);
            $this->db->table('feedback_git_outbox')->whereIn('post', $this->db->table('posts')->select('id')->where('user_id', $id))->delete();
            $this->db->table('feedback_git_links')->where('actor',$id)->where('status','requested')->delete();
            $this->db->table('feedback_notifications')->where('recipient', $person->uid)->orWhere('author', $person->uid)->delete();
            $this->db->table('feedback_mentions')->whereNotNull('due')->where(function ($query) use ($id) {
                $query->where('recipient', $id)
                    ->orWhereIn('post', $this->db->table('posts')->select('id')->where('user_id', $id))
                    ->orWhereIn('topic', $this->db->table('discussions')->select('id')->where('user_id', $id));
            })->update(['due' => null]);
        }, 3);
        if ($suspend) {
            $wiki = $this->documents();
            $wiki->transaction(function () use ($wiki, $id) {
                $wiki->run("UPDATE wiki_proposals SET status='cancelled' WHERE actor=? AND status IN ('pending','queued')", [$id]);
                $wiki->run("UPDATE wiki_section_requests SET status='cancelled',reviewed=? WHERE actor=? AND status='pending'", [time(),$id]);
                $wiki->run("DELETE FROM wiki_note_exports WHERE state IN ('queued','failed') AND note IN
                    (SELECT id FROM wiki_notes WHERE actor=?)", [$id]);
                $wiki->run("UPDATE wiki_notes SET status='cancelled',version=version+1
                    WHERE actor=? AND status IN ('pending','private','shared')", [$id]);
            });
        }
        return ['suspended' => $suspend];
    }

    public function suspensions(array $params): array
    {
        if (!$this->admin) throw new FeedbackError(403, 'denied');
        $page = $this->communityPage($params);
        $query = $this->db->table('feedback_suspensions as s')
            ->join('feedback_people as p', 'p.user_id', '=', 's.user_id')->orderByDesc('s.created')->orderByDesc('s.user_id');
        $window = $this->communityWindow($query,$page,$this->pageSize($params));
        return $window + ['items'=>$query->get(['s.user_id as id','p.display_name as name','s.created'])];
    }

    private function mentionProof(int $topic, array $person): string
    {
        return $this->bridge->csrf('mention:'.$this->session->sid.':'.$topic.':'.$person['uid'].':'.$person['name']);
    }

    private function candidates(array $input): array
    {
        $this->rate('people', 90, 60);
        $topic = $this->topicId($input);
        $name = $input['name'] ?? '';
        if (!is_string($name) || mb_strlen($name) > 60) throw new FeedbackError(422, 'invalid');
        $name = Normalizer::normalize(trim($name)) ?: trim($name);
        $query = $this->visibleAuthors($this->db->table('posts as p'), 'p.user_id')
            ->join('feedback_people as u', 'u.user_id', '=', 'p.user_id')->where('p.discussion_id', $topic)
            ->whereNull('p.hidden_at')->where('p.is_private', 0)->where('p.type', 'comment')
            ->where('p.user_id', '<>', $this->actor->id);
        $ranked = (clone $query)->groupBy('u.uid')->orderByRaw('min(p.number)=1 DESC,max(p.id) DESC');
        $participants = (clone $ranked)->limit(40)->pluck('u.uid')->all();
        if ($name !== '' && count($participants) === 40) {
            $matches = (clone $ranked)->whereRaw('instr(lower(u.display_name),lower(?))>0', [$name])->limit(20)->pluck('u.uid')->all();
            $participants = array_slice(array_unique([...$matches, ...$participants]), 0, 40);
        }
        $response = $this->bridge->call('people', ['grant' => $this->grant, 'ids' => $participants, 'name' => $name]);
        $people = $response['people'] ?? [];
        if (!$people) return ['people' => []];
        $uids = array_column($people, 'uid');
        $known = $this->db->table('feedback_people')->whereIn('uid', $uids)->get(['uid','user_id','display_name'])->keyBy('uid');
        $banned = $this->db->table('feedback_suspensions')->whereIn('user_id', $known->pluck('user_id')->all())->pluck('user_id')->all();
        $participants = (clone $query)->whereIn('u.uid', $uids)->distinct()->pluck('u.uid')->all();
        $local = $others = $renamed = [];
        foreach ($people as $person) {
            $uid = $person['uid'];
            $participant = in_array($uid, $participants, true);
            if (!$participant && ($name === '' || Normalizer::normalize($person['name']) !== $name)) continue;
            $existing = $known->get($uid);
            $id = $existing?->user_id ?? $this->db->transaction(fn () => $this->syncPerson($uid, $person['admin'], $person['name']), 3);
            if ($id === $this->actor->id || in_array($id, $banned, true) || in_array($id, $this->blocked, true)) continue;
            $label = $person['name'] ?: 'Osmium-'.$id;
            if ($existing && $existing->display_name !== $label) $renamed[$id] = [$existing->display_name, $label];
            if ($participant && $name !== '' && mb_stripos(Normalizer::normalize($label), $name) === false) continue;
            $candidate = ['id' => $id, 'name' => $label, 'participant' => $participant, 'proof' => $this->mentionProof($topic, $person)];
            if ($participant) $local[] = $candidate;
            else $others[] = $candidate;
        }
        if ($renamed) {
            $this->db->transaction(function () use ($renamed) {
                foreach ($renamed as $id => [$old, $label]) {
                    $this->db->table('feedback_people')->where('user_id', $id)->where('display_name', $old)->update(['display_name' => $label]);
                }
            }, 3);
            FeedbackCache::invalidate();
        }
        $result = [...$local, ...$others];
        $profiles = $this->authorProfiles(array_column($result, 'id'));
        foreach ($result as $i => $candidate) {
            $avatar = $profiles['avatars']->{$candidate['id']} ?? null;
            if ($avatar) $result[$i]['avatar'] = $avatar;
        }
        return ['people' => $result];
    }
    private function resolveMentions(int $topic, array $input, string $content): array
    {
        $values = $input['mentions'] ?? [];
        if (!is_array($values) || !array_is_list($values) || count($values) > 5) throw new FeedbackError(422, 'mention');
        if (!$values) return [];
        if (in_array($content, ['[图片]', '[附件]'], true) || !preg_match('/[\p{L}\p{N}]/u', $content)) throw new FeedbackError(422, 'mentionText');
        $proofs = [];
        foreach ($values as $value) {
            $id = $value['id'] ?? null;
            if (!is_int($id) || $id < 1 || $id === $this->actor->id || isset($proofs[$id]) ||
                !is_string($value['proof'] ?? null) || strlen($value['proof']) !== 64) throw new FeedbackError(422, 'mention');
            $proofs[$id] = $value['proof'];
        }
        $ids = $this->visibleAuthors($this->db->table('feedback_people'), 'user_id')
            ->whereIn('user_id', array_keys($proofs))->pluck('user_id', 'uid')->all();
        if (count($ids) !== count($values)) throw new FeedbackError(422, 'mention');
        $response = $this->bridge->call('people', ['grant' => $this->grant, 'ids' => array_keys($ids)]);
        $targets = [];
        foreach ($response['people'] ?? [] as $person) {
            $id = $ids[$person['uid']] ?? null;
            if (!$id || !hash_equals($this->mentionProof($topic, $person), $proofs[$id])) throw new FeedbackError(422, 'mention');
            $targets[$id] = $person['name'] ?: 'Osmium-'.$id;
        }
        if (count($targets) !== count($proofs)) throw new FeedbackError(422, 'mention');
        return $targets;
    }

    private function queueMentions(int $topic, int $post, array $targets): void
    {
        foreach ($targets as $id => $name) {
            if ($this->suspended($id)) throw new FeedbackError(422, 'mention');
            $this->db->table('feedback_people')->where('user_id', $id)->where('display_name', '<>', $name)
                ->update(['display_name' => $name]);
            $this->db->table('feedback_mentions')->insert([
                'topic' => $topic, 'post' => $post, 'recipient' => $id, 'created' => time(), 'due' => time()
            ]);
        }
    }

    private function mentionedPeople(array $posts): array
    {
        $rows = $this->visibleAuthors($this->db->table('feedback_mentions as m'), 'm.recipient')
            ->join('feedback_people as p', 'p.user_id', '=', 'm.recipient')
            ->whereIn('m.post', $posts)->orderBy('m.rowid')->get(['m.post', 'p.display_name']);
        $mentions = [];
        foreach ($rows as $row) $mentions[$row->post][] = $row->display_name;
        return $mentions;
    }

    public function mentionInbox(array $params): array
    {
        if (!$this->actor) throw new FeedbackError(401, 'login');
        $page = $this->communityPage($params);
        $items = $this->visibleAuthors($this->baseQuery(), 'p.user_id')
            ->join('feedback_mentions as m', 'm.topic', '=', 'f.topic')
            ->join('posts as p', 'p.id', '=', 'm.post')->join('feedback_people as u', 'u.user_id', '=', 'p.user_id')
            ->where('m.recipient', $this->actor->id)
            ->whereNull('p.hidden_at')->where('p.is_private', 0)->where('p.type', 'comment')
            ->orderByDesc('m.post');
        $window = $this->communityWindow($items,$page,$this->pageSize($params));
        $visible = $items->get(['m.post', 'm.topic', 'm.created', 'd.title', 'u.display_name as author', 'u.user_id as owner']);
        $version = hash('sha256', serialize([$window, $visible->all()]));
        if (($params['version'] ?? '') === $version) return ['unchanged' => true, 'version' => $version];
        return $window + ['items'=>$visible, 'version'=>$version] + $this->authorProfiles($visible->pluck('owner')->all());
    }
}
