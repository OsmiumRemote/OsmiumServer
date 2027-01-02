<?php
declare(strict_types=1);

require_once __DIR__.'/Bridge.php';
require_once __DIR__.'/PluginStore.php';

try {
    if (in_array($method,['GET','HEAD'],true)) {
        if ($path==='/plugins/') {
            header('Location: /plugins',true,308);
            exit;
        }
        $assets=[
            '/plugins'=>['plugins.html','text/html'],
            '/plugins/credits.js'=>['credits.js','application/javascript'],
            '/plugins/theme.js'=>['theme.js','application/javascript'],
            '/plugins/store.js'=>['plugins.js','application/javascript'],
            '/plugins/style.css'=>['plugins.css','text/css']
        ];
        if (isset($assets[$path])) {
            [$name,$type]=$assets[$path];
            header("Content-Security-Policy: default-src 'none'; frame-ancestors 'none'; style-src 'self'; script-src 'self'; font-src 'self'; connect-src 'self'; img-src 'self' data:; frame-src 'self'; base-uri 'none'; form-action 'none'; object-src 'none'");
            header('Content-Type: '.$type.'; charset=utf-8');
            readfile(__DIR__.'/'.$name);
            exit;
        }
    }
    if (!str_starts_with($path,'/feedback/plugins/')) throw new FeedbackError(404,'missing');
    $route=substr($path,strlen('/feedback/plugins/'));
    $store=new PluginStore();
    $review=($_GET['review'] ?? '')==='1';
    if ($method==='GET' && !$review) {
        if ($route==='catalog') respond($store->listing($_GET));
        if (preg_match('~^detail/([a-z0-9.-]{1,80})$~D',$route,$m)) respond($store->detail(PluginStore::id($m[1])));
        if (preg_match('~^file/([a-f0-9]{64})/(icon\.png|banner\.png|plugin\.osplugin)$~D',$route,$m)) $store->deliver($m[1],$m[2],false);
    }
    if (!in_array($method,['GET','POST'],true)) throw new FeedbackError(405,'method');
    if ($method==='POST') {
        PluginStore::check(strtolower(trim(explode(';',$_SERVER['CONTENT_TYPE'] ?? '')[0]))==='application/json',415);
        $body=file_get_contents('php://input',false,null,0,49153);
        PluginStore::check(is_string($body) && strlen($body)<=49152,413,'limit');
        if ($route==='workflow') {
            PluginStore::check(!$_COOKIE && ($_SERVER['HTTP_ORIGIN'] ?? '')==='',403,'denied');
            require_once __DIR__.'/PluginPublisher.php';
            respond((new PluginPublisher($store))->handle($body));
        }
        PluginStore::check(($_SERVER['HTTP_ORIGIN'] ?? '')===ORIGIN && ($_SERVER['HTTP_X_FEEDBACK_REQUEST'] ?? '')==='1',403,'csrf');
    }
    require __DIR__.'/bootstrap.php';
    $forum=new Forum($db,$container->make(Flarum\Api\Client::class),new Bridge());
    $forum->authenticate();
    if ($method==='GET') {
        if ($route==='developer') {
            $session=$forum->sessionInfo(true);
            PluginStore::check(isset($session['user']['id']),401,'login');
            respond($store->developer((int)$session['user']['id']));
        }
        $forum->crashAdministrator();
        if ($route==='reviews') respond($store->listing($_GET,true));
        if ($review && preg_match('~^detail/([a-z0-9.-]{1,80})$~D',$route,$m)) {
            PluginStore::check(is_string($_GET['digest'] ?? null));
            respond($store->detail(PluginStore::id($m[1]),$_GET['digest']));
        }
        if ($review && preg_match('~^file/([a-f0-9]{64})/(icon\.png|banner\.png)$~D',$route,$m)) $store->deliver($m[1],$m[2],true);
    } else {
        $forum->validateWrite($_SERVER['HTTP_X_CSRF_TOKEN'] ?? '');
        $input=json_decode($body,true,8,JSON_THROW_ON_ERROR);
        PluginStore::check(is_array($input));
        if ($route==='enroll') respond($store->enroll($forum->pluginDeveloper($input),$input));
        if ($route==='submit') respond($store->submit($forum->pluginDeveloper($input),$input));
        if ($route==='decide') respond($store->decide($forum->crashAdministrator()['id'],$input));
    }
    throw new FeedbackError(404,'missing');
} catch (FeedbackError $error) {
    respond(['error'=>$error->getMessage()],$error->status);
} catch (JsonException) {
    respond(['error'=>'invalid'],400);
} catch (Throwable $error) {
    error_log('Plugin store: '.get_class($error).' '.basename($error->getFile()).':'.$error->getLine());
    respond(['error'=>'unavailable'],503);
}
