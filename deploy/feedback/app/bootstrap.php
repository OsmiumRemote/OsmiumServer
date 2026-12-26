<?php
declare(strict_types=1);

use Illuminate\Database\ConnectionInterface;

chdir('/data');
require_once '/forum/vendor/autoload.php';
$site = Flarum\Foundation\Site::fromPaths([
    'base' => '/forum',
    'storage' => '/data/storage',
    'public' => '/data/public',
    'vendor' => '/forum/vendor'
]);
if (!$site instanceof Flarum\Foundation\InstalledSite) {
    throw new RuntimeException('Flarum not installed');
}
$container = $site->bootApp()->getContainer();
$db = $container->make(ConnectionInterface::class);
$db->statement('PRAGMA busy_timeout=5000');
$db->statement('PRAGMA foreign_keys=ON');
require_once __DIR__.'/Bridge.php';
require_once __DIR__.'/Forum.php';
