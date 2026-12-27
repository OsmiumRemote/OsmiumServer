<?php
declare(strict_types=1);

trait FeedbackFiles
{
    private const FILE_PART = 3000000;
    private const FILE_LIMIT = 30000000;
    private const FILE_COUNT = 3;
    private const FILE_TTL = 1800;

    private function fileId(mixed $id): string
    {
        if (!is_string($id) || !preg_match('/^[a-f0-9]{32}$/D', $id)) throw new FeedbackError(422, 'file');
        return $id;
    }

    private function fileName(mixed $value): string
    {
        if (!is_string($value) || $value === '' || strlen($value) > 200 || !mb_check_encoding($value, 'UTF-8') ||
            preg_match('~[<>:"/\\\\|?*\p{C}\p{Zl}\p{Zp}]|^[. ]|[. ]$|^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)~iuD', $value)) {
            throw new FeedbackError(422, 'fileName');
        }
        if (preg_match('/\.(?:avif|bmp|gif|ico|heic|heif|jpe?g|jfif|png|svgz?|tiff?|webp)$/iD', $value)) {
            throw new FeedbackError(422, 'useImage');
        }
        return $value;
    }

    private function riskyName(string $value): bool
    {
        return (bool) preg_match('/\.(?:exe|dll|sys|com|scr|cpl|ocx|pif|msi|mst|msu|msp|msix(?:bundle)?|appx(?:bundle)?|appinstaller|reg|inf|chm|lnk|url|scf|hta|vbs?|vbe|ws[fh]|ps(?:m|d)?1|cmd|bat|js[ex]?|mjs|cjs|jar|jnlp|class|war|apk[ms]?|xapk|aab|dex|hap|hsp|app|dmg|pkg|mpkg|ipa|kext|dylib|command|workflow|action|scpt|osascript|iso|img|vhdx?|so|elf|bin|run|appimage|flatpak|snap|desktop|deb|rpm|sh|bash|zsh|fish|py[wcz]?|pl|rb|php|lua|html?|xhtml|docm|xlsm|pptm)(?:\.|$)/iD', $value);
    }

    private function riskyContent(string $bytes, int $part, int $parts): bool
    {
        if ($part === 0) {
            if (@getimagesizefromstring($bytes) || preg_match('/^\s*(?:<\?xml[^>]*>\s*)?<svg\b/i', substr($bytes, 0, 1024))) {
                throw new FeedbackError(422, 'useImage');
            }
            if (in_array(bin2hex(substr($bytes, 0, 4)), [
                '7f454c46','feedface','cefaedfe','feedfacf','cffaedfe','cafebabe','bebafeca','cafebabf','bfbafeca',
                '6465780a','78617221','edabeedb','d0cf11e0','4d534346','23212f62'
            ], true) || str_starts_with($bytes, 'MZ') || str_starts_with($bytes, '#!') ||
                str_starts_with($bytes, "!<arch>\ndebian-binary") || str_starts_with($bytes, "MSCF")) return true;
        }
        if ($part === $parts - 1 && strlen($bytes) >= 512 && substr($bytes, -512, 4) === 'koly') return true;
        return str_contains($bytes, 'AndroidManifest.xml') || str_contains($bytes, 'classes.dex') ||
            str_contains($bytes, 'AppxManifest.xml') || str_contains($bytes, '.app/Info.plist');
    }

    private function reserveTransfer(string $direction, int $size): string
    {
        $now = time();
        $peer = hash_hmac('sha256', $_SERVER['FEEDBACK_PEER'] ?? 'unknown', $this->bridge->csrf('file-peer:'.intdiv($now, 86400)));
        $owner = $this->actor->id;
        $id = bin2hex(random_bytes(16));
        $download = $direction === 'download';
        $this->db->transaction(function () use ($direction, $download, $now, $id, $owner, $peer, $size) {
            $this->db->table('feedback_file_transfers')->insert([
                'id' => $id, 'direction' => $direction, 'account' => $owner, 'peer' => $peer, 'bytes' => $size,
                'started' => $now, 'active_until' => $now + ($download ? 130 : 40)
            ]);
            $history = $this->db->table('feedback_file_transfers')->where('direction', $direction);
            $active = (clone $history)->where('active_until', '>', $now);
            if ((clone $active)->count() > ($download ? 4 : 3) ||
                (clone $active)->where('account', $owner)->count() > ($download ? 2 : 1) ||
                (clone $active)->where('peer', $peer)->count() > ($download ? 3 : 2)) {
                throw new FeedbackError(429, 'fileBusy');
            }
            $account = (clone $history)->where('account', $owner)->where('started', '>', $now - 86400);
            if ((clone $account)->sum('bytes') > ($download ? 600000000 : 150000000) ||
                (clone $account)->where('started', '>', $now - 600)->sum('bytes') > ($download ? 180000000 : 90000000)) {
                throw new FeedbackError(429, 'fileQuota');
            }
        }, 3);
        return $id;
    }

    private function releaseTransfer(string $id): void
    {
        $this->db->table('feedback_file_transfers')->where('id', $id)->update(['active_until' => 0]);
    }

    private function startFile(array $input): array
    {
        $this->rate('file-begin', 10, 600);
        $name = $this->fileName($input['name'] ?? null);
        $size = $input['size'] ?? null;
        if (!is_int($size) || $size < 1 || $size > self::FILE_LIMIT) throw new FeedbackError(413, 'file');
        $id = bin2hex(random_bytes(16));
        $parts = (int) ceil($size / self::FILE_PART);
        $this->db->transaction(function () use ($name, $size, $id, $parts) {
            $this->db->table('feedback_files')->insert([
                'id' => $id, 'owner' => $this->actor->id, 'sid' => $this->session->sid, 'name' => $name,
                'bytes' => $size, 'parts' => $parts, 'risky' => (int) $this->riskyName($name),
                'created' => time(), 'expires' => time() + self::FILE_TTL
            ]);
            $pending = $this->db->table('feedback_files')->whereNull('post')->where('expires', '>', time());
            if ((clone $pending)->where('owner', $this->actor->id)->count() > 6 ||
                (clone $pending)->sum('bytes') > 3000000000) throw new FeedbackError(429, 'slow');
        }, 3);
        return ['id' => $id, 'partBytes' => self::FILE_PART];
    }

    private function ownDraftFiles()
    {
        return $this->db->table('feedback_files')->where('owner', $this->actor->id)
            ->where('sid', $this->session->sid)->whereNull('post')->where('expires', '>', time());
    }

    public function uploadFilePart(string $csrf, string $id, int $part): array
    {
        $this->validateWrite($csrf);
        $this->rate('file-write', 75, 300);
        $query = $this->ownDraftFiles()->where('id', $id)->where('received', $part)->where('parts', '>', $part);
        $file = (clone $query)->first();
        if (!$file) throw new FeedbackError(409, 'fileExpired');
        $size = min(self::FILE_PART, $file->bytes - $part * self::FILE_PART);
        $bytes = file_get_contents('php://input', false, null, 0, self::FILE_PART + 1);
        if (!is_string($bytes) || $size < 1 || strlen($bytes) !== $size) throw new FeedbackError(413, 'file');
        $risk = (int) ($this->riskyContent($bytes, $part, $file->parts) || $file->risky);
        $lock = time() + 40;
        $transfer = $this->reserveTransfer('upload', $size);
        try {
            if (!(clone $query)->where('busy_until', '<=', time())->update(['busy_until' => $lock])) {
                throw new FeedbackError(409, 'fileBusy');
            }
            $this->bridge->storeFilePart($id, $part, $file->parts, $bytes, $this->grant);
            $hashes = json_decode($file->checksums, true, 3, JSON_THROW_ON_ERROR);
            $hashes[] = hash('sha256', $bytes);
            if (!$query->where('busy_until', $lock)->update(['received' => $part + 1, 'risky' => $risk,
                'checksums' => json_encode($hashes, JSON_THROW_ON_ERROR), 'busy_until' => 0,
                'expires' => time() + self::FILE_TTL])) throw new FeedbackError(409, 'fileExpired');
            return ['received' => $part + 1, 'complete' => $part + 1 === $file->parts];
        } finally {
            $this->releaseTransfer($transfer);
        }
    }

    private function draftFiles(array $input): array
    {
        $ids = $input['files'] ?? [];
        if (!is_array($ids) || !array_is_list($ids) || count($ids) > self::FILE_COUNT) throw new FeedbackError(422, 'file');
        if (!$ids) return [];
        foreach ($ids as $id) $this->fileId($id);
        $available = $this->ownDraftFiles()->whereIn('id', $ids)->whereColumn('received', 'parts')->count();
        if ($available !== count($ids)) throw new FeedbackError(422, 'fileExpired');
        return $ids;
    }

    private function publishFiles(array $ids, int $post): void
    {
        foreach ($ids as $position => $id) {
            if (!$this->ownDraftFiles()->where('id', $id)->whereColumn('received', 'parts')
                ->update(['post' => $post, 'position' => $position, 'sid' => null, 'expires' => null])) {
                throw new FeedbackError(422, 'fileExpired');
            }
        }
    }

    private function publishedFiles(array $posts): array
    {
        $result = [];
        $rows = $this->db->table('feedback_files')->whereIn('post', $posts)->whereNull('expires')->orderBy('position')
            ->get(['post', 'id', 'name', 'bytes', 'risky']);
        foreach ($rows as $file) $result[$file->post][] = [
            'id' => $file->id, 'name' => $file->name, 'size' => $file->bytes, 'risky' => (bool) $file->risky
        ];
        return $result;
    }

    private function visibleFile(string $id): object
    {
        if (!$this->actor || !$this->session) throw new FeedbackError(401, 'login');
        $file = $this->visibleAuthors($this->baseQuery(), 'p.user_id')
            ->join('posts as p', 'p.discussion_id', '=', 'f.topic')
            ->join('feedback_files as a', 'a.post', '=', 'p.id')
            ->where('a.id', $id)->whereNull('a.expires')->whereColumn('a.received', 'a.parts')
            ->whereNull('p.hidden_at')->where('p.is_private', 0)->where('p.type', 'comment')
            ->select('a.*')->first();
        if (!$file) throw new FeedbackError(404, 'missing');
        return $file;
    }

    private function downloadTicket(array $input): array
    {
        $this->rate('file-ticket', 20, 60);
        $file = $this->visibleFile($this->fileId($input['id'] ?? null));
        if ($file->risky && ($input['confirmed'] ?? false) !== true) throw new FeedbackError(409, 'fileWarning');
        $ticket = bin2hex(random_bytes(32));
        $this->db->table('feedback_file_tickets')->insert([
            'ticket' => hash('sha256', $ticket), 'file' => $file->id, 'sid' => $this->session->sid, 'expires' => time() + 60
        ]);
        return ['ticket' => $ticket];
    }

    public function serveFile(string $id, string $ticket): never
    {
        $file = $this->visibleFile($id);
        $this->rate('file-download', 20, 60);
        $used = $this->db->table('feedback_file_tickets')->where('ticket', hash('sha256', $ticket))
            ->where('sid', $this->session->sid)->where('file', $id)->where('expires', '>', time())->delete();
        if (!$used) throw new FeedbackError(410, 'fileTicket');
        $transfer = $this->reserveTransfer('download', $file->bytes);
        $ignore = ignore_user_abort(true);
        try {
            $hashes = json_decode($file->checksums, true, 3, JSON_THROW_ON_ERROR);
            $name = $this->fileName($file->name);
            for ($part = 0; $part < $file->parts; ++$part) {
                if (connection_aborted()) break;
                $bytes = $this->bridge->readFilePart($id, $part, $file->parts, $this->grant);
                if (strlen($bytes) !== min(self::FILE_PART, $file->bytes - self::FILE_PART * $part) ||
                    !hash_equals($hashes[$part] ?? '', hash('sha256', $bytes))) throw new FeedbackError(503, 'unavailable');
                if (!$part) {
                    header('Content-Type: application/octet-stream');
                    header('Content-Length: '.$file->bytes);
                    header("Content-Disposition: attachment; filename=\"osmium-attachment\"; filename*=UTF-8''".rawurlencode($name));
                    header('Accept-Ranges: none');
                    header('Cache-Control: private, no-store, no-transform');
                    header('Cross-Origin-Resource-Policy: same-origin');
                    header("Content-Security-Policy: default-src 'none'; frame-ancestors 'none'; sandbox");
                    header('X-Accel-Buffering: no');
                }
                echo $bytes;
                if (ob_get_level()) ob_flush();
                flush();
                unset($bytes);
            }
        } catch (Throwable $error) {
            if (!headers_sent()) throw $error;
            error_log('Feedback file stream interrupted');
        } finally {
            $this->releaseTransfer($transfer);
            ignore_user_abort((bool) $ignore);
        }
        exit;
    }
}
