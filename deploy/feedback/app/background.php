<?php
declare(strict_types=1);

const MAX_IMAGE_BYTES = 41943040;
const MAX_IMAGE_PIXELS = 32000000;

function backgrounds(): array
{
    $source = file_get_contents('/images/path.json', false, null, 0, 1048577);
    if (!$source || strlen($source) > 1048576) throw new RuntimeException('Invalid background manifest');
    $entries = json_decode($source, true, 5, JSON_THROW_ON_ERROR);
    $files = [];
    foreach ($entries as $file => $entry) {
        if (is_string($file) && preg_match('/^[a-zA-Z0-9_-]{1,120}\.png$/D', $file) &&
            is_array($entry) && is_string($entry['sha256'] ?? null) &&
            preg_match('/^[a-f0-9]{64}$/D', $entry['sha256'])) {
            $files[$entry['sha256']] = $file;
        }
    }
    if (!$files) throw new RuntimeException('Empty background manifest');
    return $files;
}

function cacheImage(string $name, string $digest): bool
{
    $source = tmpfile();
    if (!$source) return false;
    $path = stream_get_meta_data($source)['uri'];
    $request = curl_init('https://download.osmiumremote.org/bg/'.$name);
    curl_setopt_array($request, [
        CURLOPT_FOLLOWLOCATION => false,
        CURLOPT_PROTOCOLS => CURLPROTO_HTTPS,
        CURLOPT_SSL_VERIFYPEER => true,
        CURLOPT_SSL_VERIFYHOST => 2,
        CURLOPT_CONNECTTIMEOUT => 3,
        CURLOPT_TIMEOUT => 12,
        CURLOPT_FAILONERROR => true,
        CURLOPT_MAXFILESIZE => MAX_IMAGE_BYTES,
        CURLOPT_WRITEFUNCTION => static function ($handle, $bytes) use ($source) {
            if (ftell($source) + strlen($bytes) > MAX_IMAGE_BYTES) return 0;
            return fwrite($source, $bytes);
        }
    ]);
    if (!curl_exec($request) || curl_getinfo($request, CURLINFO_RESPONSE_CODE) !== 200 ||
        !fflush($source) || !hash_equals($digest, hash_file('sha256', $path))) return false;
    $meta = getimagesize($path);
    if (!$meta || $meta[2] !== IMAGETYPE_PNG || min($meta[0], $meta[1]) < 1 ||
        max($meta[0], $meta[1]) > 16384 || $meta[0] * $meta[1] > MAX_IMAGE_PIXELS) return false;
    $image = imagecreatefrompng($path);
    if (!$image) return false;
    fclose($source);
    $scale = min(1, 1920 / max($meta[0], $meta[1]));
    $width = max(1, (int) round($meta[0] * $scale));
    $height = max(1, (int) round($meta[1] * $scale));
    $output = imagecreatetruecolor($width, $height);
    if (!$output || !imagecopyresampled($output, $image, 0, 0, 0, 0, $width, $height, $meta[0], $meta[1])) return false;
    unset($image);
    $target = '/cache/'.$digest.'.webp';
    $part = '/cache/pending.webp.tmp';
    try {
        if (!imagewebp($output, $part, 83) || !is_file($part) || filesize($part) < 32 ||
            filesize($part) > 2097152 || (getimagesize($part)[2] ?? null) !== IMAGETYPE_WEBP) return false;
        return rename($part, $target);
    } finally {
        if (is_file($part)) unlink($part);
    }
}

function serveImage(string $digest): void
{
    $file = '/cache/'.$digest.'.webp';
    header('Content-Type: image/webp');
    header('Content-Length: '.filesize($file));
    readfile($file);
}

function respondBackground(): void
{
    if (!in_array($_SERVER['REQUEST_METHOD'] ?? '', ['HEAD', 'GET'], true)) {
        http_response_code(405);
        return;
    }
    $files = backgrounds();
    $ids = array_keys($files);
    $id = $ids[random_int(0, count($ids) - 1)];
    if (is_file('/cache/'.$id.'.webp')) {
        serveImage($id);
        return;
    }
    $ready = [];
    foreach (glob('/cache/*.webp') ?: [] as $path) {
        $digest = basename($path, '.webp');
        if (isset($files[$digest]) && !is_link($path)) $ready[] = $digest;
    }
    $lock = fopen('/cache/.lock', 'c+');
    $canFetch = $lock && flock($lock, LOCK_EX | LOCK_NB) && (int) fgets($lock) <= time();
    if ($canFetch) {
        rewind($lock);
        fwrite($lock, (string) (time() + 8));
        fflush($lock);
    }
    if ($ready) {
        serveImage($ready[random_int(0, count($ready) - 1)]);
        fastcgi_finish_request();
        if ($canFetch && !cacheImage($files[$id], $id)) error_log('Background refresh failed');
        return;
    }
    if ($canFetch && cacheImage($files[$id], $id)) {
        serveImage($id);
        return;
    }
    http_response_code(503);
}

umask(0077);
header('Cache-Control: private, no-store, max-age=0');
header('X-Content-Type-Options: nosniff');
header('Cross-Origin-Resource-Policy: same-origin');
header("Content-Security-Policy: default-src 'none'; sandbox");
try {
    respondBackground();
} catch (Throwable $error) {
    if (!headers_sent()) http_response_code(503);
    error_log('Background failure: '.get_class($error));
}
