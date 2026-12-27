<?php
declare(strict_types=1);

final class WikiNoteText
{
    public static function check(string $value): void
    {
        if (str_contains($value, "\u{00b7}") || preg_match('/(?:gh[pousr]_|github_pat_|AKIA|sk-)[a-z0-9_-]{14,}/i', $value)) {
            throw new FeedbackError(422, 'secret');
        }
    }

    private static function readable(string $value, bool $markdown): string
    {
        if ($markdown) {
            $value = html_entity_decode($value, ENT_QUOTES | ENT_HTML5, 'UTF-8');
            $value = preg_replace('/\]\([^\n)]*\)|\]\[[^\]\n]*\]/u', ']', $value);
            $value = preg_replace('/^[ \t]*(?:[>#]+|[-*+]|\d+[.)])[ \t]+/mu', '', $value);
            $value = preg_replace('/^\[[xX ]\]\s+/mu', '', $value);
            $value = str_ireplace(['[!NOTE]', '[!TIP]', '[!WARNING]', '[!CAUTION]', '[!IMPORTANT]'],
                ['说明','提示','警告','注意','重要'], $value);
        }
        return preg_replace('/[\s\p{Z}\p{Cf}*_~\x60\\\\|\[\]^]+/u', '', $value);
    }

    public static function selection(string $markdown, mixed $first, mixed $last, string $quote): void
    {
        if (!is_int($first) || !is_int($last) || $first < 2 || $last < $first || $last - $first >= 60) {
            throw new FeedbackError(422, 'selection');
        }
        $lines = explode("\n", $markdown);
        if ($last > count($lines) || trim($lines[$first-1]) === '') throw new FeedbackError(422, 'selection');
        $block = rtrim(implode("\n", array_slice($lines, $first-1, $last-$first+1)), "\n");
        if (!str_contains($block, $quote)) {
            $needle = self::readable($quote, false);
            if ($needle === '' || !str_contains(self::readable($block, true), $needle)) throw new FeedbackError(422, 'selection');
        }
    }

    public static function locate(array $note, string $source, ?array $current): ?array
    {
        if (!$current) return null;
        $first = $note['first_line'];
        $last = $note['last_line'];
        if ($note['revision'] === $current['revision']) return [$first, $last];
        $block = rtrim(implode("\n", array_slice(explode("\n", $source), $first-1, $last-$first+1)), "\n");
        if ($block === '') return null;
        $document = $current['markdown']."\n";
        $needle = "\n".$block."\n";
        $offset = strpos($document, $needle);
        if ($offset === false || strpos($document, $needle, $offset + 1) !== false) return null;
        $start = 2 + substr_count(substr($document, 0, $offset), "\n");
        return [$start, $start + substr_count($block, "\n")];
    }

    private static function literal(string $text): string
    {
        $width = 3;
        if (preg_match_all('/~+/', $text, $matches)) {
            foreach ($matches[0] as $marker) $width = max($width, strlen($marker) + 1);
        }
        $fence = str_repeat('~', $width);
        return $fence."text\n".$text."\n".$fence;
    }

    public static function comment(array $note, array $payload): string
    {
        $path = 'articles/'.$note['slug'].'.md';
        $line = 'L'.$note['first_line'].($note['last_line'] === $note['first_line'] ? '' : '-L'.$note['last_line']);
        $url = 'https://github.com/'.WikiStore::REPOSITORY.'/blob/'.$note['revision'].'/'.$path.'#'.$line;
        return "**文档修改意见** - [$path $line]($url)\n\n选中文字\n\n".self::literal($payload['quote']).
            "\n\n修改建议\n\n".self::literal($payload['message'])."\n\nOsmium Docs - ".$note['id'];
    }
}
