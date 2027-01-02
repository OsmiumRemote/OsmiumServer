<?php
declare(strict_types=1);

use Flarum\Api\Client;

require_once __DIR__.'/FeedbackCache.php';

const ORIGIN = 'https://feedback.osmium.org.cn';

function sendJson(string $json, int $status = 200): never
{
    header('Content-Type: application/json; charset=UTF-8');
    http_response_code($status);
    echo $json;
    exit;
}

function respond(array $value, int $status = 200, ?FeedbackCache $cache = null): never
{
    $json = json_encode($value, JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    $cache?->store($json);
    sendJson($json, $status);
}

function feedbackScriptNotice(): string
{
    $labels = [
        'de-DE' => 'Aktivieren Sie JavaScript, um die Feedback-Community zu nutzen.',
        'en-US' => 'Enable JavaScript to use the feedback community.',
        'es-ES' => 'Activa JavaScript para participar en la comunidad.',
        'es-MX' => 'Habilita JavaScript para usar la comunidad de comentarios.',
        'fr-FR' => 'Activez JavaScript pour accéder au forum.',
        'hi-IN' => 'फ़ीडबैक समुदाय का इस्तेमाल करने के लिए JavaScript चालू करें।',
        'id-ID' => 'Aktifkan JavaScript untuk menggunakan forum masukan.',
        'it-IT' => 'Attiva JavaScript per usare il forum.',
        'ja-JP' => 'フィードバックコミュニティを利用するにはJavaScriptを有効にしてください。',
        'ko-KR' => '피드백 커뮤니티를 이용하려면 JavaScript를 켜세요.',
        'pt-BR' => 'Ative o JavaScript para usar a comunidade de feedback.',
        'ru-RU' => 'Чтобы пользоваться форумом, включите JavaScript.',
        'zh-CN' => '请开启JavaScript后使用反馈社区。',
        'zh-HK' => '請啟用JavaScript以使用意見反饋社群。',
        'zh-TW' => '請啟用JavaScript以使用意見回饋社群。'
    ];
    $best = 'zh-CN';
    $quality = 0;
    $header = substr($_SERVER['HTTP_ACCEPT_LANGUAGE'] ?? '', 0, 1024);
    foreach (explode(',', $header) as $item) {
        if (!preg_match('/^\s*([a-z]{2})(?:-[A-Z]{4})?(?:-([a-z]{2}|419))?\s*(?:;\s*q=(0(?:\.\d{1,3})?|1(?:\.0{1,3})?))?\s*$/iD', $item, $match)) continue;
        $weight = (float)($match[3] ?? 1);
        if ($weight <= $quality) continue;
        $language = strtolower($match[1]);
        $region = strtoupper($match[2] ?? '');
        $tag = match ($language) {
            'zh' => stripos($item, 'Hans') !== false ? 'zh-CN' : (in_array($region, ['HK','MO'], true)
                ? 'zh-HK' : ($region === 'TW' || stripos($item, 'Hant') !== false ? 'zh-TW' : 'zh-CN')),
            'es' => in_array($region, ['419','AR','BO','BZ','CL','CO','CR','CU','DO','EC','GT','HN','MX','NI','PA','PE','PR','PY','SV','US','UY','VE'], true) ? 'es-MX' : 'es-ES',
            default => $language.'-'.$region
        };
        if (!isset($labels[$tag])) {
            foreach ($labels as $key => $_) {
                if (str_starts_with($key, $language.'-')) { $tag = $key; break; }
            }
        }
        if (isset($labels[$tag])) {
            $best = $tag;
            $quality = $weight;
        }
    }
    return htmlspecialchars($labels[$best], ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
}

header('Cache-Control: private, no-store, max-age=0');
header('Referrer-Policy: no-referrer');
header('X-Content-Type-Options: nosniff');
header('Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=()');
header('X-Frame-Options: DENY');
$method = $_SERVER['REQUEST_METHOD'];
$path = explode('?', $_SERVER['REQUEST_URI'], 2)[0];
$translations = preg_match('~^/d/[1-9][0-9]{0,11}$~D',$path) ? ' https://translate.googleapis.com https://api.mymemory.translated.net' : '';
$uploads = $translations ? ' https://github.com/user-attachments/ https://github.com/OsmiumRemote/Osmium/assets/ https://github.com/OsmiumRemote/Osmium/files/ https://user-images.githubusercontent.com https://private-user-images.githubusercontent.com https://github-production-user-asset-6210df.s3.amazonaws.com https://objects.githubusercontent.com' : '';
header("Content-Security-Policy: default-src 'none'; frame-ancestors 'none'; style-src 'self'; script-src 'self'; font-src 'self'; connect-src 'self'".$translations."; img-src 'self' data: blob:".$uploads."; frame-src 'self'; base-uri 'none'; form-action 'self'; object-src 'none'");

if ($path === '/plugins' || $path === '/plugins/' || str_starts_with($path, '/plugins/') ||
    str_starts_with($path, '/feedback/plugins/')) {
    require_once __DIR__.'/plugin-routes.php';
}

if (in_array($method, ['HEAD','GET'], true)) {
    if ($path === '/osmium-ui.js' || preg_match('~^/osmium-ui/(?:de-DE|en-US|es-ES|es-MX|fr-FR|hi-IN|id-ID|it-IT|ja-JP|ko-KR|pt-BR|ru-RU|zh-CN|zh-HK|zh-TW)\.js$~D', $path)) {
        header('Content-Type: text/javascript; charset=utf-8');
        readfile(__DIR__.$path);
        exit;
    }
    if ($path === '/client') {
        header("Content-Security-Policy: default-src 'none'; frame-ancestors 'none'; script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'");
        header('Content-Type: text/html; charset=utf-8');
        readfile(__DIR__.'/client.html');
        exit;
    }
    if ($path === '/docs') {
        header('Location: /docs/', true, 308);
        exit;
    }
    if (str_starts_with($path, '/docs/')) {
        require __DIR__.'/docs-static.php';
    }
    $files = ['/theme.js' => 'application/javascript', '/app.js' => 'application/javascript', '/style.css' => 'text/css',
        '/client.js' => 'application/javascript', '/scrollbars.css'=>'text/css', '/community-tools.css'=>'text/css',
        '/pagination.js'=>'application/javascript','/translate.js'=>'application/javascript','/github-md.js'=>'application/javascript',
        '/selection.js'=>'application/javascript', '/files.js'=>'application/javascript', '/files.css'=>'text/css',
        '/credits.css'=>'text/css', '/credits.js'=>'application/javascript', '/aliyun.png'=>'image/png',
        '/tracking.js' => 'application/javascript', '/tracking.css' => 'text/css',
        '/replies.js' => 'application/javascript', '/replies.css' => 'text/css',
        '/skeleton.css' => 'text/css', '/community.js' => 'application/javascript', '/references.js' => 'application/javascript',
        '/effects.js' => 'application/javascript', '/elements.js' => 'application/javascript', '/media.js' => 'application/javascript', '/github.svg' => 'image/svg+xml',
        '/logo.png' => 'image/png', '/challenge.js' => 'application/javascript'];
    $theme = [
        '/markdown-it-15.2.1.js'=>'application/javascript','/dompurify-3.5.2.js'=>'application/javascript',
        '/sky.webp' => 'image/webp', '/sky-dark.webp' => 'image/webp', '/guide.webp' => 'image/webp',
        '/blueaka.css' => 'text/css', '/THEME-LICENSES' => 'text/plain', '/EFFECT-LICENSES' => 'text/plain',
        '/ba-click-fx-1.3.15.js' => 'application/javascript'
    ];
    if (preg_match('~^/Blueaka_Bold-[a-f0-9]{16}\.woff2$~D', $path) && is_file(__DIR__.$path)) {
        $theme[$path] = 'font/woff2';
        header('Access-Control-Allow-Origin: *');
    }
    if (isset($theme[$path])) {
        header('Cache-Control: public, max-age=86400');
        header('Content-Type: '.$theme[$path]);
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
        header("Content-Security-Policy: default-src 'none'; frame-ancestors 'self'; script-src ".ORIGIN." $gt; style-src 'unsafe-inline' ".ORIGIN." $gt; connect-src $gt; img-src data: blob: $gt; font-src data: ".ORIGIN." $gt; frame-src $gt; media-src $gt; object-src 'none'; base-uri 'none'; form-action 'none'; sandbox allow-scripts allow-forms");
        header('Content-Type: text/html; charset=utf-8');
        readfile(__DIR__.'/challenge.html');
        exit;
    }
    if (preg_match('~^/(?:new|suggest|featured|mine|following|mentions|moderation|d/[1-9][0-9]{0,11})?$~D', $path)) {
        header('Content-Type: text/html; charset=utf-8');
        require_once __DIR__.'/skeleton.php';
        echo str_replace(['WALLPAPER_ID', 'PAGE_SKELETON', 'ENABLE_FORUM_SCRIPT'],
            [bin2hex(random_bytes(8)), feedbackSkeleton($path), feedbackScriptNotice()],
            file_get_contents(__DIR__.'/index.html'));
        exit;
    }
}
$crashPanel = in_array($path, ['/crashes','/crashes/','/crashes/app.js','/crashes/app.css'], true);
if ($path === '/feedback/crashes/ingest') {
    require_once __DIR__.'/Bridge.php';
    require_once __DIR__.'/CrashReports.php';
    CrashReports::receive($method);
}
if (!$crashPanel && !str_starts_with($path, '/feedback/')) respond(['error' => 'missing'], 404);
if ($method==='GET' && $path==='/feedback/github/revision') respond(['revision'=>FeedbackCache::githubRevision()]);
if (!in_array($method, ['GET','POST'], true)) respond(['error' => 'method'], 405);
if ($path === '/feedback/github/webhook') {
    if ($method!=='POST' || $_COOKIE || strtolower(trim(explode(';',$_SERVER['CONTENT_TYPE'] ?? '')[0]))!=='application/json') {
        respond(['error'=>'denied'],403);
    }
    try {
        $signature = $_SERVER['HTTP_X_HUB_SIGNATURE_256'] ?? '';
        $delivery = $_SERVER['HTTP_X_GITHUB_DELIVERY'] ?? '';
        $event = $_SERVER['HTTP_X_GITHUB_EVENT'] ?? '';
        if (!preg_match('/^sha256=[a-f0-9]{64}$/D',$signature) ||
            !preg_match('/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/Di',$delivery) ||
            !in_array($event,['ping','issues','issue_comment','pull_request'],true)) respond(['error'=>'denied'],403);
        $body = file_get_contents('php://input',false,null,0,2097153);
        if (!is_string($body) || strlen($body)>2097152) respond(['error'=>'limit'],413);
        $secret = trim((string)@file_get_contents('/bridge/github-webhook.key'));
        if (!preg_match('/^[a-f0-9]{96}$/D',$secret) || !hash_equals('sha256='.hash_hmac('sha256',$body,$secret),$signature)) {
            respond(['error'=>'denied'],403);
        }
        unset($secret);
        $data = json_decode($body,true,64,JSON_THROW_ON_ERROR);
        $repo = $data['repository'] ?? [];
        if (($repo['id'] ?? null)!==1466886638 || ($repo['owner']['id'] ?? null)!==359910785 ||
            ($repo['full_name'] ?? null)!=='OsmiumRemote/Osmium' || ($repo['private'] ?? true)!==false ||
            ($event==='ping' && !isset($data['zen'])) || ($event==='issue_comment')!==isset($data['comment']) ||
            ($event==='pull_request')!==isset($data['pull_request'])) {
            respond(['error'=>'denied'],403);
        }
        require __DIR__.'/bootstrap.php';
        require_once __DIR__.'/GithubWorkflow.php';
        $changed = (new GithubWorkflow($db))->webhook($event,strtolower($delivery),hash('sha256',$body),$data);
        if ($changed && $event!=='ping') {
            FeedbackCache::invalidate();
            FeedbackCache::githubChanged();
        }
        respond(['ok'=>true]);
    } catch (FeedbackError $error) {
        respond(['error'=>$error->getMessage()],$error->status);
    } catch (Throwable $error) {
        error_log('Feedback webhook failed: '.get_class($error).' '.basename($error->getFile()).':'.$error->getLine());
        respond(['error'=>'unavailable'],503);
    }
}
if ($path === '/feedback/github/workflow') {
    if ($method !== 'POST' || ($_SERVER['HTTP_ORIGIN'] ?? '') !== '' || $_COOKIE ||
        strtolower(trim(explode(';', $_SERVER['CONTENT_TYPE'] ?? '')[0])) !== 'application/json') respond(['error'=>'denied'],403);
    try {
        require_once __DIR__.'/Bridge.php';
        require_once __DIR__.'/GithubActionAuth.php';
        $body = file_get_contents('php://input',false,null,0,49153);
        if (!is_string($body) || strlen($body)>49152) respond(['error'=>'limit'],413);
        [$message,$token,$expires] = GithubActionAuth::verify($body);
        require __DIR__.'/bootstrap.php';
        require_once __DIR__.'/GithubWorkflow.php';
        respond((new GithubWorkflow($db))->handle($message,$token,$expires));
    } catch (FeedbackError $error) {
        respond(['error'=>$error->getMessage()], $error->status);
    } catch (Throwable $error) {
        error_log('Feedback synchronization failed: '.get_class($error).' '.basename($error->getFile()).':'.$error->getLine());
        respond(['error'=>'unavailable'],503);
    }
}
$upload = $method === 'POST' && $path === '/feedback/images';
$native = $method === 'POST' && $path === '/feedback/client-session';
$partUpload = $method === 'POST' && preg_match('~^/feedback/files/part/([a-f0-9]{32})/([0-9])$~D', $path, $filePart);
$contentType = ($native || $partUpload) ? 'application/octet-stream' : ($upload ? 'image/jpeg' : 'application/json');
if ($method === 'POST' && (($_SERVER['HTTP_ORIGIN'] ?? '') !== ORIGIN ||
    strtolower(trim(explode(';', $_SERVER['CONTENT_TYPE'] ?? '')[0])) !== $contentType ||
    ($_SERVER['HTTP_X_FEEDBACK_REQUEST'] ?? '') !== '1')) respond(['error' => 'csrf'], 403);
if ($native && (int) ($_SERVER['CONTENT_LENGTH'] ?? 0) > 10000000) respond(['error' => 'limit'], 413);

try {
    $view = $method === 'GET' && preg_match('~^/feedback/topics(?:/[1-9][0-9]{0,11})?$~D', $path);
    $cache = null;
    if ($view && !$_COOKIE) {
        $cache = new FeedbackCache('guest', $path, $_GET);
        if (($cached = $cache->read()) !== null) sendJson($cached);
    }
    require __DIR__.'/bootstrap.php';
    $bridge = new Bridge();
    $forum = new Forum($db, $container->make(Client::class), $bridge);
    if ($path === '/feedback/health' && $method === 'GET') {
        $enabled = $db->table('settings')->where('key','allow_sign_up')->value('value');
        respond(['ok' => $enabled === '0'], $enabled === '0' ? 200 : 503);
    }
    $forum->authenticate($method === 'GET' && $path === '/feedback/session',
        $native || ($method === 'POST' && $path === '/feedback/session'));
    if ($crashPanel || str_starts_with($path, '/feedback/crashes/')) {
        $admin = $forum->crashAdministrator();
        header('Cache-Control: private, no-store, max-age=0, must-revalidate');
        header('Vary: Cookie');
        header('X-Robots-Tag: noindex, nofollow, noarchive');
        if ($crashPanel) {
            if ($method !== 'GET') throw new FeedbackError(405, 'method');
            header("Content-Security-Policy: default-src 'none'; frame-ancestors 'none'; style-src 'self'; script-src 'self'; font-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; object-src 'none'");
            if ($path === '/crashes/app.js' || $path === '/crashes/app.css') {
                $js = $path === '/crashes/app.js';
                header('Content-Type: '.($js ? 'application/javascript' : 'text/css').'; charset=utf-8');
                readfile(__DIR__.($js ? '/crashes.js' : '/crashes.css'));
            } else {
                header('Content-Type: text/html; charset=utf-8');
                echo str_replace('CRASH_CSRF', htmlspecialchars($admin['csrf'], ENT_QUOTES, 'UTF-8'), file_get_contents(__DIR__.'/crashes.html'));
            }
            exit;
        }
        require_once __DIR__.'/CrashReports.php';
        if ($method !== 'POST') throw new FeedbackError(405, 'method');
        $forum->validateWrite($_SERVER['HTTP_X_CSRF_TOKEN'] ?? '');
        $reports = new CrashReports($bridge);
        if ($path === '/feedback/crashes/issues') respond($reports->listing());
        if ($path === '/feedback/crashes/detail') respond($reports->detail($admin['id']));
        if ($path === '/feedback/crashes/status') respond($reports->changeStatus($admin['id']));
        throw new FeedbackError(404, 'missing');
    }
    if ($native) {
        $forum->redeem(['ticket' => $_SERVER['HTTP_X_FEEDBACK_TICKET'] ?? ''], true);
        respond(['ok' => true]);
    }
    if ($method === 'GET' && preg_match('~^/feedback/images/([0-9a-f]{32})$~D', $path, $parts)) {
        $forum->serveImage($parts[1]);
    }
    if ($partUpload) respond($forum->uploadFilePart($_SERVER['HTTP_X_CSRF_TOKEN'] ?? '', $filePart[1], (int) $filePart[2]));
    if ($method === 'GET' && preg_match('~^/feedback/files/download/([a-f0-9]{32})/([a-f0-9]{64})$~D', $path, $fileDownload)) {
        $forum->serveFile($fileDownload[1], $fileDownload[2]);
    }
    if ($upload) respond($forum->uploadImage($_SERVER['HTTP_X_CSRF_TOKEN'] ?? ''));
    if ($method === 'GET') {
        if ($path === '/feedback/session') respond($forum->sessionInfo(($_GET['docs'] ?? '') === '1'));
        if ($path === '/feedback/moderation') respond($forum->suspensions($_GET));
        if ($path === '/feedback/mentions') respond($forum->mentionInbox($_GET));
        if ($path === '/feedback/docs') respond($forum->documentIndex($_GET));
        if ($path === '/feedback/docs/changes') respond($forum->proposals($_GET));
        if ($path === '/feedback/docs/notes') respond($forum->documentNotes($_GET));
        if ($path === '/feedback/docs/sections') respond($forum->sectionRequests($_GET));
        if (preg_match('~^/feedback/topics/([1-9][0-9]{0,11})/github$~D',$path,$parts)) {
            respond($forum->githubThread((int)$parts[1],$_GET));
        }
        if (preg_match('~^/feedback/docs/page/([a-z0-9-]{1,64})(?:/(history|credits|references))?$~D', $path, $parts)) {
            respond(match ($parts[2] ?? '') {
                'credits' => $forum->documentCredits($parts[1], $_GET),
                'references' => $forum->documentRefs($parts[1], $_GET),
                'history' => $forum->documentHistory($parts[1], $_GET),
                default => $forum->document($parts[1], $_GET)
            });
        }
        if ($view && !$cache) {
            $cache = new FeedbackCache($forum->viewScope(), $path, $_GET);
            if (($cached = $cache->read()) !== null) sendJson($cached);
        }
        if ($path === '/feedback/topics') respond($forum->listing($_GET), 200, $cache);
        if (preg_match('~^/feedback/topics/([1-9][0-9]{0,11})(/logs)?$~D', $path, $parts)) {
            $id = (int) $parts[1];
            if (!isset($parts[2])) respond($forum->topic($id, $_GET), 200, $cache);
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
    if ($path === '/feedback/source') {
        $forum->validateWrite($_SERVER['HTTP_X_CSRF_TOKEN'] ?? '');
        $text = $forum->source($payload);
        header("Content-Security-Policy: default-src 'none'; frame-ancestors 'none'; sandbox");
        header('Content-Type: text/plain; charset=utf-8');
        echo $text;
        exit;
    }
    if ($path === '/feedback/session') {
        $forum->redeem($payload);
        respond(['ok' => true]);
    }
    $result = $forum->write($path, $payload);
    if (in_array($path,['/feedback/create','/feedback/reply','/feedback/progress','/feedback/suspend',
        '/feedback/delete-topic','/feedback/delete-reply','/feedback/reaction','/feedback/github/bind'],true)) {
        require_once __DIR__.'/GithubDispatch.php';
        GithubDispatch::signal($db,true);
    }
    if ($path === '/feedback/reaction') FeedbackCache::invalidate($payload['topic']);
    if ($path === '/feedback/github/bind') FeedbackCache::invalidate();
    if ($path==='/feedback/progress') FeedbackCache::githubChanged();
    if (in_array($path, ['/feedback/create', '/feedback/reply', '/feedback/delete-topic', '/feedback/delete-reply',
        '/feedback/progress', '/feedback/follow', '/feedback/feature', '/feedback/suspend'], true)) FeedbackCache::invalidate();
    respond($result);
} catch (FeedbackError $error) {
    respond(['error' => $error->getMessage()], $error->status);
} catch (Throwable $error) {
    error_log('Feedback request failed: '.get_class($error).' '.basename($error->getFile()).':'.$error->getLine());
    respond(['error' => 'unavailable'], 503);
}
