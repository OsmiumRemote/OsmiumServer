<?php
declare(strict_types=1);

if (!is_file('/data/forum.sqlite') || !is_file('/data/config.php')) exit(1);
if (($argv[1] ?? '') === 'media') {
    exit(is_file('/tmp/pulse') && filemtime('/tmp/pulse') >= time() - 190 ? 0 : 1);
}
if (($argv[1] ?? '') === 'worker') {
    exit(is_file('/tmp/pulse') && filemtime('/tmp/pulse') >= time() - 150 ? 0 : 1);
}
$socket = @stream_socket_client('unix:///ipc/forum.sock', $code, $reason, 2);
if (!$socket) exit(1);
fclose($socket);
$db = new PDO('sqlite:/data/forum.sqlite');
$db->exec('PRAGMA query_only=ON');
exit($db->query("SELECT value FROM settings WHERE key='allow_sign_up'")->fetchColumn() === '0' ? 0 : 1);
