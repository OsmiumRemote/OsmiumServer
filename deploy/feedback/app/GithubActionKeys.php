<?php
declare(strict_types=1);

require_once __DIR__.'/GithubTransport.php';

final class GithubActionKeys
{
    private const FILE = '/wiki/github-actions-keys.json';
    private int $next = 0;

    private static function der(int $type, string $value): string
    {
        $size = strlen($value);
        return chr($type).($size < 128 ? chr($size) : ($size < 256 ? "\x81".chr($size) : "\x82".pack('n',$size))).$value;
    }

    private static function integer(string $value): string
    {
        $bytes = base64_decode(strtr($value, '-_', '+/'), true);
        if (!$bytes || strlen($bytes)>1024) throw new RuntimeException('Invalid RSA parameter');
        return self::der(2, ord($bytes[0]) >= 128 ? "\0".$bytes : $bytes);
    }

    private static function publicKey(array $key): string
    {
        $rsa = self::der(48, self::integer($key['n']).self::integer($key['e']));
        $info = self::der(48, hex2bin('300d06092a864886f70d0101010500').self::der(3, "\0".$rsa));
        $pem = "-----BEGIN PUBLIC KEY-----\n".chunk_split(base64_encode($info), 64, "\n")."-----END PUBLIC KEY-----\n";
        $public = openssl_pkey_get_public($pem);
        $details = $public ? openssl_pkey_get_details($public) : false;
        if (!$details || $details['type'] !== OPENSSL_KEYTYPE_RSA || $details['bits'] < 2048) {
            throw new RuntimeException('Invalid workflow verifier');
        }
        return $details['key'];
    }

    public function refresh(): void
    {
        $now = time();
        if ($now < $this->next) return;
        $this->next = $now + 90;
        clearstatcache(true, self::FILE);
        if (is_file(self::FILE) && filemtime(self::FILE) > $now-900) return;
        $request = GithubTransport::open('https://token.actions.githubusercontent.com/.well-known/jwks');
        curl_setopt_array($request, [
            CURLOPT_USERAGENT => 'OsmiumFeedback', CURLOPT_CONNECTTIMEOUT => 5, CURLOPT_TIMEOUT => 12,
            CURLOPT_RETURNTRANSFER => true, CURLOPT_MAXFILESIZE => 131072
        ]);
        $data = curl_exec($request);
        if (!is_string($data) || strlen($data) > 131072 || curl_getinfo($request,CURLINFO_RESPONSE_CODE) !== 200) {
            throw new RuntimeException('Workflow keys unavailable');
        }
        $keys = [];
        foreach (json_decode($data,true,8,JSON_THROW_ON_ERROR)['keys'] ?? [] as $entry) {
            if (($entry['kty'] ?? '') !== 'RSA' || ($entry['alg'] ?? '') !== 'RS256' || ($entry['use'] ?? '') !== 'sig') continue;
            if (!preg_match('/^[A-Za-z0-9_-]{1,128}$/D', $entry['kid'] ?? '')) continue;
            $keys[$entry['kid']] = self::publicKey($entry);
        }
        if (!$keys) throw new RuntimeException('Missing workflow key');
        $bytes = json_encode($keys, JSON_THROW_ON_ERROR);
        $temp = self::FILE.'.new';
        if (file_put_contents($temp, $bytes, LOCK_EX) !== strlen($bytes) || !rename($temp, self::FILE)) {
            throw new RuntimeException('Failed to cache workflow keys');
        }
        $this->next = $now+900;
    }
}
