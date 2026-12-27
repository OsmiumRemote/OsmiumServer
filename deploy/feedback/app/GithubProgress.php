<?php
declare(strict_types=1);

trait GithubProgress
{
    private function labelProgress(array $labels, bool $suggestion): ?string
    {
        $states = [];
        foreach ($labels as $label) {
            $name = mb_strtolower(trim((string)($label['name'] ?? '')));
            $name = preg_replace('/^(?:status|progress|状态|进度)\s*[:：\/-]\s*/u','',$name);
            $name = preg_replace('/[\s_-]+/u',' ',$name);
            $value = match ($name) {
                'in progress','working on it','in development','处理中','开发中','进行中'=>'in_progress',
                'needs info','needs information','more info needed','waiting for feedback','待补充','等待反馈'=>'need_info',
                'reviewing','in review','under review','investigating','审核中','排查中','评估中'=>'reviewing',
                'planned','accepted','已采纳','已计划'=>$suggestion ? 'planned' : 'reviewing',
                'resolved','fixed','done','completed','已完成','已解决','已实现'=>'fixed',
                'wontfix','invalid','duplicate','not planned','暂不采纳'=>$suggestion ? 'declined' : 'closed',
                'submitted','todo','待处理','已提交'=>'submitted',
                default=>null
            };
            if ($value) $states[$value] = true;
        }
        foreach (['fixed','declined','closed','need_info','in_progress','reviewing','planned','submitted'] as $value) {
            if (isset($states[$value])) return $value;
        }
        return null;
    }

    private function progress(object $link, int $number, string $remote, ?int $updated, array $labels, ?string $signal = null): void
    {
        $changed = $link->remote_state!==$remote;
        $complete = ($link->kind==='issue' && $remote==='closed') || ($link->kind==='pull' && $remote==='merged');
        $before = $this->labelProgress(json_decode($link->labels ?? '[]',true,6,JSON_THROW_ON_ERROR),(bool)$link->category);
        $label = $this->labelProgress($labels,(bool)$link->category);
        $reason = $remote;
        if ($complete) {
            if (!$changed) return;
            $state = 'fixed';
        } elseif ($link->kind==='pull' && $remote==='closed') {
            return;
        } else {
            if ($this->db->table('feedback_git_links')->where('topic',$link->topic)->where('id','<>',$link->id)
                ->whereRaw("((kind='issue' AND remote_state='closed') OR (kind='pull' AND remote_state='merged'))")->exists()) return;
            if ($remote==='open' && $link->remote_state==='closed') {
                $state = in_array($label,['fixed','declined','closed'],true) ? 'in_progress' : ($label ?: 'in_progress');
            } elseif ($label!==$before && $label) {
                $state = $label;
                $reason = 'label';
            } elseif ($changed && $link->kind==='pull') {
                $state = $remote==='draft' ? 'in_progress' : 'reviewing';
                $reason = $remote==='draft' ? 'draft' : ($link->remote_state===null ? 'linked' : 'ready');
            } elseif ($signal && !$label && !in_array($link->local_state,['closed','fixed','declined'],true)) {
                $state = 'in_progress';
                $reason = $signal;
            } elseif ($before && !$label && $link->local_state===$before) {
                $last = $this->db->table('feedback_changes as c')->leftJoin('feedback_git_transitions as g','g.change_id','=','c.id')
                    ->where('c.topic',$link->topic)->orderByDesc('c.id')->first(['g.number','g.remote_state']);
                if (!$last || $last->number!==$number || $last->remote_state!=='label') return;
                $state = 'submitted';
                $reason = 'label';
            } else return;
        }
        if ($link->local_state===$state) return;
        $stamp = $updated ?? $this->now;
        $this->db->statement('UPDATE feedback_topics SET state=?,updated=MAX(updated,?) WHERE topic=?',[$state,$stamp,$link->topic]);
        $id = $this->db->table('feedback_changes')->insertGetId(['topic'=>$link->topic,'actor'=>1,'state'=>$state,'created'=>$stamp]);
        $this->db->table('feedback_git_transitions')->insert(['change_id'=>$id,'kind'=>$link->kind,'number'=>$number,'remote_state'=>$reason]);
    }

    private function syncProgress(object $link, array $source, array $labels, string $remote, int $updated): void
    {
        $rollup = $source['sub_issues_summary'] ?? [];
        $total = max(0,(int)($rollup['total'] ?? 0));
        $done = min($total,max(0,(int)($rollup['completed'] ?? 0)));
        if (!$total) {
            $text = preg_replace('/^(?: {0,3})(?:\x60{3,}|~{3,})[^\n]*\n.*?^(?: {0,3})(?:\x60{3,}|~{3,})\s*$/ms','',$source['body'] ?? '');
            $text = preg_replace('/^#{1,6}\h+[^\n]*(?:前置确认|提交前|前置检查|prerequisites?|before submitting|pre[ -]?submission)[^\n]*(?:\n(?!#{1,6}\h)[^\n]*)*/imu','',$text);
            $text = preg_replace('/<!--[\s\S]*?-->/u','',$text);
            $total = preg_match_all('/^\h*(?:[-*+]|\d+\.)\h+\[([xX ])\]\h+/m',$text,$tasks);
            $done = count(array_filter($tasks[1],static fn ($mark) => $mark!==' '));
        }
        $assigned = !empty($source['assignees']);
        $milestone = mb_substr(GithubPublicText::clean((string)($source['milestone']['title'] ?? '')),0,160);
        $old = $this->db->table('feedback_git_progress')->where('link',$link->id)->first();
        $signal = $done>0 && (!$old || $done>$old->done) ? 'tasks' : ($assigned && !$old?->assigned ? 'assigned' : null);
        $this->db->table('feedback_git_progress')->updateOrInsert(['link'=>$link->id],[
            'total'=>$total,'done'=>$done,'milestone'=>$milestone ?: null,'assigned'=>(int)$assigned
        ]);
        $this->progress($link,$source['number'],$remote,$updated,$labels,$signal);
    }

    public function mirrorPull(array $pull): bool
    {
        $number = $pull['number'] ?? null;
        if (!is_int($number) || $number<1 || !is_int($pull['id'] ?? null) || ($pull['base']['repo']['id'] ?? null)!==1466886638 ||
            ($pull['url'] ?? '')!==self::API.'/pulls/'.$number || ($pull['html_url'] ?? '')!==GithubPublicText::target('pull',$number)) {
            throw new FeedbackError(422,'invalid');
        }
        $updated = $this->catalogueDate($pull,'updated_at');
        $links = $this->visible()->where('l.kind','pull')->where('l.number',$number)->where('l.remote_id',$pull['id'])->get();
        $remote = !empty($pull['merged_at']) ? 'merged' : (($pull['state'] ?? '')==='closed' ? 'closed' :
            (!empty($pull['draft']) ? 'draft' : 'open'));
        $labels = array_map(static fn ($label) => ['name'=>$label['name'],'color'=>$label['color']],array_slice($pull['labels'] ?? [],0,100));
        foreach ($links as $link) {
            if ($link->remote_stamp>$updated) continue;
            $this->syncProgress($link,$pull,$labels,$remote,$updated);
            $this->syncLabels($link,$labels);
            $this->update($link,['title'=>GithubPublicText::clean($pull['title']),'remote_state'=>$remote,
                'remote_stamp'=>$updated,'checked'=>$this->now]);
        }
        return $links->isNotEmpty();
    }
}
