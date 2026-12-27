<?php
declare(strict_types=1);

require_once __DIR__.'/FeedbackThumbnail.php';

trait FeedbackMedia
{
    public function uploadImage(string $csrf): array
    {
        $this->validateWrite($csrf);
        $this->rate('image', 16, 60);
        $bytes = file_get_contents('php://input', false, null, 0, 5000000);
        if (!$bytes || strlen($bytes) >= 5000000 || !str_starts_with($bytes, "\xff\xd8\xff") || !str_ends_with($bytes, "\xff\xd9")) {
            throw new FeedbackError(422, 'image');
        }
        $info = @getimagesizefromstring($bytes);
        if (!$info || $info[2] !== IMAGETYPE_JPEG || min($info[0], $info[1]) < 1 ||
            max($info[0], $info[1]) > 4096 || $info[0] * $info[1] > 8388608) throw new FeedbackError(422, 'image');
        $id = bin2hex(random_bytes(16));
        $payload = $this->bridge->sealImage($id, $bytes);
        $this->db->transaction(function () use ($id, $payload) {
            $queue = $this->db->table('feedback_images')->whereNotNull('payload');
            if ((clone $queue)->where('owner', $this->actor->id)->count() >= 12 ||
                $queue->sum('bytes') + strlen($payload) > 256 * 1024 * 1024) throw new FeedbackError(429, 'slow');
            $this->db->table('feedback_images')->insert([
                'id' => $id, 'owner' => $this->actor->id, 'sid' => $this->session->sid,
                'state' => 'draft', 'payload' => $payload, 'bytes' => strlen($payload),
                'created' => time(), 'due' => time() + 600
            ]);
        }, 3);
        return ['id' => $id];
    }

    private function draftImages(array $input): array
    {
        $ids = $input['images'] ?? [];
        if (!is_array($ids) || !array_is_list($ids) || count($ids) > 4) throw new FeedbackError(422, 'image');
        if (!$ids) return [];
        foreach ($ids as $id) {
            if (!is_string($id) || !preg_match('/^[a-f0-9]{32}$/D', $id)) throw new FeedbackError(422, 'image');
        }
        $available = $this->db->table('feedback_images')->where('state', 'draft')->where('sid', $this->session->sid)
            ->where('owner', $this->actor->id)->where('due', '>', time())->whereIn('id', $ids)->count();
        if ($available !== count($ids)) throw new FeedbackError(422, 'imageExpired');
        return $ids;
    }

    private function publishImages(array $images, int $post): void
    {
        foreach ($images as $position => $id) {
            $bound = $this->db->table('feedback_images')->where('id', $id)->where('state', 'draft')
                ->where('owner', $this->actor->id)->where('sid', $this->session->sid)->where('due', '>', time())
                ->update(['state' => 'pending', 'post' => $post, 'position' => $position, 'sid' => null, 'due' => time()]);
            if (!$bound) throw new FeedbackError(422, 'imageExpired');
        }
    }

    private function publishedImages(array $posts): array
    {
        $images = [];
        $rows = $this->db->table('feedback_images')->whereIn('post', $posts)->orderBy('position')
            ->get(['post', 'id', 'owner', 'state']);
        foreach ($rows as $row) {
            if ($row->state === 'approved') $images[$row->post][] = ['state' => 'approved', 'id' => $row->id];
            elseif ($this->admin || $row->owner === $this->actor?->id) $images[$row->post][] = ['state' => $row->state];
        }
        return $images;
    }

    public function serveImage(string $id): never
    {
        $visible = $this->visibleAuthors($this->baseQuery(), 'p.user_id')->join('posts as p', 'p.discussion_id', '=', 'f.topic')
            ->join('feedback_images as i', 'i.post', '=', 'p.id')->where('i.id', $id)->where('i.state', 'approved')
            ->whereNull('p.hidden_at')->where('p.is_private', 0)->where('p.type', 'comment')->exists();
        if (!$visible) throw new FeedbackError(404, 'missing');
        $result = $this->bridge->call('image-read', ['id' => $id]);
        $image = base64_decode($result['image'] ?? '', true);
        if (!$image || strlen($image) >= 5000000 || !str_starts_with($image, "\xff\xd8\xff") ||
            !str_ends_with($image, "\xff\xd9")) throw new FeedbackError(503, 'unavailable');
        header('Content-Type: image/jpeg');
        header('Content-Length: '.strlen($image));
        header('Cross-Origin-Resource-Policy: same-origin');
        header("Content-Security-Policy: default-src 'none'; sandbox");
        echo $image;
        exit;
    }

    private function thumbnail(mixed $data): ?string
    {
        if (!is_string($data) || strlen($data) > 92000 ||
            !preg_match('~^data:image/(?:png|jpeg|webp);base64,([a-zA-Z0-9+/]+={0,2})$~D', $data, $parts)) return null;
        $bytes = base64_decode($parts[1], true);
        return $bytes === false ? null : FeedbackThumbnail::webp($bytes);
    }

    private function authorProfiles(array $authors): array
    {
        $profiles = ['avatars' => new stdClass(), 'contributors' => new stdClass()];
        if (!$authors) return $profiles;
        $people = $this->db->table('feedback_people')->whereIn('user_id', array_unique($authors))
            ->limit(100)->pluck('uid', 'user_id')->all();
        foreach (array_chunk($people,26,true) as $chunk) {
            try {
                $batch = $this->bridge->call('avatars', ['ids'=>array_values($chunk)]);
                foreach (array_keys($chunk) as $index=>$person) {
                    if (($batch['contributors'][$index] ?? false)===true) $profiles['contributors']->{$person} = true;
                    $image = $this->thumbnail($batch['avatars'][$index] ?? null);
                    if ($image!==null) $profiles['avatars']->{$person} = $image;
                }
            } catch (Throwable) {
                error_log('Feedback profiles temporarily unavailable');
                break;
            }
        }
        return $profiles;
    }

    private function publishedLinks(array $posts): array
    {
        $links = [];
        $first = $this->db->table('feedback_github')->whereIn('post', $posts)->get();
        foreach ($first as $row) $links[$row->post][] = $row;
        if ($links) {
            $others = $this->db->table('feedback_github_links')->whereIn('post', array_keys($links))
                ->orderBy('position')->get(['post', 'url', 'title', 'description', 'thumbnail']);
            foreach ($others as $row) $links[$row->post][] = $row;
        }
        return $links;
    }

    private function githubLinks(array $input, string $text): array
    {
        $urls = $input['github'] ?? [];
        if (is_string($urls)) $urls = trim($urls) === '' ? [] : [$urls];
        if (!is_array($urls) || !array_is_list($urls) || count($urls) > 5) throw new FeedbackError(422, 'githubLimit');
        $links = [];
        foreach ($urls as $url) {
            if (!is_string($url)) throw new FeedbackError(422, 'github');
            $link = $this->githubLink($url, true);
            $links[$link['url']] = $link;
        }
        preg_match_all('!https://github\.com/[a-z0-9._+%/@~#:-]+!i', $text, $matches);
        foreach ($matches[0] as $url) {
            if (count($links) >= 5) break;
            $link = $this->githubLink(rtrim($url, '.'), false);
            if ($link) $links[$link['url']] = $link;
        }
        return array_values($links);
    }

    private function githubLink(string $url, bool $explicit): ?array
    {
        $url = trim($url);
        if (preg_match('~(?:github_pat_|gh[pousr]_|fb_|w?[ls]t_)[a-zA-Z0-9_-]{20,}~i', $url)) {
            throw new FeedbackError(422, 'secret');
        }
        $pattern = '!^https://github\.com/([a-z0-9][a-z0-9-]{0,38})/([a-z0-9._-]{1,100})((?:/[a-z0-9._+%@~-]+)*/?)(?:#[a-z0-9._:-]+)?$!iD';
        if (strlen($url) > 512 || !preg_match($pattern, $url, $parts) || trim($parts[2], '.') === '' ||
            preg_match('~(?:^|/)\.{1,2}(?:/|$)|%(?:2e|2f|5c|25|0[0-9a-f]|1[0-9a-f]|7f)|%(?![a-f0-9]{2})~i', $parts[3])) {
            if ($explicit) throw new FeedbackError(422, 'github');
            return null;
        }
        $issue = preg_match('~^/(?:issues|pull)/([1-9][0-9]{0,9})(?:/|$)~i', $parts[3], $issueId) ? (int) $issueId[1] : 0;
        return ['url' => $url, 'owner' => $parts[1], 'repo' => $parts[2], 'issue' => $issue];
    }

    private function deferGithubPreviews(array $result, array $links): void
    {
        register_shutdown_function(function () use ($result,$links) {
            if (function_exists('fastcgi_finish_request')) fastcgi_finish_request();
            try {
                $post = $result['post'] ?? $this->db->table('discussions')->where('id',$result['topic'])->value('first_post_id');
                if (!$post || $this->suspended($this->actor->id)) return;
                foreach ($this->githubPreviews($links) as $position=>$entry) {
                    if (!$entry['title'] && !$entry['description'] && !$entry['thumbnail']) continue;
                    $table = $this->db->table($position ? 'feedback_github_links' : 'feedback_github')
                        ->where('post',$post)->where('url',$entry['url'])->where('title','');
                    if ($position) $table->where('position',$position);
                    $table->update($entry);
                }
                FeedbackCache::invalidate($result['topic']);
            } catch (Throwable) {
                error_log('Feedback link preview deferred');
            }
        });
    }

    private function githubPreviews(array $links): array
    {
        $previews = [];
        $deadline = hrtime(true) + 6000000000;
        foreach ($links as $link) {
            $result = ['url' => $link['url'], 'title' => '', 'description' => '', 'thumbnail' => null];
            unset($link['url']);
            if (hrtime(true) < $deadline) {
                try {
                    $details = $this->bridge->call('github', ['grant' => $this->grant] + $link);
                    $result['title'] = mb_substr((string) ($details['title'] ?? ''), 0, 120);
                    $result['description'] = mb_substr((string) ($details['description'] ?? ''), 0, 180);
                    $result['thumbnail'] = $this->thumbnail($details['thumbnail'] ?? null);
                } catch (Throwable) {
                    error_log('GitHub preview temporarily unavailable');
                }
            }
            $previews[] = $result;
        }
        return $previews;
    }
}
