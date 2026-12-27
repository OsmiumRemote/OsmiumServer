<?php
declare(strict_types=1);

final class WikiCommentSync
{
    private int $next = 0;

    public function __construct(private readonly WikiStore $store, private readonly WikiGithub $github)
    {
    }

    public function cycle(): void
    {
        $now = time();
        if ($now < $this->next) return;
        $job = $this->store->first("SELECT x.note,x.body,x.attempts,n.revision,n.slug,n.first_line,n.last_line
            FROM wiki_note_exports x JOIN wiki_notes n ON n.id=x.note
            WHERE x.state IN ('queued','sending') AND x.due<=? AND n.status IN ('shared','resolved')
            ORDER BY x.due,x.note LIMIT 1", [$now]);
        if (!$job) return;
        $this->next = $now + 15;
        $claimed = $this->store->run("UPDATE wiki_note_exports SET state='sending',due=?,attempts=attempts+1
            WHERE note=? AND state IN ('queued','sending') AND due<=? AND attempts=?
            AND EXISTS(SELECT 1 FROM wiki_notes WHERE id=? AND status IN ('shared','resolved'))",
            [$now + 240, $job['note'], $now, $job['attempts'], $job['note']]);
        if (!$claimed->rowCount()) return;
        $attempt = $job['attempts'] + 1;
        try {
            $comment = $this->github->comment($job['revision'], $job['slug'], $job['first_line'], $job['last_line'], $job['body']);
            $this->store->run("UPDATE wiki_note_exports SET state='published',comment=?,body=NULL
                WHERE note=? AND state='sending' AND attempts=?", [$comment, $job['note'], $attempt]);
        } catch (Throwable $error) {
            $failed = $attempt >= 5 || in_array($error->getCode(), [403,404,422], true);
            $this->store->run("UPDATE wiki_note_exports SET state=?,due=? WHERE note=? AND state='sending' AND attempts=?",
                [$failed ? 'failed' : 'queued', time() + 30 * 2 ** min($attempt, 5), $job['note'], $attempt]);
            error_log('Document comment delivery deferred code '.$error->getCode());
        }
    }
}
