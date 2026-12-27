<?php
declare(strict_types=1);

use Illuminate\Database\ConnectionInterface;

require_once __DIR__.'/GithubPublicText.php';

final class GithubCleanup
{
    public function __construct(private readonly ConnectionInterface $db)
    {
    }

    public function claim(): array
    {
        $now = time();
        $jobs = [];
        $rows = $this->db->table('feedback_git_cleanup as c')->join('feedback_git_origins as o','o.id','=','c.id')
            ->whereNull('c.done')->where('c.due','<=',$now)->where('c.lease_until','<=',$now)
            ->whereNotNull('o.started')->orderBy('c.created')->limit(5)
            ->get(['o.id','o.number','o.remote_id','o.topic','o.started','c.created']);
        foreach ($rows as $row) {
            $lease = bin2hex(random_bytes(16));
            $held = $this->db->table('feedback_git_cleanup')->where('id',$row->id)->whereNull('done')
                ->where('lease_until','<=',$now)->update(['lease'=>$lease,'lease_until'=>$now+300]);
            if (!$held) continue;
            $jobs[] = ['id'=>$row->id,'lease'=>$lease,'number'=>$row->number,'remoteId'=>$row->remote_id,
                'marker'=>GithubPublicText::marker($row->topic,$row->id),'started'=>$row->started,'removed'=>$row->created];
        }
        return $jobs;
    }

    public function complete(array $input): array
    {
        $now = time();
        $status = $input['status'] ?? null;
        if (!in_array($status,['deleted','absent','restricted','mismatch','unavailable','throttled','large'],true)) {
            throw new FeedbackError(422,'invalid');
        }
        $row = $this->db->table('feedback_git_cleanup')->where('id',$input['id'])->whereNull('done')
            ->where('lease',$input['lease'])->where('lease_until','>',$now);
        $job = $row->first();
        if (!$job) throw new FeedbackError(409,'expired');
        $origin = $this->db->table('feedback_git_origins')->where('id',$job->id);
        $source = $origin->first();
        $number = $input['number'] ?? null;
        $remote = $input['remoteId'] ?? null;
        if ($number!==null || $remote!==null) {
            if (!is_int($number) || $number<1 || $number>2147483647 || !is_int($remote) || $remote<1 ||
                ($source->number!==null && ($source->number!==$number || $source->remote_id!==$remote))) {
                throw new FeedbackError(409,'trackingChanged');
            }
            if ($source->number===null) $origin->update(['number'=>$number,'remote_id'=>$remote]);
        } elseif ($status==='deleted') throw new FeedbackError(422,'invalid');
        $finished = $status==='deleted' || ($status==='absent' && $job->attempts>=2 && $job->created<$now-600);
        $delay = match ($status) {
            'restricted','mismatch','large' => 3600,
            'throttled' => 900,
            default => min(3600,30*2**min(7,$job->attempts))
        };
        $row->update(['lease'=>null,'lease_until'=>0,'attempts'=>$job->attempts+1,'done'=>$finished ? $now : null,
            'due'=>$finished ? 0 : $now+$delay,'failure'=>$finished ? null : $status]);
        if ($finished && $number) {
            $this->db->table('feedback_git_links')->where('kind','issue')->where('number',$number)
                ->where('remote_id',$remote)->delete();
        }
        return ['ok'=>true,'invalidate'=>$finished];
    }
}
