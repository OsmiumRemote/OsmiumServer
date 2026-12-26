<?php
declare(strict_types=1);

trait ReplyThreads
{
    private const REACTIONS = ['like','dislike','laugh','celebrate','confused','heart','rocket','eyes','clown'];

    private function requireReply(int $topic, mixed $post): void
    {
        if (!is_int($post) || $post < 1) throw new FeedbackError(422, 'invalid');
        if (!$this->visibleReplies($topic, 0)->where('posts.id', $post)->exists()) {
            throw new FeedbackError(404, 'missing');
        }
    }

    private function replyLinks(int $topic, array $ids, bool $more): array
    {
        if (!$ids) return [];
        $links = [];
        $parents = $this->visibleReplies($topic, 0)
            ->join('feedback_reply_links as edge', 'edge.parent', '=', 'posts.id')
            ->where('edge.topic', $topic)->whereIn('edge.post', $ids)
            ->select('edge.post', 'edge.parent', 'p.display_name')->toBase()->get();
        foreach ($parents as $row) {
            $links[$row->post]['parent'] = ['id' => $row->parent, 'name' => $row->display_name];
        }
        if ($more) {
            $later = $this->visibleReplies($topic, 0)
                ->join('feedback_reply_links as edge', 'edge.post', '=', 'posts.id')
                ->where('edge.topic', $topic)->whereIn('edge.parent', $ids)->where('posts.id', '>', max($ids))
                ->select('edge.parent')->selectRaw('MIN(edge.post) AS next_id, COUNT(*) AS total')
                ->groupBy('edge.parent')->toBase()->get();
            foreach ($later as $row) {
                $links[$row->parent]['later'] = ['id' => $row->next_id, 'count' => $row->total];
            }
        }
        return $links;
    }

    private function reactions(int $topic, array $ids): array
    {
        if (!$ids) return [];
        $rows = $this->visibleAuthors($this->db->table('feedback_reactions as r'), 'r.user_id')
            ->where('r.topic', $topic)->whereIn('r.post', $ids)->select('r.post', 'r.kind')
            ->selectRaw('COUNT(*) AS total, MAX(CASE WHEN r.user_id=? THEN 1 ELSE 0 END) AS mine', [$this->actor?->id ?? 0])
            ->groupBy('r.post', 'r.kind')->get();
        $result = [];
        foreach ($rows as $row) {
            $result[$row->post][] = ['kind' => $row->kind, 'count' => (int) $row->total, 'mine' => (bool) $row->mine];
        }
        return $result;
    }

    private function react(array $input): array
    {
        $kind = $input['kind'] ?? null;
        $post = $input['post'] ?? null;
        $active = $input['active'] ?? null;
        if (!in_array($kind, self::REACTIONS, true) || !is_bool($active)) throw new FeedbackError(422, 'invalid');
        $this->rate('reaction', 90, 60);
        return $this->db->transaction(function () use ($input, $kind, $post, $active) {
            $topic = $this->topicId($input);
            $this->requireReply($topic, $post);
            if ($this->suspended($this->actor->id)) throw new FeedbackError(403, 'suspended');
            $key = ['topic' => $topic, 'post' => $post, 'user_id' => $this->actor->id, 'kind' => $kind];
            $reactions = $this->db->table('feedback_reactions');
            if ($active) $reactions->insertOrIgnore($key);
            else $reactions->where($key)->delete();
            return ['reactions' => $this->reactions($topic, [$post])[$post] ?? []];
        }, 3);
    }
}
