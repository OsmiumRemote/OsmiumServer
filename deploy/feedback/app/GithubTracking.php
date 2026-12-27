<?php
declare(strict_types=1);

require_once __DIR__.'/GithubPublicText.php';

trait GithubTracking
{
    private function startIssue(int $topic): void
    {
        $this->db->table('feedback_git_links')->insert([
            'id'=>bin2hex(random_bytes(16)), 'topic'=>$topic, 'actor'=>$this->actor->id,
            'kind'=>'issue', 'automatic'=>1, 'status'=>'queued', 'created'=>time()
        ]);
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
        $this->db->table('feedback_git_links')->whereIn('id',$ids)->where('attempts',0)->update(['due'=>0]);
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
            ->orderBy('l.created')->get(['r.post','r.comment','l.kind','l.number','l.status',
                'm.remote_id','m.kind as origin','m.author']);
        $links = [];
        foreach ($rows as $row) {
            $base = $row->number ? GithubPublicText::target($row->kind,$row->number) : null;
            $links[$row->post][] = [
                'kind'=>$row->kind, 'number'=>$row->number, 'failed'=>!$row->comment && $row->status==='failed',
                'url'=>$base && $row->comment ? $base.GithubPublicText::anchor('comment',$row->comment) : null,
                'parent'=>$base && $row->remote_id ? $base.GithubPublicText::anchor($row->origin,$row->remote_id) : null,
                'author'=>$row->author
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

    public function githubThread(int $topic, array $params): array
    {
        $this->topicId(['topic'=>$topic]);
        $owner = $this->actor && $this->baseQuery()->where('f.topic',$topic)->value('d.user_id') === $this->actor->id;
        $manage = $this->admin || $owner;
        $query = $this->db->table('feedback_git_links as l')->leftJoin('feedback_git_labels as g','g.link','=','l.id')
            ->where('l.topic',$topic);
        if (!$manage) $query->where('status','<>','requested');
        $links = $query->orderByDesc('automatic')->orderBy('created')
            ->select(['l.id','kind','automatic','number','status','title','remote_state','checked','failure','g.labels'])
            ->selectSub($this->db->table('feedback_git_outbox')->selectRaw('count(*)')->whereColumn('link','l.id'),'waiting')->get();
        foreach ($links as $link) $link->labels = json_decode($link->labels ?? '[]',true,6,JSON_THROW_ON_ERROR);
        $page = $this->communityPage($params);
        $rows = $this->db->table('feedback_git_messages as m')->join('feedback_git_links as l','l.id','=','m.link')
            ->where('l.topic',$topic)->whereNotNull('l.remote_id')->orderByDesc('m.created')->orderByDesc('m.id')
            ->offset(($page-1)*15)->limit(16)->get(['m.id','m.kind','m.author','m.body','m.created','m.updated','m.remote_id',
                'l.kind as target','l.number']);
        $messages = $rows->take(15)->values();
        foreach ($messages as $message) {
            $message->url = GithubPublicText::target($message->target,$message->number).
                GithubPublicText::anchor($message->kind,$message->remote_id);
            unset($message->remote_id);
        }
        return ['links'=>$links, 'messages'=>$messages, 'more'=>count($rows)>15, 'page'=>$page, 'manage'=>$manage];
    }
}
