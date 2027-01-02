<?php
declare(strict_types=1);

require_once __DIR__.'/Bridge.php';
require_once __DIR__.'/PluginStore.php';
require_once __DIR__.'/GithubTransport.php';

final class PluginRobot
{
    private const REPO='/repos/'.PluginStore::REPO;
    private const REPOSITORY_ID=1521571756;
    private const APP=6506970;
    private string $token='';
    private int $renew=0;

    public function __construct(private readonly PluginStore $store) {}

    private function api(string $path, ?array $body=null, ?string $auth=null, bool $optional=false): array
    {
        $auth ??= $this->token;
        $request=GithubTransport::open('https://api.github.com'.$path);
        curl_setopt_array($request,[
            CURLOPT_USERAGENT=>'OsmiumPluginReview',
            CURLOPT_HTTPHEADER=>['Authorization: Bearer '.$auth,'Accept: application/vnd.github+json','Content-Type: application/json'],
            CURLOPT_RETURNTRANSFER=>true, CURLOPT_TIMEOUT=>25, CURLOPT_CONNECTTIMEOUT=>7, CURLOPT_MAXFILESIZE=>12400000
        ]);
        if ($body!==null) curl_setopt_array($request,[CURLOPT_POST=>true,CURLOPT_POSTFIELDS=>json_encode($body,JSON_THROW_ON_ERROR)]);
        $raw=curl_exec($request);
        $status=curl_getinfo($request,CURLINFO_RESPONSE_CODE);
        if ($optional && $status===404) return [];
        if ($status<200 || $status>299 || !is_string($raw)) throw new RuntimeException('GitHub operation failed',$status);
        return json_decode($raw,true,30,JSON_THROW_ON_ERROR);
    }

    private static function encode(string $data): string
    {
        return rtrim(strtr(base64_encode($data),'+/','-_'),'=');
    }

    public function authorize(): void
    {
        if ($this->token && time()<$this->renew) return;
        $key=openssl_pkey_get_private(file_get_contents('/run/plugin-credentials/app.pem'));
        $claims=['iat'=>time()-60,'exp'=>time()+480,'iss'=>(string)self::APP];
        $payload=self::encode('{"alg":"RS256","typ":"JWT"}').'.'.self::encode(json_encode($claims,JSON_THROW_ON_ERROR));
        if (!$key || !openssl_sign($payload,$signature,$key,OPENSSL_ALGO_SHA256)) throw new RuntimeException('Signing');
        $jwt=$payload.'.'.self::encode($signature);
        $installation=$this->api(self::REPO.'/installation',null,$jwt);
        PluginStore::check(($installation['app_id']??0)===self::APP && ($installation['account']['id']??0)===359910785 &&
            ($installation['repository_selection']??'')==='selected' && ($installation['suspended_at']??null)===null);
        $result=$this->api('/app/installations/'.(int)$installation['id'].'/access_tokens',[
            'repository_ids'=>[self::REPOSITORY_ID], 'permissions'=>['contents'=>'write','pull_requests'=>'write']
        ],$jwt);
        PluginStore::check(($result['permissions']['contents']??'')==='write' && ($result['permissions']['pull_requests']??'')==='write' &&
            is_string($result['token']??null) && strlen($result['token'])>=20);
        $this->renew=strtotime($result['expires_at'])-180;
        $this->token=$result['token'];
    }

    private function files(string $repo,string $sha,string $id): array
    {
        PluginStore::check(preg_match(PluginStore::SOURCE,'https://github.com/'.$repo)===1 && preg_match('/^[a-f0-9]{40}$/D',$sha)===1);
        $base='/repos/'.$repo;
        $source=$this->api($base);
        PluginStore::check($source['private']===false && !$source['disabled'] && strcasecmp($source['full_name'],$repo)===0);
        $commit=$this->api($base.'/git/commits/'.$sha);
        PluginStore::check($commit['sha']===$sha);
        $tree=$this->api($base.'/git/trees/'.$commit['tree']['sha']);
        PluginStore::check(!$tree['truncated']);
        $files=[];
        $total=0;
        foreach ($tree['tree'] as $entry) {
            $file=$entry['path'];
            if (!preg_match('/^(manifest\.json|icon\.png|banner\.png|LICENSE|plugin\.wat|[a-zA-Z_][a-zA-Z0-9_.-]{0,75}\.cs)$/D',$file)) continue;
            PluginStore::check($entry['type']==='blob' && $entry['mode']==='100644' && count($files)<48 && $entry['size']>0 &&
                ($total+=$entry['size'])<=8388608 && !isset($files[strtolower($file)]));
            $files[strtolower($file)]=$entry;
        }
        PluginStore::check(isset($files['manifest.json'],$files['license']) && $files['manifest.json']['size']<=65536 &&
            $files['license']['path']==='LICENSE' && $files['license']['size']>=80 && $files['license']['size']<=65536);
        $entries=[];
        foreach ($files as $entry) {
            $blob=$this->api($base.'/git/blobs/'.$entry['sha']);
            $raw=base64_decode($blob['content'],true);
            PluginStore::check($blob['encoding']==='base64' && $raw!==false && strlen($raw)===$entry['size'] && $entry['sha']===$blob['sha']);
            $file=$entry['path'];
            if (!str_ends_with($file,'.png')) PluginStore::check(mb_check_encoding($raw,'UTF-8') && !str_contains($raw,"\0"));
            if ($file==='manifest.json') {
                $m=json_decode($raw,true,12,JSON_THROW_ON_ERROR);
                PluginStore::check(($m['id']??'')===$id && ($m['api']??0)===1);
            }
            $result=$this->api(self::REPO.'/git/blobs',['content'=>base64_encode($raw),'encoding'=>'base64']);
            PluginStore::check($result['sha']===$entry['sha']);
            $entries[]=['path'=>$file,'mode'=>'100644','type'=>'blob','sha'=>$result['sha']];
        }
        return $entries;
    }

    private function propose(array $row): int
    {
        $id=PluginStore::id($row['plugin']);
        $branch='intake/'.(int)$row['id'].'-'.substr($row['sha'],0,12);
        $pulls=$this->api(self::REPO.'/pulls?state=all&base=main&head=OsmiumRemote:'.$branch);
        if (isset($pulls[0]['number'])) return (int)$pulls[0]['number'];
        $ref=$this->api(self::REPO.'/git/ref/heads/'.$branch,null,null,true);
        if (!$ref) {
            $entries=$this->files($row['repo'],$row['sha'],$id);
            $main=$this->api(self::REPO.'/git/ref/heads/main')['object']['sha'];
            $base=$this->api(self::REPO.'/git/commits/'.$main)['tree']['sha'];
            $sub=$this->api(self::REPO.'/git/trees',['tree'=>$entries]);
            $tree=$this->api(self::REPO.'/git/trees',['base_tree'=>$base,'tree'=>[
                ['path'=>'plugins/'.$id,'mode'=>'040000','type'=>'tree','sha'=>$sub['sha']]
            ]]);
            PluginStore::check($tree['sha']!==$base);
            $commit=$this->api(self::REPO.'/git/commits',['message'=>'Submit '.$id.' for review','tree'=>$tree['sha'],'parents'=>[$main]]);
            $this->api(self::REPO.'/git/refs',['ref'=>'refs/heads/'.$branch,'sha'=>$commit['sha']]);
        }
        $pr=$this->api(self::REPO.'/pulls',['base'=>'main','head'=>$branch,'title'=>'Review '.$id,
            'body'=>'Source: https://github.com/'.$row['repo'].'/tree/'.$row['sha']."\n\nReview ownership, license, permissions and sponsor links before merging."]);
        return (int)$pr['number'];
    }

    public function tick(): void
    {
        $this->authorize();
        touch($this->store->dir.'/pulse');
        $row=$this->store->atomic(function() {
            $item=$this->store->sql("SELECT * FROM submissions WHERE state IN ('queued','sending','open') AND due<=unixepoch()
                ORDER BY state='open',due,id LIMIT 1")->fetch();
            if ($item) $this->store->sql("UPDATE submissions SET state=CASE WHEN pr IS NULL THEN 'sending' ELSE 'open' END,due=unixepoch()+900 WHERE id=?",[$item['id']]);
            return $item;
        });
        if (!$row) return;
        try {
            $pr=$row['pr'];
            $state='open';
            if (!$pr) $pr=$this->propose($row);
            else {
                $result=$this->api(self::REPO.'/pulls/'.(int)$pr);
                if ($result['state']==='closed') $state=$result['merged']?'merged':'closed';
            }
            $this->store->sql("UPDATE submissions SET state=?,pr=?,due=unixepoch()+300,attempts=0 WHERE id=? AND state IN ('sending','open')",[$state,$pr,$row['id']]);
        } catch (Throwable $e) {
            $terminal=$e instanceof FeedbackError || $e instanceof JsonException || $e->getCode()===404 || $row['attempts']>=5;
            $this->store->sql("UPDATE submissions SET state=?,attempts=attempts+1,due=unixepoch()+120 WHERE id=? AND state IN ('sending','open')",
                [$terminal?'failed':($row['pr']?'open':'queued'),$row['id']]);
            throw $e;
        }
    }
}

umask(0077);
$bot=new PluginRobot(new PluginStore());
while (true) {
    try { $bot->tick(); }
    catch (Throwable $e) { error_log('Plugin intake '.get_class($e).' '.$e->getCode().' at '.$e->getLine()); }
    sleep(12);
}
