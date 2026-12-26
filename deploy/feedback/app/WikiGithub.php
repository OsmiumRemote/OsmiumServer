<?php
declare(strict_types=1);

final class WikiGithub
{
    private const BASE = 'https://api.github.com';
    private const APP = '/run/wiki-credentials/github.json';
    private ?string $token = null;
    private int $renew = 0;
    private ?int $installation = null;
    private array $accounts = [];

    public function writable(): bool
    {
        clearstatcache(true, self::APP);
        return is_readable(self::APP) && filesize(self::APP) > 64;
    }

    private static function url64(string $value): string
    {
        return rtrim(strtr(base64_encode($value), '+/', '-_'), '=');
    }

    private function access(): ?string
    {
        if (!$this->writable()) return null;
        if ($this->token && $this->renew > time()) return $this->token;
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
        $data = $this->request('/app/installations/'.$this->installation.'/access_tokens', $jwt, 'POST', [
            'repository_ids' => [$app['repo']], 'permissions' => ['contents' => 'write', 'pull_requests' => 'read']
        ]);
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
        $handle = curl_init(self::BASE.$path);
        curl_setopt_array($handle, [
            CURLOPT_HTTPHEADER => $headers, CURLOPT_CONNECTTIMEOUT => 5, CURLOPT_TIMEOUT => 15, CURLOPT_PROXY => '',
            CURLOPT_FOLLOWLOCATION => false, CURLOPT_PROTOCOLS => CURLPROTO_HTTPS, CURLOPT_CUSTOMREQUEST => $method,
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
        if (!$ok || !in_array($status, [200, 201], true)) throw new RuntimeException('GitHub request', $status);
        $data = json_decode($response, true, 48, JSON_THROW_ON_ERROR);
        if (!is_array($data)) throw new RuntimeException('Unexpected GitHub response');
        return $data;
    }

    public function get(string $path): array
    {
        return $this->request('/repos/'.WikiStore::REPOSITORY.$path, $this->access());
    }

    public function publish(array $change, ?array $current): array
    {
        $token = $this->access();
        if (!$token || !WikiStore::validSlug($change['slug'])) throw new RuntimeException('Publication disabled');
        $message = 'Update '.$change['slug']." from the feedback community\n\nOsmium-Change: ".$change['id'];
        $payload = ['message' => $message, 'content' => base64_encode($change['markdown']), 'branch' => 'main'];
        if ($current) $payload['sha'] = $current['blob'];
        return $this->request('/repos/'.WikiStore::REPOSITORY.'/contents/articles/'.$change['slug'].'.md', $token, 'PUT', $payload);
    }

    private function account(array &$people, mixed $user): void
    {
        if (!is_array($user) || ($user['type'] ?? '') !== 'User' || !is_int($user['id'] ?? null) || $user['id'] < 1 ||
            !preg_match('/^[a-z0-9][a-z0-9-]{0,38}$/iD', $user['login'] ?? '')) return;
        $people[$user['id']] = $user['login'];
    }

    public function credits(array $commit): array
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
                    $profile = $this->accounts[$login] ??= $this->request('/users/'.$login, $this->access());
                    if ($match[1] === '' || (int) $match[1] === $profile['id']) $this->account($people, $profile);
                } catch (RuntimeException $error) {
                    if ($error->getCode() !== 404) throw $error;
                }
            }
        }
        if (count($commit['parents'] ?? []) > 1 || preg_match('/\(#\d+\)(?:\n|$)/', $message)) {
            foreach ($this->get('/commits/'.$commit['sha'].'/pulls?per_page=10') as $pull) {
                if (!empty($pull['merged_at']) && ($pull['base']['ref'] ?? '') === 'main' &&
                    ($pull['merge_commit_sha'] ?? '') === $commit['sha']) $this->account($people, $pull['user'] ?? null);
            }
        }
        return $people;
    }
}
