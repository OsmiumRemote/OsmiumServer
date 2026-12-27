<?php
declare(strict_types=1);

function feedbackSkeleton(string $path): string
{
    $line = static fn (string $size) => '<span class="skeleton sk-'.$size.'"></span>';
    $pair = '<div class="sk-lines">'.$line('medium').$line('long').'</div>';
    $author = '<div class="line">'.$line('avatar').$line('short').'</div>';
    $back = $line('back');
    $guide = '<aside class="panel stack">'.$author.str_repeat($pair, 3).'</aside>';
    if (str_starts_with($path, '/d/')) {
        $content = '<section class="panel stack">'.$line('pill').$line('title').$author.str_repeat($pair, 5).'</section>';
        $status = '<aside class="aside panel stack">'.$line('short').str_repeat($pair, 2).'</aside>';
        $replies = '<section class="comments panel stack">'.$line('short').$author.$pair.$line('area').'</section>';
        $view = $back.'<div class="layout thread">'.$content.$status.$replies.'</div>';
    } elseif ($path === '/mentions' || $path === '/moderation') {
        $row = '<div class="row">'.$pair.$line('tag').'</div>';
        $view = $back.'<div class="skyline compact heading">'.$line('title').'</div>'.
            '<section class="panel list">'.str_repeat($row, 4).'</section>';
    } elseif ($path === '/new' || $path === '/suggest') {
        $field = '<div class="field">'.$line('short').$line('input').'</div>';
        $area = '<div class="field">'.$line('short').$line('area').'</div>';
        $form = '<section class="panel editor">'.$field.'<div class="split">'.$field.$field.'</div>'.
            ($path === '/suggest' ? str_repeat($area, 3) : $field.str_repeat($area, 4)).$line('pill').'</section>';
        $view = $back.'<div class="skyline compact heading">'.$line('title').$line('pill').'</div>'.
            '<div class="layout">'.$form.$guide.'</div>';
    } else {
        $banner = '<div class="skyline sk-banner">'.$line('title').$line('medium').'<div class="compose-actions">'.str_repeat($line('pill'), 2).'</div></div>';
        $filter = '<div class="tools sk-filters">'.$line('input').str_repeat($line('pill'), 3).$line('short').'</div>';
        $row = '<div class="row">'.$line('avatar').$pair.$line('tag').'</div>';
        $results = '<section id="results-loading" class="panel list" aria-hidden="true">'.str_repeat($row, 4).'</section>';
        $tabs = $path === '/featured' ? '<div class="line">'.$line('pill').$line('pill').'</div>' : '';
        $view = $banner.'<div class="layout"><div class="stack">'.$tabs.$filter.$results.'</div>'.$guide.'</div>';
    }
    return '<div class="sk-page" aria-hidden="true">'.$view.'</div>';
}
