<?php
declare(strict_types=1);

final class FeedbackLogSource
{
    public const MAX_BYTES = 10000000;
    public const PART_BYTES = 3000000;

    private static function isPublic(string $ip): bool
    {
        $packed = inet_pton($ip);
        if ($packed === false) return false;
        if (strlen($packed) === 16) {
            $prefix = substr($packed, 0, 12);
            if ($prefix === str_repeat("\0", 10)."\xff\xff" || $prefix === str_repeat("\0", 12) ||
                $prefix === "\x00\x64\xff\x9b".str_repeat("\0", 8)) {
                $packed = substr($packed, 12);
            } else {
                $group = unpack('nfirst/nsecond', $packed);
                return ($group['first'] & 0xe000) === 0x2000 &&
                    !($group['first'] === 0x2001 && ($group['second'] === 0xdb8 || ($group['second'] & 0xfff0) === 0x10)) &&
                    !($group['first'] === 0x3fff && $group['second'] < 0x1000);
            }
        }
        [$a, $b, $c, $d] = array_values(unpack('C4', $packed));
        return !in_array($a, [0, 10, 127], true) && $a < 224 &&
            !($a === 100 && $b >= 64 && $b <= 127) && !($a === 169 && $b === 254) &&
            !($a === 172 && $b >= 16 && $b <= 31) && !($a === 192 && $b === 168) &&
            !($a === 192 && $b === 0 && ($c === 2 || ($c === 0 && $d !== 9 && $d !== 10))) &&
            !($a === 192 && $b === 88 && $c === 99) &&
            !($a === 198 && ($b === 18 || $b === 19 || ($b === 51 && $c === 100))) &&
            !($a === 203 && $b === 0 && $c === 113);
    }

    public static function redact(string $source): string
    {
        $pattern = '~(?<![0-9a-z_])(?=[0-9a-f]|::)(?:[0-9a-f]{0,4}:){2,8}(?:(?:[0-9]{1,3}\.){3}[0-9]{1,3}|[0-9a-f]{0,4})(?![0-9a-f:]|\.[0-9])|(?<![0-9])(?:[0-9]{1,3}\.){3}[0-9]{1,3}(?![0-9]|\.[0-9])~i';
        $result = preg_replace_callback($pattern, static function (array $match) use ($source): string {
            [$value, $offset] = $match[0];
            if (!self::isPublic($value)) return $value;
            if (!str_contains($value, ':')) {
                $prefix = substr($source, max(0, $offset - 48), min(48, $offset));
                if (preg_match('~(?:\b(?:[a-z0-9_]*version|ver|build|osmium|v)|版本号?)["\' \t:=/-]{0,8}$~iD', $prefix)) return $value;
            }
            return '[public IP removed]';
        }, $source, -1, $count, PREG_OFFSET_CAPTURE);
        if ($result === null) throw new FeedbackError(422, 'diagnostics');
        return $result;
    }
}
