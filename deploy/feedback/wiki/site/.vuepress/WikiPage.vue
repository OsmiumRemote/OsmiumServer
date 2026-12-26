<script setup>
import { computed, onMounted, ref } from 'vue';
import { api, login, repository } from './client-api.js';
import { render } from './markdown.js';
import WikiEditor from './WikiEditor.vue';
import WikiPeople from './WikiPeople.vue';

const query = typeof window === 'undefined' ? new URLSearchParams() : new URLSearchParams(location.search);
const slug = query.get('doc') || '';
const view = query.get('view') || (slug ? 'article' : 'home');
const revision = query.get('revision') || '';
const proposal = query.get('change') || '';
const currentPage = Math.max(1, Math.min(10000, Number.parseInt(query.get('page'), 10) || 1));
const review = view === 'review';
const session = ref({});
const loading = ref(true);
const error = ref('');
const documentData = ref(null);
const rows = ref([]);
const more = ref(false);
const search = ref(query.get('q') || '');
const selected = ref(null);
const privateView = ['edit', 'create', 'review', 'changes'].includes(view);
const uri = code => '/docs/?doc=' + encodeURIComponent(code);
const pages = delta => {
    const params = new URLSearchParams(query);
    params.set('page', currentPage + delta);
    return '/docs/?' + params;
};
const time = value => new Date(value * 1000).toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
const label = { home:'文档中心', create:'新建文档', edit:'编辑文档', review:'审核文档', changes:'我的修改', history:'版本历史' };
const states = { pending:'待审核', queued:'待同步', publishing:'正在同步', published:'已发布', rejected:'未通过', conflict:'存在冲突', cancelled:'已撤回' };
const title = computed(() => view === 'article' && documentData.value ? documentData.value.title : label[view] || '文档中心');
const html = computed(() => render((documentData.value?.markdown || '').replace(/^# [^\n]*\n/, '')));
const proposalPath = 'docs/changes?review=' + (review ? '1' : '0');
const changeURL = id => '/docs/?view=' + view + '&change=' + id;
const validSlug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const report = () => { location.href = '/new?doc=' + slug; };

onMounted(async () => {
    try {
        if (slug && (!validSlug.test(slug) || slug.length > 64)) throw new Error('文档标识无效。');
        if (revision && !/^[a-f0-9]{40}$/.test(revision)) throw new Error('版本标识无效。');
        session.value = await api('session');
        if (privateView && !session.value.user) return;
        if (review && !session.value.user.admin) throw new Error('仅管理员可以审核文档。');
        if (proposal) {
            if (!['changes','review','edit'].includes(view) || !/^[a-f0-9]{32}$/.test(proposal)) throw new Error('修改记录无效。');
            selected.value = await api(proposalPath + '&id=' + proposal);
            if (view === 'edit') {
                if (selected.value.slug !== slug) throw new Error('文档标识不一致。');
                if (selected.value.previous) documentData.value = await api('docs/page/' + slug);
            }
        } else if (view === 'article' || view === 'edit') {
            if (!slug) throw new Error('请选择文档。');
            documentData.value = await api('docs/page/' + slug + (revision ? '?revision=' + revision : ''));
            if (view === 'edit' && revision && documentData.value.current !== revision) {
                const latest = await api('docs/page/' + slug);
                documentData.value.latestMarkdown = latest.markdown;
                documentData.value.current = latest.revision;
            }
        } else if (view !== 'create') {
            let endpoint;
            if (view === 'home') endpoint = 'docs?q=' + encodeURIComponent(search.value);
            else if (view === 'history' && slug) endpoint = 'docs/page/' + slug + '/history?all=1';
            else if (view === 'changes' || review) endpoint = proposalPath;
            else throw new Error('找不到这个页面。');
            const list = await api(endpoint + '&page=' + currentPage);
            rows.value = list.items;
            more.value = list.more;
        }
        document.title = title.value + ' - Osmium文档';
    } catch (reason) {
        error.value = reason.message;
    } finally {
        loading.value = false;
    }
});
</script>

<template>
  <div class="wiki">
    <div v-if="loading" class="wiki-placeholder" aria-label="正在加载文档" aria-busy="true">
      <i v-for="i in 7" :key="i"></i>
    </div>
    <template v-else>
      <div class="wiki-toolbar">
        <a class="wiki-root" href="/docs/">文档中心</a>
        <a href="/docs/?view=create">新建文档</a>
        <a v-if="session.user" href="/docs/?view=changes">我的修改</a>
        <a v-if="session.user?.admin" href="/docs/?view=review">审核文档</a>
        <span v-if="session.user" class="wiki-account">{{ session.user.name }}</span>
        <button v-else class="wiki-login" @click="login">登录</button>
      </div>
      <section v-if="error" class="wiki-card" role="alert">
        <h1>暂时无法打开</h1><p>{{ error }}</p><a href="/docs/">返回文档中心</a>
      </section>
      <section v-else-if="privateView && !session.user" class="wiki-card">
        <h1>参与文档协作</h1><p>使用与反馈社区相同的Osmium账户登录后，可以创建文档和提交修改。</p>
        <button class="wiki-primary" @click="login">使用Osmium登录</button>
      </section>
      <section v-else-if="view === 'home'">
        <div class="wiki-hero">
          <h1>Osmium使用指南</h1>
          <p>查找远控步骤、排查连接问题，和社区一起完善文档。</p>
          <form action="/docs/" method="get" class="wiki-search">
            <input v-model="search" type="search" name="q" maxlength="64" aria-label="搜索文档" placeholder="搜索标题、正文或文档标识">
            <button class="wiki-primary">搜索</button>
          </form>
        </div>
        <div class="wiki-grid">
          <a v-for="item in rows" :key="item.slug" class="wiki-card wiki-overview" :href="uri(item.slug)">
            <span class="wiki-book" aria-hidden="true">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <path d="M5 18a3 3 0 0 1 3-3h11V4a1 1 0 0 0-1-1H8a3 3 0 0 0-3 3v12a3 3 0 0 0 3 3h11M18 16v4M9 7h6M9 10h4"/>
              </svg>
            </span>
            <strong>{{ item.title }}</strong>
            <small>{{ item.slug }} - {{ time(item.created) }}</small>
          </a>
        </div>
        <p v-if="!rows.length" class="wiki-muted">暂时没有符合条件的文档。</p>
      </section>
      <section v-else-if="view === 'article' && documentData">
        <h1>{{ documentData.title }}</h1>
        <div class="wiki-tools">
          <small>{{ time(documentData.created) }}</small>
          <a :href="uri(slug)+'&view=history'">版本历史</a>
          <a :href="repository+'/edit/main/articles/'+slug+'.md'" target="_blank" rel="noopener noreferrer">GitHub编辑</a>
          <a v-if="documentData.current === documentData.revision" :href="uri(slug)+'&view=edit'" class="wiki-primary">编辑此页</a>
        </div>
        <div v-if="documentData.current !== documentData.revision" class="wiki-status">
          你正在查看历史版本。<a :href="uri(slug)">返回最新版</a>
          <a :href="uri(slug)+'&view=edit&revision='+documentData.revision">基于此版本修改</a>
        </div>
        <article class="wiki-text" v-html="html"></article>
        <div class="wiki-actions">
          <a class="wiki-action" :href="uri(slug)+'&view=edit'">提出修改</a>
          <button @click="report">反馈相关问题</button>
        </div>
        <WikiPeople :slug="slug" />
      </section>
      <WikiEditor v-else-if="view === 'edit' || view === 'create' || selected"
        :session="session" :article="documentData" :change="selected" :review="review" :view="view" />
      <section v-else>
        <h1>{{ title }}</h1>
        <p v-if="view === 'history'"><a :href="uri(slug)">查看最新文档</a></p>
        <p v-if="!rows.length" class="wiki-muted">暂无记录。</p>
        <a v-for="row in rows" :key="row.id || row.revision" class="wiki-card wiki-record"
          :href="row.id ? changeURL(row.id) : uri(slug)+'&revision='+row.revision">
          <strong>{{ row.title || row.summary || row.revision.slice(0,7) }}</strong>
          <span v-if="row.status" class="wiki-state">{{ states[row.status] }}</span>
          <p v-if="row.id">{{ row.summary }}</p>
          <small>{{ row.author || row.authors?.join(' / ') }} - {{ time(row.created) }}</small>
        </a>
      </section>
      <div v-if="!selected && (currentPage > 1 || more)" class="wiki-actions">
        <a v-if="currentPage > 1" :href="pages(-1)">上一页</a>
        <span>第{{ currentPage }}页</span>
        <a v-if="more" :href="pages(1)">下一页</a>
      </div>
    </template>
  </div>
</template>

<style src="./wiki.css"></style>
