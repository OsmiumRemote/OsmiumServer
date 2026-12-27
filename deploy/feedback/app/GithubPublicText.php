<?php
declare(strict_types=1);

final class GithubPublicText
{
    public const REPOSITORY = 'OsmiumRemote/Osmium';

    public static function clean(string $value): string
    {
        $text = str_replace(["\r\n","\r","\u{00b7}"], ["\n","\n","-"], $value);
        $text = preg_replace('/[\x00-\x08\x0b-\x1f\x7f\p{Cf}]/u', '', $text);
        $text = preg_replace('~(?:https?://)[^/\s]+@~iu', 'https://[已隐藏]@', $text);
        $text = preg_replace('/[\w.+-]+@[\w.-]+\.[a-z]{2,}/iu', '[邮箱已隐藏]', $text);
        $text = preg_replace_callback('/(?:(?:版本(?:号)?|version|osmium|(?<![a-z0-9])v)[\s:：#*\x60-]{0,16}v?|osmium[a-z0-9_-]{0,64}[_-]v?)?(?<!\d)(?:\d{1,3}\.){3}\d{1,3}(?!\d)/iu',
            static fn ($match) => preg_match('/^\d/',$match[0]) ? '[地址已隐藏]' : $match[0],$text);
        $text = preg_replace_callback('/(?<![a-f0-9:])(?:[a-f0-9]{0,4}:){2,7}[a-f0-9]{0,4}(?![a-f0-9:])/i',
            static fn ($match) => filter_var($match[0], FILTER_VALIDATE_IP, FILTER_FLAG_IPV6) ? '[地址已隐藏]' : $match[0], $text);
        $text = preg_replace('/(?:gh[pousr]_|github_pat_|AKIA|sk-|fb_|w?[sl]t_)[a-z0-9_-]{12,}/i', '[凭据已隐藏]', $text);
        $text = preg_replace('/(?:密码|邮箱|验证码|设备码|设备编号|设备ID|password|access[_-]?token|refresh[_-]?token|secret|authorization|cookie|api[_-]?key|session[_-]?id)\h*[:=：]\h*[^\n]+/iu', '[敏感字段已隐藏]', $text);
        return trim($text);
    }

    public static function literal(string $text): string
    {
        $lines = explode("\n", self::clean($text));
        return '    '.implode("\n    ", $lines);
    }

    public static function target(string $kind, int $number): string
    {
        return 'https://github.com/'.self::REPOSITORY.'/'.($kind === 'pull' ? 'pull' : 'issues').'/'.$number;
    }

    public static function anchor(string $kind, int $id): string
    {
        return match ($kind) {
            'line' => '#discussion_r'.$id,
            'review' => '#pullrequestreview-'.$id,
            'comment' => '#issuecomment-'.$id,
            default => ''
        };
    }

    public static function marker(int $topic, string $id): string
    {
        return 'https://feedback.osmium.org.cn/d/'.$topic.'#sync-'.$id;
    }

    public static function messageKey(object $message): string
    {
        return hash('sha256',$message->link.':'.$message->kind.':'.$message->remote_id);
    }

    public static function issue(object $topic, string $body, string $id): array
    {
        $title = str_replace(['@','#'], ['＠','＃'], self::clean($topic->title));
        $platform = match ($topic->platform) {
            'windows'=>'Windows','macos'=>'macOS','android'=>'Android','ios'=>'iOS',
            'harmony'=>'鸿蒙','linux'=>'Linux','web'=>'Web',default=>'全平台通用'
        };
        $label = match ($topic->category) {
            'feature'=>'新增功能','improvement'=>'优化现有功能',default=>'问题反馈'
        };
        $version = preg_match('/^[a-z0-9._+-]{1,32}$/Di', $topic->version) ? ' '.$topic->version : '';
        $text = '[反馈社区原帖]('.self::marker($topic->topic,$id).")\n\n**".$label.'** - '.$platform.$version;
        $text .= "\n\n".self::literal($body)."\n\n公开附件和最新进度可在反馈社区查看。";
        return ['title' => $title ?: 'Osmium'.$label, 'body' => $text,
            'category'=>$topic->category, 'platform'=>$topic->platform];
    }

    public static function reply(int $topic, int $post, string $id, string $text, ?string $parent, int $number): string
    {
        $source = 'https://feedback.osmium.org.cn/d/'.$topic.'?post='.$post;
        $content = str_replace(['<','@','!['],['&lt;','&#64;','['],self::clean($text));
        $content = preg_replace('/^(\h*)\/(?=[a-z])/im','$1&#47;',$content);
        return '[反馈社区 #'.$number.']('.self::marker($topic,$id).') - [查看留言]('.$source.')'.
            ($parent ? ' - [回复原消息]('.$parent.')' : '')."\n\n".$content;
    }

    public static function progress(int $topic, string $state, string $id, int $number): string
    {
        $label = match ($state) {
            'reviewing' => '排查中', 'need_info' => '待补充', 'in_progress' => '处理中',
            'fixed' => '已完成', 'closed' => '已关闭', 'planned' => '已计划', 'declined' => '暂不采纳',
            default => '已提交'
        };
        return '[反馈社区 #'.$number.']('.self::marker($topic,$id).') - 处理进度已更新为“'.$label.'”。';
    }
}
