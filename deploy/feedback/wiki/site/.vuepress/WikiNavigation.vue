<script setup>
import { uiLabel } from './language.js';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vuepress/client';
import { repository } from './client-api.js';
import { docRoute, newDocumentRoute } from './directory.js';
import WikiAccount from './WikiAccount.vue';
import WikiContextMenu from './WikiContextMenu.vue';
import WikiDocumentLink from './WikiDocumentLink.vue';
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
const documentMenu = ref();
const contextPage = ref();
const collapsed = ref(new Set());
const term = ref('');
const needle = computed(() => term.value.toLowerCase().trim());
const matches = computed(() => !needle.value ? props.groups : props.groups.map(group => ({
    ...group,
    pages: group.pages.filter(page => (group.title + ' ' + page.title + ' ' + page.slug).toLowerCase().includes(needle.value))
})).filter(group => group.pages.length || group.title.toLowerCase().includes(needle.value)));
const outside = computed(() => props.current && !props.directory.items.some(page => page.slug === props.slug));
const home = computed(() => props.view === 'home' && !route.query.q);
const menu = computed(() => [
    { view: 'create', icon: 'create', label: uiLabel('WikiEditor2') },
    ...(['admin','contributor','unavailable'].includes(props.session?.user?.sectionRole) ? [
        { view: 'sections', icon: 'section', label: props.session.user.admin ? uiLabel('WikiNavigation22') : uiLabel('WikiNavigation23') }
    ] : []),
    ...(props.session?.user ? [
        { view: 'changes', icon: 'history', label: uiLabel('WikiNavigation24') },
        { view: 'notes', icon: 'note', label: uiLabel('WikiNavigation25') }
    ] : []),
    ...(props.session?.user?.admin ? [
        { view: 'review', icon: 'review', label: uiLabel('WikiNavigation26') },
        { view: 'section-review', icon: 'more', label: uiLabel('WikiNavigation27') },
        { view: 'note-review', icon: 'locate', label: uiLabel('WikiNavigation28') }
    ] : [])
]);

function showMenu(event, item) {
    contextPage.value = item;
    documentMenu.value.open(event);
}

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
  <WikiRail ref="rail" side="left" :label="uiLabel('WikiNavigation1')">
    <form class="wiki-search" role="search" action="/docs/" @submit.prevent="search">
      <WikiIcon name="search" />
      <input ref="field" v-model="term" type="search" name="q" maxlength="64" autocomplete="off" enterkeyhint="search"
        :placeholder="uiLabel('WikiNavigation2')" :aria-label="uiLabel('WikiNavigation3')" aria-keyshortcuts="Control+k Meta+k /"
        @keydown.esc="term = ''">
      <kbd v-if="!term" aria-hidden="true">/</kbd>
    </form>
    <nav ref="links" class="wiki-links" :aria-label="uiLabel('WikiNavigation4')">
      <RouterLink v-if="!needle" to="/" class="wiki-nav-link" :aria-current="home ? 'page' : null">
        <WikiIcon name="home" />{{ uiLabel('WikiNavigation5') }}
      </RouterLink>
      <button v-else class="wiki-nav-link wiki-full-search" @click="search">
        <WikiIcon name="arrow" />{{ uiLabel('WikiNavigation6') }}
      </button>
      <WikiReveal :pending="directory.loading && !directory.page" :lines="5" :label="uiLabel('WikiNavigation7')">
        <WikiDocumentLink v-if="outside && !needle" :item="current" active outside @menu="showMenu" />
        <section v-for="group in matches" :key="group.id" class="wiki-group">
          <strong v-if="needle" class="wiki-nav-link"><WikiIcon :name="group.icon" />{{ group.title }}</strong>
          <div v-else class="wiki-section-head">
            <button class="wiki-nav-link" :aria-expanded="!collapsed.has(group.id)"
              :aria-controls="'nav-' + group.id" @click="toggle(group.id)">
              <WikiIcon :name="group.icon" /><span>{{ group.title }}</span><WikiIcon name="chevron" />
            </button>
            <RouterLink v-if="session?.user && group.pages.length" class="wiki-section-add" :to="newDocumentRoute(group.id)"
              :aria-label="uiLabel('WikiNavigation8', group.title)" :title="uiLabel('WikiNavigation9')"><WikiIcon name="create" /></RouterLink>
          </div>
          <div :id="'nav-' + group.id" class="wiki-fold" :inert="collapsed.has(group.id) && !needle">
            <div class="wiki-children">
              <WikiDocumentLink v-for="item in group.pages" :key="item.slug" :item="item" :active="slug === item.slug" @menu="showMenu" />
              <RouterLink v-if="!group.total" class="wiki-nav-link wiki-section-empty" :to="newDocumentRoute(group.id)">
                <WikiIcon name="create" />{{ uiLabel('WikiNavigation10') }}
              </RouterLink>
              <button v-else-if="!group.pages.length && directory.more" class="wiki-nav-link" :disabled="directory.loading"
                @click="$emit('load')">{{ uiLabel('WikiNavigation11') }}</button>
            </div>
          </div>
        </section>
        <p v-if="needle && !matches.length" class="wiki-muted" role="status">{{ uiLabel('WikiNavigation12') }}</p>
        <button v-if="!needle && (directory.more || directory.error)" class="wiki-nav-link" :disabled="directory.loading" @click="$emit('load')">
          {{ directory.error ? uiLabel('WikiNavigation13') : directory.loading ? uiLabel('WikiNavigation14') : uiLabel('WikiNavigation11') }}
        </button>
      </WikiReveal>
      <div v-if="!needle" class="wiki-contribute">
        <RouterLink v-for="item in menu" :key="item.view" :to="{ path: '/', query: { view: item.view } }"
          class="wiki-nav-link" :aria-current="view === item.view ? 'page' : null">
          <WikiIcon :name="item.icon" />{{ item.label }}
        </RouterLink>
      </div>
    </nav>
    <WikiAccount v-if="session" :session="session" />
    <WikiContextMenu ref="documentMenu" :label="uiLabel('WikiDocumentLink2')">
      <template v-if="contextPage">
        <strong class="wiki-context-title">{{ contextPage.title }}</strong>
        <RouterLink role="menuitem" tabindex="-1" :to="docRoute(contextPage.slug, { view: 'edit' })">
          <WikiIcon name="edit" />{{ uiLabel('WikiNavigation15') }}
        </RouterLink>
        <a role="menuitem" tabindex="-1" :href="repository + '/edit/main/articles/' + contextPage.slug + '.md'"
          target="_blank" rel="noopener noreferrer"><WikiIcon name="external" />{{ uiLabel('WikiNavigation16') }}</a>
        <RouterLink role="menuitem" tabindex="-1" :to="docRoute(contextPage.slug, { view: 'history' })">
          <WikiIcon name="history" />{{ uiLabel('WikiNavigation17') }}
        </RouterLink>
        <RouterLink v-if="session?.user?.admin" role="menuitem" tabindex="-1" :to="docRoute(contextPage.slug, { view: 'move' })">
          <WikiIcon name="move" />{{ uiLabel('WikiNavigation18') }}
        </RouterLink>
        <div role="separator"></div>
        <a role="menuitem" tabindex="-1" :href="'/new?doc=' + contextPage.slug"><WikiIcon name="community" />{{ uiLabel('WikiNavigation19') }}</a>
        <a role="menuitem" tabindex="-1" :href="'/suggest?doc=' + contextPage.slug"><WikiIcon name="bulb" />{{ uiLabel('WikiNavigation20') }}</a>
        <a role="menuitem" tabindex="-1" :href="'/docs/?doc=' + contextPage.slug" target="_blank" rel="noopener noreferrer">
          <WikiIcon name="guide" />{{ uiLabel('WikiNavigation21') }}
        </a>
      </template>
    </WikiContextMenu>
  </WikiRail>
</template>
