<?php
declare(strict_types=1);

require_once __DIR__.'/FeedbackThumbnail.php';

final class WikiAvatars
{
    private int $next = 0;
    private int $cleanup = 0;

    public function __construct(private readonly WikiStore $store)
    {
    }

    public function refresh(): void
    {
        $now = time();
        if ($now < $this->next) return;
        $this->next = $now + 60;
        if ($now >= $this->cleanup) {
            $this->store->run('DELETE FROM wiki_avatars WHERE NOT EXISTS (
                SELECT 1 FROM wiki_credits c JOIN wiki_revisions r ON c.seq=r.seq
                JOIN wiki_pages p ON p.slug=r.slug WHERE c.github_id=wiki_avatars.github_id)');
            $this->cleanup = $now + 3600;
        }
        $person = $this->store->first('SELECT c.github_id FROM wiki_credits c
            JOIN wiki_revisions r ON c.seq=r.seq JOIN wiki_pages p ON p.slug=r.slug
            LEFT JOIN wiki_avatars a ON a.github_id=c.github_id
            WHERE c.github_id>0 AND (a.refresh IS NULL OR a.refresh<=?)
            ORDER BY a.refresh,c.github_id LIMIT 1', [$now]);
        if (!$person) return;
        $id = (int) $person['github_id'];
        $bytes = '';
        $handle = curl_init('https://avatars.githubusercontent.com/u/'.$id.'?s=96');
        curl_setopt_array($handle, [
            CURLOPT_PROTOCOLS => CURLPROTO_HTTPS, CURLOPT_FOLLOWLOCATION => false, CURLOPT_PROXY => '',
            CURLOPT_USERAGENT => 'OsmiumDocs-Avatars', CURLOPT_CONNECTTIMEOUT => 3, CURLOPT_TIMEOUT => 5,
            CURLOPT_MAXFILESIZE => 65536, CURLOPT_WRITEFUNCTION => static function ($handle, string $chunk) use (&$bytes): int {
                if (strlen($bytes) + strlen($chunk) > 65536) return 0;
                $bytes .= $chunk;
                return strlen($chunk);
            }
        ]);
        $ok = curl_exec($handle);
        $status = curl_getinfo($handle, CURLINFO_RESPONSE_CODE);
        $type = strtolower(trim(explode(';', (string) curl_getinfo($handle, CURLINFO_CONTENT_TYPE))[0]));
        $image = $ok && $status === 200 && in_array($type, ['image/png','image/jpeg','image/webp'], true)
            ? FeedbackThumbnail::webp($bytes) : null;
        if ($image !== null || in_array($status, [404,410], true)) {
            $this->store->run('INSERT INTO wiki_avatars(github_id,image,refresh,expires) VALUES(?,?,?,?)
                ON CONFLICT(github_id) DO UPDATE SET image=excluded.image,refresh=excluded.refresh,expires=excluded.expires',
                [$id,$image,$now+($image ? 86400 : 3600),$now+259200]);
        } else {
            $this->store->run('INSERT INTO wiki_avatars(github_id,refresh,expires) VALUES(?,?,0)
                ON CONFLICT(github_id) DO UPDATE SET refresh=excluded.refresh', [$id,$now+900]);
            if (in_array($status, [403,429], true)) {
                $this->next = $now + 900;
                return;
            }
        }
        $this->next = 0;
    }
}
