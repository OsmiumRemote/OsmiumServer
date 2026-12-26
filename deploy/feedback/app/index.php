<?php
declare(strict_types=1);

use Flarum\Api\Client;

const ORIGIN = 'https://feedback.osmium.org.cn';

function respond(array $value, int $status = 200): never
{
    header('Content-Type: application/json; charset=UTF-8');
    http_response_code($status);
    echo json_encode($value, JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

header('Cache-Control: private, no-store, max-age=0');
header('Referrer-Policy: no-referrer');
header('X-Content-Type-Options: nosniff');
header('Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=()');
header('X-Frame-Options: DENY');
header("Content-Security-Policy: default-src 'none'; frame-ancestors 'none'; style-src 'self'; script-src 'self'; font-src 'self'; connect-src 'self'; img-src 'self' data:; frame-src 'self'; base-uri 'none'; form-action 'self'; object-src 'none'");
$method = $_SERVER['REQUEST_METHOD'];
$path = explode('?', $_SERVER['REQUEST_URI'], 2)[0];

if (in_array($method, ['HEAD','GET'], true)) {
    $files = ['/app.js' => 'application/javascript', '/style.css' => 'text/css', '/logo.png' => 'image/png', '/challenge.js' => 'application/javascript'];
    $theme = [
        '/triangles.svg' => 'image/svg+xml', '/triangles-dark.svg' => 'image/svg+xml',
        '/sky.webp' => 'image/webp', '/sky-dark.webp' => 'image/webp', '/guide.webp' => 'image/webp',
        '/blueaka.css' => 'text/css', '/THEME-LICENSES' => 'text/plain'
    ];
    if (preg_match('~^/Blueaka_Bold-[a-f0-9]{16}\.woff2$~D', $path) && is_file(__DIR__.$path)) {
        $theme[$path] = 'font/woff2';
    }
    if (isset($theme[$path])) {
        header('Cache-Control: public, max-age=86400');
        header('Content-Type: '.$theme[$path]);
        if ($theme[$path] === 'image/svg+xml') {
            header("Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; sandbox");
        }
        readfile(__DIR__.$path);
        exit;
    }
    if (isset($files[$path])) {
        header('Content-Type: '.$files[$path]);
        readfile(__DIR__.$path);
        exit;
    }
    if ($path === '/challenge') {
        header_remove('X-Frame-Options');
        $gt = 'https://*.geetest.com https://*.geevisit.com https://*.gsensebot.com';
        header("Content-Security-Policy: default-src 'none'; frame-ancestors 'self'; script-src ".ORIGIN." $gt; style-src 'unsafe-inline' $gt; connect-src $gt; img-src data: blob: $gt; font-src data: $gt; frame-src $gt; media-src $gt; object-src 'none'; base-uri 'none'; form-action 'none'; sandbox allow-scripts allow-forms");
        header('Content-Type: text/html; charset=utf-8');
        readfile(__DIR__.'/challenge.html');
        exit;
    }
    if (preg_match('~^/(?:new|mine|following|d/[1-9][0-9]{0,11})?$~D', $path)) {
        header('Content-Type: text/html; charset=utf-8');
        readfile(__DIR__.'/index.html');
        exit;
    }
}
if (!str_starts_with($path, '/feedback/')) respond(['error' => 'missing'], 404);
if (!in_array($method, ['GET','POST'], true)) respond(['error' => 'method'], 405);
if ($method === 'POST' && (($_SERVER['HTTP_ORIGIN'] ?? '') !== ORIGIN ||
    strtolower(trim(explode(';', $_SERVER['CONTENT_TYPE'] ?? '')[0])) !== 'application/json' ||
    ($_SERVER['HTTP_X_FEEDBACK_REQUEST'] ?? '') !== '1')) respond(['error' => 'csrf'], 403);

try {
    require __DIR__.'/bootstrap.php';
    $forum = new Forum($db, $container->make(Client::class), new Bridge());
    if ($path === '/feedback/health' && $method === 'GET') {
        $enabled = $db->table('settings')->where('key','allow_sign_up')->value('value');
        respond(['ok' => $enabled === '0'], $enabled === '0' ? 200 : 503);
    }
    $forum->authenticate();
    if ($method === 'GET') {
        if ($path === '/feedback/session') respond($forum->sessionInfo());
        if ($path === '/feedback/topics') respond($forum->listing($_GET));
        if (preg_match('~^/feedback/topics/([1-9][0-9]{0,11})(/logs)?$~D', $path, $parts)) {
            $id = (int) $parts[1];
            if (!isset($parts[2])) respond($forum->topic($id, $_GET));
            $post = isset($_GET['post']) ? filter_var($_GET['post'], FILTER_VALIDATE_INT) : null;
            if ($post !== null && $post < 1) throw new FeedbackError(422, 'invalid');
            respond($forum->diagnostics($id, $post));
        }
        respond(['error' => 'missing'], 404);
    }
    $body = file_get_contents('php://input', false, null, 0, 49153);
    if (strlen($body) > 49152) throw new FeedbackError(413, 'limit');
    try {
        $payload = json_decode($body, true, 12, JSON_THROW_ON_ERROR);
    } catch (JsonException) {
        throw new FeedbackError(400, 'invalid');
    }
    if (!is_array($payload)) throw new FeedbackError(400, 'invalid');
    if ($path === '/feedback/session') {
        $forum->redeem($payload);
        respond(['ok' => true]);
    }
    respond($forum->write($path, $payload));
} catch (FeedbackError $error) {
    respond(['error' => $error->getMessage()], $error->status);
} catch (Throwable $error) {
    error_log('Feedback request failed: '.get_class($error).' '.basename($error->getFile()).':'.$error->getLine());
    respond(['error' => 'unavailable'], 503);
}
