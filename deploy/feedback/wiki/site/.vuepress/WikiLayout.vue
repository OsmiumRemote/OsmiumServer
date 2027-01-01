<script setup>
import { uiLabel, localizeNavigation } from './language.js';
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
const directory = reactive({ items: [], sections: [], page: 0, loading: true, more: false, error: '' });
const groups = computed(() => groupDocuments(directory.items, directory.sections, true));
const sessionError = ref('');
const current = ref();
const ready = ref(false);
let disposeNavigation;
let footerObserver;
let directoryRequest = 0;

async function loadDirectory(reset = false) {
    const request = ++directoryRequest;
    const page = reset ? 1 : directory.page + 1;
    directory.loading = true;
    directory.error = '';
    try {
        const list = await listDocuments('', page);
        if (request !== directoryRequest) return;
        const items = new Map(page === 1 ? [] : directory.items.map(item => [item.slug, item]));
        for (const item of list.items) items.set(item.slug, item);
        directory.items = [...items.values()];
        directory.sections = list.sections;
        directory.page = page;
        directory.more = list.more;
    } catch (error) {
        if (request !== directoryRequest) return;
        directory.error = error.message;
        if (reset) directory.page = 0;
    } finally {
        if (request === directoryRequest) directory.loading = false;
    }
}

onMounted(async () => {
    await OsmiumUI.ready;
    ready.value = true;
    disposeNavigation = localizeNavigation();
    const footer = document.querySelector('.vp-footer-wrapper');
    if (footer) {
        const measure = () => document.documentElement.style.setProperty('--wiki-footer-height', footer.offsetHeight + 'px');
        measure();
        footerObserver = new ResizeObserver(measure);
        footerObserver.observe(footer);
    }
    loadDirectory();
    try {
        session.value = await api('session?docs=1');
    } catch (error) {
        sessionError.value = error.message;
        session.value = {};
    }
});

onBeforeUnmount(() => {
    directoryRequest++;
    disposeNavigation?.();
    footerObserver?.disconnect();
    document.documentElement.style.removeProperty('--wiki-footer-height');
});
</script>

<template>
  <div class="wiki" :class="{ 'wiki-wide': view && !['home', 'article'].includes(view) }">
    <WikiNavigation v-if="ready" :session="session" :view="view" :slug="slug" :groups="groups" :directory="directory"
      :current="current?.slug === slug ? current : null" @load="loadDirectory" />
    <WikiPage v-if="session" :key="$route.fullPath.split('#')[0]" :session="session" :session-error="sessionError"
      :view="view" :slug="slug" :directory="directory" :groups="groups" @opened="current = $event"
      @load="loadDirectory()" @reload="loadDirectory(true)" />
    <div v-else class="wiki-content" :aria-label="ready ? uiLabel('WikiLayout1') : undefined" aria-busy="true">
      <div class="wiki-placeholder"><i v-for="i in 7" :key="i"></i></div>
    </div>
  </div>
</template>

<style src="./wiki.css"></style>
<style src="./navigation.css"></style>
<style src="./markdown.css"></style>
<style src="./notes.css"></style>
<style src="./sections.css"></style>
