<?php
declare(strict_types=1);

final class PluginStore
{
    public const REPO = 'OsmiumRemote/OsmiumPlugins';
    public const ID = '/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/D';
    public const SOURCE = '~^https://github\.com/([A-Za-z0-9-]{1,39}/[A-Za-z0-9_-][A-Za-z0-9_.-]{0,99})/?$~D';
    public const SPONSOR = '~^https://(?:github\.com/sponsors/|ko-fi\.com/|(?:www\.)?patreon\.com/|afdian\.(?:com|net)/a/)[a-zA-Z0-9_-]{1,80}/?$~D';
    private PDO $db;

    public function __construct(public readonly string $dir = '/data/plugins')
    {
        if (!is_dir($dir) && !mkdir($dir,0700,true) && !is_dir($dir)) throw new RuntimeException('Storage');
        $this->db = new PDO('sqlite:'.$dir.'/registry.sqlite', null, null, [
            PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION, PDO::ATTR_DEFAULT_FETCH_MODE=>PDO::FETCH_ASSOC
        ]);
        $this->db->exec('PRAGMA busy_timeout=5000;PRAGMA trusted_schema=OFF');
        if ((int)$this->db->query('PRAGMA user_version')->fetchColumn() === 0) {
            $this->db->exec(file_get_contents(__DIR__.'/plugins.sql'));
        }
    }

    public function sql(string $query, array $args=[]): PDOStatement
    {
        $stmt = $this->db->prepare($query);
        $stmt->execute($args);
        return $stmt;
    }

    public function atomic(callable $action): mixed
    {
        $this->db->exec('BEGIN IMMEDIATE');
        try {
            $out = $action();
            $this->db->exec('COMMIT');
            return $out;
        } catch (Throwable $error) {
            $this->db->exec('ROLLBACK');
            throw $error;
        }
    }

    public static function check(bool $ok, int $code=422, string $error='invalid'): void
    {
        if (!$ok) throw new FeedbackError($code, $error);
    }

    public static function id(mixed $id): string
    {
        self::check(is_string($id) && strlen($id)<=80 && preg_match(self::ID,$id)===1);
        return $id;
    }

    public function enroll(int $user, array $payload): array
    {
        self::check(($payload['consent'] ?? false) === true);
        $this->sql('INSERT OR IGNORE INTO developers(user) VALUES(?)',[$user]);
        return ['ok'=>true];
    }

    public function developer(int $user): array
    {
        $enrolled = (bool)$this->sql('SELECT 1 FROM developers WHERE user=?',[$user])->fetchColumn();
        return ['enrolled'=>$enrolled, 'available'=>$this->online(),
            'items'=>$this->sql('SELECT id,plugin,repo,sha,pr,state,created FROM submissions WHERE user=? ORDER BY id DESC LIMIT 40',[$user])->fetchAll()];
    }

    private function online(): bool
    {
        return is_file($this->dir.'/pulse') && filemtime($this->dir.'/pulse')>time()-150;
    }

    public function submit(int $user, array $payload): array
    {
        self::check((bool)$this->sql('SELECT 1 FROM developers WHERE user=?',[$user])->fetchColumn(),403,'join');
        self::check($this->online(),503,'offline');
        $id = self::id($payload['id'] ?? '');
        $repo = $payload['repo'] ?? '';
        $sha = $payload['sha'] ?? '';
        self::check(is_string($repo) && preg_match(self::SOURCE,$repo,$match) === 1 &&
            is_string($sha) && preg_match('/^[a-f0-9]{40}$/D',$sha) === 1 && ($payload['consent'] ?? false) === true);
        return $this->atomic(function() use ($user,$id,$match,$sha) {
            self::check($this->sql('SELECT count(*) FROM submissions WHERE user=? AND created>unixepoch()-86400',[$user])->fetchColumn()<5,429,'slow');
            self::check(!$this->sql("SELECT 1 FROM submissions WHERE user=? AND plugin=? AND (state IN ('queued','sending') OR (sha=? AND pr IS NOT NULL))",
                [$user,$id,$sha])->fetchColumn(),409,'duplicate');
            $this->sql('INSERT INTO submissions(user,plugin,repo,sha) VALUES(?,?,?,?)',[$user,$id,$match[1],$sha]);
            return ['ok'=>true];
        });
    }

    public function listing(array $input, bool $admin=false): array
    {
        $filter = $admin ? "state IN ('review','live','hidden')" : "state='live'";
        $q = $input['q'] ?? '';
        self::check(is_string($q) && mb_strlen($q) <= 80);
        $params = [];
        if ($q !== '') {
            $filter .= ' AND instr(search,?)>0';
            $params[] = mb_strtolower($q);
        }
        $page = max(1,min(10000,filter_var($input['page'] ?? 1,FILTER_VALIDATE_INT) ?: 1));
        $total = (int)$this->sql("SELECT count(*) FROM versions WHERE $filter",$params)->fetchColumn();
        $rows = $this->sql("SELECT metadata,state,created FROM versions WHERE $filter ORDER BY (state='review') DESC,created DESC,id LIMIT 16 OFFSET ".(($page-1)*16),$params);
        $items = [];
        foreach ($rows as $row) {
            $item = json_decode($row['metadata'],true,14,JSON_THROW_ON_ERROR);
            $locale=$input['lang'] ?? '';
            if (is_string($locale) && isset($item['locales'][$locale])) {
                $names=$item['locales'][$locale];
                $item['name']=$names[$item['name']] ?? $item['name'];
                $item['description']=$names[$item['description']] ?? $item['description'];
            }
            unset($item['locales']);
            $items[] = $item + ['state'=>$row['state'],'created'=>$row['created']];
        }
        return compact('total','items','page');
    }

    public function detail(string $id, ?string $digest=null): array
    {
        $row = $digest === null
            ? $this->sql("SELECT * FROM versions WHERE id=? AND state='live'",[$id])->fetch()
            : $this->sql("SELECT * FROM versions WHERE id=? AND digest=? AND state IN ('review','live','hidden')",[$id,$digest])->fetch();
        self::check((bool)$row,404,'missing');
        return json_decode($row['metadata'],true,14,JSON_THROW_ON_ERROR) + ['state'=>$row['state'],'created'=>$row['created']];
    }

    public function decide(int $admin, array $input): array
    {
        $digest = $input['digest'] ?? '';
        $state = $input['state'] ?? '';
        self::check(is_string($digest) && preg_match('/^[0-9a-f]{64}$/D',$digest) && in_array($state,['live','rejected','hidden'],true));
        return $this->atomic(function() use ($digest,$admin,$state) {
            $row = $this->sql('SELECT * FROM versions WHERE digest=?',[$digest])->fetch();
            self::check($row && ($state==='hidden' ? $row['state']==='live' : $row['state']==='review'),409,'stale');
            if ($state==='live') {
                self::check(hash_equals($digest,hash_file('sha256',$this->dir.'/'.$digest.'.osplugin')),409,'stale');
                $prior = $this->sql('SELECT version FROM versions WHERE id=? AND published IS NOT NULL',[$row['id']]);
                foreach ($prior as $version) self::check(version_compare($row['version'],$version['version'],'>'),409,'stale');
                $this->sql("UPDATE versions SET state='retired' WHERE id=? AND state='live'",[$row['id']]);
            }
            $this->sql("UPDATE versions SET state=?,published=CASE WHEN ?='live' THEN unixepoch() ELSE published END WHERE digest=?",[$state,$state,$digest]);
            $this->sql('INSERT INTO decisions(admin,digest,state) VALUES(?,?,?)',[$admin,$digest,$state]);
            $this->sql('UPDATE submissions SET state=? WHERE pr=?',[$state,$row['pr']]);
            return ['ok'=>true];
        });
    }

    public function deliver(string $digest,string $file,bool $review): never
    {
        $row = $this->sql("SELECT state FROM versions WHERE digest=?",[$digest])->fetch();
        self::check($row && ($row['state']==='live' || ($review && $file!=='plugin.osplugin' && $row['state']==='review')),404,'missing');
        $path = $this->dir.'/'.$digest.($file==='plugin.osplugin' ? '.osplugin' : '.'.$file);
        self::check(is_file($path) && !is_link($path),404,'missing');
        if ($file==='plugin.osplugin') {
            header('Content-Type: application/octet-stream');
            header('Content-Disposition: attachment; filename="plugin.osplugin"');
        } else header('Content-Type: image/png');
        header('Content-Length: '.filesize($path));
        readfile($path);
        exit;
    }
}
