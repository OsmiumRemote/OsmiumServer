<?php
declare(strict_types=1);

use Flarum\Api\Client;
use Flarum\Post\CommentPost;

require __DIR__.'/bootstrap.php';
require __DIR__.'/MentionDelivery.php';
require_once __DIR__.'/GithubDispatch.php';
$bridge = new Bridge();
$forum = new Forum($db, $container->make(Client::class), $bridge);
$mentions = new MentionDelivery($db, $bridge);

function markState(string $key, int $value): void
{
    global $db;
    $db->table('feedback_sync')->updateOrInsert(['key' => $key], ['value' => $value]);
}

function accountBatch(): bool
{
    global $db, $bridge, $forum;
    $cursor = (int) $db->table('feedback_sync')->where('key', 'position')->value('value');
    $res = $bridge->call('sync', ['after' => $cursor]);
    $accounts = $res['accounts'] ?? null;
    if (!is_array($accounts) || count($accounts) > 100) throw new RuntimeException('Invalid page');
    if ($accounts) {
        $db->transaction(function () use ($accounts, $forum, $cursor) {
            foreach ($accounts as $row) {
                if ($row['n'] <= $cursor) throw new RuntimeException('Invalid position');
                $forum->syncPerson($row['id'], $row['admin'] === true);
                $cursor = $row['n'];
            }
            markState('position', $cursor);
        }, 3);
    }
    return count($accounts) === 100;
}

function deliver(): void
{
    global $db, $bridge;
    $now = time();
    $queue = $db->table('feedback_notifications')->where('due', '<=', $now)->where('attempts', '<', 12)->orderBy('due')->limit(5)->get();
    foreach ($queue as $mail) {
        $claim = $db->table('feedback_notifications')->where('post', $mail->post)->where('due', '<=', $now);
        if (!$claim->update(['due' => $now + 300, 'attempts' => $mail->attempts+1])) continue;
        try {
            $post = CommentPost::where('discussion_id', $mail->topic)->whereNull('hidden_at')->find($mail->post);
            $title = $db->table('discussions')->where('id', $mail->topic)->whereNull('hidden_at')->value('title');
            if ($post && $title) {
                $bridge->call('notify', ['topic' => $mail->topic, 'post' => $mail->post, 'recipient' => $mail->recipient,
                    'issueNumber'=>$db->table('feedback_git_numbers')->where('topic',$mail->topic)->value('number'),
                    'author' => $mail->author, 'text' => $post->content, 'title' => $title]);
            }
            $db->table('feedback_notifications')->where('post', $mail->post)->delete();
        } catch (Throwable $e) {
            $db->table('feedback_notifications')->where('post', $mail->post)->update([
                'due' => time() + min(21600, 30 * 2 ** $mail->attempts)
            ]);
            error_log('Feedback reply notification delayed, attempt '.($mail->attempts + 1));
        }
        touch('/tmp/pulse');
    }
}

function maintenance(): void
{
    global $db;
    $now = time();
    foreach (['feedback_sessions', 'feedback_counters', 'feedback_submissions'] as $table) {
        $db->table($table)->where('expires', '<=', $now)->delete();
    }
    $db->table('feedback_sessions')->where('draft_until', '<=', $now)->whereNotNull('draft')->update(['draft' => null]);
    $db->table('feedback_supplements')->where('purge_at', '<=', $now)->update(['diagnostics' => null, 'purge_at' => null]);
    $db->table('feedback_topics')->where('purge_at', '<=', $now)->update(['diagnostics' => null, 'purge_at' => null]);
    if ($now - (int) $db->table('feedback_sync')->where('key', 'scan')->value('value') >= 86400) {
        markState('position', 0);
        markState('scan', $now);
    }
}

$nextClean = 0;
$failures = 0;
do {
    $more = false;
    try {
        GithubDispatch::signal($db);
        if ($nextClean <= time()) {
            maintenance();
            $nextClean = time() + 60;
        }
        $more = accountBatch();
        deliver();
        $mentions->deliver();
        touch('/tmp/pulse');
        $failures = 0;
    } catch (Throwable $e) {
        ++$failures;
        if ($failures === 1 || $failures % 20 === 0) error_log('Feedback worker unavailable: '.get_class($e));
    }
    if (($argv[1] ?? '') === 'once') exit($failures ? 1 : 0);
    if ($more) usleep(120000);
    else sleep($failures ? min(30, 3 * $failures) : 4);
} while (true);
