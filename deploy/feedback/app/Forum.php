<?php
declare(strict_types=1);

use Flarum\Api\Client;
use Flarum\Foundation\DispatchEventsTrait;
use Flarum\Group\Group;
use Flarum\User\User;
use Illuminate\Database\ConnectionInterface;
use Illuminate\Contracts\Events\Dispatcher;

require_once __DIR__.'/Topics.php';
require_once __DIR__.'/ReplyThreads.php';
require_once __DIR__.'/FeedbackMedia.php';
require_once __DIR__.'/FeedbackFiles.php';
require_once __DIR__.'/FeedbackRemoval.php';
require_once __DIR__.'/Diagnostics.php';
require_once __DIR__.'/Community.php';
require_once __DIR__.'/Documents.php';
require_once __DIR__.'/WikiNotes.php';
require_once __DIR__.'/WikiSections.php';
require_once __DIR__.'/GithubTracking.php';

final class Forum
{
    use Topics;
    use ReplyThreads;
    use FeedbackMedia;
    use FeedbackFiles;
    use FeedbackRemoval;
    use Diagnostics;
    use Community;
    use Documents;
    use WikiNotes;
    use WikiSections;
    use GithubTracking;
    use DispatchEventsTrait;

    public const ORIGIN = 'https://feedback.osmium.org.cn';
    private const COOKIE = '__Host-osmium_feedback';
    private const PLATFORMS = ['windows', 'macos', 'linux', 'android', 'ios', 'harmony', 'web'];
    private const STATES = ['submitted', 'reviewing', 'need_info', 'in_progress', 'fixed', 'closed'];
    private const SUGGESTION_CATEGORIES = ['feature', 'improvement'];
    private const SUGGESTION_STATES = ['planned', 'declined'];
    private ?User $actor = null;
    private ?object $session = null;
    private ?array $identity = null;
    private string $grant = '';
    private bool $admin = false;
    private array $blocked = [];
    private readonly Dispatcher $events;

    public function __construct(
        private readonly ConnectionInterface $db,
        private readonly Client $client,
        private readonly Bridge $bridge
    ) {
        $this->events = User::getEventDispatcher();
    }

    public function syncPerson(string $uid, bool $admin, ?string $displayName = null): int
    {
        if (!preg_match('/^[0-9a-f-]{36}$/Di', $uid)) throw new RuntimeException('Invalid account');
        $person = $this->db->table('feedback_people')->where('uid', $uid)->first();
        if (!$person) {
            $user = new User();
            $user->username = 'osm_'.bin2hex(random_bytes(10));
            $user->email = $user->username.'@osmium.invalid';
            $user->password = null;
            $user->is_email_confirmed = true;
            $user->saveOrFail();
            $id = (int) $user->id;
            $this->db->table('feedback_people')->insert([
                'uid' => $uid, 'user_id' => $id, 'display_name' => $displayName ?: 'Osmium-'.$id
            ]);
        } else {
            $id = (int) $person->user_id;
            if ($displayName !== null && $person->display_name !== ($displayName ?: 'Osmium-'.$id)) {
                $this->db->table('feedback_people')->where('uid', $uid)->update(['display_name' => $displayName ?: 'Osmium-'.$id]);
            }
        }
        $group = ['user_id' => $id, 'group_id' => Group::ADMINISTRATOR_ID];
        if ($admin) {
            $this->db->table('group_user')->insertOrIgnore($group);
        } else {
            $this->db->table('group_user')->where($group)->delete();
        }
        return $id;
    }

    private function cookie(string $value, int $expires): void
    {
        setcookie(self::COOKIE, $value, ['expires' => $expires, 'path' => '/', 'secure' => true,
            'httponly' => true, 'samesite' => 'Lax']);
    }

    private function discard(): void
    {
        if ($this->session) {
            $this->db->table('feedback_sessions')->where('sid', $this->session->sid)->delete();
        }
        $this->cookie('', 1);
        $this->actor = $this->session = $this->identity = null;
        $this->admin = false;
        $this->grant = '';
    }

    public function authenticate(bool $includeAvatar = false, bool $replacing = false): void
    {
        $token = $_COOKIE[self::COOKIE] ?? '';
        if (!is_string($token) || !preg_match('/^[0-9a-f]{64}$/D', $token)) return;
        $sid = hash('sha256', $token);
        $this->session = $this->db->table('feedback_sessions')->where('sid', $sid)->where('expires', '>', time())->first();
        if (!$this->session || $replacing) return;
        $this->grant = $this->bridge->open('grant:'.$sid, $this->session->grant_data);
        try {
            $account = $this->bridge->call('account', ['grant' => $this->grant, 'includeAvatar' => $includeAvatar]);
        } catch (FeedbackError $error) {
            if ($error->status !== 401) throw $error;
            $this->discard();
            return;
        }
        $person = $this->db->table('feedback_people')->where('user_id', $this->session->user_id)->first();
        if (!$person || $person->uid !== $account['uid']) {
            $this->discard();
            return;
        }
        if ($this->suspended($person->user_id) && !$account['admin']) {
            $this->discard();
            throw new FeedbackError(403, 'suspended');
        }
        if (!is_array($account['blocked'] ?? null)) throw new FeedbackError(503, 'unavailable');
        if ($account['blocked']) {
            $this->blocked = $this->db->table('feedback_people')->whereRaw('uid IN (SELECT value FROM json_each(?))',
                [json_encode($account['blocked'], JSON_THROW_ON_ERROR)])->orderBy('user_id')->pluck('user_id')->all();
        }
        $this->actor = User::findOrFail($person->user_id);
        $this->identity = $account;
        $this->admin = $account['admin'] === true;
        if ($this->admin !== $this->actor->isAdmin() || $person->display_name !== ($account['name'] ?: 'Osmium-'.$person->user_id)) {
            $this->db->transaction(fn () => $this->syncPerson($account['uid'], $this->admin, $account['name']));
            FeedbackCache::invalidate();
            $this->actor = User::findOrFail($person->user_id);
        }
    }

    public function viewScope(): string
    {
        if (!$this->actor) return 'guest';
        return ($this->admin ? 'admin:' : 'user:').$this->actor->id.':'.hash('sha256', implode(',', $this->blocked));
    }

    public function redeem(array $input, bool $native = false): void
    {
        $ticket = $input['ticket'] ?? '';
        if (!is_string($ticket) || !preg_match('/^fb_[a-zA-Z0-9_-]{43}$/D', $ticket)) throw new FeedbackError(401, 'login');
        $profile = $this->bridge->call('redeem', ['ticket' => $ticket, 'native' => $native]);
        $draft = $profile['draft'];
        $grant = $draft['grant'];
        $transfer = $draft['transfer'] ?? null;
        if ($native !== is_array($transfer) || ($native && $draft['platform'] === 'web')) throw new FeedbackError(403, 'denied');
        unset($draft['grant'], $draft['expires'], $draft['transfer']);
        $draft['logs'] = $this->validateLogs($draft['logs']);
        if ($native) {
            $person = $this->db->table('feedback_people')->where('uid', $profile['uid'])->value('user_id');
            if ($person && !$profile['admin'] && $this->suspended($person)) throw new FeedbackError(403, 'suspended');
            $draft['logs'] = $this->receiveLogSources($ticket, $draft['logs'], $transfer);
        }
        $token = bin2hex(random_bytes(32));
        $sid = hash('sha256', $token);
        $expires = time() + 43200;
        $this->db->transaction(function () use ($sid, $grant, $profile, $draft, $expires) {
            $id = $this->syncPerson($profile['uid'], $profile['admin'] === true, $profile['name']);
            if ($profile['admin']) {
                $this->db->table('feedback_suspensions')->where('user_id', $id)->delete();
            } elseif ($this->suspended($id)) throw new FeedbackError(403, 'suspended');
            if ($this->session) $this->db->table('feedback_sessions')->where('sid', $this->session->sid)->delete();
            $this->db->table('feedback_sessions')->insert([
                'sid' => $sid, 'user_id' => $id, 'grant_data' => $this->bridge->seal('grant:'.$sid, $grant),
                'draft' => $this->bridge->seal('draft:'.$sid, $draft),
                'draft_until' => time() + 1800, 'expires' => $expires
            ]);
            foreach ($draft['logs'] as $log) {
                if (!isset($log['source'])) continue;
                $bound = $this->db->table('feedback_log_objects')->where('id', $log['source']['id'])
                    ->whereNull('sid')->whereNull('topic')->where('expires', '>', time())
                    ->update(['sid' => $sid, 'expires' => time() + 1800]);
                if (!$bound) throw new FeedbackError(503, 'unavailable');
            }
        }, 3);
        FeedbackCache::invalidate();
        $this->cookie($token, $expires);
    }

    public function sessionInfo(bool $documents = false): array
    {
        if (!$this->actor) return ['user' => null];
        $info = [
            'user' => ['id' => $this->actor->id, 'name' => $this->identity['name'] ?: 'Osmium-'.$this->actor->id,
                'avatar' => $this->identity['avatar'] ?? null, 'admin' => $this->admin],
            'csrf' => $this->bridge->csrf($this->session->sid),
            'captcha' => $this->identity['captcha']
        ];
        if ($documents) {
            $info['user']['sectionRole'] = $this->sectionRole();
        } else {
            $draft = $this->readDraft();
            $draft['logs'] = $this->logSummaries($draft['logs']);
            $info['draft'] = $draft;
        }
        return $info;
    }

    public function validateWrite(string $csrf): void
    {
        if (!$this->actor || !$this->session) throw new FeedbackError(401, 'login');
        if (!hash_equals($this->bridge->csrf($this->session->sid), $csrf)) throw new FeedbackError(403, 'csrf');
        if ($this->suspended($this->actor->id)) throw new FeedbackError(403, 'suspended');
    }

    public function crashAdministrator(): array
    {
        if (!$this->actor || !$this->session || !$this->admin || !$this->actor->isAdmin())
            throw new FeedbackError(403, 'denied');
        return ['id'=>(int)$this->actor->id, 'csrf'=>$this->bridge->csrf($this->session->sid)];
    }

    private function rate(string $action, int $limit, int $window): void
    {
        $bucket = $this->actor->id.':'.$action.':'.intdiv(time(), $window);
        $this->db->statement('INSERT INTO feedback_counters(bucket,hits,expires) VALUES (?,1,?) ON CONFLICT(bucket) DO UPDATE SET hits=hits+1',
            [$bucket, time() + $window]);
        if ($this->db->table('feedback_counters')->where('bucket', $bucket)->value('hits') > $limit) {
            throw new FeedbackError(429, 'slow');
        }
    }

    public function pluginDeveloper(array $input): int
    {
        $this->validateWrite($_SERVER['HTTP_X_CSRF_TOKEN'] ?? '');
        $this->rate('plugin', 10, 600);
        $this->verifyDocumentRequest($input);
        return (int)$this->actor->id;
    }

    public function write(string $path, array $input): array
    {
        $this->validateWrite($_SERVER['HTTP_X_CSRF_TOKEN'] ?? '');
        if ($path === '/feedback/files/begin') return $this->startFile($input);
        if ($path === '/feedback/files/ticket') return $this->downloadTicket($input);
        if ($path === '/feedback/logout') {
            $this->discard();
            return [];
        }
        if ($path === '/feedback/clear') {
            $this->db->transaction(fn () => $this->discardDraft(), 3);
            return [];
        }
        if ($path === '/feedback/follow') {
            $this->rate('follow', 40, 60);
            $topic = $this->topicId($input);
            $key = ['user_id' => $this->actor->id, 'topic' => $topic];
            if (($input['follow'] ?? null) === true) {
                $this->db->table('feedback_stars')->insertOrIgnore($key);
            } else {
                $this->db->table('feedback_stars')->where($key)->delete();
            }
            return [];
        }
        if ($path === '/feedback/progress') return $this->progress($input);
        if ($path === '/feedback/reaction') return $this->react($input);
        if ($path === '/feedback/feature') return $this->feature($input);
        if ($path === '/feedback/people') return $this->candidates($input);
        if ($path === '/feedback/block') return $this->blockPerson($input);
        if ($path === '/feedback/suspend') return $this->suspendPerson($input);
        if ($path === '/feedback/docs/propose') return $this->propose($input);
        if ($path === '/feedback/docs/review') return $this->reviewDocument($input);
        if ($path === '/feedback/docs/notes') return $this->suggestDocumentText($input);
        if ($path === '/feedback/docs/notes/review') return $this->reviewDocumentNote($input);
        if ($path === '/feedback/docs/sections') return $this->submitSection($input);
        if ($path === '/feedback/docs/sections/review') return $this->reviewSection($input);
        if ($path === '/feedback/docs/sections/move') return $this->moveDocument($input);
        if ($path === '/feedback/github/bind') return $this->githubBinding($input);
        if ($path === '/feedback/delete-reply') return $this->remove($input, false);
        if ($path === '/feedback/delete-topic') return $this->remove($input, true);
        if ($path === '/feedback/create' || $path === '/feedback/reply') return $this->post($path, $input);
        throw new FeedbackError(404, 'missing');
    }
}
