<?php
declare(strict_types=1);

use Illuminate\Database\ConnectionInterface;

require_once __DIR__.'/FeedbackThumbnail.php';
require_once __DIR__.'/GithubTransport.php';

final class GithubProfiles
{
    public function __construct(private readonly ConnectionInterface $db)
    {
    }

    public function refresh(callable $identity): bool
    {
        $now = time();
        $people = $this->db->table('feedback_git_people')->where('refresh','<=',$now)
            ->orderBy('refresh')->orderBy('github_id')->limit(5)->get(['github_id','login']);
        if ($people->isEmpty()) return false;
        $token = $identity();
        $group = curl_multi_init();
        $requests = [];
        try {
            foreach ($people as $person) {
                $id = $person->github_id;
                foreach (['profile','avatar'] as $kind) {
                    $profile = $kind==='profile';
                    $url = $profile ? 'https://api.github.com/users/'.rawurlencode($person->login)
                        : 'https://avatars.githubusercontent.com/u/'.$id.'?s=96';
                    $handle = GithubTransport::open($url);
                    curl_setopt_array($handle,[
                        CURLOPT_USERAGENT=>'Osmium-Feedback-Authors',CURLOPT_RETURNTRANSFER=>true,
                        CURLOPT_HTTPHEADER=>$profile ? ['Accept: application/vnd.github+json','Authorization: Bearer '.$token] : ['Accept: image/webp,image/png,image/jpeg'],
                        CURLOPT_CONNECTTIMEOUT=>4,CURLOPT_TIMEOUT=>9,CURLOPT_MAXFILESIZE=>65536
                    ]);
                    $requests[$id][$kind] = $handle;
                    curl_multi_add_handle($group,$handle);
                }
            }
            do {
                $status = curl_multi_exec($group,$active);
                if ($status!==CURLM_OK) throw new RuntimeException('Profile transport failed');
                if ($active && curl_multi_select($group,0.5)<0) usleep(20000);
            } while ($active);
            foreach ($people as $person) {
                $id = $person->github_id;
                $profile = $requests[$id]['profile'];
                $avatar = $requests[$id]['avatar'];
                $result = ['refresh'=>$now+86400];
                $status = curl_getinfo($profile,CURLINFO_RESPONSE_CODE);
                $data = json_decode((string)curl_multi_getcontent($profile),true,32);
                if ($status===200 && ($data['id'] ?? null)===$id && strcasecmp($data['login'] ?? '',$person->login)===0) {
                    $name = GithubPublicText::clean((string)($data['name'] ?? ''));
                    $result['name'] = $name!=='' ? mb_substr(preg_replace('/\s+/u',' ',$name),0,80) : null;
                } elseif (in_array($status,[404,410],true)) {
                    $result['name'] = null;
                } else $result['refresh'] = $now+(in_array($status,[403,429],true) ? 3600 : 600);
                $status = curl_getinfo($avatar,CURLINFO_RESPONSE_CODE);
                $type = strtolower(trim(explode(';',(string)curl_getinfo($avatar,CURLINFO_CONTENT_TYPE))[0]));
                $image = $status===200 && in_array($type,['image/png','image/jpeg','image/webp'],true)
                    ? FeedbackThumbnail::webp((string)curl_multi_getcontent($avatar)) : null;
                if ($image || in_array($status,[404,410],true)) {
                    $result['avatar'] = $image;
                    $result['expires'] = $now+259200;
                } else $result['refresh'] = min($result['refresh'],$now+900);
                $this->db->table('feedback_git_people')->where('github_id',$id)->where('login',$person->login)->update($result);
            }
            FeedbackCache::invalidate();
            FeedbackCache::githubChanged();
        } finally {
            foreach ($requests as $pair) foreach ($pair as $handle) curl_multi_remove_handle($group,$handle);
            curl_multi_close($group);
        }
        return true;
    }
}
