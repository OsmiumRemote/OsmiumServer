<?php
declare(strict_types=1);

require_once __DIR__.'/GithubPublicText.php';
require_once __DIR__.'/GithubReactions.php';

trait GithubTracking
{
    private function startIssue(int $topic): void
    {
        $id = bin2hex(random_bytes(16));
        $created = time();
        $first = $this->db->table('discussions')->where('id',$topic)->where('user_id',$this->actor->id)->value('first_post_id');
        if (!$first) throw new FeedbackError(409,'trackingChanged');
        $this->db->table('feedback_git_links')->insert([
            'id'=>$id, 'topic'=>$topic, 'actor'=>$this->actor->id,
            'kind'=>'issue', 'automatic'=>1, 'status'=>'queued', 'created'=>$created
        ]);
        $this->db->table('feedback_git_origins')->insert([
            'id'=>$id,'topic'=>$topic,'owner'=>$this->actor->id,'first_post'=>$first,'created'=>$created
        ]);
    }

    private function queueIssueRemoval(int $owner, ?int $topic = null): void
    {
        $origins = $this->db->table('feedback_git_origins as o')
            ->join('discussions as d','d.id','=','o.topic')->where('o.owner',$owner)
            ->whereColumn('o.owner','d.user_id')->whereColumn('o.first_post','d.first_post_id');
        if ($topic !== null) $origins->where('o.topic',$topic);
        $this->db->statement('INSERT OR IGNORE INTO feedback_git_cleanup(id,created)
            SELECT o.id,? FROM feedback_git_origins o JOIN discussions d ON d.id=o.topic
            WHERE o.owner=? AND d.user_id=o.owner AND d.first_post_id=o.first_post AND o.started IS NOT NULL
            AND (? IS NULL OR o.topic=?)',[time(),$owner,$topic,$topic]);
        $this->db->table('feedback_git_links')->where('automatic',1)->where('kind','issue')
            ->whereIn('id',(clone $origins)->select('o.id'))->delete();
        $this->db->table('feedback_git_origins')->whereNull('started')
            ->whereIn('id',$origins->select('o.id'))->delete();
    }

    private function queueGithub(int $topic, ?int $post, ?int $change, ?int $reply = null): void
    {
        $targets = $this->db->table('feedback_git_links')->where('topic',$topic)->whereIn('status',['queued','active','failed']);
        if ($reply !== null) {
            $link = $this->db->table('feedback_git_messages')->where('id',$reply)->value('link');
            if (!$link || !(clone $targets)->where('id',$link)->exists()) throw new FeedbackError(409,'trackingChanged');
            $targets->where('id',$link);
        }
        $ids = $targets->pluck('id')->all();
        if (!$ids) return;
        foreach ($ids as $link) {
            $this->db->table('feedback_git_outbox')->insert([
                'id'=>bin2hex(random_bytes(16)), 'link'=>$link, 'post'=>$post, 'change_id'=>$change,
                'reply'=>$reply, 'created'=>time()
            ]);
        }
        $this->db->table('feedback_git_links')->whereIn('id',$ids)->where('status','<>','failed')
            ->where(function ($query) {
                $query->whereNull('failure')->orWhere('failure','<>','throttled');
            })->update(['due'=>0]);
    }

    private function githubReceipts(int $topic, array $postIds): array
    {
        if (!$postIds) return [];
        $receipt = $this->db->table('feedback_git_receipts')->whereIn('post',$postIds)
            ->select('post','link','reply','comment');
        $waiting = $this->db->table('feedback_git_outbox')->whereIn('post',$postIds)
            ->selectRaw('post,link,reply,NULL AS comment');
        $rows = $this->db->query()->fromSub($receipt->unionAll($waiting),'r')
            ->join('feedback_git_links as l','l.id','=','r.link')
            ->leftJoin('feedback_git_messages as m','m.id','=','r.reply')->where('l.topic',$topic)
            ->orderBy('l.created')->get(['r.post','r.comment','r.reply','l.kind','l.number','l.status',
                'm.remote_id','m.kind as origin','m.author']);
        $links = [];
        foreach ($rows as $row) {
            $base = $row->number ? GithubPublicText::target($row->kind,$row->number) : null;
            $links[$row->post][] = [
                'kind'=>$row->kind, 'number'=>$row->number, 'failed'=>!$row->comment && $row->status==='failed',
                'url'=>$base && $row->comment ? $base.GithubPublicText::anchor('comment',$row->comment) : null,
                'parent'=>$base && $row->remote_id ? $base.GithubPublicText::anchor($row->origin,$row->remote_id) : null,
                'author'=>$row->author,'parentId'=>$row->reply
            ];
        }
        return $links;
    }

    private function githubBinding(array $input): array
    {
        $topic = $this->topicId($input);
        $owner = $this->baseQuery()->where('f.topic',$topic)->value('d.user_id') === $this->actor->id;
        if (!$owner && !$this->admin) throw new FeedbackError(403,'denied');
        $action = $input['action'] ?? null;
        if (!in_array($action,['bind','approve','reject','cancel','unlink','retry'],true)) throw new FeedbackError(422,'invalid');
        if (!$this->admin && in_array($action,['approve','reject'],true)) throw new FeedbackError(403,'denied');
        $this->rate('github-link', 20, 600);
        $target = null;
        if ($action === 'bind') {
            $url = $input['url'] ?? null;
            if (!is_string($url) || strlen($url)>256 ||
                !preg_match('~\Ahttps://github\.com/OsmiumRemote/Osmium/(issues|pull)/([1-9][0-9]{0,9})/?(?:#[a-z0-9_-]+)?\z~iD', trim($url),$match) ||
                (int)$match[2] > 2147483647) throw new FeedbackError(422,'trackingUrl');
            $target = [strtolower($match[1])==='pull' ? 'pull' : 'issue', (int)$match[2]];
            $this->verifyDocumentRequest($input);
        } elseif (!is_string($input['link'] ?? null) || !preg_match('/^[a-f0-9]{32}$/D',$input['link'])) {
            throw new FeedbackError(422,'invalid');
        }
        return $this->db->transaction(function () use ($input,$topic,$target,$action) {
            $this->topicId($input);
            $links = $this->db->table('feedback_git_links')->where('topic',$topic);
            if ($target) {
                [$kind,$number] = $target;
                if ((clone $links)->where('number',$number)->exists()) throw new FeedbackError(409,'trackingExists');
                if ((clone $links)->where('automatic',1)->whereNull('number')->where('status','queued')->exists()) {
                    throw new FeedbackError(409,'trackingBusy');
                }
                if ((clone $links)->count() >= 5) throw new FeedbackError(422,'trackingLimit');
                $status = $this->admin ? 'queued' : 'requested';
                $this->db->table('feedback_git_links')->insert([
                    'id'=>bin2hex(random_bytes(16)), 'topic'=>$topic, 'actor'=>$this->actor->id,
                    'reviewer'=>$this->admin ? $this->actor->id : null, 'kind'=>$kind, 'number'=>$number,
                    'automatic'=>0,'status'=>$status,'created'=>time()
                ]);
                return ['status'=>$status];
            }
            $link = $links->where('id',$input['link'])->first();
            if (!$link) throw new FeedbackError(404,'missing');
            if ($action==='unlink' && $this->db->table('feedback_git_imports')->where('link',$link->id)->exists()) {
                throw new FeedbackError(403,'denied');
            }
            if ($action === 'approve' || $action === 'reject' || $action === 'cancel') {
                if ($link->status !== 'requested') throw new FeedbackError(409,'trackingChanged');
                if ($action === 'cancel' && $link->actor !== $this->actor->id) throw new FeedbackError(403,'denied');
                if ($action === 'approve') {
                    if ($this->suspended($link->actor)) throw new FeedbackError(403,'denied');
                    $links->update(['status'=>'queued','reviewer'=>$this->actor->id]);
                } else $links->delete();
            } elseif ($action === 'retry') {
                if ($link->status !== 'failed') throw new FeedbackError(409,'trackingChanged');
                $links->update(['status'=>'queued','failure'=>null,'attempts'=>0,'due'=>0]);
            } else {
                if ($link->status === 'requested' || $link->lease_until > time()) throw new FeedbackError(409,'trackingBusy');
                if ($link->kind==='issue' && $link->remote_id) $this->db->table('feedback_git_snapshots')
                    ->where('remote_id',$link->remote_id)->delete();
                $links->delete();
            }
            return ['ok'=>true];
        },3);
    }

    private function githubLabels(array $topics): array
    {
        if (!$topics) return [];
        $rows = $this->db->table('feedback_git_links as l')->join('feedback_git_labels as g','g.link','=','l.id')
            ->whereIn('l.topic',$topics)->whereNotNull('l.remote_id')->orderByDesc('l.automatic')->orderBy('l.created')
            ->get(['l.topic','g.labels']);
        $map = [];
        foreach ($rows as $row) {
            foreach (json_decode($row->labels,true,6,JSON_THROW_ON_ERROR) as $label) {
                $map[$row->topic][$label['name']] = $label;
            }
        }
        return $map;
    }

    private function githubProfiles(array $ids): array
    {
        $ids = array_unique(array_filter($ids));
        $people = new stdClass();
        if ($ids) {
            $items = $this->db->table('feedback_git_people')->whereIn('github_id',$ids)->get();
            foreach ($items as $row) {
                $people->{$row->github_id} = ['name'=>$row->name ?: $row->login,'login'=>$row->login,
                    'avatar'=>$row->expires>time() ? $row->avatar : null];
            }
        }
        return ['githubAuthors'=>$people];
    }

    private function githubMessages(int $topic, array $ids): array
    {
        if (!$ids) return [];
        $messages = $this->db->table('feedback_git_messages as m')->join('feedback_git_links as l','l.id','=','m.link')
            ->leftJoin('feedback_git_counts as c',function ($join) {
                $join->on('c.link','=','m.link')->on('c.kind','=','m.kind')->on('c.remote_id','=','m.remote_id');
            })->leftJoin('feedback_git_authors as a',function ($join) {
                $join->on('a.link','=','m.link')->on('a.kind','=','m.kind')->on('a.remote_id','=','m.remote_id');
            })
            ->where('l.topic',$topic)->whereNotNull('l.remote_id')->whereIn('m.id',$ids)
            ->get(['m.id','m.kind','m.author','m.body','m.created','m.updated','m.remote_id',
                'l.kind as target','l.number','m.link','c.totals','a.github_id as githubUser']);
        $reactions = $this->reactions($topic,$ids,true);
        $result = [];
        foreach ($messages as $item) {
            $item->url = GithubPublicText::target($item->target,$item->number).GithubPublicText::anchor($item->kind,$item->remote_id);
            $item->source = GithubPublicText::messageKey($item);
            $item->reactions = $reactions[$item->id] ?? [];
            $item->githubReactions = json_decode($item->totals ?? '[]',true,3,JSON_THROW_ON_ERROR);
            unset($item->remote_id,$item->totals,$item->link);
            $result[$item->id] = $item;
        }
        return $result;
    }

    public function githubThread(int $topic, array $params): array
    {
        $this->topicId(['topic'=>$topic]);
        $owner = $this->actor && $this->baseQuery()->where('f.topic',$topic)->value('d.user_id') === $this->actor->id;
        $manage = $this->admin || $owner;
        $query = $this->db->table('feedback_git_links as l')->leftJoin('feedback_git_labels as g','g.link','=','l.id')
            ->leftJoin('feedback_git_progress as pr','pr.link','=','l.id')
            ->leftJoin('feedback_git_imports as i','i.link','=','l.id')
            ->where('l.topic',$topic);
        if (!$manage) $query->where('status','<>','requested');
        $links = $query->orderByDesc('automatic')->orderByDesc('i.number')->orderBy('created')
            ->select(['l.id','kind','automatic','l.number','status','title','remote_state','l.checked','failure','g.labels','i.topic as imported',
                'pr.total','pr.done','pr.milestone','pr.assigned'])
            ->selectSub($this->db->table('feedback_git_outbox')->selectRaw('count(*)')->whereColumn('link','l.id'),'waiting')->get();
        foreach ($links as $link) $link->labels = json_decode($link->labels ?? '[]',true,6,JSON_THROW_ON_ERROR);
        $messages = [];
        $window = ['more'=>false,'page'=>1];
        if (($params['summary'] ?? '')!=='1') {
            $query = $this->db->table('feedback_git_messages as m')->join('feedback_git_links as l','l.id','=','m.link')
                ->where('l.topic',$topic)->whereNotNull('l.remote_id')->orderByDesc('m.created')->orderByDesc('m.id');
            $window = $this->communityWindow($query,$this->communityPage($params),$this->pageSize($params,15,50));
            $ids = $query->pluck('m.id')->all();
            $items = $this->githubMessages($topic,$ids);
            foreach ($ids as $id) if (isset($items[$id])) $messages[] = $items[$id];
        }
        $receipts = [];
        if (isset($params['posts']) && is_string($params['posts']) && preg_match('/^[1-9][0-9]{0,11}(?:,[1-9][0-9]{0,11}){0,49}$/D',$params['posts'])) {
            $ids = array_map('intval',explode(',',$params['posts']));
            $visible = $this->visibleReplies($topic,0)->whereIn('posts.id',$ids)->pluck('posts.id')->all();
            $receipts = $this->githubReceipts($topic,$visible);
        }
        $number = $this->db->table('feedback_git_numbers')->where('topic',$topic)->value('number');
        return $window + ['links'=>$links, 'messages'=>$messages, 'manage'=>$manage,
            'issueNumber'=>$number, 'receipts'=>$receipts] + $this->githubProfiles(array_column($messages,'githubUser'));
    }
}
