<?php
declare(strict_types=1);

trait Diagnostics
{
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
        return $this->validateLogs(array_values($logs));
    }

    public function diagnostics(int $id, ?int $post): array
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
        return ['logs' => $this->bridge->open($scope, $payload)];
    }
}
