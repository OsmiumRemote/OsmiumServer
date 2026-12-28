<?php
declare(strict_types=1);

final class FeedbackError extends RuntimeException
{
    public function __construct(public readonly int $status, string $code)
    {
        parent::__construct($code);
    }
}

final class Bridge
{
    private readonly string $secret;
    private readonly string $storageKey;

    public function __construct()
    {
        $this->secret = trim(file_get_contents('/run/feedback-key'));
        if (!preg_match('/^[0-9a-f]{64}$/D', $this->secret)) {
            throw new RuntimeException('Invalid feedback key');
        }
        $this->storageKey = hash_hmac('sha256', 'feedback-at-rest-v1', $this->secret, true);
    }

    public function seal(string $context, mixed $data): string
    {
        $nonce = random_bytes(SODIUM_CRYPTO_AEAD_XCHACHA20POLY1305_IETF_NPUBBYTES);
        $plain = json_encode($data, JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE);
        return base64_encode($nonce.sodium_crypto_aead_xchacha20poly1305_ietf_encrypt($plain, $context, $nonce, $this->storageKey));
    }

    public function open(string $context, string $data): mixed
    {
        $bytes = base64_decode($data, true);
        $n = SODIUM_CRYPTO_AEAD_XCHACHA20POLY1305_IETF_NPUBBYTES;
        if ($bytes === false || strlen($bytes) <= $n) throw new RuntimeException('Invalid payload');
        $plain = sodium_crypto_aead_xchacha20poly1305_ietf_decrypt(substr($bytes, $n), $context, substr($bytes, 0, $n), $this->storageKey);
        if ($plain === false) throw new RuntimeException('Invalid payload');
        return json_decode($plain, true, 20, JSON_THROW_ON_ERROR);
    }

    public function csrf(string $sid): string
    {
        return hash_hmac('sha256', 'csrf:'.$sid, $this->storageKey);
    }

    public function crashClaim(string $ticket, string $body): array
    {
        if (strlen($ticket) > 512 || !preg_match('/^cr1:([0-9]{10}):([a-f0-9]{32}):([a-f0-9]{32}):([a-f0-9]{32}):(windows|macos|linux|ios|android|harmony|web):(\d{1,4}(?:\.\d{1,5}){1,3}):([a-zA-Z0-9_-]{72,300}):([a-f0-9]{64})$/D', $ticket, $parts))
            throw new FeedbackError(401, 'ticket');
        $stamp = (int)$parts[1];
        $signed = "osmium-crash-v1\n".substr($ticket, 0, -65)."\n".hash('sha256', $body);
        if ($stamp > time()+5 || $stamp < time()-75 || !hash_equals(hash_hmac('sha256', $signed, $this->secret), $parts[8]))
            throw new FeedbackError(401, 'ticket');
        $bytes = base64_decode(strtr($parts[7], '-_', '+/'), true);
        if ($bytes === false) throw new FeedbackError(401, 'ticket');
        $key = hash_hmac('sha256', 'osmium-crash-identity-v1', $this->secret, true);
        $identity = openssl_decrypt(substr($bytes, 12, -16), 'aes-256-gcm', $key, OPENSSL_RAW_DATA,
            substr($bytes, 0, 12), substr($bytes, -16), substr($ticket, 0, -66-strlen($parts[7])));
        $user = is_string($identity) ? json_decode($identity, true, 5) : null;
        if (!is_array($user) || !array_is_list($user) || !in_array(count($user), [3,5], true) || !is_string($user[0] ?? null) ||
            !preg_match('/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iD', $user[0]) ||
            !is_string($user[1] ?? null) || !preg_match('/^[a-z0-9_]{1,40}$/D', $user[1]) ||
            !is_bool($user[2] ?? null) || !hash_equals($parts[3], $this->crashAccountTag($user[0])))
            throw new FeedbackError(401, 'ticket');
        $timeline = $user[3] ?? [];
        if (!is_array($timeline) || count($timeline)>3 || !is_int($user[4] ?? 0)) throw new FeedbackError(401,'ticket');
        foreach ($timeline as $login) {
            if (!is_array($login) || !is_int($login[0] ?? null) || !is_string($login[1] ?? null) ||
                !preg_match('/^[a-z0-9_]{1,18}$/D', $login[1]) || !in_array($login[2] ?? null, [0,1], true))
                throw new FeedbackError(401,'ticket');
        }
        return ['nonce'=>$parts[2], 'account'=>$parts[3], 'device'=>$parts[4], 'platform'=>$parts[5],
            'version'=>$parts[6], 'uid'=>$user[0], 'login'=>$user[1], 'secondFactor'=>$user[2],
            'timeline'=>$timeline, 'registered'=>$user[4] ?? 0];
    }

    public function crashAccountTag(string $uid): string
    {
        return substr(hash_hmac('sha256', "osmium-crash-account-v1\n".$uid, $this->secret), 0, 32);
    }

    public function sealImage(string $id, string $bytes): string
    {
        $iv = random_bytes(SODIUM_CRYPTO_AEAD_XCHACHA20POLY1305_IETF_NPUBBYTES);
        return base64_encode($iv.sodium_crypto_aead_xchacha20poly1305_ietf_encrypt($bytes, 'image:'.$id, $iv, $this->storageKey));
    }

    public function openImage(string $id, string $payload): string
    {
        $bytes = base64_decode($payload, true);
        $n = SODIUM_CRYPTO_AEAD_XCHACHA20POLY1305_IETF_NPUBBYTES;
        if (!$bytes || strlen($bytes) <= $n) throw new RuntimeException('Invalid image');
        $photo = sodium_crypto_aead_xchacha20poly1305_ietf_decrypt(substr($bytes, $n), 'image:'.$id,
            substr($bytes, 0, $n), $this->storageKey);
        if (!$photo || strlen($photo) >= 5000000) throw new RuntimeException('Invalid image');
        return $photo;
    }

    public function storeLogPart(string $id, int $part, int $total, string $bytes): void
    {
        $this->savePart('log', $id, $part, $total, $bytes);
    }

    public function readLogPart(string $id, int $part, int $total): string
    {
        return $this->loadPart('log', $id, $part, $total);
    }

    public function storeFilePart(string $id, int $part, int $total, string $bytes, string $grant): void
    {
        $this->savePart('file', $id, $part, $total, $bytes, $grant);
    }

    public function readFilePart(string $id, int $part, int $total, string $grant): string
    {
        return $this->loadPart('file', $id, $part, $total, $grant);
    }

    private function savePart(string $kind, string $id, int $part, int $total, string $bytes, string $grant = ''): void
    {
        $nonce = random_bytes(SODIUM_CRYPTO_AEAD_XCHACHA20POLY1305_IETF_NPUBBYTES);
        $sealed = $nonce.sodium_crypto_aead_xchacha20poly1305_ietf_encrypt(
            $bytes, "feedback-{$kind}:v1:$id:$part:$total", $nonce, $this->storageKey);
        $result = $this->call($kind.'-put', ['grant' => $grant, 'id' => $id, 'part' => $part, 'blob' => base64_encode($sealed)]);
        if (!hash_equals(hash('sha256', $sealed), $result['digest'] ?? '')) throw new FeedbackError(503, 'unavailable');
    }

    private function loadPart(string $kind, string $id, int $part, int $total, string $grant = ''): string
    {
        $result = $this->call($kind.'-read', ['grant' => $grant, 'id' => $id, 'part' => $part]);
        $sealed = base64_decode($result['blob'] ?? '', true);
        if (!$sealed || strlen($sealed) <= 40 || strlen($sealed) > 3000040) throw new FeedbackError(503, 'unavailable');
        $n = SODIUM_CRYPTO_AEAD_XCHACHA20POLY1305_IETF_NPUBBYTES;
        $plain = sodium_crypto_aead_xchacha20poly1305_ietf_decrypt(substr($sealed, $n),
            "feedback-{$kind}:v1:$id:$part:$total", substr($sealed, 0, $n), $this->storageKey);
        if ($plain === false) throw new FeedbackError(503, 'unavailable');
        return $plain;
    }

    public function call(string $action, array $params = []): array
    {
        $body = json_encode(['action' => $action] + $params, JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        [$route, $maxBody] = match ($action) {
            'image-review' => ['/image', 6668000],
            'log-put', 'file-put' => ['/log', 4001024],
            'crash-put' => ['/log', 98304],
            default => ['', 16384]
        };
        if (strlen($body) > $maxBody) throw new FeedbackError(413, 'limit');
        $stamp = time();
        $nonce = bin2hex(random_bytes(16));
        $signature = hash_hmac('sha256', "osmium-feedback-v1\n$stamp\n$nonce\n".hash('sha256', $body), $this->secret);
        $request = curl_init('http://localhost/api/internal/feedback'.$route);
        curl_setopt_array($request, [
            CURLOPT_UNIX_SOCKET_PATH => '/bridge/main.sock',
            CURLOPT_PROXY => '',
            CURLOPT_CONNECTTIMEOUT => 2,
            CURLOPT_TIMEOUT => match ($action) {
                'notify', 'mention' => 32,
                'avatars' => 2,
                'github' => 4,
                'image-review' => 160,
                'log-put', 'file-put', 'crash-put' => 28,
                'image-read', 'log-read', 'file-read', 'crash-read' => 22,
                default => 13
            },
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_POST => true,
            CURLOPT_POSTFIELDS => $body,
            CURLOPT_HTTPHEADER => [
                'Content-Type: application/json',
                'X-Feedback-Time: '.$stamp,
                'X-Feedback-Nonce: '.$nonce,
                'X-Feedback-Signature: '.$signature
            ]
        ]);
        $response = curl_exec($request);
        $status = curl_getinfo($request, CURLINFO_RESPONSE_CODE);
        if ($status === 429) throw new FeedbackError(429, 'slow');
        if ($status === 403 || $status === 401) {
            throw $action === 'captcha' ? new FeedbackError(403, 'captcha') : new FeedbackError(401, 'login');
        }
        $limit = match ($action) {
            'avatars' => 26 * 92160,
            'github', 'crash-read' => 98304,
            'image-read' => 6668000,
            'log-read', 'file-read' => 4001024,
            'account', 'redeem' => 2097152,
            default => 65536
        };
        if ($status !== 200 || !is_string($response) || strlen($response) > $limit) {
            throw new FeedbackError(503, 'unavailable');
        }
        $value = json_decode($response, true, 20, JSON_THROW_ON_ERROR);
        if (($value['ok'] ?? false) !== true || !is_array($value['data'] ?? null)) {
            throw new FeedbackError(503, 'unavailable');
        }
        return $value['data'];
    }
}
