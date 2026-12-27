<?php
declare(strict_types=1);

use Illuminate\Database\ConnectionInterface;

require __DIR__.'/bootstrap.php';
require_once __DIR__.'/FeedbackCache.php';
require_once __DIR__.'/GithubWorkflow.php';
require_once __DIR__.'/GithubTransport.php';
require_once __DIR__.'/GithubProfiles.php';

final class GithubScanner
{
    private const ROOT = 'https://api.github.com/repos/'.GithubPublicText::REPOSITORY;
    private const FIELDS = ['id','number','user','body','title','state','created_at','updated_at','comments',
        'reactions','labels','url','html_url','repository_url','issue_url','closed_at','state_reason','assignees','sub_issues_summary','milestone'];
    private int $requests = 0;
    private int $available = 5000;
    private int $reset = 0;

    public function __construct(private readonly ConnectionInterface $db)
    {
    }

    public static function identity(): string
    {
        $raw = @file_get_contents('/run/catalogue/reader',false,null,0,2048);
        $auth = $raw ? json_decode($raw,true,4,JSON_THROW_ON_ERROR) : null;
        if (($auth['expires'] ?? 0)<time()+60 || !is_string($auth['token'] ?? null) ||
            !preg_match('/^[a-zA-Z0-9_.-]{30,1024}$/D',$auth['token'])) throw new RuntimeException('Identity unavailable',401);
        return $auth['token'];
    }

    private function read(string $path, bool $confirm = false): ?array
    {
        if ($this->available<3 && $this->reset>time()) throw new RuntimeException('Rate limited',429);
        $request = GithubTransport::open(self::ROOT.$path);
        curl_setopt_array($request,[
            CURLOPT_USERAGENT=>'Osmium-GitHub-Catalogue',
            CURLOPT_HTTPHEADER=>['Accept: application/vnd.github+json','Authorization: Bearer '.self::identity()],
            CURLOPT_RETURNTRANSFER=>true,CURLOPT_ENCODING=>'',CURLOPT_CONNECTTIMEOUT=>6,CURLOPT_TIMEOUT=>28,
            CURLOPT_MAXFILESIZE=>16777216,CURLOPT_HEADERFUNCTION=>function ($request,$line) {
                if (preg_match('/^x-ratelimit-(remaining|reset):\s*(\d+)/i',$line,$m)) {
                    if (strtolower($m[1])==='reset') $this->reset = (int)$m[2];
                    else $this->available = (int)$m[2];
                }
                return strlen($line);
            }
        ]);
        ++$this->requests;
        $data = curl_exec($request);
        $status = curl_getinfo($request,CURLINFO_RESPONSE_CODE);
        if ($data===false || strlen($data)>16777216) throw new RuntimeException('Transport unavailable',curl_errno($request));
        if ($confirm && in_array($status,[404,410],true)) return null;
        if ($status!==200) throw new RuntimeException('GitHub response',$status);
        $item = json_decode($data,true,64,JSON_THROW_ON_ERROR);
        if (!is_array($item)) throw new RuntimeException('Invalid response');
        return $item;
    }

    private function pages(string $path): Generator
    {
        $fields = array_flip(self::FIELDS);
        for ($page=1;;$page++) {
            touch('/tmp/catalogue-pulse');
            $rows = $this->read($path.'sort=created&direction=asc&per_page=100&page='.$page);
            if (!array_is_list($rows) || count($rows)>100) throw new RuntimeException('Invalid page');
            foreach ($rows as $row) {
                if (!is_array($row) || !isset($row['id'])) throw new RuntimeException('Invalid item');
                if (isset($row['pull_request'])) continue;
                $row['user'] = array_intersect_key($row['user'] ?? [],['id'=>true,'login'=>true]);
                yield array_intersect_key($row,$fields);
            }
            if (count($rows)<100) break;
        }
    }

    public function scan(): void
    {
        $stamp = time();
        $batch = bin2hex(random_bytes(16));
        $issues = $comments = $ids = [];
        foreach ($this->pages('/issues?state=all&') as $item) {
            $number = $item['number'] ?? null;
            if (!is_int($number) || $number<1 || isset($issues[$number]) || isset($ids[$item['id']])) {
                throw new RuntimeException('Inconsistent issue page');
            }
            $issues[$number] = $item;
            $ids[$item['id']] = true;
        }
        foreach ($this->pages('/issues/comments?') as $comment) {
            if (!str_starts_with($comment['issue_url'] ?? '',self::ROOT.'/issues/')) throw new RuntimeException('Invalid comment source');
            $number = (int)substr($comment['issue_url'],strlen(self::ROOT.'/issues/'));
            if (isset($issues[$number])) $comments[$number][$comment['id']] = $comment;
        }
        $confirmed = [];
        $missing = $this->db->table('feedback_git_absences')->where('first_seen','<',$stamp-120)->limit(8)->get();
        foreach ($missing as $candidate) {
            if (!isset($ids[$candidate->remote_id]) && $this->read('/issues/'.$candidate->number,true)===null) {
                $confirmed[$candidate->remote_id] = $candidate->number;
            }
        }
        $count = $deferred = 0;
        $workflow = new GithubWorkflow($this->db);
        foreach ($issues as $number=>$issue) {
            $thread = $comments[$number] ?? [];
            try {
                $this->db->transaction(fn () => $workflow->mirrorIssue($issue,$thread,$stamp,$batch),5);
            } catch (Throwable $error) {
                ++$deferred;
                if ($deferred<=3) {
                    $where = basename($error->getFile()).':'.$error->getLine();
                    foreach ($error->getTrace() as $call) {
                        if (dirname($call['file'] ?? '')!==__DIR__) continue;
                        $where = basename($call['file']).':'.$call['line'];
                        break;
                    }
                    error_log('GitHub issue '.$number.' deferred '.get_class($error).' '.(int)($error->errorInfo[1] ?? 0).' '.$where);
                }
                continue;
            }
            $count += count($thread);
        }
        if ($deferred) {
            FeedbackCache::invalidate();
            FeedbackCache::githubChanged();
            throw new RuntimeException('Partial catalogue',503);
        }
        $this->db->transaction(fn () => $workflow->finishCatalogue($ids,$stamp,$confirmed),5);
        $pulls = $this->db->table('feedback_git_links')->where('kind','pull')->whereNotNull('remote_id')
            ->where('status','active')->distinct()->pluck('number');
        foreach ($pulls as $number) {
            $pull = $this->read('/pulls/'.$number,true);
            if ($pull) $this->db->transaction(fn () => $workflow->mirrorPull($pull),3);
        }
        FeedbackCache::invalidate();
        FeedbackCache::githubChanged();
        printf("GitHub catalogue updated: %d issues, %d comments, %d requests, %d remaining.\n",
            count($ids),$count,$this->requests,$this->available);
    }

    public function delay(int $errors, int $started): int
    {
        if ($this->available<max(5,$this->requests+2)) return max(90,$this->reset-time()+30);
        return $errors ? min(300,20*2**min(4,$errors-1)) : max(1,300-(time()-$started));
    }
}

umask(0077);
$lock = fopen('/ipc/github-catalogue.lock','c');
if (!$lock || !flock($lock,LOCK_EX|LOCK_NB)) throw new RuntimeException('Catalogue already running');
$errors = 0;
$profiles = new GithubProfiles($db);
do {
    touch('/tmp/catalogue-pulse');
    $started = time();
    $scanner = new GithubScanner($db);
    try {
        $scanner->scan();
        $errors = 0;
    } catch (Throwable $error) {
        ++$errors;
        error_log('GitHub catalogue retry '.get_class($error).' '.(int)$error->getCode().' '.basename($error->getFile()).':'.$error->getLine());
    }
    $until = time()+$scanner->delay($errors,$started);
    while (time()<$until) {
        touch('/tmp/catalogue-pulse');
        $delay = 15;
        if (!$errors && time()+10<$until) {
            try {
                if ($profiles->refresh([GithubScanner::class,'identity'])) $delay = 2;
            } catch (Throwable $error) {
                error_log('GitHub profiles delayed '.get_class($error).' '.(int)$error->getCode());
            }
        }
        sleep(max(1,min($delay,$until-time())));
    }
} while (true);
