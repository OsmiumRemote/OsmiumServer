<?php
declare(strict_types=1);

require_once __DIR__.'/GithubTransport.php';

final class WikiGithub
{
    private const BASE = 'https://api.github.com';
    private const APP = '/run/wiki-credentials/github.json';
    private ?string $token = null;
    private int $renew = 0;
    private ?int $installation = null;
    private int $retry = 0;
    private array $accounts = [];

    public function writable(): bool
    {
        if ($this->retry > time()) return false;
        clearstatcache(true, self::APP);
        if (!is_readable(self::APP) || filesize(self::APP) < 64) return false;
        try {
            return $this->access() !== null;
        } catch (Throwable $error) {
            $this->retry = time()+120;
            $this->installation = null;
            $this->token = null;
            error_log('Document publisher temporarily unavailable code '.$error->getCode());
            return false;
        }
    }

    private static function url64(string $value): string
    {
        return rtrim(strtr(base64_encode($value), '+/', '-_'), '=');
    }

    private function installationToken(array $permissions): array
    {
        $app = json_decode(file_get_contents(self::APP), true, 8, JSON_THROW_ON_ERROR);
        $claims = ['iat' => time()-60, 'exp' => time()+480, 'iss' => $app['client']];
        $body = self::url64('{"alg":"RS256","typ":"JWT"}').'.'.self::url64(json_encode($claims, JSON_THROW_ON_ERROR));
        if (!openssl_sign($body, $sig, $app['key'], OPENSSL_ALGO_SHA256)) throw new RuntimeException('Application key');
        $jwt = $body.'.'.self::url64($sig);
        if (!$this->installation) {
            $entry = $this->request('/repos/'.WikiStore::REPOSITORY.'/installation', $jwt);
            if (($entry['app_id'] ?? null) !== $app['app'] || ($entry['repository_selection'] ?? '') !== 'selected') {
                throw new RuntimeException('Installation scope');
            }
            $this->installation = (int) $entry['id'];
        }
        return $this->request('/app/installations/'.$this->installation.'/access_tokens', $jwt, 'POST', [
            'repository_ids' => [$app['repo']], 'permissions' => $permissions
        ]);
    }

    public function refreshCatalogueIdentity(): void
    {
        $path = '/run/catalogue/reader';
        if (!is_dir('/run/catalogue')) return;
        clearstatcache(true,$path);
        $current = is_file($path) ? json_decode((string)file_get_contents($path),true) : null;
        if (($current['expires'] ?? 0)>time()+600) return;
        $data = $this->installationToken(['metadata'=>'read']);
        $expires = strtotime($data['expires_at'] ?? '');
        if (($data['permissions'] ?? null)!==['metadata'=>'read'] || $expires<time()+600 || $expires>time()+3700 ||
            !is_string($data['token'] ?? null) || !preg_match('/^[a-zA-Z0-9_.-]{30,1024}$/D',$data['token'])) {
            throw new RuntimeException('Invalid catalogue scope');
        }
        $encoded = json_encode(['token'=>$data['token'],'expires'=>$expires],JSON_THROW_ON_ERROR);
        if (file_put_contents($path.'.new',$encoded,LOCK_EX)!==strlen($encoded) || !rename($path.'.new',$path)) {
            throw new RuntimeException('Catalogue identity unavailable');
        }
    }

    private function access(): ?string
    {
        if ($this->token && $this->renew>time()) return $this->token;
        $data = $this->installationToken(['contents'=>'write','pull_requests'=>'read']);
        if (empty($data['token']) || ($data['permissions']['contents'] ?? null) !== 'write') {
            throw new RuntimeException('Token scope');
        }
        $this->renew = strtotime($data['expires_at'])-180;
        return $this->token = $data['token'];
    }

    private function request(string $path, ?string $token, string $method = 'GET', ?array $payload = null): array
    {
        $headers = ['Accept: application/vnd.github+json', 'User-Agent: OsmiumDocs-Bridge', 'Content-Type: application/json'];
        if ($token) $headers[] = 'Authorization: Bearer '.$token;
        $response = '';
        $handle = GithubTransport::open(self::BASE.$path);
        curl_setopt_array($handle, [
            CURLOPT_HTTPHEADER => $headers, CURLOPT_CONNECTTIMEOUT => 5, CURLOPT_TIMEOUT => 15, CURLOPT_CUSTOMREQUEST => $method,
            CURLOPT_WRITEFUNCTION => static function ($handle, string $chunk) use (&$response): int {
                if (strlen($response) + strlen($chunk) > 4194304) return 0;
                $response .= $chunk;
                return strlen($chunk);
            }
        ]);
        if ($payload) curl_setopt($handle, CURLOPT_POSTFIELDS, json_encode($payload, JSON_THROW_ON_ERROR));
        $ok = curl_exec($handle);
        $status = curl_getinfo($handle, CURLINFO_RESPONSE_CODE);
        if ($status === 401) {
            $this->token = null;
            $this->installation = null;
        }
        if ($ok && $status === 422 && isset($payload['position'], $payload['path'], $payload['body'])) {
            $failure = json_decode($response, true, 12);
            $errors = $failure['errors'] ?? [];
            if (is_array($errors) && count($errors) === 1 &&
                in_array($errors[0]['field'] ?? null, ['position', 'path'], true)) {
                return $this->request($path, $token, $method, ['body' => $payload['body']]);
            }
        }
        if (!$ok || !in_array($status, [200, 201], true)) throw new RuntimeException('GitHub request', $status);
        $data = json_decode($response, true, 48, JSON_THROW_ON_ERROR);
        if (!is_array($data)) throw new RuntimeException('Unexpected GitHub response');
        return $data;
    }

    public function get(string $path): array
    {
        return $this->request('/repos/'.WikiStore::REPOSITORY.$path, $this->writable() ? $this->token : null);
    }

    public function publish(array $change, ?array $current): array
    {
        if (!$this->writable() || !WikiStore::validSlug($change['slug'])) throw new RuntimeException('Publication disabled');
        $message = 'Update '.$change['slug']." from the feedback community\n\nOsmium-Change: ".$change['id'];
        $payload = ['message' => $message, 'content' => base64_encode($change['markdown']), 'branch' => 'main'];
        if ($current) $payload['sha'] = $current['blob'];
        return $this->request('/repos/'.WikiStore::REPOSITORY.'/contents/articles/'.$change['slug'].'.md', $this->token, 'PUT', $payload);
    }

    private function commentAnchor(string $revision, string $slug, int $first, int $last): array
    {
        $path = 'articles/'.$slug.'.md';
        try {
            $commit = $this->request('/repos/'.WikiStore::REPOSITORY.'/commits/'.$revision, $this->token);
        } catch (RuntimeException $error) {
            if ($error->getCode() !== 200) throw $error;
            return [];
        }
        if (($commit['sha'] ?? '') !== $revision) throw new RuntimeException('Unexpected document revision');
        foreach ($commit['files'] ?? [] as $file) {
            if (($file['filename'] ?? '') !== $path || !isset($file['patch'])) continue;
            $base = null;
            $line = 0;
            foreach (explode("\n", $file['patch']) as $index => $row) {
                if (preg_match('/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/', $row, $match)) {
                    $base ??= $index;
                    $line = (int) $match[1];
                    continue;
                }
                if ($base === null || $row === '' || ($row[0] !== '+' && $row[0] !== ' ')) continue;
                if ($line >= $first && $line <= $last) return ['path' => $path, 'position' => $index - $base];
                $line++;
            }
        }
        return [];
    }

    public function comment(string $revision, string $slug, int $first, int $last, string $body): int
    {
        if (!WikiStore::validSlug($slug) || $first < 2 || $last < $first ||
            !preg_match('/^[a-f0-9]{40}$/D', $revision) || $body === '' || strlen($body) > 16384) {
            throw new RuntimeException('Invalid document comment', 422);
        }
        if (!$this->writable()) throw new RuntimeException('Comment publisher unavailable');
        $path = '/repos/'.WikiStore::REPOSITORY.'/commits/'.$revision.'/comments';
        for ($page = 1; $page <= 5; $page++) {
            $batch = $this->request($path.'?per_page=100&page='.$page, $this->token);
            if (!array_is_list($batch)) throw new RuntimeException('Unexpected comment list');
            foreach ($batch as $comment) {
                if (($comment['commit_id'] ?? '') === $revision && ($comment['user']['type'] ?? '') === 'Bot' &&
                    str_replace("\r\n", "\n", $comment['body'] ?? '') === $body && is_int($comment['id'] ?? null) &&
                    $comment['id'] > 0) return $comment['id'];
            }
            if (count($batch) < 100) break;
            if ($page === 5) throw new RuntimeException('Too many comments to verify', 422);
        }
        $anchor = $this->commentAnchor($revision, $slug, $first, $last);
        $result = $this->request($path, $this->token, 'POST', ['body' => $body] + $anchor);
        if (($result['commit_id'] ?? '') !== $revision || !is_int($result['id'] ?? null) || $result['id'] < 1) {
            throw new RuntimeException('Unconfirmed GitHub comment');
        }
        return $result['id'];
    }

    private function account(array &$people, mixed $user): void
    {
        if (!is_array($user) || ($user['type'] ?? '') !== 'User' || !is_int($user['id'] ?? null) || $user['id'] < 1 ||
            !preg_match('/^[a-z0-9][a-z0-9-]{0,38}$/iD', $user['login'] ?? '')) return;
        $people[$user['id']] = $user['login'];
    }

    private function pullAuthors(array &$people, array $pull, string $slug): void
    {
        $this->account($people, $pull['user'] ?? null);
        $number = (int) ($pull['number'] ?? 0);
        $head = $pull['head']['sha'] ?? '';
        if ($number < 1 || !preg_match('/^[0-9a-f]{40}$/D', $head)) return;
        $authors = [];
        for ($page = 1; $page <= 3; $page++) {
            $batch = $this->get('/pulls/'.$number.'/commits?per_page=100&page='.$page);
            foreach ($batch as $entry) $authors[$entry['sha']] = $entry['author'] ?? null;
            if (count($batch) < 100) break;
        }
        for ($page = 1; $page <= 3; $page++) {
            $batch = $this->get('/commits?path=articles/'.$slug.'.md&sha='.$head.'&per_page=100&page='.$page);
            foreach ($batch as $entry) {
                if (!array_key_exists($entry['sha'], $authors)) return;
                $this->account($people, $authors[$entry['sha']]);
            }
            if (count($batch) < 100) break;
        }
    }

    public function credits(array $commit, string $slug): array
    {
        $people = [];
        $this->account($people, $commit['author'] ?? null);
        $message = $commit['commit']['message'] ?? '';
        if (preg_match_all('/^Co-authored-by:.*?<(?:(\d+)\+)?([a-z0-9][a-z0-9-]{0,38})@users\.noreply\.github\.com>\s*$/mi',
            $message, $matches, PREG_SET_ORDER)) {
            foreach (array_slice($matches, 0, 12) as $match) {
                $login = strtolower($match[2]);
                if (count($this->accounts) > 256) $this->accounts = [];
                try {
                    $profile = $this->accounts[$login] ??= $this->request('/users/'.$login, $this->writable() ? $this->token : null);
                    if ($match[1] === '' || (int) $match[1] === $profile['id']) $this->account($people, $profile);
                } catch (RuntimeException $error) {
                    if ($error->getCode() !== 404) throw $error;
                }
            }
        }
        if (count($commit['parents'] ?? []) > 1 || preg_match('/\(#\d+\)(?:\n|$)/', $message)) {
            foreach ($this->get('/commits/'.$commit['sha'].'/pulls?per_page=10') as $pull) {
                if (empty($pull['merged_at']) || ($pull['base']['ref'] ?? '') !== 'main' ||
                    ($pull['merge_commit_sha'] ?? '') !== $commit['sha']) continue;
                try {
                    $this->pullAuthors($people, $pull, $slug);
                } catch (RuntimeException $error) {
                    if (!in_array($error->getCode(), [404,422], true)) throw $error;
                }
            }
        }
        return $people;
    }
}
