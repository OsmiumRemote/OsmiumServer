<?php
declare(strict_types=1);

use Illuminate\Database\ConnectionInterface;

final class MentionDelivery
{
    public function __construct(private readonly ConnectionInterface $db, private readonly Bridge $bridge)
    {
    }

    private function reserve(int $recipient, int $day, string $channel, int $limit): bool
    {
        $bucket = 'mention:'.$channel.':'.$recipient.':'.$day;
        return $this->db->affectingStatement('INSERT INTO feedback_counters(bucket,hits,expires) VALUES(?,1,?)
            ON CONFLICT(bucket) DO UPDATE SET hits=hits+1 WHERE hits<?', [$bucket, ($day + 2) * 86400, $limit]) === 1;
    }

    private function visible(int $post, int $recipient): ?object
    {
        return $this->db->table('feedback_mentions as m')->join('posts as p', 'm.post', '=', 'p.id')
            ->join('discussions as d', 'm.topic', '=', 'd.id')->whereColumn('d.id', 'p.discussion_id')
            ->join('feedback_people as sender', 'sender.user_id', '=', 'p.user_id')
            ->leftJoin('feedback_people as owner', 'owner.user_id', '=', 'd.user_id')
            ->leftJoin('feedback_git_imports as original','original.topic','=','d.id')
            ->where(fn ($visible) => $visible->whereNotNull('owner.uid')->orWhereNotNull('original.topic'))
            ->join('feedback_people as target', 'target.user_id', '=', 'm.recipient')
            ->leftJoin('feedback_staff_posts as staff', 'staff.post', '=', 'p.id')
            ->whereNull('d.hidden_at')->whereNull('p.hidden_at')->where('d.is_private', 0)
            ->where('p.is_private', 0)->where('p.type', 'comment')->where('p.number', '>', 1)
            ->whereRaw('NOT EXISTS (SELECT 1 FROM feedback_suspensions WHERE user_id IN (p.user_id, d.user_id, m.recipient))')
            ->where('m.recipient', $recipient)->where('m.post', $post)->whereNotNull('m.due')
            ->selectRaw('COALESCE(owner.uid,sender.uid) AS owner,sender.uid AS author,target.uid AS recipient,staff.post AS staff')->first();
    }

    private function claim(array $key, int $day): ?object
    {
        return $this->db->transaction(function () use ($key, $day) {
            $now = time();
            $query = $this->db->table('feedback_mentions')->where($key);
            $item = (clone $query)->where('due', '<=', $now)->where('notified', 0)->first();
            if (!$item || !$query->update(['due' => $now + 180, 'attempts' => $item->attempts + 1])) return null;
            if ($item->day !== $day) {
                if (!$this->reserve($item->recipient, $day, 'center', 1000)) {
                    $query->update(['due' => null]);
                    return null;
                }
                $query->update(['day' => $day]);
            }
            return $item;
        }, 3);
    }

    private function dispatch(array $key): void
    {
        $day = intdiv(time() + 28800, 86400);
        $item = $this->claim($key, $day);
        if (!$item) return;
        $queue = $this->db->table('feedback_mentions')->where($key);
        try {
            $target = $this->visible($item->post, $item->recipient);
            if (!$target) {
                $queue->update(['due' => null]);
                return;
            }
            $payload = ['topic' => $item->topic, 'post' => $item->post, 'author' => $target->author,
                'issueNumber'=>$this->db->table('feedback_git_numbers')->where('topic',$item->topic)->value('number'),
                'recipient' => $target->recipient, 'owner' => $target->owner, 'day' => $day];
            $result = $this->bridge->call('mention', ['channel' => 'center'] + $payload);
            if (($result['delivered'] ?? false) !== true) {
                $queue->update(['due' => null]);
                return;
            }
        } catch (Throwable) {
            $queue->update(['due' => $item->attempts >= 11 ? null : time() + min(21600, 30 * 2 ** $item->attempts)]);
            error_log('Mention notification delayed, attempt '.($item->attempts + 1));
            return;
        }
        $mail = $this->db->transaction(function () use ($item, $queue, $target, $day, $result) {
            if (!$this->visible($item->post, $item->recipient)) {
                $queue->update(['due' => null]);
                return false;
            }
            $queue->update(['notified' => 1, 'due' => null]);
            if (!($result['mail'] ?? false) || ($target->staff && $target->recipient === $target->owner)) return false;
            return $this->reserve($item->recipient, $day, 'mail', 1);
        }, 3);
        if (!$mail) return;
        try {
            $this->bridge->call('mention', ['channel' => 'mail'] + $payload);
        } catch (Throwable) {
            error_log('Mention email could not be confirmed');
        }
    }

    public function deliver(): void
    {
        $batch = $this->db->table('feedback_mentions')->where('due', '<=', time())
            ->orderBy('due')->orderBy('post')->limit(20)->get(['post', 'recipient']);
        foreach ($batch as $item) {
            $this->dispatch((array) $item);
            touch('/tmp/pulse');
        }
    }
}
