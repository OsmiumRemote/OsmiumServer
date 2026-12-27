<?php
declare(strict_types=1);

use Illuminate\Database\ConnectionInterface;

final class GithubCommentCleanup
{
    private const TABLE = 'feedback_git_comment_cleanup';

    public function __construct(private readonly ConnectionInterface $db)
    {
    }

    public function sending(object $link, object $task): void
    {
        if (!$task->post) return;
        $this->db->table(self::TABLE)->insertOrIgnore([
            'id'=>$task->id,'link'=>$link->id,'topic'=>$link->topic,'post'=>$task->post,
            'number'=>$link->number,'kind'=>$link->kind,'remote_id'=>$link->remote_id,'created'=>$task->created
        ]);
    }

    public function sent(object $link, object $task, int $comment): void
    {
        $this->sending($link,$task);
        $this->db->table(self::TABLE)->where('id',$task->id)->where('link',$link->id)
            ->where('post',$task->post)->whereNull('comment')->update(['comment'=>$comment]);
    }

    public function claim(): array
    {
        $now = time();
        $rows = $this->db->table(self::TABLE)->whereNotNull('requested')->whereNull('done')
            ->where('due','<=',$now)->where('lease_until','<=',$now)->orderBy('requested')->limit(12)->get();
        $jobs = [];
        foreach ($rows as $row) {
            $lease = bin2hex(random_bytes(16));
            $active = $this->db->table(self::TABLE)->where('id',$row->id)->whereNull('done')
                ->where('lease_until','<=',$now)->update(['lease'=>$lease,'lease_until'=>$now+300]);
            if (!$active) continue;
            $jobs[] = ['id'=>$row->id,'lease'=>$lease,'topic'=>$row->topic,'post'=>$row->post,'kind'=>$row->kind,
                'number'=>$row->number,'remoteId'=>$row->remote_id,'comment'=>$row->comment,'created'=>$row->created,
                'legacy'=>(bool)$row->legacy];
        }
        return $jobs;
    }

    public function complete(array $input): array
    {
        $now = time();
        $status = $input['status'] ?? null;
        if (!in_array($status,['deleted','absent','mismatch','restricted','throttled','unavailable','large'],true)) {
            throw new FeedbackError(422,'invalid');
        }
        $row = $this->db->table(self::TABLE)->where('id',$input['id'])->whereNotNull('requested')->whereNull('done')
            ->where('lease',$input['lease'])->where('lease_until','>',$now);
        $job = $row->first();
        if (!$job) throw new FeedbackError(409,'expired');
        $comment = $input['comment'] ?? null;
        if ($status==='deleted' && (!is_int($comment) || $comment<1 || ($job->comment && $comment!==$job->comment))) {
            throw new FeedbackError(409,'trackingChanged');
        }
        $done = $status==='deleted' || ($status==='absent' && ($job->comment || ($job->attempts>=2 && $job->requested<$now-600)));
        $delay = match ($status) {
            'mismatch','restricted','large' => 3600,
            'throttled' => 900,
            default => min(3600,30*2**min(7,$job->attempts))
        };
        $row->update(['done'=>$done ? $now : null,'due'=>$done ? null : $now+$delay,'lease'=>null,
            'lease_until'=>0,'failure'=>$done ? null : $status,'attempts'=>$job->attempts+1]);
        if ($done && ($job->comment || $comment)) {
            $key = ['link'=>$job->link,'kind'=>'comment','remote_id'=>$job->comment ?: $comment];
            foreach (['feedback_git_counts','feedback_git_votes'] as $table) $this->db->table($table)->where($key)->delete();
        }
        return ['ok'=>true,'invalidate'=>$done ? $job->topic : false];
    }
}
