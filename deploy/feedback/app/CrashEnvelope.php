<?php
declare(strict_types=1);

final class CrashEnvelope
{
    public const PLATFORMS = ['windows','macos','linux','android','ios','harmony','web'];
    private const STAGES = [
        'windows'=>['startup','winui','dotnet','service','task','native'],
        'android'=>['flutter','platform','jvm','native'],
        'ios'=>['flutter','platform','native'],
        'harmony'=>['flutter','platform','native'],
        'macos'=>['flutter','platform','native'],
        'linux'=>['flutter','platform','native'],
        'web'=>['browser','promise']
    ];

    public static function parse(string $body, array $claim): array
    {
        try {
            $data = json_decode($body, true, 7, JSON_THROW_ON_ERROR);
        } catch (JsonException) {
            throw new FeedbackError(400, 'invalid');
        }
        if (!is_array($data) || array_keys($data) !== ['events'] || !is_array($data['events']) ||
            !array_is_list($data['events']) || !count($data['events']) || count($data['events']) > 6)
            throw new FeedbackError(422, 'batch');
        $events = [];
        foreach ($data['events'] as $row) {
            if (!is_array($row)) throw new FeedbackError(422, 'event');
            $event = self::normalize($row, $claim);
            if (isset($events[$event['key']])) throw new FeedbackError(422, 'duplicate');
            $events[$event['key']] = $event;
        }
        return $events;
    }

    private static function symbol(mixed $value, bool $frame = false): bool
    {
        if (!is_string($value) || strlen($value) > ($frame ? 172 : 110)) return false;
        if (preg_match('/[0-9a-f]{24,}|[0-9]{9,}|(?:[0-9]+\.){3}[0-9]+|(?:gh[pousr]|github_pat|sk_live|sk_test)_/i', $value))
            return false;
        return (bool)preg_match($frame
            ? '/^[A-Za-z_$][A-Za-z0-9_.$+<>-]*(?::\d{1,7}(?::\d{1,6})?)?$/D'
            : '/^[A-Za-z_$][A-Za-z0-9_.$+]*$/D', $value);
    }

    private static function message(string $value): string
    {
        $text = preg_replace([
            '~[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\x{202a}-\x{202e}\x{2066}-\x{2069}]~u',
            '~(?:-----BEGIN [^\r\n]{0,60}PRIVATE KEY-----)[\s\S]*~i',
            '~\b(?:authorization|set-cookie|cookie|x-ltoken|x-stoken|x-feedback-ticket|password|passwd|pwd|token|[ls]token|(?:access|refresh|id)[_-]?token|api[_-]?key|client[_-]?secret|secret|otp|验证码|密码)["\x27\s]*[:=][^\n\r]*~iu',
            '~\b(?:bearer|basic)\s+\S+|(?:gh[pousr]|github_pat|sk_live|sk_test)_[\w-]+|[a-zA-Z0-9_+/=-]{32,}~i',
            '~\b(?:https?|wss?|ftp|file)://[^\s<>"\x27]*~i',
            '~[^\s@<>"\x27]+@[^\s@<>"\x27]+~',
            '~(?:[a-z]:[\\\\/]|\\\\\\\\|(?<!\w)/(?:home|Users|data|private|var|tmp|storage|mnt|root|etc|opt|Volumes)/)[^"\x27\r\n]*~i',
            '~(?<!\d)(?:\d{1,3}\.){3}\d{1,3}(?!\d)|(?<![a-f0-9:])(?:[a-f0-9]{0,4}:){2,7}[a-f0-9]{0,4}(?![a-f0-9:])~i'
        ], '[redacted]', $value);
        return $text === null ? '[redacted]' : mb_strcut($text, 0, 4096, 'UTF-8');
    }

    private static function diagnostics(mixed $data, int $frameCount): array
    {
        $allowed = ['build','runtime','uptimeMs','stackSource','target','resource','missing','files','trail'];
        if (!is_array($data) || array_diff(array_keys($data), $allowed)) throw new FeedbackError(422, 'diagnostics');
        $data += ['build'=>'','runtime'=>'','uptimeMs'=>null,'stackSource'=>'','target'=>'',
            'resource'=>'','missing'=>[],'files'=>[],'trail'=>[]];
        if (!is_string($data['build']) || !preg_match('/^(?:[a-f0-9]{7,16})?$/D', $data['build']) ||
            !is_string($data['runtime']) || !preg_match('/^(?:\d{1,6}(?:\.\d{1,6}){1,3})?$/D', $data['runtime']) ||
            ($data['uptimeMs'] !== null && (!is_int($data['uptimeMs']) || $data['uptimeMs'] < 0 || $data['uptimeMs'] > 315360000000)) ||
            !in_array($data['stackSource'], ['', 'exception', 'inner', 'runtime', 'error', 'native', 'none', 'unparsed'], true) ||
            ($data['target'] !== '' && !self::symbol($data['target'], true))) throw new FeedbackError(422, 'diagnostics');
        foreach (['missing'=>12, 'files'=>$frameCount, 'trail'=>10] as $key=>$max) {
            if (!is_array($data[$key]) || !array_is_list($data[$key]) || count($data[$key]) > $max) {
                throw new FeedbackError(422, 'diagnostics');
            }
        }
        foreach ([$data['resource'], ...$data['missing']] as $file) {
            if ($file !== '' && (!self::symbol($file, true) ||
                !preg_match('/^[a-z0-9_][a-z0-9._-]{0,94}\.(?:dll|exe|xbf|pri|mui|ico|png|ttf|winmd)$/iD', $file))) {
                throw new FeedbackError(422, 'resource');
            }
        }
        foreach ($data['files'] as $file) {
            if ($file !== '' && (!self::symbol($file, true) ||
                !preg_match('/^[a-z_][a-z0-9._-]{0,94}\.(?:cs|dart|kt|java|swift|cc|cpp|js|mjs)$/iD', $file))) {
                throw new FeedbackError(422, 'source');
            }
        }
        foreach ($data['trail'] as $step) {
            if (!is_array($step) || count($step) !== 2 || !self::symbol($step['name'] ?? null) ||
                !is_int($step['ago'] ?? null) || $step['ago'] < 0 || $step['ago'] > 315360000000) {
                throw new FeedbackError(422, 'trail');
            }
        }
        return $data;
    }

    private static function normalize(array $row, array $claim): array
    {
        $platform = $claim['platform'];
        if (array_diff(array_keys($row), ['id','at','release','level','stage','type','message','code','os','arch','frames','causes','memory','diagnostics']) ||
            !is_string($row['message'] ?? null) || strlen($row['message']) > 4096 ||
            !is_string($row['id'] ?? null) || !preg_match('/^[a-f0-9]{32}$/D', $row['id']) ||
            !is_int($row['at'] ?? null) || $row['at'] < time()-8*86400 || $row['at'] > time()+300 ||
            $row['at']+300 < $claim['registered'] ||
            !is_string($row['release'] ?? null) || !preg_match('/^\d{1,4}(?:\.\d{1,5}){1,3}$/D', $row['release']) ||
            !in_array($row['level'] ?? null, ['fatal','error'], true) ||
            !in_array($row['stage'] ?? null, self::STAGES[$platform], true) ||
            !self::symbol($row['type'] ?? null) ||
            !is_array($row['frames'] ?? null) || !array_is_list($row['frames']) || count($row['frames']) > 24)
            throw new FeedbackError(422, 'event');
        $row += ['code'=>'','os'=>'','arch'=>'unknown','memory'=>0,'causes'=>[]];
        if (!is_string($row['code']) || !preg_match('/^(?:0x[0-9a-fA-F]{1,8})?$/D', $row['code']) ||
            !is_string($row['os']) || !preg_match('/^(?:\d{1,6}(?:\.\d{1,6}){0,2})?$/D', $row['os']) ||
            !in_array($row['arch'], ['x64','x86','arm64','arm','riscv64','wasm','unknown'], true) ||
            !is_int($row['memory']) || $row['memory'] < 0 || $row['memory'] > 1048576 ||
            !is_array($row['causes']) || !array_is_list($row['causes']) || count($row['causes']) > 4)
            throw new FeedbackError(422, 'environment');
        foreach ($row['frames'] as $frame) if (!self::symbol($frame, true)) throw new FeedbackError(422, 'frame');
        foreach ($row['causes'] as $name) if (!self::symbol($name)) throw new FeedbackError(422, 'cause');
        $diagnostics = isset($row['diagnostics']) ? self::diagnostics($row['diagnostics'], count($row['frames'])) : null;
        $names = array_map(static function (string $frame): string {
            $name = explode(':', $frame, 2)[0];
            return preg_replace('/(?:d__|lambda\$|closure_)\d+/', 'async', $name);
        }, $row['frames']);
        $app = array_filter($names, static fn ($name) => !preg_match('/^(?:System|Microsoft|dart|flutter|java|android|kotlin)\./i', $name));
        $identity = [$platform, $row['type'], strtolower($row['code']), $row['causes'][0] ?? '',
            ...array_slice(array_values($app ?: $names), 0, 3)];
        if (!$names) {
            $identity[] = $row['stage'];
            if ($diagnostics) {
                $last = array_key_last($diagnostics['trail']);
                $hint = $diagnostics['resource'] ?: $diagnostics['target'] ?: ($diagnostics['trail'][$last]['name'] ?? '');
                if ($hint !== '') $identity[] = $hint;
            }
        }
        $atLogin = null;
        foreach ($claim['timeline'] as [$time,$method,$second]) {
            if ($time <= $row['at']) {
                $atLogin = ['method'=>$method,'secondFactor'=>$second === 1];
                break;
            }
        }
        return [
            'key'=>hash('sha256', $claim['account'].':'.$claim['device'].':'.$row['id']),
            'fingerprint'=>substr(hash('sha256', implode("\n", $identity)), 0, 32),
            'at'=>min(time(), $row['at']), 'release'=>$row['release'], 'type'=>$row['type'],
            'stage'=>$row['stage'], 'level'=>$row['level'],
            'detail'=>['message'=>self::message($row['message']), 'uid'=>$claim['uid'], 'login'=>$claim['login'], 'atLogin'=>$atLogin,
                'secondFactor'=>$claim['secondFactor'], 'frames'=>$row['frames'], 'causes'=>$row['causes'], 'memory'=>$row['memory'],
                'os'=>$row['os'], 'arch'=>$row['arch'], 'code'=>$row['code'], 'sender'=>$claim['version'],
                ...($diagnostics ? ['diagnostics'=>$diagnostics] : [])]
        ];
    }
}
