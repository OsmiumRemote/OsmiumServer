<?php
declare(strict_types=1);

final class GithubTransport
{
    private const SOCKET = '/run/wiki-credentials/github-egress.sock';

    public static function open(string $url): CurlHandle
    {
        if (!preg_match('~\Ahttps://(?:api\.github\.com|avatars\.githubusercontent\.com|token\.actions\.githubusercontent\.com)/~D', $url)) {
            throw new RuntimeException('Unsupported GitHub destination');
        }
        $request = curl_init($url);
        $options = [
            CURLOPT_PROXY => '', CURLOPT_PROTOCOLS => CURLPROTO_HTTPS, CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_SSL_VERIFYHOST => 2, CURLOPT_SSL_VERIFYPEER => true
        ];
        if (file_exists(self::SOCKET) || is_file('/run/wiki-credentials/github-egress.required')) {
            $options[CURLOPT_UNIX_SOCKET_PATH] = self::SOCKET;
        }
        if (!curl_setopt_array($request, $options)) throw new RuntimeException('GitHub transport unavailable');
        return $request;
    }
}
