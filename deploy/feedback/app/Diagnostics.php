<?php
declare(strict_types=1);

trait Diagnostics
{
    private function readDraft(): array
    {
        if (!$this->session->draft || $this->session->draft_until <= time()) return ['logs' => []];
        return $this->bridge->open('draft:'.$this->session->sid, $this->session->draft);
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

    private function history(array $input): array
    {
        $this->rate('history', 30, 60);
        $cursor = $input['cursor'] ?? '';
        if (!is_string($cursor) || !preg_match('/^[a-zA-Z0-9_-]{0,256}$/D', $cursor)) throw new FeedbackError(422, 'invalid');
        $history = $this->bridge->call('history', ['grant' => $this->grant, 'cursor' => $cursor]);
        $records = [];
        foreach ($history['records'] as $item) {
            $row = $this->validateLogs([$item])[0];
            $records[] = $row + ['ref' => $this->bridge->seal('history:'.$this->session->sid, ['until' => time()+1800, 'record' => $row])];
        }
        return ['records' => $records, 'next' => $history['next'] ?? null];
    }

    private function attachments(array $input): array
    {
        $refs = $input['logs'] ?? [];
        if (!is_array($refs) || !array_is_list($refs) || count($refs) > 6) throw new FeedbackError(413, 'limit');
        $logs = [];
        $draft = $this->readDraft();
        foreach ($refs as $ref) {
            if (is_int($ref) && isset($draft['logs'][$ref])) {
                $logs[] = $draft['logs'][$ref];
                continue;
            }
            if (!is_string($ref) || strlen($ref) > 1024) throw new FeedbackError(422, 'diagnostics');
            try {
                $entry = $this->bridge->open('history:'.$this->session->sid, $ref);
            } catch (Throwable) {
                throw new FeedbackError(422, 'diagnostics');
            }
            if (($entry['until'] ?? 0) < time()) throw new FeedbackError(422, 'diagnostics');
            $logs[] = $entry['record'];
        }
        return $this->validateLogs($logs);
    }

    public function diagnostics(int $id): array
    {
        if (!$this->actor) throw new FeedbackError(401, 'login');
        $this->rate('diagnostics', 30, 60);
        $q = $this->db->table('feedback_topics as f')->join('discussions as d', 'd.id', '=', 'f.topic')
            ->where('f.topic', $id)->whereNull('d.hidden_at')->where('f.purge_at', '>', time());
        if (!$this->admin) $q->where('d.user_id', $this->actor->id);
        $payload = $q->value('f.diagnostics');
        if (!$payload) throw new FeedbackError(404, 'missing');
        return ['logs' => $this->bridge->open('topic:'.$id, $payload)];
    }
}
