<?php
declare(strict_types=1);

final class WikiStore
{
    public const REPOSITORY = 'OsmiumRemote/OsmiumDocs';
    public const SLUG = '/\A[a-z0-9]+(?:-[a-z0-9]+)*\z/D';
    public const MAX_BYTES = 32768;
    private PDO $db;

    public function __construct(string $directory = '/data/wiki')
    {
        $this->db = new PDO('sqlite:'.$directory.'/documents.sqlite', null, null, [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC
        ]);
        $this->db->exec('PRAGMA busy_timeout=5000;PRAGMA foreign_keys=ON');
    }

    public function install(): void
    {
        $this->db->exec(file_get_contents(__DIR__.'/wiki.sql'));
    }

    public static function validSlug(mixed $slug): bool
    {
        return is_string($slug) && strlen($slug) <= 64 && preg_match(self::SLUG, $slug) === 1;
    }

    public static function title(string $markdown): ?string
    {
        if (strlen($markdown) > self::MAX_BYTES || !mb_check_encoding($markdown, 'UTF-8') ||
            preg_match('/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\x{202a}-\x{202e}\x{2066}-\x{2069}]/u', $markdown) ||
            !preg_match('/\A# ([^\r\n]{1,100})(?:\r?\n|\z)/u', $markdown, $matches)) return null;
        $title = trim($matches[1]);
        return preg_match('/[^\p{Z}\p{C}]/u', $title) ? $title : null;
    }

    public function run(string $sql, array $values = []): PDOStatement
    {
        $statement = $this->db->prepare($sql);
        foreach (array_values($values) as $i => $value) {
            $type = is_int($value) ? PDO::PARAM_INT : ($value === null ? PDO::PARAM_NULL : PDO::PARAM_STR);
            $statement->bindValue($i+1, $value, $type);
        }
        $statement->execute();
        return $statement;
    }

    public function first(string $sql, array $values = []): ?array
    {
        return $this->run($sql, $values)->fetch() ?: null;
    }

    public function rows(string $sql, array $values = []): array
    {
        return $this->run($sql, $values)->fetchAll();
    }

    public function transaction(callable $action): mixed
    {
        $this->db->exec('BEGIN IMMEDIATE');
        try {
            $result = $action();
            $this->db->exec('COMMIT');
            return $result;
        } catch (Throwable $error) {
            $this->db->exec('ROLLBACK');
            throw $error;
        }
    }

    public function current(string $slug): ?array
    {
        return $this->first('SELECT r.* FROM wiki_pages p JOIN wiki_revisions r ON p.current=r.seq WHERE p.slug=?', [$slug]);
    }
}
