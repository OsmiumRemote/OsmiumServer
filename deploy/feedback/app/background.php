<?php
declare(strict_types=1);

require_once __DIR__.'/ImageRotation.php';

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

function serveImage(string $digest, ImageRotation $rotation): void
{
    $file = '/cache/'.$digest.'.webp';
    if (!is_file($file) || is_link($file) || filesize($file) < 32) throw new RuntimeException('Unavailable image');
    if ($_SERVER['REQUEST_METHOD'] === 'GET') {
        setrawcookie('osmium_feedback_images', $rotation->after($digest), [
            'expires' => time() + 31536000,
            'path' => '/background',
            'secure' => true,
            'httponly' => true,
            'samesite' => 'Strict'
        ]);
    }
    header('Content-Type: image/webp');
    header('Content-Length: '.filesize($file));
    readfile($file);
}

function cachedImages(): array
{
    $cached = [];
    foreach (glob('/cache/*.webp') ?: [] as $path) {
        if (!is_link($path) && is_file($path)) $cached[] = basename($path, '.webp');
    }
    return $cached;
}

function respondBackground(): void
{
    if (!in_array($_SERVER['REQUEST_METHOD'] ?? '', ['HEAD', 'GET'], true)) {
        http_response_code(405);
        return;
    }
    $files = backgrounds();
    ksort($files, SORT_STRING);
    $rotation = new ImageRotation(array_keys($files), $_SERVER['WALLPAPER_HISTORY'] ?? '');
    $id = $rotation->choose();
    if (is_file('/cache/'.$id.'.webp')) {
        serveImage($id, $rotation);
        return;
    }
    $lock = fopen('/cache/.lock', 'c+');
    if (!$lock) throw new RuntimeException('Cannot lock cache');
    $deadline = microtime(true) + 6;
    do {
        $cached = $rotation->choose(cachedImages());
        $acquired = flock($lock, LOCK_EX | LOCK_NB);
        if ($cached !== null) {
            serveImage($cached, $rotation);
            fastcgi_finish_request();
            if (!$acquired || $_SERVER['REQUEST_METHOD'] === 'HEAD' || (int) fgets($lock) > time()) return;
            rewind($lock);
            fwrite($lock, (string) (time() + 8));
            fflush($lock);
            if (!is_file('/cache/'.$id.'.webp') && !cacheImage($files[$id], $id)) error_log('Background refresh failed');
            return;
        }
        if ($acquired) {
            if (is_file('/cache/'.$id.'.webp') || cacheImage($files[$id], $id)) {
                serveImage($id, $rotation);
                return;
            }
            break;
        }
        usleep(150000);
    } while (microtime(true) < $deadline);
    http_response_code(503);
}

umask(0077);
header('Cache-Control: private, no-store, max-age=0');
header('Vary: Cookie');
header('X-Content-Type-Options: nosniff');
header('Cross-Origin-Resource-Policy: same-origin');
header("Content-Security-Policy: default-src 'none'; sandbox");
try {
    respondBackground();
} catch (Throwable $error) {
    if (!headers_sent()) http_response_code(503);
    error_log('Background failure: '.get_class($error));
}
