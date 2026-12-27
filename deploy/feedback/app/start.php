<?php
declare(strict_types=1);

umask(0077);
chdir('/data');
if (($argv[1] ?? '') === 'worker') {
    require __DIR__.'/worker.php';
    exit;
}
if (($argv[1] ?? '') === 'media') {
    require __DIR__.'/media-worker.php';
    exit;
}
if (!is_file('/data/config.php')) {
    if (is_file('forum.sqlite')) {
        throw new RuntimeException('Existing Flarum database has no configuration');
    }
    foreach (['public/assets', 'storage/cache', 'storage/formatter', 'storage/logs', 'storage/sessions', 'storage/tmp', 'storage/views'] as $path) {
        if (!is_dir($path) && !mkdir($path, 0700, true)) {
            throw new RuntimeException('Cannot prepare storage');
        }
    }
    $file = tempnam('/tmp', 'init-');
    try {
        file_put_contents($file, json_encode([
            'baseUrl' => 'https://feedback.osmium.org.cn',
            'databaseConfiguration' => ['driver' => 'sqlite', 'database' => 'forum.sqlite'],
            'adminUser' => ['username' => 'bootstrap', 'email' => 'bootstrap@osmium.invalid', 'password' => bin2hex(random_bytes(28))],
            'extensions' => 'flarum-lang-english',
            'settings' => [
                'forum_title' => 'Osmium反馈社区',
                'allow_sign_up' => '0',
                'allow_post_editing' => '0',
                'allow_hide_own_posts' => '0',
                'mail_driver' => 'log'
            ]
        ], JSON_THROW_ON_ERROR));
        $process = proc_open(['php', __DIR__.'/install.php', 'install', '--no-interaction', '--file', $file],
            [STDIN, STDOUT, STDERR], $pipes);
        if (!$process || proc_close($process) !== 0) {
            throw new RuntimeException('Unable to install Flarum');
        }
    } finally {
        unlink($file);
    }
}
require __DIR__.'/bootstrap.php';
$db->getPdo()->exec(file_get_contents(__DIR__.'/schema.sql'));
$db->statement("INSERT OR IGNORE INTO feedback_git_origins(id,topic,owner,first_post,created,started,number,remote_id)
    SELECT l.id,l.topic,d.user_id,d.first_post_id,l.created,l.created,l.number,l.remote_id
    FROM feedback_git_links l JOIN discussions d ON d.id=l.topic
    WHERE l.kind='issue' AND l.automatic=1 AND d.user_id=l.actor AND d.first_post_id IS NOT NULL");
if (!is_dir('/data/wiki') && !mkdir('/data/wiki', 0700)) throw new RuntimeException('Document storage unavailable');
(new WikiStore())->install();
if (!$db->table('feedback_sync')->where('key', 'indexed')->exists()) {
    $db->transaction(function () use ($db) {
        $topics = $db->table('feedback_topics as f')->join('discussions as d', 'd.id', '=', 'f.topic')
            ->select('f.topic', 'd.title', 'd.first_post_id')->orderBy('f.topic')->cursor();
        foreach ($topics as $topic) {
            $post = Flarum\Post\CommentPost::find($topic->first_post_id);
            if ($post) $db->table('feedback_search')->insertOrIgnore([
                'rowid' => $topic->topic, 'title' => $topic->title, 'body' => $post->content
            ]);
        }
        $db->table('feedback_sync')->insert(['key' => 'indexed', 'value' => time()]);
    }, 3);
}
$db->table('settings')->updateOrInsert(['key' => 'allow_sign_up'], ['value' => '0']);
$db->table('users')->where('id', 1)->update(['password' => '']);
$db->table('group_user')->where('user_id', 1)->delete();
if (($argv[1] ?? '') === 'setup') {
    exit;
}
pcntl_exec('/usr/sbin/php-fpm8.3', ['-F', '-y', __DIR__.'/fpm.conf']);
throw new RuntimeException('FPM not available');
