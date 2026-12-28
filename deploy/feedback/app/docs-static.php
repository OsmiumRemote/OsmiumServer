<?php
declare(strict_types=1);

$folder = '/opt/feedback-docs';
if ($path === '/docs/') {
    $html = file_get_contents($folder.'/index.html');
    if (!$html) respond(['error' => 'unavailable'], 503);
    $nonce = base64_encode(random_bytes(24));
    header("Content-Security-Policy: default-src 'none'; frame-ancestors 'none'; script-src 'self' 'nonce-".$nonce."'; worker-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; connect-src 'self'; img-src 'self' https: data:; frame-src 'self'; base-uri 'none'; form-action 'self'; object-src 'none'");
    header('Content-Type: text/html; charset=utf-8');
    $html = str_replace(['<script>','</head>'],['<script nonce="'.$nonce.'">',
        '<link rel="stylesheet" href="/scrollbars.css"><link rel="stylesheet" href="/credits.css"><script type="module" src="/credits.js"></script></head>'],$html);
    echo withWallpaper($html);
    exit;
}
if ($path === '/docs/logo.png') {
    $file = __DIR__.'/logo.png';
    $type = 'image/png';
} elseif (preg_match('~^/docs/assets/([a-zA-Z0-9_.-]{1,160}\.(js|css|woff2|png|svg|webp))$~D', $path, $m)) {
    $file = $folder.'/assets/'.$m[1];
    if (!is_file($file) || is_link($file)) respond(['error' => 'missing'], 404);
    $type = match ($m[2]) {
        'js' => 'application/javascript', 'css' => 'text/css', 'svg' => 'image/svg+xml',
        'woff2' => 'font/woff2', 'png' => 'image/png', 'webp' => 'image/webp'
    };
} else {
    respond(['error' => 'missing'], 404);
}
header('Content-Type: '.$type);
header('Cache-Control: public, max-age=86400');
readfile($file);
exit;
