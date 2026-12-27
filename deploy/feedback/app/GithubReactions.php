<?php
declare(strict_types=1);

use Illuminate\Database\ConnectionInterface;

final class GithubReactions
{
    public const NAMES = ['like'=>'+1','dislike'=>'-1','laugh'=>'laugh','celebrate'=>'hooray',
        'confused'=>'confused','heart'=>'heart','rocket'=>'rocket','eyes'=>'eyes'];

    public function __construct(private readonly ConnectionInterface $db)
    {
    }

    public function postCounts(int $topic, array $posts): array
    {
        $original = $this->db->table('feedback_git_links as l')->join('discussions as d','d.id','=','l.topic')
            ->join('feedback_git_counts as c',function ($join) {
                $join->on('c.link','=','l.id')->on('c.remote_id','=','l.remote_id')->where('c.kind','description');
            })->where('l.topic',$topic)->whereRaw('(l.automatic=1 OR EXISTS(SELECT 1 FROM feedback_git_imports i WHERE i.link=l.id))')
            ->whereIn('d.first_post_id',$posts)
            ->select('d.first_post_id as post','c.totals');
        $replies = $this->db->table('feedback_git_receipts as r')->join('feedback_git_links as l','l.id','=','r.link')
            ->join('feedback_git_counts as c',function ($join) {
                $join->on('c.link','=','r.link')->on('c.remote_id','=','r.comment')->where('c.kind','comment');
            })->where('l.topic',$topic)->whereIn('r.post',$posts)->select('r.post','c.totals');
        $counts = [];
        foreach ($original->unionAll($replies)->get() as $row) {
            foreach (json_decode($row->totals,true,3,JSON_THROW_ON_ERROR) as $key=>$total) {
                $counts[$row->post][$key] = ($counts[$row->post][$key] ?? 0) + $total;
            }
        }
        return $counts;
    }

    public function record(object $link, string $kind, int $remote, mixed $totals): void
    {
        if ($kind==='review' || $totals===null) return;
        if (!is_array($totals) || !in_array($kind,['description','comment','line'],true) || $remote<1) {
            throw new FeedbackError(422,'invalid');
        }
        $key = ['link'=>$link->id,'kind'=>$kind,'remote_id'=>$remote];
        $counts = [];
        foreach (self::NAMES as $emoji=>$github) {
            $value = $totals[$github] ?? 0;
            if (!is_int($value) || $value<0 || $value>2147483647) throw new FeedbackError(422,'invalid');
            if ($value) $counts[$emoji] = $value;
        }
        $table = $this->db->table('feedback_git_counts');
        if ($counts) {
            $owned = $this->db->table('feedback_git_votes')->where($key)->whereNotNull('reaction')->pluck('emoji');
            foreach ($owned as $emoji) {
                if (isset($counts[$emoji]) && --$counts[$emoji]===0) unset($counts[$emoji]);
            }
        }
        if (!$counts) {
            $table->where($key)->delete();
            return;
        }
        $table->upsert([$key+['totals'=>json_encode($counts,JSON_THROW_ON_ERROR),'seen'=>$link->lease]],
            ['link','kind','remote_id'],['totals','seen']);
    }

    public function schedulePost(int $topic, int $post, ?string $emoji = null): void
    {
        $targets = $this->db->table('feedback_git_links as l')->join('discussions as d','d.id','=','l.topic')
            ->where('l.topic',$topic)->whereRaw('(l.automatic=1 OR EXISTS(SELECT 1 FROM feedback_git_imports i WHERE i.link=l.id))')
            ->where('d.first_post_id',$post)->whereNotNull('l.remote_id')
            ->selectRaw("l.id AS link,'description' AS kind,l.remote_id");
        $comments = $this->db->table('feedback_git_receipts as r')->join('feedback_git_links as l','l.id','=','r.link')
            ->where('l.topic',$topic)->where('r.post',$post)
            ->selectRaw("r.link,'comment' AS kind,r.comment AS remote_id");
        $this->schedule($targets->unionAll($comments)->get()->all(),'feedback_reactions','post',$post,$emoji);
    }

    public function scheduleMessage(object $message, string $emoji): void
    {
        if (!in_array($message->kind,['description','comment'],true)) return;
        $this->schedule([$message],'feedback_git_reactions','message',$message->id,$emoji);
    }

    private function schedule(array $targets, string $table, string $field, int $id, ?string $emoji): void
    {
        if (!$targets || ($emoji!==null && !isset(self::NAMES[$emoji]))) return;
        $query = $this->db->table($table)->where($field,$id)
            ->whereNotIn('user_id',$this->db->table('feedback_suspensions')->select('user_id'));
        if ($emoji!==null) $query->where('kind',$emoji);
        $active = $query->distinct()->pluck('kind')->all();
        foreach ($targets as $target) {
            foreach ($emoji===null ? array_intersect($active,array_keys(self::NAMES)) : [$emoji] as $name) {
                $key = ['link'=>$target->link,'kind'=>$target->kind,'remote_id'=>$target->remote_id,'emoji'=>$name];
                $wanted = (int)in_array($name,$active,true);
                $existing = $this->db->table('feedback_git_votes')->where($key)->first();
                if (($existing->wanted ?? 0)===$wanted) continue;
                $this->db->table('feedback_git_votes')->upsert([$key+[
                    'wanted'=>$wanted,'revision'=>bin2hex(random_bytes(16)),'due'=>time(),'attempts'=>0
                ]],['link','kind','remote_id','emoji'],['wanted','revision','due','attempts']);
                $this->db->table('feedback_git_links')->where('id',$target->link)->where('attempts',0)->update(['due'=>0]);
            }
        }
    }

    public function pending(object $link, int $now): array
    {
        $items = $this->db->table('feedback_git_votes')->where('link',$link->id)
            ->where('due','<=',$now)->orderBy('due')->limit(12)->get();
        $result = [];
        foreach ($items as $item) {
            $result[] = ['revision'=>$item->revision,'kind'=>$item->kind,'remoteId'=>$item->remote_id,
                'emoji'=>self::NAMES[$item->emoji],'active'=>(bool)$item->wanted,'reaction'=>$item->reaction];
        }
        return $result;
    }

    public function delivered(object $link, array $input): array
    {
        $kind = $input['kind'] ?? null;
        $id = $input['remoteId'] ?? null;
        $name = array_search($input['emoji'] ?? null,self::NAMES,true);
        $revision = $input['revision'] ?? null;
        $reaction = $input['reaction'] ?? null;
        if (!in_array($kind,['description','comment'],true) || !is_int($id) || $id<1 || $name===false ||
            !is_string($revision) || !preg_match('/^[a-f0-9]{32}$/D',$revision) ||
            ($reaction!==null && (!is_int($reaction) || $reaction<1))) throw new FeedbackError(422,'invalid');
        $row = $this->db->table('feedback_git_votes')->where(['link'=>$link->id,'kind'=>$kind,'remote_id'=>$id,'emoji'=>$name]);
        $item = (clone $row)->first();
        if (!$item) return ['ok'=>true];
        if (($input['failed'] ?? false) === true) {
            if ($item->revision===$revision) {
                $attempt = $item->attempts+1;
                $row->update(['attempts'=>$attempt,'due'=>time()+min(3600,30*2**min(7,$attempt))]);
            }
        } elseif ($item->revision!==$revision) {
            $row->update(['reaction'=>$reaction,'due'=>0]);
        } elseif ($item->wanted && $reaction!==null) {
            $row->update(['reaction'=>$reaction,'due'=>null,'attempts'=>0]);
        } elseif (!$item->wanted && $reaction===null) {
            $row->delete();
        } else throw new FeedbackError(409,'trackingChanged');
        return ['ok'=>true];
    }
}
