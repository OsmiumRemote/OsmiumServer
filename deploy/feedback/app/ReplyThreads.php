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

    private function reactions(int $topic, array $ids, bool $github = false): array
    {
        if (!$ids) return [];
        if ($github) {
            $query = $this->db->table('feedback_git_reactions as r')
                ->join('feedback_git_messages as m','m.id','=','r.message')
                ->join('feedback_git_links as l','l.id','=','m.link')->where('l.topic',$topic)->whereNotNull('l.remote_id');
            $column = 'r.message';
        } else {
            $query = $this->db->table('feedback_reactions as r')->where('r.topic',$topic);
            $column = 'r.post';
        }
        $rows = $this->visibleAuthors($query, 'r.user_id')
            ->whereIn($column, $ids)->select($column.' as post', 'r.kind')
            ->selectRaw('COUNT(*) AS total, MAX(CASE WHEN r.user_id=? THEN 1 ELSE 0 END) AS mine', [$this->actor?->id ?? 0])
            ->groupBy($column, 'r.kind')->get();
        $result = [];
        foreach ($rows as $row) {
            $result[$row->post][] = ['kind' => $row->kind, 'count' => (int) $row->total, 'mine' => (bool) $row->mine];
        }
        return $result;
    }

    private function react(array $input): array
    {
        $kind = $input['kind'] ?? null;
        $github = array_key_exists('message',$input);
        $post = $input[$github ? 'message' : 'post'] ?? null;
        $active = $input['active'] ?? null;
        if (!is_int($post) || $post<1 || ($github && isset($input['post'])) ||
            !in_array($kind, self::REACTIONS, true) || !is_bool($active)) throw new FeedbackError(422, 'invalid');
        $this->rate('reaction', 90, 60);
        return $this->db->transaction(function () use ($input, $kind, $post, $active, $github) {
            $topic = $this->topicId($input);
            if ($this->suspended($this->actor->id)) throw new FeedbackError(403, 'suspended');
            $key = ['user_id'=>$this->actor->id,'kind'=>$kind];
            if ($github) {
                $message = $this->db->table('feedback_git_messages as m')->join('feedback_git_links as l','l.id','=','m.link')
                    ->where('m.id',$post)->where('l.topic',$topic)->whereNotNull('l.remote_id')->first(['m.id','m.link','m.kind','m.remote_id']);
                if (!$message || GithubPublicText::messageKey($message)!==($input['source'] ?? null)) {
                    throw new FeedbackError(409,'trackingChanged');
                }
                $key['message'] = $post;
                $reactions = $this->db->table('feedback_git_reactions');
            } else {
                $first = $this->db->table('discussions as d')->join('posts as p','p.id','=','d.first_post_id')
                    ->where('d.id',$topic)->where('p.id',$post)->where('p.is_private',0)->whereNull('p.hidden_at')->exists();
                if (!$first) $this->requireReply($topic, $post);
                $key += ['topic'=>$topic,'post'=>$post];
                $reactions = $this->db->table('feedback_reactions');
            }
            $changed = $active ? $reactions->insertOrIgnore($key) : $reactions->where($key)->delete();
            if ($changed) {
                $mirror = new GithubReactions($this->db);
                if ($github) $mirror->scheduleMessage($message,$kind);
                else $mirror->schedulePost($topic,$post,$kind);
            }
            return ['reactions' => $this->reactions($topic, [$post], $github)[$post] ?? []];
        }, 3);
    }
}
