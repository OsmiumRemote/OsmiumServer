<?php
declare(strict_types=1);

use Flarum\Post\CommentPost;

trait Topics
{
    private function field(array $data, string $key, int $min, int $max, bool $multiline = true): string
    {
        $input = $data[$key] ?? null;
        if (!is_string($input)) throw new FeedbackError(422, 'invalid');
        $text = str_replace(["\r\n", "\r"], "\n", trim($input));
        if (mb_strlen($text) > $max || mb_strlen(preg_replace('/[\p{Z}\p{C}]/u', '', $text)) < $min ||
            (!$multiline && str_contains($text, "\n")) ||
            preg_match('/[\x00-\x08\x0B-\x1F\x7F\x{202A}-\x{202E}\x{2066}-\x{2069}]/u', $text)) {
            throw new FeedbackError(422, 'invalid');
        }
        if (preg_match('/\b(?:w?lt_|w?st_|fb_)[a-zA-Z0-9_-]{20,}|-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----|authorization:\s*bearer\s+\S+/i', $text)) {
            throw new FeedbackError(422, 'secret');
        }
        return $text;
    }

    private function topicId(array $input): int
    {
        $id = $input['topic'] ?? 0;
        if (!is_int($id) || $id < 1 || !$this->baseQuery()->where('f.topic', $id)->exists()) throw new FeedbackError(404, 'missing');
        return $id;
    }

    private function baseQuery()
    {
        return $this->db->table('feedback_topics as f')
            ->join('discussions as d', 'd.id', '=', 'f.topic')
            ->join('feedback_people as author', 'd.user_id', '=', 'author.user_id')
            ->whereNull('d.hidden_at')->where('d.is_private', 0);
    }

    private function selectedTopics()
    {
        return $this->baseQuery()->leftJoin('feedback_stars as stars', function ($join) {
            $join->on('stars.topic', '=', 'f.topic')->where('stars.user_id', '=', $this->actor?->id ?? 0);
        })->select('f.topic', 'f.platform', 'f.version', 'f.state', 'f.updated', 'author.display_name as author',
            'd.title', 'd.comment_count as count', 'd.user_id as owner', 'stars.topic as followed');
    }

    public function listing(array $params): array
    {
        $page = filter_var($params['page'] ?? 1, FILTER_VALIDATE_INT);
        if (!$page || $page < 1 || $page > 10000) throw new FeedbackError(422, 'invalid');
        $query = $this->selectedTopics();
        $filter = $params['filter'] ?? 'all';
        if ($filter === 'mine' || $filter === 'following') {
            if (!$this->actor) throw new FeedbackError(401, 'login');
            if ($filter === 'mine') $query->where('d.user_id', $this->actor->id);
            else $query->whereNotNull('stars.topic');
        }
        if (in_array($params['platform'] ?? '', self::PLATFORMS, true)) $query->where('f.platform', $params['platform']);
        if (in_array($params['state'] ?? '', self::STATES, true)) $query->where('f.state', $params['state']);
        if (isset($params['q']) && is_string($params['q']) && trim($params['q']) !== '') {
            $search = mb_substr(trim($params['q']), 0, 64);
            $query->where(function ($q) use ($search) {
                $q->whereRaw('instr(lower(d.title), lower(?)) > 0', [$search]);
                if (preg_match('/^#?\d{1,12}$/D', $search)) $q->orWhere('f.topic', (int) ltrim($search, '#'));
            });
        }
        $items = $query->orderByDesc('f.updated')->orderByDesc('f.topic')->offset(($page-1)*20)->limit(21)->get();
        $visible = $items->take(20)->values();
        return ['items' => $visible, 'more' => count($items) > 20,
            'avatars' => $this->authorAvatars($visible->pluck('owner')->all())];
    }

    public function topic(int $id, array $params): array
    {
        $record = $this->selectedTopics()->where('f.topic', $id)->addSelect('f.purge_at', 'd.first_post_id', 'd.created_at')->first();
        if (!$record) throw new FeedbackError(404, 'missing');
        $record->canDelete = $this->canDeleteTopic($record->owner);
        $record->hasLogs = ($this->admin || $this->actor?->id === $record->owner) && $record->purge_at > time();
        unset($record->purge_at);
        $first = CommentPost::where('discussion_id', $id)->whereNull('hidden_at')->findOrFail($record->first_post_id);
        $record->body = $first->content;
        $record->created = $first->created_at->getTimestamp();
        $page = filter_var($params['page'] ?? 1, FILTER_VALIDATE_INT);
        if (!$page || $page < 1 || $page > 10000) throw new FeedbackError(422, 'invalid');
        $posts = $this->visibleReplies($id, $record->first_post_id);
        $target = filter_var($params['post'] ?? 0, FILTER_VALIDATE_INT);
        if ($target > 0) $page = 1 + intdiv((clone $posts)->where('posts.id', '<', $target)->count(), 25);
        $rows = $posts->leftJoin('feedback_supplements as s', 's.post', '=', 'posts.id')
            ->addSelect('s.post as supplement', 's.purge_at as expiry')
            ->orderBy('posts.id')->offset(($page-1)*25)->limit(26)->get();
        $visible = $rows->take(25);
        $postIds = [$record->first_post_id, ...$visible->pluck('id')];
        $links = $this->db->table('feedback_github')->whereIn('post', $postIds)->get()->keyBy('post');
        $images = $this->publishedImages($postIds);
        $record->github = $links->get($record->first_post_id);
        $record->images = $images[$record->first_post_id] ?? [];
        $replies = [];
        foreach ($visible as $post) {
            $replies[] = ['id' => $post->id, 'name' => $post->speaker, 'admin' => $this->staffReply($post),
                'authorId' => $post->user_id, 'canDelete' => $this->canDeleteReply($record->owner, $post),
                'github' => $links->get($post->id),
                'images' => $images[$post->id] ?? [],
                'supplement' => $post->supplement !== null,
                'hasLogs' => ($this->admin || $this->actor?->id === $record->owner) && $post->expiry > time(),
                'time' => $post->created_at->getTimestamp(), 'content' => $post->content];
        }
        $changes = $this->db->table('feedback_changes')->where('topic', $id)->orderByDesc('id')->limit(100)
            ->get(['state', 'created']);
        return ['topic' => $record, 'changes' => $changes, 'replies' => $replies, 'page' => $page, 'more' => count($rows) > 25,
            'avatars' => $this->authorAvatars([$record->owner, ...$visible->pluck('user_id')])];
    }

    private function progress(array $input): array
    {
        if (!$this->admin) throw new FeedbackError(403, 'denied');
        $topic = $this->topicId($input);
        $state = $input['state'] ?? '';
        if (!in_array($state, self::STATES, true)) throw new FeedbackError(422, 'invalid');
        $this->rate('progress', 60, 60);
        $this->db->transaction(function () use ($topic, $state) {
            $updated = $this->db->table('feedback_topics')->where('topic', $topic)
                ->where('state', '<>', $state)->update(['state' => $state, 'updated' => time()]);
            if ($updated) $this->change($topic, $state);
        }, 3);
        return ['state' => $state];
    }

    private function change(int $topic, string $state): void
    {
        $this->db->table('feedback_changes')->insert(['topic' => $topic, 'state' => $state,
            'actor' => $this->actor->id, 'created' => time()]);
    }

    private function publish(string $resource, array $data): int
    {
        $response = $this->client->withActor($this->actor)->withBody(['data' => ['type' => $resource] + $data])->post('/'.$resource);
        $status = $response->getStatusCode();
        $payload = json_decode((string) $response->getBody(), true);
        if (!in_array($status, [200, 201], true) || !isset($payload['data']['id'])) {
            error_log('Flarum '.$resource.' creation returned '.$status);
            if ($status === 429) throw new FeedbackError(429, 'slow');
            if ($status === 422) throw new FeedbackError(422, 'invalid');
            throw new FeedbackError(503, 'unavailable');
        }
        return (int) $payload['data']['id'];
    }

    private function post(string $path, array $input): array
    {
        $nonce = $input['nonce'] ?? '';
        if (!is_string($nonce) || !preg_match('/^[a-f0-9]{32}$/D', $nonce)) throw new FeedbackError(422, 'invalid');
        $key = hash('sha256', $this->actor->id.'|'.$path.'|'.$nonce);
        $known = $this->db->table('feedback_submissions')->where('nonce', $key)->value('result');
        if ($known) return json_decode($known, true, 8, JSON_THROW_ON_ERROR);
        $new = $path === '/feedback/create';
        $supplement = !$new && ($input['supplement'] ?? false) === true;
        $this->rate('publish', 20, 60);
        $images = $this->draftImages($input);
        if ($new) {
            $title = $this->field($input, 'title', 4, 96, false);
            $platform = $input['platform'] ?? '';
            if (!in_array($platform, self::PLATFORMS, true)) throw new FeedbackError(422, 'invalid');
            $version = $this->field($input, 'version', 1, 32, false);
            $system = $this->field($input, 'system', 2, 96, false);
            $steps = $this->field($input, 'steps', 6, 2000);
            $expected = $this->field($input, 'expected', 2, 1000);
            $actual = $this->field($input, 'actual', 5, 2500);
            $logs = $this->attachments($input);
            $content = "系统环境\n$system\n\n复现步骤\n$steps\n\n期望结果\n$expected\n\n实际情况\n$actual";
            if (($input['additional'] ?? '') !== '') {
                $extra = $this->field($input, 'additional', 1, 2000);
                $content .= "\n\n补充信息\n$extra";
            }
            $topic = 0;
        } else {
            $topic = $this->topicId($input);
            $content = $images && ($input['content'] ?? '') === '' ? '[图片]' : $this->field($input, 'content', 1, 2500);
            $title = $version = $platform = '';
            if ($supplement && !$this->baseQuery()->where('f.topic', $topic)->where('d.user_id', $this->actor->id)->exists()) {
                throw new FeedbackError(403, 'denied');
            }
            if (!$supplement && !empty($input['logs'])) throw new FeedbackError(403, 'denied');
            $logs = $this->attachments($input);
        }
        $link = $this->githubLink($input, $new ? $content : '');
        $validation = $input['validation'] ?? null;
        if (!is_array($validation) || array_diff(array_keys($validation), ['lot_number','captcha_output','pass_token','gen_time','captcha_id'])) {
            throw new FeedbackError(403, 'captcha');
        }
        $challenge = ['grant' => $this->grant, 'validation' => $validation];
        if (!$new) $challenge['comment'] = $content;
        $check = $this->bridge->call('captcha', $challenge);
        if (($check['verified'] ?? false) !== true) throw new FeedbackError(403, 'captcha');
        if (!$new) {
            if (!is_string($check['comment'] ?? null) || $check['comment'] === '' || mb_strlen($check['comment']) > 2500) {
                throw new FeedbackError(503, 'unavailable');
            }
            $content = $check['comment'];
            $link ??= $this->githubLink([], $content);
        }
        $preview = $link ? $this->githubPreview($link) : null;
        return $this->db->transaction(function () use ($key, $new, $supplement, $title, $platform, $version, $content, $topic, $logs, $preview, $images) {
            $claimed = $this->db->table('feedback_submissions')->insertOrIgnore([
                'nonce' => $key, 'user_id' => $this->actor->id, 'result' => '', 'expires' => time() + 86400
            ]);
            if (!$claimed) return json_decode($this->db->table('feedback_submissions')->where('nonce', $key)->value('result'), true, 8, JSON_THROW_ON_ERROR);
            if ($logs || ($new && $this->session->draft && $this->session->draft_until > time())) $this->discardDraft();
            if ($new) {
                $topic = $this->publish('discussions', ['attributes' => ['title' => $title, 'content' => $content]]);
                $this->db->table('feedback_topics')->insert([
                    'topic' => $topic, 'platform' => $platform, 'version' => $version, 'state' => 'submitted', 'updated' => time(),
                    'diagnostics' => $logs ? $this->bridge->seal('topic:'.$topic, $logs) : null,
                    'purge_at' => $logs ? time() + 2592000 : null
                ]);
                $this->change($topic, 'submitted');
                $result = ['topic' => $topic];
            } else {
                $this->topicId(['topic' => $topic]);
                $post = $this->publish('posts', ['attributes' => ['content' => $content],
                    'relationships' => ['discussion' => ['data' => ['type' => 'discussions', 'id' => (string) $topic]]]]);
                $this->db->table('feedback_topics')->where('topic', $topic)->update(['updated' => time()]);
                if ($supplement) {
                    $this->db->table('feedback_supplements')->insert([
                        'post' => $post,
                        'diagnostics' => $logs ? $this->bridge->seal('supplement:'.$topic.':'.$post, $logs) : null,
                        'purge_at' => $logs ? time() + 2592000 : null
                    ]);
                }
                if ($this->admin) {
                    $this->db->table('feedback_staff_posts')->insert(['post' => $post]);
                    $owner = $this->baseQuery()->where('f.topic', $topic)->value('author.uid');
                    if ($owner && $owner !== $this->identity['uid']) {
                        $this->db->table('feedback_notifications')->insert([
                            'post' => $post, 'topic' => $topic, 'recipient' => $owner,
                            'author' => $this->identity['uid'], 'due' => time()
                        ]);
                    }
                }
                $result = ['topic' => $topic, 'post' => $post];
            }
            if ($preview || $images) {
                $postId = $new ? $this->db->table('discussions')->where('id', $topic)->value('first_post_id') : $post;
                if ($preview) $this->db->table('feedback_github')->insert(['post' => $postId] + $preview);
                $this->publishImages($images, $postId);
            }
            $this->db->table('feedback_submissions')->where('nonce', $key)->update(['result' => json_encode($result, JSON_THROW_ON_ERROR)]);
            return $result;
        }, 3);
    }
}
