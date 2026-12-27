<?php
declare(strict_types=1);

use Flarum\Discussion\Discussion;
use Flarum\Discussion\Event\Deleting as DeletingDiscussion;
use Flarum\Group\Group;
use Flarum\Post\CommentPost;
use Flarum\Post\Event\Deleting as DeletingPost;

trait FeedbackRemoval
{
    private function visibleReplies(int $topic, int $first)
    {
        return $this->visibleAuthors(CommentPost::where('posts.discussion_id', $topic), 'posts.user_id')->whereNull('posts.hidden_at')
            ->where('posts.id', '<>', $first)->where('posts.number', '>', 1)
            ->where('posts.type', 'comment')->where('posts.is_private', 0)
            ->join('feedback_people as p', 'p.user_id', '=', 'posts.user_id')
            ->leftJoin('feedback_staff_posts as staff', 'staff.post', '=', 'posts.id')
            ->leftJoin('group_user as admins', function ($join) {
                $join->on('admins.user_id', '=', 'posts.user_id')->where('admins.group_id', Group::ADMINISTRATOR_ID);
            })
            ->select('posts.*', 'p.display_name as speaker', 'staff.post as badge', 'admins.user_id as moderator');
    }

    private function staffReply(CommentPost $post): bool
    {
        return $post->badge !== null || $post->moderator !== null;
    }

    private function canDeleteTopic(int $owner): bool
    {
        return $this->admin || $this->actor?->id === $owner;
    }

    private function canDeleteReply(int $owner, CommentPost $post): bool
    {
        return $this->admin || ($this->actor && !$this->staffReply($post) &&
            ($this->actor->id === $owner || $this->actor->id === $post->user_id));
    }

    private function remove(array $input, bool $wholeTopic): array
    {
        $this->rate('remove', 40, 60);
        $topic = $input['topic'] ?? null;
        $post = $input['post'] ?? null;
        if (!is_int($topic) || $topic < 1 || ($wholeTopic ? array_key_exists('post', $input) : !is_int($post) || $post < 1)) {
            throw new FeedbackError(422, 'invalid');
        }
        return $this->db->transaction(function () use ($topic, $post, $wholeTopic) {
            $record = $this->baseQuery()->where('f.topic', $topic)->first(['d.user_id', 'd.first_post_id']);
            if (!$record || !$record->first_post_id) throw new FeedbackError(404, 'missing');
            $replies = $this->visibleReplies($topic, $record->first_post_id);
            if ($wholeTopic) {
                if (!$this->canDeleteTopic($record->user_id)) throw new FeedbackError(403, 'denied');
                $discussion = Discussion::findOrFail($topic);
                $source = $this->db->table('feedback_git_imports')->where('topic',$topic)->value('remote_id');
                if ($source) $this->db->table('feedback_git_excluded')->insertOrIgnore(['remote_id'=>$source,'created'=>time()]);
                $this->db->table('feedback_git_snapshots')->whereIn('remote_id',$this->db->table('feedback_git_links')
                    ->where('topic',$topic)->where('kind','issue')->select('remote_id'))->delete();
                $this->queueIssueRemoval($record->user_id, $topic);
                $protected = !$this->admin && $replies->where(function ($query) {
                    $query->whereNotNull('staff.post')->orWhereNotNull('admins.user_id');
                })->exists();
                if ($protected) {
                    $discussion->hide($this->actor)->saveOrFail();
                    $postIds = $this->db->table('posts')->where('discussion_id', $topic)->select('id');
                    $this->db->table('feedback_supplements')->whereIn('post', $postIds)->delete();
                    $this->db->table('feedback_github')->whereIn('post', $postIds)->delete();
                    $this->db->table('feedback_images')->whereIn('post', $postIds)->delete();
                    $this->db->table('feedback_files')->whereIn('post', $postIds)->delete();
                    $this->db->table('feedback_topics')->where('topic', $topic)->delete();
                } else {
                    $this->events->dispatch(new DeletingDiscussion($discussion, $this->actor));
                    if (!$discussion->delete()) throw new FeedbackError(503, 'unavailable');
                }
                $this->dispatchEventsFor($discussion, $this->actor);
            } else {
                $reply = $replies->where('posts.id', $post)->first();
                if (!$reply) throw new FeedbackError(404, 'missing');
                if (!$this->canDeleteReply($record->user_id, $reply)) throw new FeedbackError(403, 'denied');
                $reply->load('discussion');
                $this->events->dispatch(new DeletingPost($reply, $this->actor, []));
                if (!$reply->delete()) throw new FeedbackError(503, 'unavailable');
                $this->dispatchEventsFor($reply, $this->actor);
            }
            return ['deleted' => true];
        }, 3);
    }
}
