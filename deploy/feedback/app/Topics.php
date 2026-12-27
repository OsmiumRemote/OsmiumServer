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
        return $this->visibleAuthors($this->db->table('feedback_topics as f'), 'd.user_id')
            ->join('discussions as d', 'd.id', '=', 'f.topic')
            ->leftJoin('feedback_people as author', 'd.user_id', '=', 'author.user_id')
            ->leftJoin('feedback_git_imports as imported','imported.topic','=','f.topic')
            ->where(fn ($visible) => $visible->whereNotNull('author.user_id')->orWhereNotNull('imported.topic'))
            ->whereNull('d.hidden_at')->where('d.is_private', 0);
    }

    private function selectedTopics()
    {
        $count = $this->visibleAuthors($this->db->table('posts as c'), 'c.user_id')
            ->whereColumn('c.discussion_id', 'd.id')->where('c.type', 'comment')
            ->whereNull('c.hidden_at')->where('c.is_private', 0)->selectRaw('count(*)');
        return $this->baseQuery()->leftJoin('feedback_featured as featured', 'featured.topic', '=', 'f.topic')
            ->leftJoin('feedback_git_authors as original', function ($join) {
                $join->on('original.link','=','imported.link')->on('original.remote_id','=','imported.remote_id')
                    ->where('original.kind','description');
            })
            ->leftJoin('feedback_git_numbers as n','n.topic','=','f.topic')
            ->leftJoin('feedback_suggestions as suggestion', 'suggestion.topic', '=', 'f.topic')
            ->leftJoin('feedback_stars as stars', function ($join) {
                $join->on('stars.topic', '=', 'f.topic')->where('stars.user_id', '=', $this->actor?->id ?? 0);
            })->select('f.topic', 'f.platform', 'f.version', 'f.state', 'f.updated','imported.number as importedNumber','original.github_id as githubUser',
                'd.title', 'd.user_id as owner', 'stars.topic as followed', 'featured.created as featuredAt',
                'featured.archived as archivedAt','n.number as issueNumber')->selectRaw("COALESCE(suggestion.category, 'issue') AS category")
            ->selectSub($this->db->table('feedback_git_links')->selectRaw('1')->whereColumn('topic','f.topic')
                ->where('automatic',1)->where('status','queued')->whereNull('number')->limit(1),'pendingIssue')
            ->selectRaw('COALESCE(imported.author,author.display_name) AS author')
            ->selectSub($this->db->table('feedback_git_messages as gm')->join('feedback_git_links as gl','gm.link','=','gl.id')
                ->whereColumn('gl.topic','f.topic')->selectRaw('count(*)'),'githubCount')
            ->selectSub($count, 'count');
    }

    private function searchTopics($query, string $search): void
    {
        if (preg_match('/^F-([1-9][0-9]{0,11})$/iD',$search,$local)) {
            $query->where('f.topic',(int)$local[1]);
            return;
        }
        if (preg_match('/^#([1-9][0-9]{0,9})$/D',$search,$github)) {
            $query->whereIn('f.topic',$this->db->table('feedback_git_links')->select('topic')
                ->where('number',(int)$github[1])->whereNotNull('remote_id'));
            return;
        }
        $query->where(function ($q) use ($search) {
            if (mb_strlen($search) >= 3) {
                $q->whereRaw('f.topic IN (SELECT rowid FROM feedback_search WHERE feedback_search MATCH ?)',
                    ['"'.str_replace('"', '""', $search).'"']);
            } else {
                $q->whereRaw('f.topic IN (SELECT rowid FROM feedback_search WHERE instr(lower(title),lower(?))>0 OR instr(lower(body),lower(?))>0)',
                    [$search, $search]);
            }
            if (preg_match('/^[1-9][0-9]{0,11}$/D',$search)) {
                $q->orWhereIn('f.topic',$this->db->table('feedback_git_links')->select('topic')
                    ->where('number',(int)$search)->whereNotNull('remote_id'))
                    ->orWhere(fn ($local) => $local->whereNull('n.number')->where('f.topic',(int)$search));
            }
        });
    }

    public function listing(array $params): array
    {
        $page = $this->communityPage($params);
        $query = $this->selectedTopics();
        $filter = $params['filter'] ?? 'all';
        if ($filter === 'featured') {
            $query->whereNotNull('featured.topic')->orderByDesc('featured.created');
            if (($params['history'] ?? '') !== '1') $query->whereNull('featured.archived');
        }
        if ($filter === 'mine' || $filter === 'following') {
            if (!$this->actor) throw new FeedbackError(401, 'login');
            if ($filter === 'mine') $query->where('d.user_id', $this->actor->id);
            else $query->whereNotNull('stars.topic');
        }
        $category = $params['category'] ?? '';
        if ($category === 'issue') $query->whereNull('suggestion.topic');
        elseif ($category === 'github') $query->whereNotNull('imported.topic');
        elseif ($category === 'suggestion') $query->whereNotNull('suggestion.topic');
        elseif (in_array($category, self::SUGGESTION_CATEGORIES, true)) $query->where('suggestion.category', $category);
        elseif ($category !== '') throw new FeedbackError(422, 'invalid');
        if (in_array($params['platform'] ?? '', [...self::PLATFORMS, 'general'], true)) $query->where('f.platform', $params['platform']);
        $state = ($params['state'] ?? '') ?: 'open';
        $ended = ['fixed','closed','declined'];
        if ($state==='open') $query->whereNotIn('f.state',$ended);
        elseif ($state==='ended') $query->whereIn('f.state',$ended);
        elseif (in_array($state,[...self::STATES,...self::SUGGESTION_STATES],true)) $query->where('f.state',$state);
        elseif ($state!=='all') throw new FeedbackError(422,'invalid');
        if (isset($params['q']) && is_string($params['q']) && trim($params['q']) !== '') {
            $search = trim($params['q']);
            if (!mb_check_encoding($search, 'UTF-8') || mb_strlen($search) > 64 || preg_match('/\p{Cc}/u', $search)) {
                throw new FeedbackError(422, 'invalid');
            }
            $this->searchTopics($query, $search);
        }
        $window = $this->communityWindow($query,$page,$this->pageSize($params));
        $visible = $query->orderByDesc('f.updated')->orderByDesc('f.topic')->get();
        $labels = $this->githubLabels($visible->pluck('topic')->all());
        foreach ($visible as $item) {
            $item->featured = $item->featuredAt !== null && $item->archivedAt === null;
            $item->githubLabels = array_values($labels[$item->topic] ?? []);
        }
        return $window + ['items'=>$visible] + $this->authorProfiles($visible->pluck('owner')->all())
            + $this->githubProfiles($visible->pluck('githubUser')->all());
    }

    public function topic(int $id, array $params): array
    {
        $record = $this->selectedTopics()->where('f.topic', $id)->addSelect('f.purge_at', 'd.first_post_id', 'd.created_at',
            'imported.body as originalBody')->first();
        if (!$record) throw new FeedbackError(404, 'missing');
        $record->featured = $record->featuredAt !== null && $record->archivedAt === null;
        $record->admin = $this->moderator($record->owner);
        $record->canDelete = $this->canDeleteTopic($record->owner);
        $record->automaticIssue = $record->canDelete && $this->db->table('feedback_git_origins as o')
            ->where('o.topic',$id)->where('o.owner',$record->owner)->where('o.first_post',$record->first_post_id)
            ->whereNotIn('o.id',$this->db->table('feedback_git_cleanup')->select('id'))->exists();
        $record->hasLogs = ($this->admin || $this->actor?->id === $record->owner) && $record->purge_at > time();
        unset($record->purge_at);
        $first = CommentPost::where('discussion_id', $id)->whereNull('hidden_at')->findOrFail($record->first_post_id);
        $record->body = $record->originalBody ?? $first->content;
        unset($record->originalBody);
        $record->created = $first->created_at->getTimestamp();
        $page = $this->communityPage($params);
        $posts = $this->visibleReplies($id, $record->first_post_id);
        $size = $this->pageSize($params,25,50);
        $local = (clone $posts)->toBase()->select('posts.id as entry')->selectRaw('unixepoch(posts.created_at) AS stamp,1 AS local');
        $github = $this->db->table('feedback_git_messages as m')->join('feedback_git_links as l','l.id','=','m.link')
            ->where('l.topic',$id)->whereNotNull('l.remote_id')->select('m.id as entry','m.created as stamp')->selectRaw('0 AS local');
        $stream = $this->db->query()->fromSub($local->unionAll($github),'timeline');
        $target = filter_var($params['post'] ?? $params['github'] ?? 0,FILTER_VALIDATE_INT);
        if ($target>0) {
            $row = (clone $stream)->where('local',isset($params['post']) ? 1 : 0)->where('entry',$target)->first();
            if ($row) {
                $before = (clone $stream)->whereRaw('(stamp,local,entry)<(?,?,?)',[$row->stamp,$row->local,$row->entry])->count();
                $page = 1 + intdiv($before,$size);
            }
        }
        $window = $this->communityWindow($stream,$page,$size);
        $order = $stream->orderBy('stamp')->orderBy('local')->orderBy('entry')->get();
        $remote = $this->githubMessages($id,$order->where('local',0)->pluck('entry')->all());
        $visible = $posts->whereIn('posts.id',$order->where('local',1)->pluck('entry')->all())
            ->leftJoin('feedback_supplements as s', 's.post', '=', 'posts.id')
            ->addSelect('s.post as supplement', 's.purge_at as expiry')
            ->orderBy('posts.id')->get();
        $replyIds = $visible->pluck('id')->all();
        $postIds = [$record->first_post_id, ...$replyIds];
        $threads = $this->replyLinks($id, $replyIds, $window['more']);
        $reactions = $this->reactions($id, $postIds);
        $githubReactions = (new GithubReactions($this->db))->postCounts($id,$postIds);
        $record->reactions = $reactions[$record->first_post_id] ?? [];
        $record->githubReactions = $githubReactions[$record->first_post_id] ?? [];
        $links = $this->publishedLinks($postIds);
        $mentions = $this->mentionedPeople($postIds);
        $images = $this->publishedImages($postIds);
        $files = $this->publishedFiles($postIds);
        $receipts = $this->githubReceipts($id,$replyIds);
        $record->github = $links[$record->first_post_id] ?? [];
        $record->images = $images[$record->first_post_id] ?? [];
        $record->files = $files[$record->first_post_id] ?? [];
        $entries = [];
        foreach ($visible as $post) {
            $entries[$post->id] = ['id' => $post->id, 'name' => $post->speaker, 'admin' => $this->staffReply($post),
                'githubSync' => $receipts[$post->id] ?? [],
                'authorId' => $post->user_id, 'canDelete' => $this->canDeleteReply($record->owner, $post),
                'github' => $links[$post->id] ?? [], 'mentions' => $mentions[$post->id] ?? [],
                'images' => $images[$post->id] ?? [],
                'files' => $files[$post->id] ?? [],
                'parent' => $threads[$post->id]['parent'] ?? null,
                'later' => $threads[$post->id]['later'] ?? null,
                'reactions' => $reactions[$post->id] ?? [],
                'githubReactions' => $githubReactions[$post->id] ?? [],
                'supplement' => $post->supplement !== null,
                'hasLogs' => ($this->admin || $this->actor?->id === $record->owner) && $post->expiry > time(),
                'time' => $post->created_at->getTimestamp(), 'content' => $post->content];
        }
        $replies = [];
        foreach ($order as $row) {
            if ($row->local) {
                if (isset($entries[$row->entry])) $replies[] = $entries[$row->entry];
                continue;
            }
            $entry = $remote[$row->entry] ?? null;
            if (!$entry) continue;
            $replies[] = ['id'=>$entry->id,'githubId'=>$entry->id,'source'=>$entry->source,'githubUser'=>$entry->githubUser,
                'name'=>$entry->author,'time'=>$entry->created,'content'=>$entry->body,'kind'=>$entry->kind,'target'=>$entry->target,
                'number'=>$entry->number,'url'=>$entry->url,'reactions'=>$entry->reactions,'githubReactions'=>$entry->githubReactions];
        }
        $changes = $this->db->table('feedback_changes as c')->leftJoin('feedback_git_transitions as g','g.change_id','=','c.id')
            ->where('c.topic',$id)->orderByDesc('c.id')->limit(100)
            ->get(['c.state','c.created','g.kind','g.number','g.remote_state']);
        $record->tracking = $this->db->table('feedback_git_links')->where('topic',$id)->where('status','<>','requested')->exists();
        return $window + ['topic' => $record, 'changes' => $changes, 'replies' => $replies,
            'documents' => $this->documentNames($postIds)]
            + $this->githubProfiles([$record->githubUser, ...array_column($remote,'githubUser')])
            + $this->authorProfiles([$record->owner, ...$visible->pluck('user_id')]);
    }

    private function feature(array $input): array
    {
        if (!$this->admin) throw new FeedbackError(403, 'denied');
        if (!is_bool($input['featured'] ?? null)) throw new FeedbackError(422, 'invalid');
        $this->rate('feature', 60, 60);
        $this->db->transaction(function () use ($input) {
            $topic = $this->topicId($input);
            if ($input['featured']) {
                $this->db->statement('INSERT INTO feedback_featured(topic,actor,created) VALUES(?,?,?)
                    ON CONFLICT(topic) DO UPDATE SET actor=excluded.actor,created=excluded.created,archived=NULL
                    WHERE feedback_featured.archived IS NOT NULL', [$topic, $this->actor->id, time()]);
            } else {
                $this->db->table('feedback_featured')->where('topic', $topic)->whereNull('archived')->update(['archived' => time()]);
            }
        }, 3);
        return ['featured' => $input['featured']];
    }

    private function progress(array $input): array
    {
        if (!$this->admin) throw new FeedbackError(403, 'denied');
        $topic = $this->topicId($input);
        $state = $input['state'] ?? '';
        if (!in_array($state, self::STATES, true) && !(in_array($state, self::SUGGESTION_STATES, true)
            && $this->db->table('feedback_suggestions')->where('topic', $topic)->exists())) {
            throw new FeedbackError(422, 'invalid');
        }
        $this->rate('progress', 60, 60);
        $this->db->transaction(function () use ($topic, $state) {
            $updated = $this->db->table('feedback_topics')->where('topic', $topic)
                ->where('state', '<>', $state)->update(['state' => $state, 'updated' => time()]);
            if ($updated) $this->queueGithub($topic, null, $this->change($topic, $state));
        }, 3);
        return ['state' => $state];
    }

    private function change(int $topic, string $state): int
    {
        return $this->db->table('feedback_changes')->insertGetId(['topic' => $topic, 'state' => $state,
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
        $createIssue = $input['createIssue'] ?? false;
        $remoteReply = $input['githubReply'] ?? null;
        $remoteSource = $input['githubSource'] ?? null;
        $share = $input['shareGithub'] ?? false;
        if (!is_bool($createIssue) || !is_bool($share) || (!$new && $createIssue) || ($new && $share) ||
            ($remoteReply !== null && (!$share || !is_int($remoteReply) || $remoteReply < 1 || isset($input['parent'])))) {
            throw new FeedbackError(422, 'invalid');
        }
        $category = array_key_exists('category', $input) ? $input['category'] : 'issue';
        if ($category !== 'issue' && (!$new || !in_array($category, self::SUGGESTION_CATEGORIES, true))) {
            throw new FeedbackError(422, 'invalid');
        }
        $parent = $input['parent'] ?? null;
        if ($new && $parent !== null) throw new FeedbackError(422, 'invalid');
        $supplement = !$new && ($input['supplement'] ?? false) === true;
        $this->rate('publish', 20, 60);
        $images = $this->draftImages($input);
        $files = $this->draftFiles($input);
        if ($new) {
            $title = $this->field($input, 'title', 4, 96, false);
            $platform = $input['platform'] ?? '';
            if (!in_array($platform, self::PLATFORMS, true) && !($category !== 'issue' && $platform === 'general')) {
                throw new FeedbackError(422, 'invalid');
            }
            if ($category === 'issue') {
                $version = $this->field($input, 'version', 1, 32, false);
                $system = $this->field($input, 'system', 2, 96, false);
                $steps = $this->field($input, 'steps', 6, 2000);
                $expected = $this->field($input, 'expected', 2, 1000);
                $actual = $this->field($input, 'actual', 5, 2500);
                $logs = $this->attachments($input);
                $content = "系统环境\n$system\n\n复现步骤\n$steps\n\n期望结果\n$expected\n\n实际情况\n$actual";
            } else {
                if (($input['logs'] ?? []) !== [] || isset($input['draft'])) throw new FeedbackError(422, 'invalid');
                $version = '';
                $logs = [];
                $scenario = $this->field($input, 'scenario', 6, 1500);
                $proposal = $this->field($input, 'proposal', 6, 2500);
                $content = "使用场景\n$scenario\n\n建议内容\n$proposal";
            }
            if (($input['additional'] ?? '') !== '') {
                $extra = $this->field($input, 'additional', 1, 2000);
                $content .= "\n\n补充信息\n$extra";
            }
            $topic = 0;
        } else {
            $topic = $this->topicId($input);
            if ($parent !== null) $this->requireReply($topic, $parent);
            $content = ($images || $files) && ($input['content'] ?? '') === '' ? ($files ? '[附件]' : '[图片]') : $this->field($input, 'content', 1, 2500);
            $title = $version = $platform = '';
            if ($supplement && !$this->baseQuery()->where('f.topic', $topic)->where('d.user_id', $this->actor->id)->exists()) {
                throw new FeedbackError(403, 'denied');
            }
            if (!empty($input['logs']) && (!$supplement ||
                $this->db->table('feedback_suggestions')->where('topic', $topic)->exists())) {
                throw new FeedbackError(403, 'denied');
            }
            $logs = $this->attachments($input);
        }
        $links = $this->githubLinks($input, $new ? $content : '');
        if ($new && !empty($input['mentions'])) throw new FeedbackError(422, 'mention');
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
            $links = $this->githubLinks($input, $content);
        }
        $previews = array_map(static fn ($item) => ['url'=>$item['url'],'title'=>'','description'=>'','thumbnail'=>null],$links);
        $targets = $new ? [] : $this->resolveMentions($topic, $input, $content);
        $references = $this->documentLinks($content);
        $result = $this->db->transaction(function () use ($key, $new, $category, $parent, $supplement, $title, $platform, $version, $content,
            $topic, $logs, $previews, $images, $files, $targets, $references, $createIssue, $share, $remoteReply, $remoteSource) {
            $claimed = $this->db->table('feedback_submissions')->insertOrIgnore([
                'nonce' => $key, 'user_id' => $this->actor->id, 'result' => '', 'expires' => time() + 86400
            ]);
            if (!$claimed) return json_decode($this->db->table('feedback_submissions')->where('nonce', $key)->value('result'), true, 8, JSON_THROW_ON_ERROR);
            if ($this->suspended($this->actor->id)) throw new FeedbackError(403, 'suspended');
            if ($new) {
                $topic = $this->publish('discussions', ['attributes' => ['title' => $title, 'content' => $content]]);
                $this->db->table('feedback_topics')->insert([
                    'topic' => $topic, 'platform' => $platform, 'version' => $version, 'state' => 'submitted', 'updated' => time(),
                    'diagnostics' => $logs ? $this->bridge->seal('topic:'.$topic, $logs) : null,
                    'purge_at' => $logs ? time() + 2592000 : null
                ]);
                if ($category !== 'issue') {
                    $this->db->table('feedback_suggestions')->insert(['topic' => $topic, 'category' => $category]);
                }
                $this->change($topic, 'submitted');
                if ($createIssue) $this->startIssue($topic);
                $this->db->table('feedback_search')->insert(['rowid' => $topic, 'title' => $title, 'body' => $content]);
                $result = ['topic' => $topic];
            } else {
                $this->topicId(['topic' => $topic]);
                if ($parent !== null) $this->requireReply($topic, $parent);
                if ($remoteReply!==null && $remoteSource!==null) {
                    $message = $this->db->table('feedback_git_messages')->where('id',$remoteReply)->first();
                    if (!$message || GithubPublicText::messageKey($message)!==$remoteSource) throw new FeedbackError(409,'trackingChanged');
                }
                $post = $this->publish('posts', ['attributes' => ['content' => $content],
                    'relationships' => ['discussion' => ['data' => ['type' => 'discussions', 'id' => (string) $topic]]]]);
                if ($parent !== null) {
                    $this->db->table('feedback_reply_links')->insert(['post' => $post, 'topic' => $topic, 'parent' => $parent]);
                }
                $this->db->table('feedback_topics')->where('topic', $topic)->update(['updated' => time()]);
                $this->queueMentions($topic, $post, $targets);
                if ($share) $this->queueGithub($topic, $post, null, $remoteReply);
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
            if ($logs || ($new && $category === 'issue' && $this->session->draft && $this->session->draft_until > time())) {
                $this->attachLogObjects($logs, $topic, $new ? null : $post);
                $this->discardDraft();
            }
            if ($previews || $images || $files || $references) {
                $postId = $new ? $this->db->table('discussions')->where('id', $topic)->value('first_post_id') : $post;
                foreach ($references as $slug) $this->db->table('feedback_doc_refs')->insert(['post' => $postId, 'slug' => $slug]);
                foreach ($previews as $position => $preview) {
                    if (!$position) $this->db->table('feedback_github')->insert(['post' => $postId] + $preview);
                    else $this->db->table('feedback_github_links')->insert(['post' => $postId, 'position' => $position] + $preview);
                }
                $this->publishImages($images, $postId);
                $this->publishFiles($files, $postId);
            }
            $this->db->table('feedback_submissions')->where('nonce', $key)->update(['result' => json_encode($result, JSON_THROW_ON_ERROR)]);
            return $result;
        }, 3);
        if ($links) $this->deferGithubPreviews($result,$links);
        return $result;
    }
}
