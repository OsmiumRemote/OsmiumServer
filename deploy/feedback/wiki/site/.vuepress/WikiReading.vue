<script setup>
import { uiLabel } from './language.js';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import { useRoute } from 'vuepress/client';
import { api, login, verify } from './client-api.js';
import { WikiMarkdown } from './markdown.js';
import { lineLabel, selectedPassage } from './passage.js';
import WikiContextMenu from './WikiContextMenu.vue';
import WikiIcon from './WikiIcon.vue';

const props = defineProps({
    article: { type: Object, required: true }, source: { type: String, required: true }, session: { type: Object, required: true }
});
const route = useRoute();
const surface = ref();
const context = ref();
const dialog = ref();
const captcha = ref();
const passage = shallowRef();
const touch = shallowRef();
const message = ref('');
const note = ref('');
const submitted = ref(false);
const busy = ref(false);
const current = computed(() => props.article.current === props.article.revision);
const size = computed(() => Array.from(message.value.trim()).length);
const valid = computed(() => Array.from(message.value.replace(/[\p{Z}\p{C}]/gu, '')).length >= 4 && size.value <= 1200);
const oversized = computed(() => passage.value && (Array.from(passage.value.quote).length > 600 ||
    passage.value.last - passage.value.first >= 60));
let coarse, frame, snapshot, highlightTimer;

function highlightPassage() {
    const span = /^(\d{1,5})-(\d{1,5})$/.exec(String(route.query.lines || ''));
    if (!span || route.query.revision !== props.article.revision || !surface.value) return;
    const first = Number(span[1]);
    const last = Number(span[2]);
    if (first < 2 || last < first || last - first >= 60) return;
    const matches = [...surface.value.querySelectorAll('[data-wiki-range]')].filter(node => {
        const [a, b] = node.dataset.wikiRange.split('-').map(Number);
        return a <= last && b >= first;
    });
    const selected = new Set(matches);
    for (const node of matches) {
        const parent = node.parentElement.closest('[data-wiki-range]');
        if (parent) selected.delete(parent);
    }
    if (!selected.size) return;
    for (const node of selected) node.classList.add('wiki-note-target');
    selected.values().next().value.scrollIntoView({ block: 'center', behavior: 'instant' });
    highlightTimer = setTimeout(() => {
        for (const node of selected) node.classList.remove('wiki-note-target');
    }, 5500);
}

function selected() {
    return selectedPassage(surface.value?.querySelector('.wiki-text'), props.article.markdown);
}

function remember(event) {
    const value = selected();
    const hit = value && Array.from(value.range.getClientRects()).some(rect =>
        event.clientX >= rect.left - 2 && event.clientX <= rect.right + 2 &&
        event.clientY >= rect.top - 2 && event.clientY <= rect.bottom + 2);
    snapshot = hit ? { value, at: performance.now() } : null;
}

function show(event) {
    const value = selected() || (snapshot && performance.now() - snapshot.at < 1500 ? snapshot.value : null);
    snapshot = null;
    if (!value) return;
    event.preventDefault();
    passage.value = value;
    touch.value = null;
    context.value.open(event);
}

function selectionChanged() {
    if (!coarse.matches || frame) return;
    frame = requestAnimationFrame(() => {
        frame = 0;
        touch.value = dialog.value?.open ? null : selected();
    });
}

async function suggest(value) {
    if (!value || dialog.value.open) return;
    passage.value = value;
    touch.value = null;
    submitted.value = false;
    message.value = note.value = '';
    await nextTick();
    if (dialog.value && !dialog.value.open) dialog.value.showModal();
}

async function copy() {
    const value = passage.value;
    try {
        await navigator.clipboard.writeText(value.quote);
    } catch {
        if (!value.range.commonAncestorContainer.isConnected) return;
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(value.range);
    }
}

async function send() {
    if (!valid.value || busy.value || oversized.value || !current.value || !props.session.user) return;
    const { quote, first, last } = passage.value;
    busy.value = true;
    note.value = '';
    try {
        const validation = await verify(captcha.value, props.session.captcha);
        if (!dialog.value?.open) return;
        await api('docs/notes', {
            slug: props.article.slug, revision: props.article.revision, quote, first, last, message: message.value.trim(), validation
        }, props.session.csrf);
        submitted.value = true;
        window.getSelection()?.removeAllRanges();
    } catch (error) {
        note.value = error.message;
    } finally {
        busy.value = false;
    }
}

onMounted(() => {
    coarse = matchMedia('(any-pointer: coarse)');
    document.addEventListener('selectionchange', selectionChanged);
    nextTick(highlightPassage);
});
onBeforeUnmount(() => {
    cancelAnimationFrame(frame);
    clearTimeout(highlightTimer);
    document.removeEventListener('selectionchange', selectionChanged);
    captcha.value?.close();
});
</script>

<template>
  <div ref="surface" class="wiki-reading" @contextmenu="show" @pointerdown.right="remember">
    <WikiMarkdown :source="source" track-lines />
  </div>
  <button v-if="touch" class="wiki-touch-note wiki-primary" type="button" @pointerdown.prevent @click="suggest(touch)">
    <WikiIcon name="note" />{{ uiLabel('WikiReading1') }}
  </button>
  <WikiContextMenu ref="context" :label="uiLabel('WikiReading2')">
    <button type="button" role="menuitem" tabindex="-1" @click="suggest(passage)"><WikiIcon name="note" />{{ uiLabel('WikiReading1') }}</button>
    <button type="button" role="menuitem" tabindex="-1" @click="copy"><WikiIcon name="copy" />{{ uiLabel('WikiReading3') }}</button>
  </WikiContextMenu>
  <dialog ref="dialog" class="wiki-dialog wiki-note-dialog" aria-labelledby="wiki-note-title"
    @cancel="busy && $event.preventDefault()">
    <template v-if="passage">
      <h2 id="wiki-note-title">{{ submitted ? uiLabel('WikiReading4') : uiLabel('WikiReading1') }}</h2>
      <template v-if="submitted">
        <p>{{ uiLabel('WikiReading5') }}</p>
        <div class="wiki-actions">
          <RouterLink :to="{ path: '/', query: { view: 'notes' } }">{{ uiLabel('WikiNavigation25') }}</RouterLink>
          <button type="button" class="wiki-primary" @click="dialog.close()">{{ uiLabel('WikiReading6') }}</button>
        </div>
      </template>
      <template v-else>
        <small>{{ article.title }} - {{ lineLabel(passage.first, passage.last) }}</small>
        <blockquote class="wiki-quote">{{ passage.quote.slice(0, 601) }}</blockquote>
        <p v-if="!current">{{ uiLabel('WikiReading7') }}</p>
        <p v-else-if="oversized" class="wiki-error">{{ uiLabel('WikiReading8') }}</p>
        <p v-else-if="!session.user">{{ uiLabel('WikiReading9') }}</p>
        <template v-else>
          <label class="wiki-field">{{ uiLabel('WikiReading10') }}
            <textarea v-model="message" rows="5" :disabled="busy" maxlength="1200" :placeholder="uiLabel('WikiReading11')"></textarea>
          </label>
          <small class="wiki-note-count">{{ size }} / 1200</small>
          <p class="wiki-muted">{{ uiLabel('WikiReading12') }}</p>
        </template>
        <p v-if="note" class="wiki-error" role="alert">{{ note }}</p>
        <div class="wiki-actions">
          <button type="button" :disabled="busy" @click="dialog.close()">{{ uiLabel('WikiEditor34') }}</button>
          <RouterLink v-if="!current" :to="{ path: '/', query: { doc: article.slug } }">{{ uiLabel('WikiReading13') }}</RouterLink>
          <button v-else-if="!session.user" type="button" class="wiki-primary" @click="login">{{ uiLabel('WikiAccount5') }}</button>
          <button v-else-if="!oversized" type="button" class="wiki-primary" :disabled="busy || !valid" @click="send">
            {{ busy ? uiLabel('WikiReading14') : uiLabel('WikiReading15') }}
          </button>
        </div>
      </template>
    </template>
  </dialog>
  <dialog ref="captcha" class="wiki-dialog" :aria-label="uiLabel('WikiEditor33')">
    <div class="wiki-tools"><strong>{{ uiLabel('WikiEditor33') }}</strong><button type="button" @click="captcha.close()">{{ uiLabel('WikiEditor34') }}</button></div>
  </dialog>
</template>
