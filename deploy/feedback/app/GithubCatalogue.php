<?php
declare(strict_types=1);

trait GithubCatalogue
{
    private const API = 'https://api.github.com/repos/'.GithubPublicText::REPOSITORY;
    private const NORMALIZATION = 'profiles-progress-4';
    private const AREA = [
        'area-win'=>'windows','area-mac'=>'macos','area-android'=>'android','area-ios'=>'ios',
        'area-linux'=>'linux','area-web'=>'web','area-harmony'=>'harmony'
    ];

    private function catalogueAuthor(array $item): string
    {
        $author = $item['user']['login'] ?? 'ghost';
        if (!is_string($author) || !preg_match('/^[a-z0-9_-]{1,64}(?:\[bot\])?$/iD',$author)) return 'ghost';
        return $author;
    }

    private function recordAuthor(object $link, string $kind, int $remoteId, mixed $id, string $login): void
    {
        if (!is_int($id) || $id<1 || !preg_match('/^[a-z0-9_-]{1,64}(?:\[bot\])?$/iD',$login)) return;
        $this->db->statement('INSERT INTO feedback_git_people(github_id,login) VALUES(?,?)
            ON CONFLICT(github_id) DO UPDATE SET login=excluded.login,refresh=0
            WHERE feedback_git_people.login<>excluded.login',[$id,$login]);
        $this->db->statement('INSERT INTO feedback_git_authors(link,kind,remote_id,github_id) VALUES(?,?,?,?)
            ON CONFLICT(link,kind,remote_id) DO UPDATE SET github_id=excluded.github_id
            WHERE feedback_git_authors.github_id<>excluded.github_id',[$link->id,$kind,$remoteId,$id]);
    }

    private function catalogueDate(array $item, string $field): int
    {
        $value = $item[$field] ?? null;
        $stamp = is_string($value) ? strtotime($value) : false;
        if (!$stamp || $stamp<1 || $stamp>$this->now+600) throw new FeedbackError(422,'invalid');
        return $stamp;
    }

    private function catalogueIssue(array $issue): int
    {
        if (isset($issue['pull_request'])) return 0;
        $number = $issue['number'] ?? null;
        if (!is_int($number) || $number<1 || $number>2147483647 ||
            !is_int($issue['id'] ?? null) || $issue['id']<1 ||
            ($issue['url'] ?? '')!==self::API.'/issues/'.$number ||
            ($issue['html_url'] ?? '')!==GithubPublicText::target('issue',$number) ||
            ($issue['repository_url'] ?? '')!==self::API || !in_array($issue['state'] ?? null,['open','closed'],true) ||
            !is_string($issue['title'] ?? null) || mb_strlen($issue['title'])>512 ||
            !is_string($issue['body'] ?? '') || strlen($issue['body'] ?? '')>300000) {
            throw new FeedbackError(422,'invalid');
        }
        return $number;
    }

    private function importedFields(array $issue): array
    {
        $labels = [];
        $platforms = [];
        $suggestion = false;
        foreach (array_slice($issue['labels'] ?? [],0,100) as $label) {
            $name = $label['name'] ?? '';
            if (!is_string($name)) continue;
            $slug = strtolower($name);
            if ($slug==='enhancement') $suggestion = true;
            if (isset(self::AREA[$slug])) $platforms[self::AREA[$slug]] = true;
            $labels[] = ['name'=>$name,'color'=>$label['color'] ?? '888888'];
        }
        $title = GithubPublicText::clean($issue['title']);
        return [
            'title'=>$title ?: 'GitHub Issue #'.$issue['number'],
            'body'=>GithubPublicText::clean($issue['body'] ?? ''),
            'author'=>$this->catalogueAuthor($issue),'platform'=>count($platforms)===1 ? array_key_first($platforms) : 'general',
            'suggestion'=>$suggestion,'labels'=>$labels,'created'=>$this->catalogueDate($issue,'created_at'),
            'updated'=>$this->catalogueDate($issue,'updated_at')
        ];
    }

    private function importIssue(array $issue, array $fields, int $stamp): ?object
    {
        $number = $issue['number'];
        $remote = $issue['id'];
        if (($issue['user']['id'] ?? null)===41898282 &&
            preg_match('~^\\[反馈社区(?:原帖| #[0-9]+)\\]\\(https://feedback\\.osmium\\.org\\.cn/d/[0-9]+#sync-[a-f0-9]{32}\\)~',$issue['body'] ?? '')) return null;
        if ($this->db->table('feedback_git_excluded')->where('remote_id',$remote)->exists() ||
            $this->db->table('feedback_git_origins')->where('remote_id',$remote)->orWhere('number',$number)->exists() ||
            $this->db->table('feedback_git_links')->where('number',$number)->whereNotNull('remote_id')->exists()) return null;
        $date = gmdate('Y-m-d H:i:s',$fields['created']);
        $topic = $this->db->table('discussions')->insertGetId([
            'title'=>$fields['title'],'user_id'=>1,'created_at'=>$date,'last_posted_at'=>$date,'last_posted_user_id'=>1,
            'last_post_number'=>1,'slug'=>'github-issue-'.$number,'participant_count'=>1,'comment_count'=>1,'is_private'=>0
        ]);
        $post = $this->db->table('posts')->insertGetId([
            'discussion_id'=>$topic,'number'=>1,'user_id'=>1,'created_at'=>$date,'type'=>'comment','is_private'=>0,
            'content'=>'<t>'.GithubPublicText::target('issue',$number).'</t>'
        ]);
        $this->db->table('discussions')->where('id',$topic)->update(['first_post_id'=>$post,'last_post_id'=>$post]);
        $this->db->table('feedback_topics')->insert([
            'topic'=>$topic,'platform'=>$fields['platform'],'version'=>'','state'=>'submitted','updated'=>$fields['updated']
        ]);
        $this->db->table('feedback_changes')->insert(['actor'=>1,'topic'=>$topic,'state'=>'submitted','created'=>$fields['created']]);
        $link = bin2hex(random_bytes(16));
        $this->db->table('feedback_git_links')->insert([
            'id'=>$link,'topic'=>$topic,'actor'=>1,'kind'=>'issue','automatic'=>0,'status'=>'active',
            'number'=>$number,'remote_id'=>$remote,'created'=>$fields['created'],'due'=>$this->now+900
        ]);
        $this->db->table('feedback_git_imports')->insert([
            'link'=>$link,'topic'=>$topic,'remote_id'=>$remote,'number'=>$number,'author'=>$fields['author'],
            'body'=>$fields['body'],'remote_stamp'=>$fields['updated'],'checked'=>$stamp
        ]);
        $this->db->table('feedback_search')->insert(['rowid'=>$topic,'title'=>$fields['title'],'body'=>$fields['body']]);
        return $this->visible()->where('l.id',$link)->first();
    }

    private function applyIssue(object $link, array $issue, array $fields, int $stamp, string $batch): bool
    {
        $number = $issue['number'];
        $state = $issue['state'];
        if ((int)$link->remote_stamp>$fields['updated']) return false;
        $changed = $this->syncLabels($link,$fields['labels']);
        if ($link->imported) {
            $source = $this->db->table('feedback_git_imports')->where('link',$link->id);
            $previous = $source->first();
            if ($previous->remote_stamp>$fields['updated'] || $previous->checked>$stamp) return false;
            $changed = $changed || $previous->body!==$fields['body'] || $previous->author!==$fields['author'] ||
                $link->topic_title!==$fields['title'] || $link->platform!==$fields['platform'] || $link->remote_state!==$state;
            $source->update(['author'=>$fields['author'],'body'=>$fields['body'],'remote_stamp'=>$fields['updated'],'checked'=>$stamp]);
            if ($link->topic_title!==$fields['title']) {
                $this->db->table('discussions')->where('id',$link->topic)->update(['title'=>$fields['title']]);
            }
            if ($previous->body!==$fields['body'] || $link->topic_title!==$fields['title']) {
                $this->db->table('feedback_search')->where('rowid',$link->topic)->update([
                    'title'=>$fields['title'],'body'=>$fields['body']
                ]);
            }
            if ($fields['suggestion'] && !$link->category) {
                $this->db->table('feedback_suggestions')->insert(['topic'=>$link->topic,'category'=>'feature']);
            } elseif (!$fields['suggestion'] && $link->category) {
                $this->db->table('feedback_suggestions')->where('topic',$link->topic)->delete();
            }
            $this->db->statement('UPDATE feedback_topics SET platform=?,updated=MAX(updated,?) WHERE topic=?',
                [$fields['platform'],$fields['updated'],$link->topic]);
        }
        $this->syncProgress($link,$issue,$fields['labels'],$state,$fields['updated']);
        $this->update($link,['title'=>$fields['title'],'remote_state'=>$state,'remote_stamp'=>$fields['updated'],'checked'=>$this->now]);
        $link->lease = $batch;
        $this->recordAuthor($link,'description',$issue['id'],$issue['user']['id'] ?? null,$fields['author']);
        $this->reactions->record($link,'description',$issue['id'],$issue['reactions'] ?? []);
        return $changed;
    }

    private function applyComment(object $link, array $comment, string $batch): void
    {
        $id = $comment['id'] ?? null;
        if (!is_int($id) || $id<1 || ($comment['issue_url'] ?? null)!==self::API.'/issues/'.$link->number ||
            ($comment['url'] ?? null)!==self::API.'/issues/comments/'.$id || !is_string($comment['body'] ?? '')) {
            throw new FeedbackError(422,'invalid');
        }
        $updated = $this->catalogueDate($comment,'updated_at');
        $newer = $this->db->table('feedback_git_messages')->where('link',$link->id)->where('kind','comment')
            ->where('remote_id',$id)->where('updated','>',$updated)->exists();
        if ($newer) return;
        $link->lease = $batch;
        $this->receive($link,['items'=>[[
            'kind'=>'comment','id'=>$id,'userId'=>$comment['user']['id'] ?? null,'author'=>$this->catalogueAuthor($comment),'body'=>$comment['body'] ?? '',
            'created'=>$this->catalogueDate($comment,'created_at'),'updated'=>$updated,'reactions'=>$comment['reactions'] ?? []
        ]]],true);
    }

    public function mirrorIssue(array $issue, ?array $comments, int $stamp, string $batch): void
    {
        $number = $this->catalogueIssue($issue);
        if (!$number) return;
        $snapshot = $this->db->table('feedback_git_snapshots')->where('remote_id',$issue['id']);
        if ($comments===null) $snapshot->delete();
        else {
            $digest = hash('sha256',serialize([self::NORMALIZATION,$issue,$comments]));
            if ($snapshot->value('digest')===$digest) return;
        }
        $fields = $this->importedFields($issue);
        $links = $this->visible()->where('l.number',$number)->where('l.remote_id',$issue['id'])->where('l.kind','issue')->get();
        if ($links->isEmpty()) {
            $new = $this->importIssue($issue,$fields,$stamp);
            if ($new) $links->push($new);
        }
        $complete = $links->isNotEmpty() && $comments!==null && count($comments)===($issue['comments'] ?? -1);
        foreach ($links as $link) {
            if (!$link || ($comments!==null && $link->lease_until>$this->now) || (int)$link->remote_stamp>$fields['updated']) {
                $complete = false;
                continue;
            }
            $this->applyIssue($link,$issue,$fields,$stamp,$batch);
            if ($comments===null) continue;
            foreach ($comments as $comment) $this->applyComment($link,$comment,$batch);
            if (($issue['comments'] ?? -1)!==count($comments)) continue;
            $stale = ['link'=>$link->id,'kind'=>'comment'];
            $this->db->table('feedback_git_messages')->where($stale)->where('seen','<>',$batch)
                ->where('updated','<',$stamp)->delete();
            $this->db->table('feedback_git_counts')->where($stale)->where('seen','<>',$batch)
                ->whereNotIn('remote_id',$this->db->table('feedback_git_messages')->where($stale)->select('remote_id'))->delete();
        }
        if ($complete) $this->db->table('feedback_git_snapshots')->updateOrInsert(['remote_id'=>$issue['id']],['digest'=>$digest]);
    }

    private function retireIssue(int $number, int $remote): void
    {
        $this->db->table('feedback_git_excluded')->insertOrIgnore(['remote_id'=>$remote,'created'=>$this->now]);
        $targets = $this->db->table('feedback_git_links as l')->leftJoin('feedback_git_imports as i','i.link','=','l.id')
            ->where('l.kind','issue')->where('l.number',$number)->where('l.remote_id',$remote)
            ->get(['l.id','l.topic','l.automatic','i.topic as imported']);
        foreach ($targets as $link) {
            if ($link->automatic || $link->imported) {
                $this->db->table('discussions')->where('id',$link->topic)->whereNull('hidden_at')
                    ->update(['hidden_at'=>gmdate('Y-m-d H:i:s',$this->now)]);
                $this->db->table('feedback_mentions')->where('topic',$link->topic)->update(['due'=>null]);
                $this->db->table('feedback_notifications')->where('topic',$link->topic)->delete();
                $this->db->table('feedback_git_links')->where('topic',$link->topic)->delete();
            } else {
                $this->db->table('feedback_git_links')->where('id',$link->id)->delete();
            }
        }
        $this->db->table('feedback_git_comment_cleanup')->where('kind','issue')->where('remote_id',$remote)
            ->whereNull('done')->update(['done'=>$this->now,'due'=>null,'lease'=>null,'lease_until'=>0,'failure'=>null]);
        $this->db->table('feedback_git_cleanup')->whereNull('done')
            ->whereIn('id',$this->db->table('feedback_git_origins')->select('id')->where('remote_id',$remote))
            ->update(['done'=>$this->now,'lease'=>null,'lease_until'=>0,'failure'=>null]);
        $this->db->table('feedback_git_absences')->where('remote_id',$remote)->delete();
        $this->db->table('feedback_git_snapshots')->where('remote_id',$remote)->delete();
    }

    public function finishCatalogue(array $ids, int $stamp, array $confirmed): void
    {
        $sources = $this->db->table('feedback_git_links')->where('kind','issue')->whereNotNull('remote_id')
            ->where('created','<',$stamp)->select('number','remote_id')->distinct()->get();
        foreach ($sources as $row) {
            if (isset($ids[$row->remote_id])) {
                $this->db->table('feedback_git_absences')->where('remote_id',$row->remote_id)->delete();
            } elseif (($confirmed[$row->remote_id] ?? null)===$row->number) {
                $this->retireIssue($row->number,$row->remote_id);
            } else {
                $this->db->table('feedback_git_absences')->insertOrIgnore([
                    'remote_id'=>$row->remote_id,'number'=>$row->number,'first_seen'=>$this->now
                ]);
            }
        }
        $this->db->table('feedback_git_deliveries')->where('created','<',$this->now-2592000)->delete();
        $this->db->table('feedback_git_people')->whereNotIn('github_id',$this->db->table('feedback_git_authors')->select('github_id'))->delete();
        $this->db->table('feedback_sync')->updateOrInsert(['key'=>'github-catalogue'],['value'=>$this->now]);
        $this->db->table('feedback_sync')->updateOrInsert(['key'=>'github-catalogue-count'],['value'=>count($ids)]);
    }

    public function webhook(string $event, string $id, string $digest, array $data): bool
    {
        $action = $data['action'] ?? null;
        return $this->db->transaction(function () use ($event,$id,$digest,$data,$action) {
            if (!$this->db->table('feedback_git_deliveries')->insertOrIgnore([
                'delivery'=>$id,'digest'=>$digest,'event'=>$event,'created'=>$this->now
            ])) return false;
            if ($event==='ping') return true;
            if ($event==='pull_request') {
                if (!is_array($data['pull_request'] ?? null)) throw new FeedbackError(422,'invalid');
                return $this->mirrorPull($data['pull_request']);
            }
            $issue = $data['issue'] ?? null;
            if (!is_array($issue) || !is_string($action)) throw new FeedbackError(422,'invalid');
            $number = $this->catalogueIssue($issue);
            if (!$number) return false;
            if ($event==='issues' && in_array($action,['deleted','transferred'],true)) {
                $this->retireIssue($number,$issue['id']);
                return true;
            }
            $batch = bin2hex(random_bytes(16));
            $this->mirrorIssue($issue,null,$this->now,$batch);
            if ($event!=='issue_comment') return true;
            $comment = $data['comment'] ?? [];
            $remote = $comment['id'] ?? null;
            if (!is_int($remote) || $remote<1 || ($comment['issue_url'] ?? '')!==self::API.'/issues/'.$number) {
                throw new FeedbackError(422,'invalid');
            }
            if ($action==='deleted') {
                $this->db->table('feedback_git_retired_comments')->insertOrIgnore(['remote_id'=>$remote,'created'=>$this->now]);
            }
            $links = $this->visible()->where('l.kind','issue')->where('l.number',$number)->where('l.remote_id',$issue['id'])->get();
            foreach ($links as $link) {
                if ($action==='deleted') {
                    $key = ['link'=>$link->id,'kind'=>'comment','remote_id'=>$remote];
                    foreach (['feedback_git_messages','feedback_git_counts','feedback_git_votes'] as $table) {
                        $this->db->table($table)->where($key)->delete();
                    }
                    $this->db->table('feedback_git_receipts')->where('link',$link->id)->where('comment',$remote)->delete();
                } elseif (in_array($action,['created','edited'],true)) {
                    $this->applyComment($link,$comment,$batch);
                }
            }
            return true;
        },3);
    }
}
