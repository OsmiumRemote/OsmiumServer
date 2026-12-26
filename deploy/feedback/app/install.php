<?php
declare(strict_types=1);

require '/forum/vendor/autoload.php';

$site = Flarum\Foundation\Site::fromPaths([
    'base' => '/data',
    'storage' => '/data/storage',
    'public' => '/data/public',
    'vendor' => '/forum/vendor'
]);
(new Flarum\Console\Server($site))->listen();
