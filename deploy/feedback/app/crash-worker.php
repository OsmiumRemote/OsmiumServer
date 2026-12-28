<?php
declare(strict_types=1);

if (PHP_SAPI !== 'cli') exit(1);
umask(0077);
require_once __DIR__.'/Bridge.php';
require_once __DIR__.'/CrashReports.php';

$reports = new CrashReports(new Bridge());
$lock = fopen('/data/diagnostics/worker.lock','c');
if (!$lock || !flock($lock, LOCK_EX|LOCK_NB)) exit(1);
$lastCheck = 0;
$errors = 0;
while (true) {
    touch('/tmp/diagnostic-pulse');
    try {
        if (time() >= $lastCheck+60) {
            $reports->maintain();
            $lastCheck=time();
        }
        $removed=$reports->removeNext();
        $moved=$reports->moveNext();
        if ($errors && ($moved || $removed)) {
            error_log('Diagnostics storage connection recovered');
            $errors = 0;
        }
        usleep($removed || $moved ? 125000 : 2500000);
    } catch (Throwable $error) {
        if (!$errors || $errors % 15 === 0)
            error_log('Diagnostics transfer deferred: '.get_class($error).' '.basename($error->getFile()).':'.$error->getLine());
        sleep(min(45, 3 << min(4,$errors++)));
    }
}
