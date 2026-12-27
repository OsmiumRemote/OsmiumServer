<?php
declare(strict_types=1);

use Flarum\Post\CommentPost;
use Illuminate\Database\ConnectionInterface;

require_once __DIR__.'/GithubPublicText.php';
require_once __DIR__.'/GithubReactions.php';
require_once __DIR__.'/GithubCleanup.php';
require_once __DIR__.'/GithubCommentCleanup.php';
require_once __DIR__.'/GithubCatalogue.php';

final class GithubWorkflow
{
    use GithubCatalogue;

    private int $now;
    private GithubReactions $reactions;
    private GithubCleanup $cleanup;
    private GithubCommentCleanup $comments;

    public function __construct(private readonly ConnectionInterface $db)
    {
        $this->now = time();
        $this->reactions = new GithubReactions($db);
        $this->cleanup = new GithubCleanup($db);
        $this->comments = new GithubCommentCleanup($db);
    }

    public function handle(array $input, string $token, int $expires): array
    {
        $result = $this->db->transaction(function () use ($input,$token,$expires) {
            $this->db->table('feedback_git_tokens')->where('expires','<=',$this->now)->delete();
            if (!$this->db->table('feedback_git_tokens')->insertOrIgnore(['id'=>$token,'expires'=>$expires])) {
                throw new FeedbackError(409,'used');
            }
            $action = $input['op'] ?? '';
            if ($action === 'claim') return $this->claim($input);
            if (!is_string($input['id'] ?? null) || !is_string($input['lease'] ?? null)) throw new FeedbackError(422,'invalid');
            if ($action === 'cleanup') return $this->cleanup->complete($input);
            if ($action === 'removeComment') return $this->comments->complete($input);
            $link = $this->visible()->where('l.id',$input['id'])->where('l.lease',$input['lease'])
                ->where('l.lease_until','>',$this->now)->first();
            if (!$link) throw new FeedbackError(409,'expired');
            if (!$link->remote_id && !in_array($action,['resolve','confirm','fail'],true)) throw new FeedbackError(409,'unbound');
            return match ($action) {
                'confirm' => $this->confirm($link,$input),
                'resolve' => $this->resolve($link,$input),
                'messages' => $this->receive($link,$input),
                'sent' => $this->sent($link,$input),
                'voted' => $this->reactions->delivered($link,$input),
                'done' => $this->finish($link,$input),
                'fail' => $this->fail($link,$input),
                default => throw new FeedbackError(422,'invalid')
            };
        },3);
        if (!empty($result['invalidate'])) {
            FeedbackCache::invalidate(is_int($result['invalidate']) ? $result['invalidate'] : null);
            unset($result['invalidate']);
        }
        return $result;
    }

    private function visible()
    {
        return $this->db->table('feedback_git_links as l')
            ->join('feedback_topics as f','f.topic','=','l.topic')
            ->leftJoin('feedback_suggestions as s','s.topic','=','l.topic')
            ->leftJoin('feedback_git_labels as tags','tags.link','=','l.id')
            ->leftJoin('feedback_git_imports as source','source.link','=','l.id')
            ->join('discussions as d','d.id','=','l.topic')
            ->join('posts as first','first.id','=','d.first_post_id')
            ->whereIn('l.status',['queued','active'])->whereNull('d.hidden_at')->where('d.is_private',0)
            ->where('first.type','comment')->whereNull('first.hidden_at')->where('first.is_private',0)
            ->whereNotIn('d.user_id',$this->db->table('feedback_suspensions')->select('user_id'))
            ->select('l.*','f.state as local_state','f.platform','f.version','s.category','tags.labels',
                'd.title as topic_title','d.first_post_id','source.topic as imported');
    }

    private function update(object $link,array $fields): void
    {
        $this->db->table('feedback_git_links')->where('id',$link->id)->update($fields);
    }

    private function claim(array $input): array
    {
        $number = $input['focus'] ?? 0;
        if (!is_int($number) || $number<0 || $number>2147483647) throw new FeedbackError(422,'invalid');
        $this->db->table('feedback_sync')->updateOrInsert(['key'=>'github-workflow'],['value'=>$this->now]);
        $query = $this->visible()->where('l.lease_until','<=',$this->now);
        if ($number) {
            $query->where(function ($query) use ($number) {
                $query->where('l.number',$number)->orWhere(function ($pending) {
                    $pending->where('l.due','<=',$this->now)->where(function ($item) {
                        $item->where('l.status','queued')->orWhereRaw('EXISTS (SELECT 1 FROM feedback_git_outbox o WHERE o.link=l.id)');
                    });
                });
            });
        } else {
            $query->where('l.due','<=',$this->now)->where(function ($work) {
                $work->whereNull('source.topic')->orWhere('l.status','queued')
                    ->orWhereRaw('EXISTS(SELECT 1 FROM feedback_git_outbox o WHERE o.link=l.id)')
                    ->orWhereRaw('EXISTS(SELECT 1 FROM feedback_git_votes v WHERE v.link=l.id AND v.due<=?)',[$this->now]);
            });
        }
        $rows = $query->orderByRaw('EXISTS(SELECT 1 FROM feedback_git_outbox o WHERE o.link=l.id AND o.post IS NOT NULL) DESC')
            ->orderByRaw("CASE WHEN l.status='queued' THEN 0 WHEN EXISTS(SELECT 1 FROM feedback_git_outbox o WHERE o.link=l.id)
                OR EXISTS(SELECT 1 FROM feedback_git_votes v WHERE v.link=l.id AND v.due<=?) THEN 1 ELSE 2 END",[$this->now])
            ->orderBy('l.due')->orderBy('l.created')->limit(12)->get();
        $jobs = [];
        foreach ($rows as $link) {
            $lease = bin2hex(random_bytes(16));
            $job = ['id'=>$link->id,'lease'=>$lease,'kind'=>$link->kind,'number'=>$link->number,
                'remoteId'=>$link->remote_id,'created'=>$link->created,'updated'=>$link->remote_stamp,'automatic'=>(bool)$link->automatic,
                'full'=>!$link->refreshed || $link->refreshed<$this->now-1800 || (bool)$number,
                'marker'=>GithubPublicText::marker($link->topic,$link->id)];
            if (!$link->number && $link->automatic) {
                $first = CommentPost::where('discussion_id',$link->topic)->find($link->first_post_id);
                if (!$first) continue;
                $this->db->table('feedback_git_origins')->where('id',$link->id)->whereNull('started')->update(['started'=>$this->now]);
                $job['issue'] = GithubPublicText::issue((object)['topic'=>$link->topic,'title'=>$link->topic_title,
                    'platform'=>$link->platform,'version'=>$link->version,'category'=>$link->category ?? 'issue'],$first->content,$link->id);
            }
            $this->update($link,['lease'=>$lease,'lease_until'=>$this->now+300]);
            $jobs[] = $job;
        }
        $cleanup = ($input['version'] ?? null) === 2 && !$number ? $this->cleanup->claim() : [];
        $comments = ($input['comments'] ?? false)===true ? $this->comments->claim() : [];
        return ['jobs'=>$jobs,'cleanup'=>$cleanup,'comments'=>$comments];
    }

    private function syncLabels(object $link, mixed $items): bool
    {
        if (!is_array($items) || !array_is_list($items) || count($items)>100) throw new FeedbackError(422,'invalid');
        $labels = [];
        foreach ($items as $item) {
            $name = $item['name'] ?? null;
            $color = $item['color'] ?? null;
            if (!is_string($name) || !is_string($color) || !preg_match('/^[0-9a-f]{6}$/iD',$color) ||
                mb_strlen($name)>100 || trim($name)==='') throw new FeedbackError(422,'invalid');
            $labels[] = ['name'=>GithubPublicText::clean($name),'color'=>strtolower($color)];
        }
        $serialized = json_encode($labels,JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR);
        if ($link->labels === $serialized) return false;
        $this->db->table('feedback_git_labels')->updateOrInsert(['link'=>$link->id], ['labels'=>$serialized]);
        return true;
    }

    private function confirm(object $link, array $input): array
    {
        if (!isset($input['task'])) {
            return ['send'=>$link->kind==='issue' && $link->automatic===1 && !$link->number &&
                $this->db->table('feedback_git_origins')->where('id',$link->id)->where('topic',$link->topic)
                    ->where('first_post',$link->first_post_id)->whereNotIn('id',$this->db->table('feedback_git_cleanup')->select('id'))->exists()];
        }
        if (!is_string($input['task'])) throw new FeedbackError(422,'invalid');
        $task = $this->db->table('feedback_git_outbox')->where('link',$link->id)->where('id',$input['task'])->first();
        if (!$task) return ['send'=>false];
        if ($task->post===null) return ['send'=>true];
        $visible = $this->db->table('posts')->where('id',$task->post)->where('discussion_id',$link->topic)
            ->where('is_private',0)->whereNull('hidden_at')->where('type','comment')
            ->whereNotIn('user_id',$this->db->table('feedback_suspensions')->select('user_id'))->exists();
        if ($visible) $this->comments->sending($link,$task);
        return ['send'=>$visible];
    }

    private function resolve(object $link, array $input): array
    {
        $number = $input['number'] ?? null;
        $remote = $input['remoteId'] ?? null;
        $state = $input['state'] ?? null;
        $states = $link->kind === 'pull' ? ['open','draft','closed','merged'] : ['open','closed'];
        if (($input['kind'] ?? null) !== $link->kind || !is_int($number) || $number<1 || $number>2147483647 ||
            !is_int($remote) || $remote<1 || ($link->number !== null && $link->number !== $number) ||
            ($link->remote_id !== null && $link->remote_id !== $remote) || !in_array($state,$states,true) ||
            !is_string($input['title'] ?? null) || mb_strlen($input['title'])>512) throw new FeedbackError(422,'invalid');
        $title = GithubPublicText::clean($input['title']);
        if (!$link->number && $this->db->table('feedback_git_links')->where('topic',$link->topic)->where('number',$number)->exists()) {
            throw new FeedbackError(409,'occupied');
        }
        if ($link->automatic && !$link->number) {
            $registered = $this->db->table('feedback_git_origins')->where('id',$link->id)->where('topic',$link->topic)
                ->where('first_post',$link->first_post_id)->where('owner',$link->actor)->whereNull('number')
                ->update(['number'=>$number,'remote_id'=>$remote]);
            if (!$registered) throw new FeedbackError(409,'trackingChanged');
        }
        $this->update($link,['number'=>$number,'remote_id'=>$remote,'remote_state'=>$state,
            'title'=>$title,'status'=>'active','failure'=>null]);
        if ($link->automatic && !$link->number) $this->reactions->schedulePost($link->topic,$link->first_post_id);
        if (isset($input['reactions'])) $this->reactions->record($link,'description',$remote,$input['reactions']);
        $changed = isset($input['labels']) && $this->syncLabels($link,$input['labels']);
        $invalidate = $changed || $link->remote_state !== $state || $link->title !== $title;
        if ($link->remote_state !== $state) $this->progress($link,$number,$state);
        $tasks = [];
        $rows = $this->db->table('feedback_git_outbox')->where('link',$link->id)
            ->orderByRaw('post IS NOT NULL DESC')->orderBy('created')->orderBy('rowid')->limit(6)->get();
        foreach ($rows as $row) {
            $body = null;
            if ($row->post !== null) {
                $post = CommentPost::where('discussion_id',$link->topic)->whereNull('hidden_at')->where('is_private',0)
                    ->whereNotIn('user_id',$this->db->table('feedback_suspensions')->select('user_id'))->find($row->post);
                if ($post && $post->id !== $link->first_post_id) {
                    $parent = $row->reply ? $this->db->table('feedback_git_messages')->where('id',$row->reply)
                        ->where('link',$link->id)->first() : null;
                    $url = $parent ? GithubPublicText::target($link->kind,$number).
                        GithubPublicText::anchor($parent->kind,$parent->remote_id) : null;
                    $body = GithubPublicText::reply($link->topic,$row->post,$row->id,$post->content,$url,$number);
                }
            } else {
                $next = $this->db->table('feedback_changes')->where('topic',$link->topic)->where('id',$row->change_id)->value('state');
                if ($next) $body = GithubPublicText::progress($link->topic,$next,$row->id,$number);
            }
            if ($body === null) {
                $this->db->table('feedback_git_outbox')->where('id',$row->id)->delete();
                continue;
            }
            $tasks[] = ['id'=>$row->id,'marker'=>GithubPublicText::marker($link->topic,$row->id),'created'=>$row->created,'body'=>$body];
        }
        return ['tasks'=>$tasks,'votes'=>$this->reactions->pending($link,$this->now),'invalidate'=>$invalidate];
    }

    private function progress(object $link, int $number, string $remote, ?int $updated = null): void
    {
        $complete = ($link->kind === 'issue' && $remote === 'closed') || ($link->kind === 'pull' && $remote === 'merged');
        if ($complete) {
            $state = 'fixed';
        } elseif ($link->kind === 'issue' && $link->remote_state === 'closed' && $remote === 'open') {
            $latest = $this->db->table('feedback_changes')->where('topic',$link->topic)->orderByDesc('id')->first();
            if (!$latest || $latest->state !== 'fixed' ||
                !$this->db->table('feedback_git_transitions')->where('change_id',$latest->id)->exists() ||
                $this->db->table('feedback_git_links')->where('topic',$link->topic)
                    ->whereRaw("((kind='issue' AND remote_state='closed') OR (kind='pull' AND remote_state='merged'))")->exists()) return;
            $state = 'in_progress';
        } else return;
        if ($link->local_state === $state) return;
        $stamp = $updated ?? $this->now;
        $this->db->statement('UPDATE feedback_topics SET state=?,updated=MAX(updated,?) WHERE topic=?',[$state,$stamp,$link->topic]);
        $id = $this->db->table('feedback_changes')->insertGetId(['topic'=>$link->topic,'actor'=>1,'state'=>$state,'created'=>$stamp]);
        $this->db->table('feedback_git_transitions')->insert(['change_id'=>$id,'kind'=>$link->kind,'number'=>$number,'remote_state'=>$remote]);
    }

    private function receive(object $link, array $input, bool $catalogue = false): array
    {
        $items = $input['items'] ?? null;
        if (!is_array($items) || !array_is_list($items) || count($items)>60) throw new FeedbackError(422,'invalid');
        foreach ($items as $item) {
            $kind = $item['kind'] ?? null;
            $id = $item['id'] ?? null;
            $author = $item['author'] ?? null;
            $body = $item['body'] ?? null;
            $created = $item['created'] ?? null;
            $updated = $item['updated'] ?? null;
            if (!in_array($kind,['comment','review','line','description'],true) || !is_int($id) || $id<1 ||
                ($link->kind !== 'pull' && in_array($kind,['review','line'],true)) ||
                !is_string($author) || !preg_match('/^[a-z0-9_-]{1,64}(?:\[bot\])?$/iD',$author) ||
                !is_string($body) || strlen($body)>($catalogue ? 300000 : 24576) || !is_int($created) || !is_int($updated) ||
                $created<1 || $updated<$created || $updated > $this->now+600) throw new FeedbackError(422,'invalid');
            if ($kind==='description' && !empty($link->imported)) continue;
            if ($kind==='comment' && $this->db->table('feedback_git_retired_comments')->where('remote_id',$id)->exists()) continue;
            if ($kind==='comment' && !empty($link->imported) && !$catalogue) continue;
            if (isset($item['reactions']) && $kind!=='description') $this->reactions->record($link,$kind,$id,$item['reactions']);
            if ($author === 'github-actions[bot]' && preg_match('~https://feedback\.osmium\.org\.cn/d/[0-9]+#sync-[0-9a-f]{32}~',$body)) continue;
            $this->db->table('feedback_git_messages')->updateOrInsert(['link'=>$link->id,'kind'=>$kind,'remote_id'=>$id],[
                'author'=>$author,'body'=>GithubPublicText::clean($body),'created'=>$created,'updated'=>$updated,'seen'=>$link->lease
            ]);
        }
        return ['ok'=>true];
    }

    private function sent(object $link, array $input): array
    {
        $task = $input['task'] ?? null;
        if (!is_string($task) || !preg_match('/^[a-f0-9]{32}$/D',$task)) throw new FeedbackError(422,'invalid');
        $comment = $input['comment'] ?? null;
        if ($comment !== null && (!is_int($comment) || $comment < 1)) throw new FeedbackError(422,'invalid');
        $queue = $this->db->table('feedback_git_outbox')->where('link',$link->id)->where('id',$task);
        $row = $queue->first();
        if ($row && $row->post && $comment) {
            $this->comments->sent($link,$row,$comment);
            $this->db->table('feedback_git_receipts')->insert([
                'link'=>$link->id,'post'=>$row->post,'reply'=>$row->reply,'comment'=>$comment
            ]);
            $this->reactions->schedulePost($link->topic,$row->post);
        }
        $queue->delete();
        return ['ok'=>true,'invalidate'=>$link->topic];
    }

    private function finish(object $link,array $input): array
    {
        $full = $input['full'] ?? null;
        $updated = $input['updated'] ?? null;
        if (!is_bool($full) || !is_int($updated) || $updated<1 || $updated>$this->now+600) throw new FeedbackError(422,'invalid');
        if ($full && !$link->imported) {
            $this->db->table('feedback_git_messages')->where('link',$link->id)->where('seen','<>',$link->lease)->delete();
            if (($input['version'] ?? null)===2) {
                $this->db->table('feedback_git_counts')->where('link',$link->id)->where('seen','<>',$link->lease)->delete();
                $this->db->table('feedback_git_votes')->where('link',$link->id)->where('kind','comment')
                    ->whereNotIn('remote_id',$this->db->table('feedback_git_messages')->select('remote_id')
                        ->where('link',$link->id)->where('kind','comment'))
                    ->whereNotIn('remote_id',$this->db->table('feedback_git_receipts')->select('comment')->where('link',$link->id))->delete();
            }
        }
        $pending = $this->db->table('feedback_git_outbox')->where('link',$link->id)->exists();
        $delay = in_array($link->remote_state,['closed','merged'],true) ? 3600 : 300;
        $vote = $this->db->table('feedback_git_votes')->where('link',$link->id)->min('due');
        $due = min($this->now+$delay,$vote ?? PHP_INT_MAX);
        $this->update($link,['lease'=>null,'lease_until'=>0,'attempts'=>0,'failure'=>null,'checked'=>$this->now,
            'refreshed'=>$full ? $this->now : $link->refreshed,'remote_stamp'=>$updated,'due'=>$pending ? 0 : $due]);
        return ['ok'=>true,'invalidate'=>$full ? $link->topic : false,'pending'=>$pending || $due<=$this->now];
    }

    private function fail(object $link,array $input): array
    {
        $code = $input['error'] ?? null;
        if (!in_array($code,['unavailable','missing','mismatch','restricted','throttled','large'],true)) {
            throw new FeedbackError(422,'invalid');
        }
        $attempt = $link->attempts+1;
        $failed = in_array($code,['missing','mismatch','restricted','large'],true);
        $delay = min(3600,60 * 2 ** min(6,$attempt));
        $this->update($link,['failure'=>$code,'status'=>$failed ? 'failed' : $link->status,'attempts'=>$attempt,
            'lease'=>null,'lease_until'=>0,'due'=>$this->now+$delay]);
        return ['ok'=>true,'invalidate'=>$failed];
    }
}
