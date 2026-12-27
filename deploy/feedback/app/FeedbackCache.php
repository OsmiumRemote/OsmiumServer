<?php
declare(strict_types=1);

final class FeedbackCache
{
    private const DIRECTORY = '/tmp/feedback-views';
    private const REVISION = '/ipc/feedback-view-revision';
    private const SLOTS = 96;
    private const MAX_BYTES = 262144;
    private const TTL = 30;
    private $lock;
    private string $file;
    private string $key;

    private static function ready(): bool
    {
        return (is_dir(self::DIRECTORY) || @mkdir(self::DIRECTORY, 0700) || is_dir(self::DIRECTORY)) &&
            !is_link(self::DIRECTORY);
    }

    private static function topicRevision(int $topic): string
    {
        return self::DIRECTORY.'/topic-'.($topic % self::SLOTS).'.rev';
    }

    public static function invalidate(?int $topic = null): void
    {
        $token = bin2hex(random_bytes(16));
        if ($topic && self::ready() && @file_put_contents(self::topicRevision($topic), $token, LOCK_EX) === strlen($token)) return;
        if (@file_put_contents(self::REVISION, $token, LOCK_EX) !== strlen($token)) {
            error_log('Feedback cache invalidation failed');
        }
    }

    public function __construct(string $scope, string $path, array $params)
    {
        if (!self::ready()) return;
        $revision = @file_get_contents(self::REVISION);
        if ($revision !== false && strlen($revision) !== 32) return;
        $params = array_intersect_key($params, array_flip(['filter', 'q', 'category', 'platform', 'state', 'page', 'post', 'history']));
        ksort($params);
        $topicRevision = preg_match('~^/feedback/topics/([0-9]+)$~D', $path, $matches)
            ? @file_get_contents(self::topicRevision((int) $matches[1])) : null;
        $this->key = hash('sha256', serialize([$revision, $topicRevision, $scope, $path, $params]));
        $slot = hexdec(substr($this->key, 0, 6)) % self::SLOTS;
        $this->file = self::DIRECTORY.'/'.$slot;
        $this->lock = @fopen($this->file.'.lock', 'c');
        if ($this->lock && !flock($this->lock, LOCK_EX)) {
            fclose($this->lock);
            $this->lock = null;
        }
    }

    public function read(): ?string
    {
        if (!$this->lock || !is_file($this->file) || filemtime($this->file) <= time() - self::TTL) return null;
        $entry = @file_get_contents($this->file);
        return $entry !== false && str_starts_with($entry, $this->key) ? substr($entry, 64) : null;
    }

    public function store(string $json): void
    {
        if (!$this->lock || strlen($json) > self::MAX_BYTES) return;
        $tmp = $this->file.'.new';
        $entry = $this->key.$json;
        if (@file_put_contents($tmp, $entry) !== strlen($entry) || !@rename($tmp, $this->file)) @unlink($tmp);
    }

    public function __destruct()
    {
        if ($this->lock) fclose($this->lock);
    }
}
