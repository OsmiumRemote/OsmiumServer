<?php
declare(strict_types=1);

require_once __DIR__.'/GithubActionAuth.php';

final class PluginPublisher
{
    public function __construct(private readonly PluginStore $store) {}

    public function handle(string $body): array
    {
        $input = json_decode($body,true,5,JSON_THROW_ON_ERROR);
        if (isset($input['key'])) return $this->part($input);
        [$meta,$proof] = GithubActionAuth::verify($body,true);
        PluginStore::check(!array_diff(array_keys($meta),['sha','run','pr','artifact','archive','bytes','digest']));
        foreach (['run','pr','artifact','bytes'] as $key) {
            PluginStore::check(is_int($meta[$key] ?? null) && $meta[$key]>0);
        }
        PluginStore::check($meta['bytes']<=16777216 && preg_match('/^[a-f0-9]{40}$/D',$meta['sha']));
        foreach (['archive','digest'] as $key) {
            PluginStore::check(is_string($meta[$key] ?? null) && preg_match('/^[a-f0-9]{64}$/D',$meta[$key]));
        }
        $store=$this->store;
        foreach ($store->sql('SELECT keyhash FROM uploads WHERE expires<unixepoch()') as $row) {
            $path=$store->dir.'/'.$row['keyhash'].'.part';
            if (is_file($path)) unlink($path);
        }
        $store->sql('DELETE FROM uploads WHERE expires<unixepoch()');
        if ($store->sql('SELECT 1 FROM versions WHERE digest=?',[$meta['digest']])->fetchColumn()) return ['ok'=>true,'received'=>true];
        $key=bin2hex(random_bytes(32));
        $result=$store->sql('INSERT OR IGNORE INTO uploads(keyhash,proof,meta,expires) VALUES(?,?,?,unixepoch()+900)',
            [hash('sha256',$key),$proof,json_encode($meta,JSON_THROW_ON_ERROR)]);
        PluginStore::check($result->rowCount()===1,409,'stale');
        return ['ok'=>true,'key'=>$key];
    }

    private function part(array $input): array
    {
        PluginStore::check(is_string($input['key']) && preg_match('/^[a-f0-9]{64}$/D',$input['key']) &&
            is_string($input['part'] ?? null) && is_int($input['offset'] ?? null));
        $hash=hash('sha256',$input['key']);
        $store=$this->store;
        $meta=$store->sql('SELECT meta FROM uploads WHERE keyhash=? AND done=0 AND expires>unixepoch()',[$hash])->fetchColumn();
        PluginStore::check(is_string($meta),403,'denied');
        $meta=json_decode($meta,true,4,JSON_THROW_ON_ERROR);
        $bytes=base64_decode($input['part'],true);
        PluginStore::check(is_string($bytes) && strlen($bytes)>0 && strlen($bytes)<=30000);
        $path=$store->dir.'/'.$hash.'.part';
        $lock=fopen($store->dir.'/publishing.lock','c+b');
        if (!$lock) throw new RuntimeException('Upload');
        try {
            PluginStore::check(flock($lock,LOCK_EX),409,'stale');
            PluginStore::check((bool)$store->sql('SELECT 1 FROM uploads WHERE keyhash=? AND done=0 AND expires>unixepoch()',[$hash])->fetchColumn(),403,'denied');
            clearstatcache(true,$path);
            PluginStore::check((is_file($path) ? filesize($path) : 0)===$input['offset'],409,'stale');
            $offset=$input['offset']+strlen($bytes);
            PluginStore::check($offset<=$meta['bytes'] && file_put_contents($path,$bytes,FILE_APPEND)===strlen($bytes));
            if ($offset!==$meta['bytes']) return ['offset'=>$offset];
            PluginStore::check(hash_equals($meta['digest'],hash_file('sha256',$path)));
            $details=$this->inspect($path,$meta);
            $store->atomic(function() use ($store,$meta,$details,$hash,$path) {
                $r=$store->sql('UPDATE uploads SET done=1 WHERE keyhash=? AND done=0 AND expires>unixepoch()',[$hash]);
                PluginStore::check($r->rowCount()===1,409,'stale');
                $search=mb_strtolower(implode(' ',[$details['id'],$details['author'],$details['name'],$details['description']]));
                foreach ($details['locales'] as $dictionary) {
                    if (isset($dictionary[$details['name']])) $search.=' '.mb_strtolower($dictionary[$details['name']]);
                }
                $store->sql('INSERT INTO versions(id,version,digest,pr,metadata,search) VALUES(?,?,?,?,?,?)',
                    [$details['id'],$details['version'],$meta['digest'],$meta['pr'],json_encode($details,JSON_THROW_ON_ERROR),$search]);
                if (!rename($path,$store->dir.'/'.$meta['digest'].'.osplugin')) throw new RuntimeException('Move');
                $store->sql("UPDATE submissions SET state='review' WHERE pr=? AND plugin=?",[$meta['pr'],$details['id']]);
            });
            return ['offset'=>$offset,'received'=>true];
        } finally { fclose($lock); }
    }

    private function inspect(string $path,array $meta): array
    {
        $archive=new ZipArchive();
        PluginStore::check($archive->open($path,ZipArchive::RDONLY)===true && $archive->numFiles<=4);
        $files=[];
        for ($i=0;$i<$archive->numFiles;$i++) {
            $stat=$archive->statIndex($i);
            $file=$stat['name'];
            $limit=match($file) {
                'manifest.json'=>65536,'icon.png'=>524288,'banner.png'=>2097152,
                'plugin.dll','plugin.wasm'=>16777216,default=>0
            };
            PluginStore::check(!isset($files[$file]) && $stat['size']>0 && $stat['size']<=$limit && ($stat['encryption_method'] ?? 0)===0);
            $files[$file]=true;
        }
        PluginStore::check(isset($files['manifest.json']));
        $m=json_decode($archive->getFromName('manifest.json',65536),true,12,JSON_THROW_ON_ERROR);
        $id=PluginStore::id($m['id'] ?? '');
        $entry=$m['entry'] ?? 'none';
        PluginStore::check(($m['api'] ?? 0)===1 && is_string($m['name'] ?? null) && mb_strlen($m['name'])<=80 && $m['name']!=='' &&
            is_string($m['version'] ?? null) && preg_match('/^(0|[1-9]\d{0,8})(\.(0|[1-9]\d{0,8})){1,3}$/D',$m['version']));
        foreach (['plugin.dll','plugin.wasm'] as $format) PluginStore::check(($entry===$format)===isset($files[$format]));
        PluginStore::check(in_array($entry,['plugin.dll','plugin.wasm','none'],true));
        if (isset($m['github'])) PluginStore::check(is_string($m['github']) && preg_match(PluginStore::SOURCE,$m['github']));
        if (isset($m['sponsor'])) PluginStore::check(is_string($m['sponsor']) && preg_match(PluginStore::SPONSOR,$m['sponsor']));
        foreach (['icon.png','banner.png'] as $image) {
            if (!isset($files[$image])) continue;
            $data=$archive->getFromName($image,2097152);
            $info=@getimagesizefromstring($data);
            PluginStore::check($info && $info[2]===IMAGETYPE_PNG && ($image==='icon.png' ?
                $info[0]===$info[1] && $info[0]<=512 : $info[0]<=2400 && $info[1]<=1350));
            $bitmap=@imagecreatefromstring($data);
            PluginStore::check($bitmap!==false);
            imagesavealpha($bitmap,true);
            PluginStore::check(imagepng($bitmap,$this->store->dir.'/'.$meta['digest'].'.'.$image));
        }
        $archive->close();
        return $meta + [
            'id'=>$id,'name'=>$m['name'],'version'=>$m['version'],'author'=>$m['author'] ?? '',
            'description'=>$m['description'] ?? '', 'api'=>1,'entry'=>$entry,
            'icon'=>isset($files['icon.png']),'banner'=>isset($files['banner.png']),
            'github'=>$m['github'] ?? null, 'sponsor'=>$m['sponsor'] ?? null,
            'permissions'=>$m['permissions'] ?? [],'endpoints'=>$m['endpoints'] ?? [],'locales'=>$m['locales'] ?? []
        ];
    }
}
