<?php
declare(strict_types=1);

trait CrashArchive
{
    private const ARCHIVE_AGE = 7 * 86400;
    private const ARCHIVE_SIZE = 4096;

    private function prepareArchive(): void
    {
        $this->write(function (): void {
            if ((int)$this->query('PRAGMA user_version')->fetchColumn() === 2) return;
            $this->db->exec(<<<'SQL'
                CREATE TABLE IF NOT EXISTS archives(
                  event TEXT PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE,
                  object TEXT NOT NULL UNIQUE, digest TEXT NOT NULL, bytes INTEGER NOT NULL,
                  due INTEGER NOT NULL, retry INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
                  stored INTEGER NOT NULL DEFAULT 0
                ) WITHOUT ROWID;
                CREATE INDEX IF NOT EXISTS archive_ready ON archives(retry,event) WHERE stored=0;
                CREATE TABLE IF NOT EXISTS cleanup(
                  object TEXT PRIMARY KEY,retry INTEGER NOT NULL,attempts INTEGER NOT NULL DEFAULT 0
                ) WITHOUT ROWID;
                CREATE INDEX IF NOT EXISTS cleanup_ready ON cleanup(retry);
                CREATE TRIGGER IF NOT EXISTS retire_archive AFTER DELETE ON archives
                WHEN OLD.stored<>0 OR OLD.attempts<>0 BEGIN
                  INSERT OR IGNORE INTO cleanup(object,retry) VALUES(OLD.object,CAST(strftime('%s','now') AS INTEGER)+120);
                END;
                SQL);
            $cursor = $this->query("SELECT e.id,e.at,e.sealed FROM events e LEFT JOIN archives a ON a.event=e.id
                WHERE a.event IS NULL AND e.sealed<>''");
            while ($event = $cursor->fetch()) $this->queueArchive($event['id'], (int)$event['at'], $event['sealed']);
            $cursor->closeCursor();
            $this->db->exec('PRAGMA user_version=2');
        });
    }

    private function queueArchive(string $id, int $at, string $sealed): void
    {
        $bytes = base64_decode($sealed, true);
        if ($bytes === false || strlen($bytes)<=40 || strlen($bytes)>65536) throw new RuntimeException('archive');
        $due = strlen($bytes)>=self::ARCHIVE_SIZE ? time() : $at+self::ARCHIVE_AGE;
        $this->query('INSERT INTO archives(event,object,digest,bytes,due,retry) VALUES(?,?,?,?,?,?)',
            [$id,bin2hex(random_bytes(16)),hash('sha256',$bytes),strlen($bytes),$due,$due]);
    }

    private static function verifyBlob(array $entry, mixed $blob): string
    {
        $bytes = is_string($blob) ? base64_decode($blob,true) : false;
        if ($bytes === false || strlen($bytes)!==(int)$entry['bytes'] || !hash_equals($entry['digest'],hash('sha256',$bytes)))
            throw new FeedbackError(503, 'archive_unavailable');
        return $blob;
    }

    private function fetchArchive(array $entry): string
    {
        try {
            $response = $this->bridge->call('crash-read',['id'=>$entry['object'],'part'=>0]);
            return self::verifyBlob($entry, $response['blob'] ?? null);
        } catch (Throwable) {
            throw new FeedbackError(503,'archive_unavailable');
        }
    }

    private function archiveLocation(string $event): array
    {
        $location = $this->query('SELECT object,digest,bytes,due,stored FROM archives WHERE event=?',[$event])->fetch();
        if (!$location) throw new FeedbackError(503,'archive_unavailable');
        return $location;
    }

    private function readDetails(string $id, string $local, array $entry): array
    {
        $blob = $entry['stored'] ? $this->fetchArchive($entry) : self::verifyBlob($entry,$local);
        try {
            return $this->bridge->open('crash:'.$id,$blob);
        } catch (Throwable) {
            throw new FeedbackError(503,'archive_unavailable');
        }
    }

    public function moveNext(): bool
    {
        $now = time();
        $entry = $this->query('SELECT event,object,digest,bytes,attempts FROM archives
            WHERE stored=0 AND retry<=? ORDER BY retry,event LIMIT 1',[$now])->fetch();
        if (!$entry) return false;
        $id = $entry['event'];
        $delay = min(3600,30 << min(7,(int)$entry['attempts'])) + random_int(1,20);
        $reserved = $this->query('UPDATE archives SET attempts=attempts+1,retry=? WHERE event=? AND object=? AND retry<=? AND stored=0',
            [$now+$delay,$id,$entry['object'],$now]);
        if (!$reserved->rowCount()) return false;
        $sealed = $this->query('SELECT sealed FROM events WHERE id=?',[$id])->fetchColumn();
        if ($sealed === false) return false;
        self::verifyBlob($entry, $sealed);
        $this->bridge->open('crash:'.$id,$sealed);
        $response = $this->bridge->call('crash-put',['id'=>$entry['object'],'part'=>0,'blob'=>$sealed]);
        if (!is_string($response['digest'] ?? null) || !hash_equals($entry['digest'],$response['digest']))
            throw new RuntimeException('archive digest');
        $copy = $this->fetchArchive($entry);
        if (!hash_equals($sealed,$copy)) throw new RuntimeException('archive mismatch');
        $this->bridge->open('crash:'.$id,$copy);
        $this->write(function () use ($entry,$id,$sealed): void {
            $committed = $this->query('UPDATE archives SET stored=?,attempts=0 WHERE event=? AND object=? AND digest=? AND stored=0',
                [time(),$id,$entry['object'],$entry['digest']]);
            if (!$committed->rowCount()) return;
            if ($this->query("UPDATE events SET sealed='' WHERE id=? AND sealed=?",[$id,$sealed])->rowCount()!==1)
                throw new RuntimeException('archive conflict');
        });
        return true;
    }

    public function removeNext(): bool
    {
        $now = time();
        $entry = $this->query('SELECT object,attempts FROM cleanup WHERE retry<=?
            AND NOT EXISTS (SELECT 1 FROM archives WHERE archives.object=cleanup.object) ORDER BY retry LIMIT 1', [$now])->fetch();
        if (!$entry) return false;
        $delay = min(3600,60 << min(6,(int)$entry['attempts'])) + random_int(1,20);
        $this->query('UPDATE cleanup SET retry=?,attempts=attempts+1 WHERE object=?',[$now+$delay,$entry['object']]);
        $response = $this->bridge->call('crash-remove',['id'=>$entry['object'],'part'=>0]);
        if (($response['deleted'] ?? false)!==true) throw new RuntimeException('archive removal');
        $this->query('DELETE FROM cleanup WHERE object=?', [$entry['object']]);
        return true;
    }

    private function storageOverview(): array
    {
        $row = $this->query('SELECT count(*) AS total,coalesce(sum(stored>0),0) AS archived,
            coalesce(sum(stored=0 AND due<=?),0) AS pending,coalesce(sum(stored=0 AND attempts>1),0) AS retrying,
            coalesce(sum(CASE WHEN stored=0 THEN bytes ELSE 0 END),0) AS localBytes,
            coalesce(sum(CASE WHEN stored>0 THEN bytes ELSE 0 END),0) AS remoteBytes FROM archives',[time()])->fetch();
        return $row+['days'=>intdiv(self::ARCHIVE_AGE,86400),'threshold'=>self::ARCHIVE_SIZE];
    }
}
