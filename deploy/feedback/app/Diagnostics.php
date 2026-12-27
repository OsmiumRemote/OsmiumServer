<?php
declare(strict_types=1);

require_once __DIR__.'/FeedbackLogSource.php';

trait Diagnostics
{
    private function receiveLogSources(string $ticket, array $logs, array $transfer): array
    {
        $invalid = new FeedbackError(422, 'diagnostics');
        $lengths = $transfer['lengths'] ?? null;
        if (!is_array($lengths) || !array_is_list($lengths) || count($lengths) !== count($logs)) throw $invalid;
        foreach ($lengths as $length) if (!is_int($length) || $length < 1) throw $invalid;
        $size = array_sum($lengths);
        if ($size > FeedbackLogSource::MAX_BYTES) throw new FeedbackError(413, 'limit');
        $proof = base64_decode($_SERVER['HTTP_X_FEEDBACK_PROOF'] ?? '', true);
        $key = base64_decode(strtr($transfer['key'], '-_', '+/').'=', true);
        if ($proof === false || strlen($proof) !== 28 || $key === false || strlen($key) !== 32) throw $invalid;
        $sealed = file_get_contents('php://input', false, null, 0, FeedbackLogSource::MAX_BYTES + 1);
        if ($sealed === false || strlen($sealed) > $size) throw $invalid;
        $bytes = openssl_decrypt($sealed, 'aes-256-gcm', $key, OPENSSL_RAW_DATA,
            substr($proof, 0, 12), substr($proof, 12), $ticket);
        unset($sealed);
        if ($bytes === false || !hash_equals($transfer['sha256'], hash('sha256', $bytes))) throw $invalid;
        if ($transfer['gzip']) {
            if (!$size || strlen($bytes) >= $size) throw $invalid;
            $bytes = gzdecode($bytes, $size);
        }
        if ($bytes === false || strlen($bytes) !== $size) throw $invalid;

        $offset = 0;
        $total = 0;
        foreach ($lengths as $i => $length) {
            $text = substr($bytes, $offset, $length);
            if (!mb_check_encoding($text, 'UTF-8')) throw $invalid;
            $offset += $length;
            $text = FeedbackLogSource::redact($text);
            $total += strlen($text);
            if ($total > FeedbackLogSource::MAX_BYTES) throw new FeedbackError(413, 'limit');
            $logs[$i]['source'] = $this->storeLogSource($text);
            unset($text);
        }
        return $logs;
    }

    private function storeLogSource(string $text): array
    {
        $id = bin2hex(random_bytes(16));
        $compressed = gzencode($text, 3);
        if ($compressed === false) throw new FeedbackError(503, 'unavailable');
        $parts = (int) ceil(strlen($compressed) / FeedbackLogSource::PART_BYTES);
        $this->db->table('feedback_log_objects')->insert(['id' => $id, 'parts' => $parts, 'expires' => time() + 300]);
        for ($part = 0; $part < $parts; ++$part) {
            $this->bridge->storeLogPart($id, $part, $parts,
                substr($compressed, $part * FeedbackLogSource::PART_BYTES, FeedbackLogSource::PART_BYTES));
        }
        return ['id' => $id, 'parts' => $parts, 'bytes' => strlen($text), 'sha256' => hash('sha256', $text)];
    }

    private function attachLogObjects(array $logs, int $topic, ?int $post): void
    {
        foreach ($logs as $log) {
            if (!isset($log['source'])) continue;
            $updated = $this->db->table('feedback_log_objects')->where('id', $log['source']['id'])
                ->where('sid', $this->session->sid)->where('expires', '>', time())
                ->update(['sid' => null, 'topic' => $topic, 'post' => $post, 'expires' => time() + 2592000]);
            if (!$updated) throw new FeedbackError(422, 'diagnostics');
        }
    }

    private function logSummaries(array $logs): array
    {
        foreach ($logs as $i => $log) {
            if (isset($log['source'])) $logs[$i]['sourceBytes'] = $log['source']['bytes'];
            unset($logs[$i]['source']);
        }
        return $logs;
    }

    private function readDraft(): array
    {
        if (!$this->session->draft || $this->session->draft_until <= time()) return ['logs' => []];
        $draft = $this->bridge->open('draft:'.$this->session->sid, $this->session->draft);
        $draft['id'] = hash('sha256', $this->session->draft);
        return $draft;
    }

    private function validateLogs(array $logs): array
    {
        if (count($logs) > 6 || !array_is_list($logs)) throw new FeedbackError(413, 'limit');
        $limits = [0,1,1,1,1,1,1,1,1,1,1000,60000,1000,1000000,1,1,1,1,1,1,1];
        $invalid = new FeedbackError(422, 'diagnostics');
        $result = [];
        foreach ($logs as $log) {
            if (!is_array($log) || array_diff(array_keys($log), ['at','role','duration','events']) ||
                !is_int($log['at'] ?? null) || $log['at'] < 1577836800 || $log['at'] > time() + 86400 ||
                !in_array($log['role'] ?? null, ['host','controller','unknown'], true) ||
                !is_int($log['duration'] ?? null) || $log['duration'] < 0 || $log['duration'] > 604800 ||
                !is_array($log['events'] ?? null) || !array_is_list($log['events']) || !count($log['events']) || count($log['events']) > 48) throw $invalid;
            $events = [];
            foreach ($log['events'] as $entry) {
                if (!is_array($entry) || !array_is_list($entry) || count($entry) !== 3 ||
                    !is_int($entry[0]) || $entry[0] < 0 || $entry[0] > 604800 ||
                    !is_int($entry[1]) || $entry[1] < 1 || !isset($limits[$entry[1]]) ||
                    !is_int($entry[2]) || $entry[2] < 0 || $entry[2] > $limits[$entry[1]]) throw $invalid;
                $events[] = [$entry[0], $entry[1], $entry[2]];
            }
            $result[] = ['at' => intdiv($log['at'], 60) * 60, 'role' => $log['role'], 'duration' => $log['duration'], 'events' => $events];
        }
        return $result;
    }

    private function discardDraft(): void
    {
        $updated = $this->db->table('feedback_sessions')->where('sid', $this->session->sid)
            ->where('draft', $this->session->draft)->where('draft_until', '>', time())->update(['draft' => null]);
        if (!$updated) throw new FeedbackError(422, 'diagnostics');
        $this->db->table('feedback_log_objects')->where('sid', $this->session->sid)->delete();
    }

    private function attachments(array $input): array
    {
        $refs = $input['logs'] ?? [];
        if (!is_array($refs) || !array_is_list($refs) || count($refs) > 6) throw new FeedbackError(413, 'limit');
        if (!$refs) return [];
        $draft = $this->readDraft();
        if (!isset($draft['id']) || $draft['id'] !== ($input['draft'] ?? null)) throw new FeedbackError(422, 'diagnostics');
        $logs = [];
        foreach ($refs as $ref) {
            if (!is_int($ref) || !isset($draft['logs'][$ref]) || isset($logs[$ref])) throw new FeedbackError(422, 'diagnostics');
            $logs[$ref] = $draft['logs'][$ref];
        }
        return array_values($logs);
    }

    public function source(array $query): string
    {
        if (!$this->actor) throw new FeedbackError(401, 'login');
        $this->rate('source', 30, 60);
        $index = filter_var($query['index'] ?? null, FILTER_VALIDATE_INT);
        if ($index === false || $index < 0 || $index >= 6) throw new FeedbackError(422, 'invalid');
        $objects = $this->db->table('feedback_log_objects')->where('expires', '>', time());
        if (isset($query['draft'])) {
            $draft = $this->readDraft();
            if (($draft['id'] ?? null) !== $query['draft']) throw new FeedbackError(404, 'missing');
            $logs = $draft['logs'];
            $objects->where('sid', $this->session->sid);
        } else {
            $topic = filter_var($query['topic'] ?? null, FILTER_VALIDATE_INT);
            $post = isset($query['post']) ? filter_var($query['post'], FILTER_VALIDATE_INT) : null;
            if ($topic < 1 || ($post !== null && $post < 1)) throw new FeedbackError(422, 'invalid');
            $logs = $this->privateLogs($topic, $post);
            $objects->where('topic', $topic)->where('post', $post);
        }
        $source = $logs[$index]['source'] ?? null;
        if (!$source || !$objects->where('id', $source['id'])->where('parts', $source['parts'])->exists()) {
            throw new FeedbackError(404, 'missing');
        }
        $compressed = '';
        for ($part = 0; $part < $source['parts']; ++$part) {
            $compressed .= $this->bridge->readLogPart($source['id'], $part, $source['parts']);
        }
        $text = gzdecode($compressed, FeedbackLogSource::MAX_BYTES);
        if ($text === false || strlen($text) !== $source['bytes'] ||
            !hash_equals($source['sha256'], hash('sha256', $text))) throw new FeedbackError(503, 'unavailable');
        return $text;
    }

    public function diagnostics(int $id, ?int $post): array
    {
        return ['logs' => $this->logSummaries($this->privateLogs($id, $post))];
    }

    private function privateLogs(int $id, ?int $post): array
    {
        if (!$this->actor) throw new FeedbackError(401, 'login');
        $this->rate('diagnostics', 30, 60);
        $q = $this->baseQuery()->where('f.topic', $id);
        if (!$this->admin) $q->where('d.user_id', $this->actor->id);
        if ($post !== null) {
            $payload = $q->join('posts as p', 'p.discussion_id', '=', 'f.topic')
                ->join('feedback_supplements as s', 's.post', '=', 'p.id')
                ->where('p.id', $post)->whereColumn('p.user_id', 'd.user_id')->whereNull('p.hidden_at')
                ->where('p.is_private', 0)->where('s.purge_at', '>', time())->value('s.diagnostics');
            $scope = 'supplement:'.$id.':'.$post;
        } else {
            $payload = $q->where('f.purge_at', '>', time())->value('f.diagnostics');
            $scope = 'topic:'.$id;
        }
        if (!$payload) throw new FeedbackError(404, 'missing');
        return $this->bridge->open($scope, $payload);
    }
}
