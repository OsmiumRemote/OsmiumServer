<?php
declare(strict_types=1);

final class ImageRotation
{
    private string $version;
    private string $bits;
    private int $count;
    private int $last = -1;
    private array $remaining = [];

    public function __construct(array $digests, string $history)
    {
        $this->count = count($digests);
        if (!$this->count || $this->count > 8192) throw new InvalidArgumentException('Invalid pool size');
        $this->version = substr(hash('sha256', implode('', $digests)), 0, 16);
        $empty = str_repeat("\0", intdiv($this->count + 7, 8));
        $this->bits = $empty;
        if (preg_match('/^([a-f0-9]{16})\.([0-9]{1,4})\.([A-Za-z0-9_-]{1,1366})$/D', $history, $parts) &&
            $parts[1] === $this->version && (int) $parts[2] < $this->count) {
            $value = base64_decode(strtr($parts[3], '-_', '+/'), true);
            if (is_string($value) && strlen($value) === strlen($empty)) {
                $this->bits = $value;
                $this->last = (int) $parts[2];
            }
        }
        foreach ($digests as $index => $digest) {
            if (!(ord($this->bits[intdiv($index, 8)]) & (1 << ($index % 8)))) {
                $this->remaining[$digest] = $index;
            }
        }
        if (!$this->remaining) {
            $this->bits = $empty;
            foreach ($digests as $index => $digest) {
                if ($index !== $this->last || $this->count === 1) $this->remaining[$digest] = $index;
            }
        }
    }

    public function choose(?array $available = null): ?string
    {
        $choices = $available === null ? array_keys($this->remaining) :
            array_values(array_intersect($available, array_keys($this->remaining)));
        return $choices ? $choices[random_int(0, count($choices) - 1)] : null;
    }

    public function after(string $digest): string
    {
        if (!isset($this->remaining[$digest])) throw new InvalidArgumentException('Image already displayed');
        $index = $this->remaining[$digest];
        $bits = $this->bits;
        $byte = intdiv($index, 8);
        $bits[$byte] = chr(ord($bits[$byte]) | (1 << ($index % 8)));
        return $this->version.'.'.$index.'.'.rtrim(strtr(base64_encode($bits), '+/', '-_'), '=');
    }
}
