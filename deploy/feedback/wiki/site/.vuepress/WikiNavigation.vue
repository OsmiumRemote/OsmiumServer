<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vuepress/client';
import { login } from './client-api.js';
import { docRoute } from './directory.js';
import WikiIcon from './WikiIcon.vue';
import WikiRail from './WikiRail.vue';
import WikiReveal from './WikiReveal.vue';

const props = defineProps({
    session: Object, directory: Object, groups: Array, current: Object, slug: String, view: String
});
defineEmits(['load']);
const route = useRoute();
const router = useRouter();
const rail = ref();
const field = ref();
const links = ref();
const collapsed = ref(new Set());
const term = ref('');
const needle = computed(() => term.value.toLowerCase().trim());
const matches = computed(() => props.groups.map(group => ({
    ...group,
    pages: group.pages.filter(page => (page.title + ' ' + page.slug).toLowerCase().includes(needle.value))
})).filter(group => group.pages.length));
const outside = computed(() => props.current && !props.directory.items.some(page => page.slug === props.slug));
const home = computed(() => props.view === 'home' && !route.query.q);
const menu = computed(() => [
    { view: 'create', icon: 'create', label: '新建文档' },
    ...(props.session?.user ? [{ view: 'changes', icon: 'history', label: '我的修改' }] : []),
    ...(props.session?.user?.admin ? [{ view: 'review', icon: 'review', label: '审核文档' }] : [])
]);

function toggle(id) {
    if (collapsed.value.has(id)) collapsed.value.delete(id);
    else collapsed.value.add(id);
}

function search() {
    if (!needle.value) return;
    rail.value.close();
    router.push({ path: '/', query: { q: term.value.trim() } });
}

function shortcut(event) {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey) return;
    const command = (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k';
    if (!command && (event.key !== '/' || event.metaKey || event.ctrlKey)) return;
    if (event.target.closest('input,textarea,select,[contenteditable],dialog') || document.querySelector('dialog[open]')) return;
    event.preventDefault();
    rail.value.open();
    field.value.focus();
    field.value.select();
}

watch([() => props.slug, () => props.groups], async () => {
    const group = props.groups.find(item => item.pages.some(page => page.slug === props.slug));
    if (group) collapsed.value.delete(group.id);
    await nextTick();
    const active = links.value?.querySelector('[aria-current="page"]');
    if (active && links.value.scrollHeight > links.value.clientHeight) {
        const item = active.getBoundingClientRect();
        const pane = links.value.getBoundingClientRect();
        if (item.top < pane.top || item.bottom > pane.bottom) links.value.scrollTop += item.top - pane.top - 12;
    }
});
watch(() => route.fullPath, () => { term.value = ''; });
onMounted(() => window.addEventListener('keydown', shortcut));
onBeforeUnmount(() => window.removeEventListener('keydown', shortcut));
</script>

<template>
  <WikiRail ref="rail" side="left" label="文档目录">
    <form class="wiki-search" role="search" action="/docs/" @submit.prevent="search">
      <WikiIcon name="search" />
      <input ref="field" v-model="term" type="search" name="q" maxlength="64" autocomplete="off" enterkeyhint="search"
        placeholder="搜索文档" aria-label="搜索文档，按回车搜索全文" aria-keyshortcuts="Control+k Meta+k /"
        @keydown.esc="term = ''">
      <kbd v-if="!term" aria-hidden="true">/</kbd>
    </form>
    <nav ref="links" class="wiki-links" aria-label="浏览文档">
      <RouterLink v-if="!needle" to="/" class="wiki-nav-link" :aria-current="home ? 'page' : null">
        <WikiIcon name="home" />文档概览
      </RouterLink>
      <button v-else class="wiki-nav-link wiki-full-search" @click="search">
        <WikiIcon name="arrow" />搜索全部文档正文
      </button>
      <WikiReveal :pending="directory.loading && !directory.page" :lines="5" label="正在加载目录">
        <RouterLink v-if="outside && !needle" class="wiki-nav-link" :to="docRoute(slug)" aria-current="page">
          <WikiIcon name="guide" />{{ current.title }}
        </RouterLink>
        <section v-for="group in matches" :key="group.id" class="wiki-group">
          <strong v-if="needle" class="wiki-nav-link"><WikiIcon :name="group.id" />{{ group.title }}</strong>
          <button v-else class="wiki-nav-link" :aria-expanded="!collapsed.has(group.id)"
            :aria-controls="'nav-' + group.id" @click="toggle(group.id)">
            <WikiIcon :name="group.id" />{{ group.title }}<WikiIcon name="chevron" />
          </button>
          <div :id="'nav-' + group.id" class="wiki-fold" :inert="collapsed.has(group.id) && !needle">
            <div class="wiki-children">
              <RouterLink v-for="item in group.pages" :key="item.slug" class="wiki-nav-link" :to="docRoute(item.slug)"
                :aria-current="slug === item.slug ? 'page' : null">{{ item.title }}</RouterLink>
            </div>
          </div>
        </section>
        <p v-if="needle && !matches.length" class="wiki-muted" role="status">当前目录中没有匹配的标题。</p>
        <button v-if="!needle && (directory.more || directory.error)" class="wiki-nav-link" :disabled="directory.loading" @click="$emit('load')">
          {{ directory.error ? '重新加载目录' : directory.loading ? '加载中…' : '加载更多文档' }}
        </button>
      </WikiReveal>
      <div v-if="!needle" class="wiki-contribute">
        <RouterLink v-for="item in menu" :key="item.view" :to="{ path: '/', query: { view: item.view } }"
          class="wiki-nav-link" :aria-current="view === item.view ? 'page' : null">
          <WikiIcon :name="item.icon" />{{ item.label }}
        </RouterLink>
      </div>
    </nav>
    <div v-if="session" class="wiki-account">
      <span v-if="session.user" class="wiki-nav-link"><WikiIcon name="user" />{{ session.user.name }}</span>
      <button v-else class="wiki-nav-link" @click="login"><WikiIcon name="user" />登录Osmium</button>
    </div>
  </WikiRail>
</template>
