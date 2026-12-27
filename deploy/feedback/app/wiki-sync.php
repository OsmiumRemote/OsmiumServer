<?php
declare(strict_types=1);

require_once __DIR__.'/WikiStore.php';
require_once __DIR__.'/WikiGithub.php';
require_once __DIR__.'/WikiAvatars.php';
require_once __DIR__.'/WikiCommentSync.php';
require_once __DIR__.'/GithubActionKeys.php';

final class WikiSync
{
    private array $credits = [];

    public function __construct(private readonly WikiStore $store, private readonly WikiGithub $github)
    {
    }

    private function state(string $key): string
    {
        return $this->store->first('SELECT value FROM wiki_state WHERE key=?', [$key])['value'] ?? '';
    }

    private function set(string $key, string $value): void
    {
        $this->store->run('INSERT INTO wiki_state(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
            [$key, $value]);
    }

    private function publish(array $change): void
    {
        $current = $this->store->current($change['slug']);
        if (($current['revision'] ?? '') !== $change['base']) {
            $this->store->run("UPDATE wiki_proposals SET status='conflict' WHERE id=? AND status IN ('queued','publishing')", [$change['id']]);
            return;
        }
        $claimed = $this->store->run("UPDATE wiki_proposals SET status='publishing',due=?,attempts=attempts+1
            WHERE id=? AND status IN ('queued','publishing') AND due<=?", [time()+120, $change['id'], time()]);
        if (!$claimed->rowCount()) return;
        try {
            $result = $this->github->publish($change, $current);
            $commit = $result['commit']['sha'] ?? '';
            if (!preg_match('/^[0-9a-f]{40}$/D', $commit)) throw new RuntimeException('Missing commit');
            $this->store->run("UPDATE wiki_proposals SET revision=? WHERE id=? AND status='publishing'", [$commit, $change['id']]);
        } catch (Throwable $error) {
            $this->store->run("UPDATE wiki_proposals SET due=? WHERE id=? AND status='publishing'",
                [time() + min(1800, 15 * 2 ** min(7, $change['attempts'])), $change['id']]);
            throw $error;
        }
    }

    private function imported(string $slug, string $revision): bool
    {
        return (bool) $this->store->first('SELECT 1 FROM wiki_revisions WHERE slug=? AND revision=?', [$slug, $revision]);
    }

    private function history(string $head, string $slug): array
    {
        $history = [];
        $path = 'articles/'.$slug.'.md';
        for ($page = 1; $page <= 100; $page++) {
            $batch = $this->github->get('/commits?path='.$path.'&sha='.$head.'&per_page=50&page='.$page);
            foreach ($batch as $item) {
                if ($this->imported($slug, $item['sha'])) break 2;
                $history[] = $item;
            }
            if (count($batch) < 50) break;
        }
        return array_reverse($history);
    }

    private function save(string $slug, array $item): void
    {
        $revision = $item['sha'];
        if (!preg_match('/^[0-9a-f]{40}$/D', $revision)) throw new RuntimeException('Invalid commit');
        try {
            $file = $this->github->get('/contents/articles/'.$slug.'.md?ref='.$revision);
        } catch (RuntimeException $error) {
            if ($error->getCode() === 404) return;
            throw $error;
        }
        if (($file['type'] ?? '') !== 'file' || $file['size'] > WikiStore::MAX_BYTES || ($file['encoding'] ?? '') !== 'base64') return;
        $raw = base64_decode($file['content'], true);
        if ($raw === false || !hash_equals($file['sha'], sha1("blob ".strlen($raw)."\0".$raw))) throw new RuntimeException('Content mismatch');
        $markdown = str_replace("\r\n", "\n", $raw);
        $title = WikiStore::title($markdown);
        if ($title === null) return;
        $message = $item['commit']['message'] ?? '';
        $proposal = null;
        if (preg_match('/^Osmium-Change: ([0-9a-f]{32})$/m', $message, $match)) {
            $proposal = $this->store->first("SELECT * FROM wiki_proposals WHERE id=? AND slug=? AND status='publishing'
                AND (revision=? OR revision IS NULL) AND markdown=?", [$match[1], $slug, $revision, $markdown]);
        }
        $created = strtotime($item['commit']['committer']['date'] ?? '') ?: time();
        $summary = $proposal['summary'] ?? 'GitHub更新';
        if (!$proposal && count($this->credits) > 100) $this->credits = [];
        $authors = $proposal ? [] : ($this->credits[$revision.':'.$slug] ??= $this->github->credits($item, $slug));
        $this->store->transaction(function () use ($slug, $revision, $file, $title, $markdown, $summary, $created, $proposal, $authors) {
            $this->store->run('INSERT OR IGNORE INTO wiki_revisions(slug,revision,blob,title,markdown,summary,created,actor)
                VALUES(?,?,?,?,?,?,?,?)', [$slug,$revision,$file['sha'],$title,$markdown,$summary,$created,$proposal['actor'] ?? null]);
            $seq = $this->store->first('SELECT seq FROM wiki_revisions WHERE slug=? AND revision=?', [$slug,$revision])['seq'];
            foreach ($authors as $id => $login) {
                $this->store->run('INSERT OR IGNORE INTO wiki_credits(seq,github_id,login) VALUES(?,?,?)', [$seq,$id,$login]);
            }
            if ($proposal) {
                $this->store->run("UPDATE wiki_proposals SET status='published',revision=? WHERE id=?", [$revision,$proposal['id']]);
                if ($proposal['base'] === '') {
                    $this->store->run('INSERT INTO wiki_page_sections(slug,section,actor,changed)
                        SELECT ?,section,?,? FROM wiki_proposal_sections WHERE proposal=?
                        ON CONFLICT(slug) DO UPDATE SET section=excluded.section,actor=excluded.actor,changed=excluded.changed',
                        [$slug,$proposal['reviewer'],time(),$proposal['id']]);
                }
                $this->store->run("UPDATE wiki_notes SET status='resolved',reviewed=?,reviewer=?,version=version+1
                    WHERE slug=? AND status IN ('private','shared') AND EXISTS (
                        SELECT 1 FROM wiki_note_resolutions r WHERE r.proposal=? AND r.note=wiki_notes.id AND r.version=wiki_notes.version
                    )", [time(), $proposal['actor'], $slug, $proposal['id']]);
            }
        });
        touch('/tmp/pulse');
    }

    private function pull(): void
    {
        $head = $this->github->get('/git/ref/heads/main')['object']['sha'] ?? '';
        if (!preg_match('/^[0-9a-f]{40}$/D', $head)) throw new RuntimeException('Invalid branch');
        if ($head === $this->state('head')) return;
        $tree = $this->github->get('/git/trees/'.$head.'?recursive=1');
        if (!is_array($tree['tree'] ?? null) || !empty($tree['truncated'])) throw new RuntimeException('Incomplete tree');
        $updates = [];
        $paths = [];
        foreach ($tree['tree'] as $entry) {
            if (!preg_match('~^articles/([^/]+)\.md$~D', $entry['path'], $match) || !WikiStore::validSlug($match[1])) continue;
            $slug = $match[1];
            $paths[] = $slug;
            if ($entry['type'] !== 'blob' || $entry['mode'] !== '100644' || $entry['size'] > WikiStore::MAX_BYTES) continue;
            $current = $this->store->current($slug);
            if ($current && $current['blob'] === $entry['sha']) continue;
            $history = $this->history($head, $slug);
            foreach ($history as $item) $this->save($slug, $item);
            $latest = $this->store->first('SELECT seq FROM wiki_revisions WHERE slug=? AND blob=? ORDER BY seq DESC LIMIT 1',
                [$slug,$entry['sha']]);
            if ($latest) $updates[$slug] = $latest['seq'];
        }
        $this->store->transaction(function () use ($paths, $head, $updates) {
            foreach ($updates as $slug => $seq) {
                $this->store->run('INSERT INTO wiki_pages(slug,current) VALUES(?,?) ON CONFLICT(slug) DO UPDATE SET current=excluded.current',
                    [(string) $slug,$seq]);
            }
            $this->store->run('DELETE FROM wiki_pages WHERE slug NOT IN (SELECT value FROM json_each(?))',
                [json_encode($paths, JSON_THROW_ON_ERROR)]);
            $this->store->run('DELETE FROM wiki_page_sections WHERE slug NOT IN (SELECT slug FROM wiki_pages)');
            $this->store->run("UPDATE wiki_proposals SET status='conflict' WHERE status IN ('pending','queued','publishing')
                AND base<>coalesce((SELECT r.revision FROM wiki_pages p JOIN wiki_revisions r ON p.current=r.seq
                    WHERE p.slug=wiki_proposals.slug),'')");
            $this->set('head', $head);
        });
    }

    public function cycle(bool $refresh): void
    {
        $change = $this->github->writable() ? $this->store->first("SELECT * FROM wiki_proposals
            WHERE status IN ('queued','publishing') AND due<=? ORDER BY created LIMIT 1", [time()]) : null;
        if (!$refresh && !$change) return;
        $this->pull();
        if ($change) {
            $this->publish($change);
            $this->pull();
        }
        $this->set('synced', (string) time());
        $this->set('writable', $this->github->writable() ? '1' : '0');
    }
}

umask(0077);
if (($argv[1] ?? '')!=='once') {
    require_once __DIR__.'/GithubDispatch.php';
    $parent = getmypid();
    $dispatch = pcntl_fork();
    if ($dispatch===-1) throw new RuntimeException('Dispatch process unavailable');
    if ($dispatch===0) GithubDispatch::listen($parent);
}
$store = new WikiStore('/wiki');
$store->install();
$github = new WikiGithub();
$sync = new WikiSync($store, $github);
$avatars = new WikiAvatars($store);
$comments = new WikiCommentSync($store, $github);
$workflowKeys = new GithubActionKeys();
$after = $retry = 0;
$nextIdentity = 0;
do {
    if (isset($dispatch) && pcntl_waitpid($dispatch,$status,WNOHANG)!==0) {
        throw new RuntimeException('Dispatch process stopped');
    }
    if ($nextIdentity<=time() && isset($dispatch)) {
        try {
            $github->refreshCatalogueIdentity();
            $nextIdentity = time()+120;
        } catch (Throwable $error) {
            $nextIdentity = time()+45;
            error_log('GitHub catalogue identity delayed '.(int)$error->getCode());
        }
    }
    try {
        $refresh = $after <= time();
        $sync->cycle($refresh);
        if ($refresh) $after = time() + ($github->writable() ? 45 : 240);
        $retry = 0;
        touch('/tmp/pulse');
    } catch (Throwable $error) {
        $retry++;
        if ($retry === 1 || $retry % 5 === 0) {
            error_log('Document sync retry '.get_class($error).' '.$error->getCode().' at '.basename($error->getFile()).':'.$error->getLine());
        }
    }
    try {
        $workflowKeys->refresh();
    } catch (Throwable $error) {
        error_log('Feedback workflow key refresh delayed');
    }
    try {
        $comments->cycle();
    } catch (Throwable $error) {
        error_log('Document comment queue delayed '.get_class($error));
    }
    try {
        $avatars->refresh();
    } catch (Throwable $error) {
        error_log('Document avatar cache update delayed '.get_class($error));
    }
    if (($argv[1] ?? '') === 'once') exit($retry ? 1 : 0);
    sleep($retry ? min(90, 5 * 2 ** min($retry, 5)) : 5);
} while (true);
