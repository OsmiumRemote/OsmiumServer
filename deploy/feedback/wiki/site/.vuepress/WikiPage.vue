<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRoute } from 'vuepress/client';
import { api, login, repository } from './client-api.js';
import { docRoute, groupDocuments, listDocuments } from './directory.js';
import WikiReading from './WikiReading.vue';
import WikiNotes from './WikiNotes.vue';
import WikiCode from './WikiCode.vue';
import WikiEditor from './WikiEditor.vue';
import WikiIcon from './WikiIcon.vue';
import WikiOutline from './WikiOutline.vue';
import WikiPeople from './WikiPeople.vue';
import WikiReveal from './WikiReveal.vue';

const props = defineProps({
    view: String, slug: String, directory: Object, groups: Array, session: Object, sessionError: String
});
const emit = defineEmits(['opened', 'load']);
const { view, slug } = props;
const route = useRoute();
const query = new URLSearchParams(route.fullPath.split('#')[0].slice(route.path.length));
const revision = query.get('revision') || '';
const proposal = query.get('change') || '';
const currentPage = Math.max(1, Math.min(10000, Number.parseInt(query.get('page'), 10) || 1));
const review = view === 'review';
const notes = view === 'notes' || view === 'note-review';
const content = ref();
const loading = ref(true);
const error = ref('');
const documentData = ref(null);
const rows = ref([]);
const more = ref(false);
const search = (query.get('q') || '').trim();
const overview = view === 'home' && !search && currentPage === 1;
const listing = computed(() => overview ? props.groups : groupDocuments(rows.value));
const pending = computed(() => loading.value || (overview && !props.directory.page && props.directory.loading));
const problem = computed(() => error.value || (overview && !props.directory.page && props.directory.error));
const reading = computed(() => !problem.value && !pending.value && (view === 'article' || view === 'home'));
const group = computed(() => props.groups.find(group => group.pages.some(item => item.slug === slug)));
const neighbors = computed(() => {
    const items = props.groups.flatMap(group => group.pages);
    const index = items.findIndex(item => item.slug === slug);
    return index === -1 ? {} : { previous: items[index - 1], next: items[index + 1] };
});
const hints = new Map([
    ['community', '在反馈中引用指南、提及参与者并跟踪问题进度。'],
    ['contributing', '在本站或通过GitHub提交修改，查看版本和审核进度。']
]);
const selected = ref(null);
const privateView = notes || ['edit', 'create', 'review', 'changes'].includes(view);
const pages = delta => {
    const params = new URLSearchParams(query);
    params.set('page', currentPage + delta);
    return { path: '/', query: Object.fromEntries(params) };
};
const time = value => new Date(value * 1000).toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
const label = { home:'文档中心', create:'新建文档', edit:'编辑文档', review:'审核文档', changes:'我的修改',
    history:'版本历史', notes:'我的修改意见', 'note-review':'审核修改意见' };
const states = { pending:'待审核', queued:'待同步', publishing:'正在同步', published:'已发布', rejected:'未通过', conflict:'存在冲突', cancelled:'已撤回' };
const title = computed(() => documentData.value?.title || label[view] || '文档中心');
const sourceView = ref(false);
const body = computed(() => (documentData.value?.markdown || '').replace(/^# [^\n]*(?:\n|$)/, '').trimEnd());
const proposalPath = 'docs/changes?review=' + (review ? '1' : '0');
const changeURL = id => '/docs/?view=' + view + '&change=' + id;
const validSlug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
let disposed = false;
onBeforeUnmount(() => { disposed = true; });

onMounted(async () => {
    try {
        if (slug && (!validSlug.test(slug) || slug.length > 64)) throw new Error('文档标识无效。');
        if (revision && !/^[a-f0-9]{40}$/.test(revision)) throw new Error('版本标识无效。');
        if (privateView && props.sessionError) throw new Error(props.sessionError);
        if (privateView && !props.session.user) return;
        if ((review || view === 'note-review') && !props.session.user.admin) throw new Error('仅管理员可以审核文档。');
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
        } else if (!notes && view !== 'create' && !overview) {
            let endpoint;
            if (view === 'history' && slug) endpoint = 'docs/page/' + slug + '/history?all=1';
            else if (view === 'changes' || review) endpoint = proposalPath;
            else if (view !== 'home') throw new Error('找不到这个页面。');
            const list = view === 'home' ? await listDocuments(search, currentPage) : await api(endpoint + '&page=' + currentPage);
            rows.value = list.items;
            more.value = list.more;
        }
        if (disposed) return;
        if (documentData.value) emit('opened', { slug, title: documentData.value.title });
        document.title = title.value + ' - Osmium文档';
    } catch (reason) {
        error.value = reason.message;
    } finally {
        loading.value = false;
    }
});
</script>

<template>
  <div ref="content" class="wiki-content">
    <WikiReveal :pending="pending" :lines="7" label="正在加载文档">
      <section v-if="problem" class="wiki-card" role="alert">
        <h1>暂时无法打开</h1><p>{{ problem }}</p><a href="/docs/">返回文档中心</a>
      </section>
      <section v-else-if="privateView && !session.user" class="wiki-card">
        <h1>参与文档协作</h1><p>使用与反馈社区相同的Osmium账户登录后，可以创建文档和提交修改。</p>
        <button class="wiki-primary" @click="login">使用Osmium登录</button>
      </section>
      <section v-else-if="view === 'home'" class="wiki-index">
        <template v-if="search">
          <RouterLink to="/" :aria-current="null" class="wiki-back">返回文档概览</RouterLink>
          <h1>搜索结果</h1>
          <p class="wiki-muted">在文档标题、标识和正文中搜索“{{ search }}”</p>
        </template>
        <template v-else>
          <h1>Osmium使用指南</h1>
          <p>了解如何连接远程设备、排查问题，和社区一起完善文档。</p>
        </template>
        <section v-for="category in listing" :key="category.id">
          <h2 :id="'group-' + category.id">{{ category.title }}</h2>
          <RouterLink v-for="item in category.pages" :key="item.slug" class="wiki-entry" :to="docRoute(item.slug)" :aria-current="null">
            <div>
              <strong>{{ item.title }}</strong>
              <small>{{ hints.get(item.slug) || '更新于' + time(item.created) }}</small>
            </div>
            <WikiIcon name="arrow" />
          </RouterLink>
        </section>
        <p v-if="!listing.length" class="wiki-muted">{{ search ? '没有找到相关文档，请换一个关键词。' : '暂无公开文档。' }}</p>
        <button v-if="overview && (directory.more || directory.error)" :disabled="directory.loading" class="wiki-load" @click="$emit('load')">
          {{ directory.error ? '重新加载' : directory.loading ? '加载中…' : '加载更多文档' }}
        </button>
      </section>
      <section v-else-if="view === 'article' && documentData">
        <nav class="wiki-crumb" aria-label="当前位置">
          <RouterLink to="/" :aria-current="null">文档概览</RouterLink>
          <WikiIcon name="chevron" />
          <span>{{ group?.title || '更多文档' }}</span>
        </nav>
        <h1>{{ documentData.title }}</h1>
        <div class="wiki-meta">
          <small v-if="body">更新于{{ time(documentData.created) }}</small>
          <RouterLink v-if="body" :to="docRoute(slug, { view: 'history' })" :aria-current="null"><WikiIcon name="history" />版本历史</RouterLink>
          <button type="button" class="wiki-source-toggle" :aria-pressed="sourceView" @click="sourceView = !sourceView">
            <WikiIcon :name="sourceView ? 'guide' : 'code'" />{{ sourceView ? '查看正文' : '查看源码' }}
          </button>
          <RouterLink v-if="documentData.current === documentData.revision" :to="docRoute(slug, { view: 'edit' })" :aria-current="null">
            <WikiIcon name="edit" />编辑此页
          </RouterLink>
        </div>
        <div v-if="documentData.current !== documentData.revision" class="wiki-status">
          你正在查看历史版本。<RouterLink :to="docRoute(slug)" :aria-current="null">返回最新版</RouterLink>
          <RouterLink :to="docRoute(slug, { view: 'edit', revision: documentData.revision })" :aria-current="null">基于此版本修改</RouterLink>
        </div>
        <WikiCode v-if="sourceView" :source="documentData.markdown" language="markdown" wrap />
        <WikiReading v-else-if="body" :source="body" :article="documentData" :session="session" />
        <WikiPeople v-if="body" :slug="slug" />
        <nav v-if="body && (neighbors.previous || neighbors.next)" class="wiki-neighbors" aria-label="相邻文档">
          <RouterLink v-if="neighbors.previous" :to="docRoute(neighbors.previous.slug)" :aria-current="null">
            <small>上一篇</small>{{ neighbors.previous.title }}
          </RouterLink>
          <RouterLink v-if="neighbors.next" class="wiki-next" :to="docRoute(neighbors.next.slug)" :aria-current="null">
            <small>下一篇</small>{{ neighbors.next.title }}
          </RouterLink>
        </nav>
      </section>
      <WikiNotes v-else-if="notes" :session="session" :scope="view === 'note-review' ? 'review' : 'mine'" />
      <WikiEditor v-else-if="view === 'edit' || view === 'create' || selected"
        :session="session" :article="documentData" :change="selected" :review="review" :view="view" />
      <section v-else>
        <h1>{{ title }}</h1>
        <p v-if="view === 'history'"><RouterLink :to="docRoute(slug)" :aria-current="null">查看最新文档</RouterLink></p>
        <p v-if="!rows.length" class="wiki-muted">暂无记录。</p>
        <a v-for="row in rows" :key="row.id || row.revision" class="wiki-card wiki-record"
          :href="row.id ? changeURL(row.id) : '/docs/?doc='+slug+'&revision='+row.revision">
          <strong>{{ row.title || row.summary || row.revision.slice(0,7) }}</strong>
          <span v-if="row.status" class="wiki-state">{{ states[row.status] }}</span>
          <p v-if="row.id">{{ row.summary }}</p>
          <small>{{ row.author || row.authors?.join(' / ') }} - {{ time(row.created) }}</small>
        </a>
      </section>
      <div v-if="!notes && !selected && !problem && (currentPage > 1 || more)" class="wiki-actions">
        <RouterLink v-if="currentPage > 1" :to="pages(-1)" :aria-current="null">上一页</RouterLink>
        <span>第{{ currentPage }}页</span>
        <RouterLink v-if="more" :to="pages(1)" :aria-current="null">下一页</RouterLink>
      </div>
    </WikiReveal>
  </div>
  <WikiOutline v-if="reading && content && !sourceView" :key="listing.length" :content="content">
    <div class="wiki-resources">
      <a v-if="view === 'article'" :href="'/new?doc=' + slug"><WikiIcon name="community" />反馈相关问题</a>
      <a v-else href="/"><WikiIcon name="community" />反馈社区</a>
      <a :href="view === 'article' ? repository + '/edit/main/articles/' + slug + '.md' : repository"
        target="_blank" rel="noopener noreferrer"><WikiIcon name="external" />{{ view === 'article' ? '在GitHub上编辑' : 'GitHub文档仓库' }}</a>
    </div>
  </WikiOutline>
</template>
