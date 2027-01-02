<?php
declare(strict_types=1);

final class GithubActionAuth
{
    private const KEYS = '/data/wiki/github-actions-keys.json';
    private const REPO = 'OsmiumRemote/Osmium';
    private const WORKFLOW = self::REPO.'/.github/workflows/feedback-sync.yml@refs/heads/master';

    private static function bytes(string $value): string
    {
        if (!preg_match('/^[a-zA-Z0-9_-]+$/D',$value)) throw new FeedbackError(403,'denied');
        $binary = base64_decode(strtr($value, '-_', '+/'), true);
        if ($binary === false || rtrim(strtr(base64_encode($binary), '+/', '-_'), '=') !== $value) {
            throw new FeedbackError(403,'denied');
        }
        return $binary;
    }

    public static function verify(string $body, bool $plugins = false): array
    {
        try {
            $envelope = json_decode($body, true, 4, JSON_THROW_ON_ERROR);
            $token = $envelope['identity'] ?? null;
            $payload = $envelope['payload'] ?? null;
            if (!is_string($token) || strlen($token)>8192 || !is_string($payload) || strlen($payload)>40000 ||
                substr_count($token, '.') !== 2) throw new FeedbackError(403,'denied');
            [$h,$p,$s] = explode('.', $token);
            $header = json_decode(self::bytes($h), true, 4, JSON_THROW_ON_ERROR);
            $kid = $header['kid'] ?? '';
            if (($header['alg'] ?? '') !== 'RS256' || !is_string($kid) || !preg_match('/^[a-zA-Z0-9_-]{1,128}$/D',$kid) ||
                isset($header['crit']) || isset($header['jku']) || isset($header['jwk'])) throw new FeedbackError(403,'denied');
            $now = time();
            if (!is_file(self::KEYS) || filemtime(self::KEYS)<$now-21600) throw new FeedbackError(503,'unavailable');
            $keys = json_decode(file_get_contents(self::KEYS),true,4,JSON_THROW_ON_ERROR);
            if (!isset($keys[$kid]) || openssl_verify($h.'.'.$p, self::bytes($s), $keys[$kid], OPENSSL_ALGO_SHA256) !== 1) {
                throw new FeedbackError(403,'denied');
            }
            $claims = json_decode(self::bytes($p), true, 8, JSON_THROW_ON_ERROR);
            $repo = $plugins ? 'OsmiumRemote/OsmiumPlugins' : self::REPO;
            $workflow = $plugins ? $repo.'/.github/workflows/plugins.yml@refs/heads/main' : self::WORKFLOW;
            $events = $plugins ? ['push','workflow_dispatch'] : ['schedule','workflow_dispatch','push','issues','issue_comment','pull_request_target'];
            $audience = ($plugins ? 'urn:osmium:plugins:' : 'urn:osmium:feedback:').hash('sha256', $payload);
            if (($claims['iss'] ?? '') !== 'https://token.actions.githubusercontent.com' ||
                ($claims['aud'] ?? '') !== $audience || ($claims['repository'] ?? '') !== $repo ||
                ($claims['repository_id'] ?? '') !== ($plugins ? '1521571756' : '1466886638') || ($claims['repository_owner_id'] ?? '') !== '359910785' ||
                ($claims['workflow_ref'] ?? '') !== $workflow || ($claims['ref'] ?? '') !== ($plugins ? 'refs/heads/main' : 'refs/heads/master') ||
                ($claims['job_workflow_ref'] ?? $workflow) !== $workflow ||
                ($claims['runner_environment'] ?? '') !== 'github-hosted' ||
                !in_array($claims['event_name'] ?? '', $events,true) ||
                !is_int($claims['exp'] ?? null) || !is_int($claims['iat'] ?? null) || !is_int($claims['nbf'] ?? null) ||
                $claims['exp'] <= $now || $claims['nbf'] > $now+30 || $claims['iat'] > $now+30 ||
                $claims['iat'] < $now-180 || $claims['exp'] > $claims['iat']+600) throw new FeedbackError(403,'denied');
            $message = json_decode(self::bytes($payload),true,10,JSON_THROW_ON_ERROR);
            if (!is_array($message)) throw new FeedbackError(400,'invalid');
            if ($plugins && (($claims['repository_visibility'] ?? '') !== 'public' || ($claims['sha'] ?? '') !== ($message['sha'] ?? null) ||
                ($claims['workflow_sha'] ?? '') !== $claims['sha'] || ($claims['run_id'] ?? '') !== (string)($message['run'] ?? 0))) {
                throw new FeedbackError(403, 'denied');
            }
            return [$message, hash('sha256',$token), $claims['exp']];
        } catch (JsonException) {
            throw new FeedbackError(403,'denied');
        }
    }
}
