<?php
declare(strict_types=1);

require __DIR__.'/bootstrap.php';
require_once __DIR__.'/FeedbackCache.php';
$bridge = new Bridge();

function processFileRemoval(): bool
{
    global $db, $bridge;
    $item = $db->table('feedback_file_removals')->where('due', '<=', time())->orderBy('due')->first();
    if (!$item) return false;
    $query = $db->table('feedback_file_removals')->where('id', $item->id)->where('part', $item->part);
    if (!(clone $query)->where('due', '<=', time())->update(['due' => time() + 60])) return false;
    $deleted = $bridge->call('file-remove', ['id' => $item->id, 'part' => $item->part]);
    if (($deleted['deleted'] ?? false) !== true) return false;
    if ($item->part + 1 === $item->parts) $query->delete();
    else $query->update(['part' => $item->part + 1, 'due' => time()]);
    return true;
}

function processLogRemoval(): bool
{
    global $db, $bridge;
    $item = $db->table('feedback_log_removals')->where('due', '<=', time())->orderBy('due')->first();
    if (!$item) return false;
    $query = $db->table('feedback_log_removals')->where('id', $item->id);
    if (!(clone $query)->where('due', '<=', time())->update(['due' => time() + 90])) return false;
    for ($part = 0; $part < $item->parts; ++$part) {
        $result = $bridge->call('log-remove', ['id' => $item->id, 'part' => $part]);
        if (($result['deleted'] ?? false) !== true) return false;
    }
    $query->delete();
    return true;
}

function processImageRemoval(): bool
{
    global $db, $bridge;
    $item = $db->table('feedback_image_removals')->where('due', '<=', time())->orderBy('due')->first();
    if (!$item) return false;
    $query = $db->table('feedback_image_removals')->where('id', $item->id);
    $query->update(['due' => time() + 60]);
    if (($bridge->call('image-remove', ['id' => $item->id])['deleted'] ?? false) === true) $query->delete();
    return true;
}

function processImageReview(): bool
{
    global $db, $bridge;
    $job = $db->table('feedback_images as i')->join('feedback_people as p', 'p.user_id', '=', 'i.owner')
        ->where('i.state', 'pending')->where('i.due', '<=', time())->orderBy('i.due')->orderBy('i.created')
        ->first(['i.id', 'i.payload', 'i.attempts', 'i.created', 'p.uid']);
    if (!$job) return false;
    $item = $db->table('feedback_images')->where('id', $job->id)->where('state', 'pending');
    if (!(clone $item)->where('due', '<=', time())->update(['due' => time() + 180, 'attempts' => $job->attempts + 1])) {
        return true;
    }
    $state = 'unavailable';
    $expired = $job->created + 1800 < time();
    if (!$expired) {
        try {
            $bytes = $bridge->openImage($job->id, $job->payload);
            $result = $bridge->call('image-review', ['id' => $job->id, 'owner' => $job->uid, 'image' => base64_encode($bytes)]);
            if (in_array($result['state'] ?? null, ['approved', 'rejected'], true)) $state = $result['state'];
        } catch (Throwable) {
            error_log('Feedback image review delayed');
        }
    }
    if ($state === 'unavailable' && !$expired && $job->attempts < 6) {
        $item->update(['due' => time() + min(300, 10 * 2 ** $job->attempts)]);
        return true;
    }
    $db->transaction(function () use ($db, $item, $state, $job) {
        $saved = $item->update(['state' => $state, 'payload' => null, 'bytes' => 0]);
        if (!$saved || $state === 'unavailable') {
            $db->table('feedback_image_removals')->insertOrIgnore(['id' => $job->id]);
        }
    }, 3);
    FeedbackCache::invalidate();
    return true;
}

$nextClean = 0;
do {
    try {
        touch('/tmp/pulse');
        if (time() >= $nextClean) {
            $db->table('feedback_file_tickets')->where('expires', '<=', time())->delete();
            $db->table('feedback_files')->where('expires', '<=', time())->where('busy_until', '<=', time())->delete();
            $db->table('feedback_file_transfers')->where('started', '<=', time() - 86400)->delete();
            $db->table('feedback_log_objects')->where('expires', '<=', time())->delete();
            $db->table('feedback_images')->where('state', 'draft')->where('due', '<=', time())->delete();
            $nextClean = time() + 60;
        }
        $removed = processLogRemoval();
        $removed = processFileRemoval() || $removed;
        touch('/tmp/pulse');
        $worked = processImageRemoval() || processImageReview() || $removed;
    } catch (Throwable $error) {
        error_log('Feedback media unavailable: '.get_class($error));
        $worked = false;
    }
    if (($argv[1] ?? '') === 'once') break;
    if (!$worked) sleep(3);
} while (true);
