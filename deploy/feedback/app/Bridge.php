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
                'log-put', 'file-put' => 28,
                'image-read', 'log-read', 'file-read' => 22,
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
            'github' => 98304,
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
