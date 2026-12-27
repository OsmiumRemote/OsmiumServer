<?php
declare(strict_types=1);

use Illuminate\Database\ConnectionInterface;

require_once __DIR__.'/GithubTransport.php';

final class GithubDispatch
{
    private const TOKEN = '/run/wiki-credentials/feedback.token';
    private const SIGNAL = '/wiki/feedback-dispatch';
    private const URL = 'https://api.github.com/repos/OsmiumRemote/Osmium/actions/workflows/feedback-sync.yml/dispatches';

    public static function signal(ConnectionInterface $db, bool $fresh = false): void
    {
        try {
            $path = '/data'.self::SIGNAL;
            clearstatcache(true,$path);
            if (!$fresh && is_file($path) && filemtime($path)>time()-45) return;
            $ready = $db->selectOne("SELECT 1 FROM feedback_git_links l
                WHERE l.status IN ('queued','active') AND l.lease_until<=unixepoch() AND l.due<=unixepoch()
                AND (l.status='queued' OR EXISTS (SELECT 1 FROM feedback_git_outbox o WHERE o.link=l.id)
                    OR EXISTS (SELECT 1 FROM feedback_git_votes v WHERE v.link=l.id AND v.due<=unixepoch()))
                AND EXISTS (SELECT 1 FROM discussions d WHERE d.id=l.topic AND d.hidden_at IS NULL AND d.is_private=0
                    AND d.user_id NOT IN (SELECT user_id FROM feedback_suspensions))
                UNION ALL SELECT 1 FROM feedback_git_cleanup WHERE done IS NULL AND due<=unixepoch()
                    AND lease_until<=unixepoch()
                UNION ALL SELECT 1 FROM feedback_git_comment_cleanup WHERE done IS NULL AND due<=unixepoch()
                    AND lease_until<=unixepoch() LIMIT 1");
            if ($ready && !is_link($path)) file_put_contents($path,bin2hex(random_bytes(16)),LOCK_EX);
        } catch (Throwable) {
            error_log('GitHub queue notification deferred');
        }
    }

    private static function dispatch(string $token): int
    {
        if (!preg_match('/^github_pat_[a-zA-Z0-9_]{40,220}$/D',$token)) return 401;
        $request = GithubTransport::open(self::URL);
        curl_setopt_array($request,[
            CURLOPT_HTTPHEADER=>['Authorization: Bearer '.$token,'Content-Type: application/json','Accept: application/vnd.github+json'],
            CURLOPT_USERAGENT=>'Osmium-Feedback-Queue',CURLOPT_RETURNTRANSFER=>true,
            CURLOPT_POST=>true,CURLOPT_POSTFIELDS=>'{"ref":"master"}',CURLOPT_CONNECTTIMEOUT=>4,CURLOPT_TIMEOUT=>9,
            CURLOPT_MAXFILESIZE=>16384
        ]);
        if (curl_exec($request)===false) return 0;
        return (int)curl_getinfo($request,CURLINFO_RESPONSE_CODE);
    }

    public static function listen(int $parent): never
    {
        $last = '';
        $next = $failures = 0;
        while (posix_getppid()===$parent) {
            usleep(600000);
            clearstatcache();
            if ($next>time() || !is_readable(self::TOKEN) || !is_file(self::SIGNAL) || is_link(self::SIGNAL)) continue;
            $signal = @file_get_contents(self::SIGNAL,false,null,0,33);
            if ($signal===$last || !is_string($signal) || !preg_match('/^[0-9a-f]{32}$/D',$signal)) continue;
            try {
                $status = self::dispatch(trim((string)file_get_contents(self::TOKEN,false,null,0,256)));
            } catch (Throwable) {
                $status = 0;
            }
            if ($status===204 || $status===200) {
                $last = $signal;
                $next = time()+12;
                $failures = 0;
                touch('/tmp/feedback-dispatched');
            } else {
                $failures++;
                $next = time()+(in_array($status,[401,403,404],true) ? 120 : min(120,3*2**min(6,$failures)));
                if ($failures===1 || $failures%10===0) error_log('GitHub dispatch delayed, HTTP '.$status);
            }
        }
        exit;
    }
}
