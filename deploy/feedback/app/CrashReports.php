<?php
declare(strict_types=1);

require_once __DIR__.'/CrashEnvelope.php';
require_once __DIR__.'/CrashQueries.php';
require_once __DIR__.'/CrashArchive.php';

final class CrashReports
{
    use CrashQueries;
    use CrashArchive;

    private const WEB = 'https://web.osmium.org.cn';
    private const DIRECTORY = '/data/diagnostics';
    private const CAPACITY = 50000;
    private const RETENTION = 30 * 86400;
    private const STATES = ['open','resolved','ignored'];
    private readonly PDO $db;

    public static function receive(string $method): never
    {
        $origin = $_SERVER['HTTP_ORIGIN'] ?? '';
        header('Vary: Origin');
        if ($origin !== '' && $origin !== self::WEB) respond(['error'=>'origin'], 403);
        if ($origin === self::WEB) {
            header('Access-Control-Allow-Origin: '.self::WEB);
            header('Access-Control-Allow-Methods: POST, OPTIONS');
            header('Access-Control-Allow-Headers: Content-Type, X-Feedback-Ticket');
            header('Access-Control-Max-Age: 600');
            if ($method === 'OPTIONS') {
                http_response_code(204);
                exit;
            }
        }
        if ($method !== 'POST') respond(['error'=>'method'], 405);
        if ($_COOKIE || isset($_SERVER['HTTP_AUTHORIZATION']) ||
            strtolower(trim(explode(';', $_SERVER['CONTENT_TYPE'] ?? '')[0])) !== 'application/json')
            respond(['error'=>'denied'], 403);
        if ((int)($_SERVER['CONTENT_LENGTH'] ?? 0) > 32768) respond(['error'=>'limit'], 413);
        try {
            $body = file_get_contents('php://input', false, null, 0, 32769);
            if (!is_string($body) || strlen($body) > 32768) respond(['error'=>'limit'], 413);
            $bridge = new Bridge();
            $claim = $bridge->crashClaim($_SERVER['HTTP_X_FEEDBACK_TICKET'] ?? '', $body);
            if (($claim['platform'] === 'web') !== ($origin === self::WEB)) throw new FeedbackError(403, 'origin');
            $events = CrashEnvelope::parse($body, $claim);
            $store = new self($bridge);
            $accepted = $store->ingest($claim, $events);
            respond(['ok'=>true, 'accepted'=>$accepted, 'duplicate'=>count($events)-$accepted]);
        } catch (FeedbackError $error) {
            if ($error->status === 429) header('Retry-After: 900');
            respond(['error'=>$error->getMessage()], $error->status);
        } catch (Throwable $error) {
            error_log('Diagnostics ingestion unavailable: '.get_class($error).' '.basename($error->getFile()).':'.$error->getLine());
            respond(['error'=>'unavailable'], 503);
        }
    }

    public function __construct(private readonly Bridge $bridge)
    {
        $mask = umask(0077);
        try {
            $root = self::DIRECTORY;
            if (!is_dir($root) && !@mkdir($root, 0700) && !is_dir($root)) throw new RuntimeException('diagnostics');
            if (is_link($root)) throw new RuntimeException('diagnostics');
            $this->db = new PDO('sqlite:'.$root.'/errors.sqlite', null, null, [
                PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION, PDO::ATTR_DEFAULT_FETCH_MODE=>PDO::FETCH_ASSOC,
                PDO::ATTR_TIMEOUT=>3, PDO::ATTR_STRINGIFY_FETCHES=>false
            ]);
            $this->db->exec('PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON; PRAGMA journal_size_limit=8388608');
            $version = (int)$this->db->query('PRAGMA user_version')->fetchColumn();
            if (!$version) {
                $this->db->exec('PRAGMA journal_mode=WAL');
                $this->write(function (): void {
                    $this->db->exec(<<<'SQL'
                        CREATE TABLE IF NOT EXISTS receipts(nonce TEXT PRIMARY KEY,expires INTEGER NOT NULL) WITHOUT ROWID;
                        CREATE INDEX IF NOT EXISTS expiry ON receipts(expires);
                        CREATE TABLE IF NOT EXISTS issues(
                          fingerprint TEXT PRIMARY KEY, state TEXT NOT NULL DEFAULT 'open', changed INTEGER NOT NULL,
                          rev INTEGER NOT NULL DEFAULT 1, regressions INTEGER NOT NULL DEFAULT 0
                        ) WITHOUT ROWID;
                        CREATE TABLE IF NOT EXISTS events(
                          id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL REFERENCES issues(fingerprint),
                          at INTEGER NOT NULL, received INTEGER NOT NULL, platform TEXT NOT NULL, release TEXT NOT NULL,
                          level TEXT NOT NULL, stage TEXT NOT NULL, type TEXT NOT NULL, account TEXT NOT NULL,
                          device TEXT NOT NULL, sealed TEXT NOT NULL
                        );
                        CREATE INDEX IF NOT EXISTS by_time ON events(at DESC);
                        CREATE INDEX IF NOT EXISTS by_issue ON events(fingerprint,at DESC,id DESC);
                        CREATE INDEX IF NOT EXISTS by_received ON events(received);
                        CREATE INDEX IF NOT EXISTS by_account ON events(account,received);
                        CREATE INDEX IF NOT EXISTS by_device ON events(device,received);
                        CREATE TABLE IF NOT EXISTS changes(
                          id INTEGER PRIMARY KEY, fingerprint TEXT NOT NULL REFERENCES issues(fingerprint) ON DELETE CASCADE,
                          at INTEGER NOT NULL, state TEXT NOT NULL, actor TEXT NOT NULL
                        );
                        CREATE INDEX IF NOT EXISTS change_time ON changes(fingerprint,id DESC);
                        CREATE TABLE IF NOT EXISTS access_log(id INTEGER PRIMARY KEY, at INTEGER NOT NULL, sealed TEXT NOT NULL);
                        CREATE INDEX IF NOT EXISTS read_time ON access_log(at);
                        CREATE TABLE IF NOT EXISTS housekeeping(id INTEGER PRIMARY KEY,ran INTEGER NOT NULL);
                        INSERT OR IGNORE INTO housekeeping VALUES(1,0);
                        PRAGMA user_version=1;
                        SQL);
                });
            } elseif ($version > 2) {
                throw new RuntimeException('version');
            }
            if ($version < 2) $this->prepareArchive();
            $this->maintain();
        } finally {
            umask($mask);
        }
    }

    public function maintain(): void
    {
        if ((int)$this->query('SELECT ran FROM housekeeping WHERE id=1')->fetchColumn() >= time()-600) return;
        $this->write(function (): void {
            $now = time();
            if (!$this->query('UPDATE housekeeping SET ran=? WHERE id=1 AND ran<?', [$now,$now-600])->rowCount()) return;
            $this->query('DELETE FROM receipts WHERE expires<?', [$now]);
            $this->query('DELETE FROM events WHERE at<?', [$now-self::RETENTION]);
            $this->query('DELETE FROM changes WHERE at<?', [$now-self::RETENTION]);
            $this->query('DELETE FROM access_log WHERE at<?', [$now-self::RETENTION]);
            $this->db->exec('DELETE FROM issues WHERE NOT EXISTS(SELECT 1 FROM events WHERE events.fingerprint=issues.fingerprint)');
        });
    }

    private function query(string $sql, array $parameters=[]): PDOStatement
    {
        $statement = $this->db->prepare($sql);
        foreach ($parameters as $index=>$value) {
            $statement->bindValue($index+1, $value, is_int($value) ? PDO::PARAM_INT : PDO::PARAM_STR);
        }
        $statement->execute();
        return $statement;
    }

    private function write(callable $operation): mixed
    {
        $this->db->exec('BEGIN IMMEDIATE');
        try {
            $result = $operation();
            $this->db->exec('COMMIT');
            return $result;
        } catch (Throwable $error) {
            $this->db->exec('ROLLBACK');
            throw $error;
        }
    }

    private function ingest(array $claim, array $batch): int
    {
        return $this->write(function () use ($claim, $batch): int {
            $now = time();
            if (!$this->query('INSERT OR IGNORE INTO receipts VALUES(?,?)', [$claim['nonce'],$now+90])->rowCount())
                throw new FeedbackError(409, 'replay');
            $fresh = [];
            foreach ($batch as $id=>$event) {
                if (!$this->query('SELECT 1 FROM events WHERE id=?', [$id])->fetchColumn()) $fresh[] = $event;
            }
            $count = count($fresh);
            if (!$count) return 0;
            foreach (['device'=>36, 'account'=>100] as $key=>$limit) {
                $used = $this->query("SELECT count(*) FROM events WHERE $key=? AND received>=?", [$claim[$key],$now-3600])->fetchColumn();
                if ($used+$count > $limit) throw new FeedbackError(429, 'rate');
            }
            if ($this->query('SELECT count(*) FROM events WHERE received>=?', [$now-60])->fetchColumn()+$count > 600)
                throw new FeedbackError(429, 'rate');
            foreach ($fresh as $event) {
                $fingerprint = $event['fingerprint'];
                $this->query('INSERT OR IGNORE INTO issues(fingerprint,changed) VALUES(?,?)', [$fingerprint,$now]);
                $sealed = $this->bridge->seal('crash:'.$event['key'], $event['detail']);
                $this->query('INSERT INTO events VALUES(?,?,?,?,?,?,?,?,?,?,?,?)', [
                    $event['key'], $fingerprint, $event['at'], $now, $claim['platform'], $event['release'],
                    $event['level'], $event['stage'], $event['type'], $claim['account'], $claim['device'],
                    $sealed
                ]);
                $this->queueArchive($event['key'], $event['at'], $sealed);
                $reopened = $this->query("UPDATE issues SET state='open',changed=?,rev=rev+1,regressions=regressions+1
                    WHERE fingerprint=? AND state='resolved' AND changed<?", [$now,$fingerprint,$event['at']]);
                if ($reopened->rowCount()) {
                    $this->query("INSERT INTO changes(fingerprint,at,state,actor) VALUES(?,?,'regression','')", [$fingerprint,$now]);
                }
            }
            $overflow = (int)$this->query('SELECT count(*) FROM events')->fetchColumn()-self::CAPACITY;
            if ($overflow > 0) $this->query('DELETE FROM events WHERE rowid IN (SELECT rowid FROM events ORDER BY at LIMIT ?)', [$overflow]);
            return $count;
        });
    }
}
