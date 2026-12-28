<?php
declare(strict_types=1);

trait CrashQueries
{
    private static function input(array $allowed): array
    {
        $json = file_get_contents('php://input', false, null, 0, 2049);
        if ($json === false || strlen($json)>2048) throw new FeedbackError(413,'limit');
        $data = json_decode($json,true,4);
        if (!is_array($data) || array_diff(array_keys($data),$allowed)) throw new FeedbackError(400,'invalid');
        foreach ($data as $value) {
            if (!is_string($value) && !is_int($value)) throw new FeedbackError(400,'invalid');
            if (is_string($value) && strlen($value)>144) throw new FeedbackError(400,'invalid');
        }
        return $data;
    }

    private static function fingerprint(array $params): string
    {
        if (!is_string($params['fingerprint'] ?? null) || !preg_match('/^[a-f0-9]{32}$/D', $params['fingerprint']))
            throw new FeedbackError(400, 'fingerprint');
        return $params['fingerprint'];
    }

    private function filter(array $params, bool $detail): array
    {
        $days = $params['days'] ?? 7;
        $until = $params['until'] ?? time();
        if (!in_array($days,[1,7,14,30],true) || !is_int($until) || $until < time()-3600 || $until > time()+5)
            throw new FeedbackError(400,'range');
        $start = max(time()-self::RETENTION, $until-$days*86400+1);
        $conditions = ['e.at>=?', 'e.at<=?', 'e.received<=?'];
        $values = [$start,$until,$until];
        foreach (['platform'=>CrashEnvelope::PLATFORMS,'level'=>['error','fatal'],'state'=>self::STATES] as $field=>$allowed) {
            $value = $params[$field] ?? '';
            if ($value === '' || ($detail && $field === 'state')) continue;
            if (!in_array($value,$allowed,true)) throw new FeedbackError(400,'filter');
            $conditions[] = ($field === 'state' ? 'i.' : 'e.').$field.'=?';
            $values[] = $value;
        }
        $release = $params['release'] ?? '';
        if ($release !== '') {
            if (!is_string($release) || !preg_match('/^\d{1,4}(?:\.\d{1,5}){1,3}$/D',$release)) throw new FeedbackError(400,'release');
            $conditions[] = 'e.release=?';
            $values[] = $release;
        }
        $search = trim((string)($params['q'] ?? ''));
        if ($search !== '') {
            if (preg_match('/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iD',$search)) {
                $conditions[] = 'e.account=?';
                $values[] = $this->bridge->crashAccountTag(strtolower($search));
            } else {
                $conditions[] = '(instr(lower(e.type),?)>0 OR instr(e.fingerprint,?)=1 OR instr(e.stage,?)>0)';
                array_push($values, strtolower($search), strtolower($search), strtolower($search));
            }
        }
        if ($detail) {
            $conditions[] = 'e.fingerprint=?';
            $values[] = self::fingerprint($params);
        }
        $where = ' FROM events e JOIN issues i ON e.fingerprint=i.fingerprint WHERE '.implode(' AND ', $conditions);
        return [$where,$values,$start,$until,$days];
    }

    private function counts(string $where, array $values): array
    {
        return $this->query("SELECT count(*) AS events, count(DISTINCT e.fingerprint) AS issues,
            count(DISTINCT e.account) AS users, count(DISTINCT e.device) AS devices,
            min(e.at) AS firstSeen, max(e.at) AS lastSeen, coalesce(sum(e.level='fatal'),0) AS fatal".$where,$values)->fetch();
    }

    public function listing(): array
    {
        $params = self::input(['platform','release','level','state','days','q','sort','page','until']);
        [$where,$values,$start,$until,$days] = $this->filter($params, false);
        $sort = match($params['sort'] ?? 'last') {
            'last'=>'lastSeen DESC', 'events'=>'events DESC,lastSeen DESC',
            'users'=>'users DESC,lastSeen DESC', 'new'=>'firstSeen DESC',
            default=>throw new FeedbackError(400,'sort')
        };
        $page = $params['page'] ?? 1;
        if (!is_int($page) || $page<1 || $page>2500) throw new FeedbackError(400,'page');
        $this->db->beginTransaction();
        try {
            $summary = $this->counts($where,$values);
            $pages = max(1,(int)ceil($summary['issues']/20));
            $page = min($pages,$page);
            $interval = $days===1 ? 3600 : ($days===7 ? 21600 : ($days===14 ? 43200 : 86400));
            $series = $this->query("SELECT CAST((e.at-?)/? AS INTEGER) AS bucket, count(*) AS events, sum(e.level='fatal') AS fatal".
                $where.' GROUP BY bucket ORDER BY bucket',[$start,$interval,...$values])->fetchAll();
            $items = $this->query("WITH matched AS (
                    SELECT e.fingerprint,e.at,e.type,e.level,e.platform,e.stage,e.release,e.account,e.device,
                        i.state,i.regressions,row_number() OVER(PARTITION BY e.fingerprint ORDER BY e.at DESC,e.id DESC) AS rn".$where.")
                SELECT fingerprint,state,regressions,type,platform,min(at) AS firstSeen,max(at) AS lastSeen,
                    max(CASE WHEN rn=1 THEN release END) AS release,max(CASE WHEN rn=1 THEN stage END) AS stage,
                    count(*) AS events,count(DISTINCT account) AS users,count(DISTINCT device) AS devices,
                    sum(level='fatal') AS fatal FROM matched GROUP BY fingerprint ORDER BY ".$sort.",fingerprint LIMIT 20 OFFSET ?",
                [...$values,($page-1)*20])->fetchAll();
            $releases = $this->query('SELECT release FROM events WHERE at>=? GROUP BY release ORDER BY max(at) DESC LIMIT 60',[$start])
                ->fetchAll(PDO::FETCH_COLUMN);
            $storage = $this->storageOverview();
            return compact('summary','items','series','interval','start','until','pages','page','releases','storage');
        } finally {
            $this->db->commit();
        }
    }

    public function detail(int $actor): array
    {
        $params = self::input(['platform','release','level','days','q','fingerprint','offset','until']);
        $fingerprint = self::fingerprint($params);
        $offset = $params['offset'] ?? 0;
        if (!is_int($offset) || $offset<0 || $offset>=self::CAPACITY) throw new FeedbackError(400,'offset');
        [$where,$values] = $this->filter($params,true);
        $this->db->beginTransaction();
        try {
            $summary = $this->counts($where,$values);
            if (!$summary['events']) throw new FeedbackError(404,'missing');
            $offset = min($offset,$summary['events']-1);
            $event = $this->query('SELECT e.id,e.at,e.received,e.type,e.level,e.platform,e.release,e.stage,
                e.sealed,i.state,i.rev,i.regressions,i.changed'.$where.' ORDER BY e.at DESC,e.id DESC LIMIT 1 OFFSET ?',
                [...$values,$offset])->fetch();
            $location = $this->archiveLocation($event['id']);
            $sealed = $event['sealed'];
            unset($event['sealed']);
            $versions = $this->query('SELECT e.release,count(*) AS events,count(DISTINCT e.account) AS users'.
                $where.' GROUP BY e.release ORDER BY events DESC,max(e.at) DESC LIMIT 8',$values)->fetchAll();
            $changes = $this->query('SELECT at,state FROM changes WHERE fingerprint=? ORDER BY id DESC LIMIT 8',[$fingerprint])->fetchAll();
        } finally {
            $this->db->commit();
        }
        $event += $this->readDetails($event['id'],$sealed,$location);
        $event['storage'] = $location['stored'] ? 'archived' : ($location['due']<=time() ? 'pending' : 'local');
        $event['size'] = $location['bytes'];
        $this->auditRead($actor,$event['id']);
        return compact('event','summary','offset','versions','changes','fingerprint');
    }

    private function auditRead(int $actor, string $id): void
    {
        $stamp = time();
        $data = $this->bridge->seal('crash-read:'.$stamp,['actor'=>$actor,'event'=>$id]);
        $this->query('INSERT INTO access_log(at,sealed) VALUES(?,?)',[$stamp,$data]);
    }

    public function changeStatus(int $actor): array
    {
        $params = self::input(['fingerprint','state','rev']);
        $fingerprint = self::fingerprint($params);
        $state = $params['state'] ?? '';
        $rev = $params['rev'] ?? 0;
        if (!in_array($state,self::STATES,true) || !is_int($rev) || $rev<1) throw new FeedbackError(400,'status');
        return $this->write(function () use ($actor,$fingerprint,$state,$rev): array {
            $now = time();
            $changed = $this->query('UPDATE issues SET state=?,changed=?,rev=rev+1 WHERE fingerprint=? AND rev=? AND state<>?',
                [$state,$now,$fingerprint,$rev,$state]);
            if (!$changed->rowCount()) throw new FeedbackError(409,'conflict');
            $sealed = $this->bridge->seal('crash-state:'.$fingerprint,[$actor,$now,$state,$rev]);
            $this->query('INSERT INTO changes(fingerprint,at,state,actor) VALUES(?,?,?,?)',[$fingerprint,$now,$state,$sealed]);
            return ['ok'=>true,'rev'=>$rev+1,'state'=>$state];
        });
    }
}
