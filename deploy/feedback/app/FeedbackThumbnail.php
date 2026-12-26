<?php
declare(strict_types=1);

final class FeedbackThumbnail
{
    public static function webp(string $bytes): ?string
    {
        if (!$bytes || strlen($bytes) > 65536) return null;
        $size = @getimagesizefromstring($bytes);
        if (!$size || !in_array($size[2], [IMAGETYPE_JPEG, IMAGETYPE_PNG, IMAGETYPE_WEBP], true) ||
            min($size[0], $size[1]) < 1 || max($size[0], $size[1]) > 4096 || $size[0] * $size[1] > 4194304) return null;
        $image = @imagecreatefromstring($bytes);
        if (!$image) return null;
        $side = min(imagesx($image), imagesy($image));
        $width = min(96, $side);
        $thumb = imagecreatetruecolor($width, $width);
        imagealphablending($thumb, false);
        imagesavealpha($thumb, true);
        if (!imagecopyresampled($thumb, $image, 0, 0, intdiv(imagesx($image) - $side, 2),
            intdiv(imagesy($image) - $side, 2), $width, $width, $side, $side)) return null;
        ob_start();
        try {
            if (!imagewebp($thumb, null, 84)) return null;
            $result = ob_get_contents();
        } finally {
            ob_end_clean();
        }
        return $result && strlen($result) <= 16384 ? 'data:image/webp;base64,'.base64_encode($result) : null;
    }
}
