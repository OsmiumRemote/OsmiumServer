<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { useRoute } from 'vuepress/client';
import { api } from './client-api.js';
import { groupDocuments, listDocuments } from './directory.js';
import WikiNavigation from './WikiNavigation.vue';
import WikiPage from './WikiPage.vue';

const route = useRoute();
const session = ref();
const slug = computed(() => session.value ? String(route.query.doc || '') : '');
const view = computed(() => session.value ? String(route.query.view || (slug.value ? 'article' : 'home')) : '');
const directory = reactive({ items: [], page: 0, loading: true, more: false, error: '' });
const groups = computed(() => groupDocuments(directory.items));
const sessionError = ref('');
const current = ref();
let footerObserver;

async function loadDirectory() {
    directory.loading = true;
    directory.error = '';
    try {
        const list = await listDocuments('', directory.page + 1);
        directory.items.push(...list.items);
        directory.page++;
        directory.more = list.more;
    } catch (error) {
        directory.error = error.message;
    } finally {
        directory.loading = false;
    }
}

onMounted(async () => {
    const footer = document.querySelector('.vp-footer-wrapper');
    if (footer) {
        const measure = () => document.documentElement.style.setProperty('--wiki-footer-height', footer.offsetHeight + 'px');
        measure();
        footerObserver = new ResizeObserver(measure);
        footerObserver.observe(footer);
    }
    loadDirectory();
    try {
        session.value = await api('session');
    } catch (error) {
        sessionError.value = error.message;
        session.value = {};
    }
});

onBeforeUnmount(() => {
    footerObserver?.disconnect();
    document.documentElement.style.removeProperty('--wiki-footer-height');
});
</script>

<template>
  <div class="wiki" :class="{ 'wiki-wide': view && !['home', 'article'].includes(view) }">
    <WikiNavigation :session="session" :view="view" :slug="slug" :groups="groups" :directory="directory"
      :current="current?.slug === slug ? current : null" @load="loadDirectory" />
    <WikiPage v-if="session" :key="$route.fullPath.split('#')[0]" :session="session" :session-error="sessionError"
      :view="view" :slug="slug" :directory="directory" :groups="groups" @opened="current = $event" @load="loadDirectory" />
    <div v-else class="wiki-content" aria-label="正在加载文档" aria-busy="true">
      <div class="wiki-placeholder"><i v-for="i in 7" :key="i"></i></div>
    </div>
  </div>
</template>

<style src="./wiki.css"></style>
<style src="./navigation.css"></style>
<style src="./markdown.css"></style>
<style src="./notes.css"></style>
