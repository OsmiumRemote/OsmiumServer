<script setup>
import { uiLabel, uiQuestion } from './language.js';
import { computed, nextTick, ref } from 'vue';
import { useRoute } from 'vuepress/client';
import { api, verify } from './client-api.js';
import { WikiMarkdown } from './markdown.js';
import WikiCode from './WikiCode.vue';
import WikiNotes from './WikiNotes.vue';
import WikiIcon from './WikiIcon.vue';
import WikiSectionPicker from './WikiSectionPicker.vue';
import { editorRange } from './passage.js';

const props = defineProps({
    session: { type: Object, required: true },
    article: Object,
    change: Object,
    review: Boolean,
    sections: { type: Array, required: true },
    view: String
});
const editing = props.view === 'create' || props.view === 'edit';
const existing = props.article || props.change;
const slug = ref(existing?.slug || '');
const value = ref(props.change?.markdown || props.article?.markdown || '');
const original = props.change?.previous ?? props.article?.latestMarkdown ?? props.article?.markdown ?? '';
const base = props.article?.current || '';
const summary = ref('');
const note = ref('');
const reason = ref('');
const sending = ref(false);
const verifyDialog = ref();
const confirmation = ref();
const action = ref('');
const section = ref(editing ? 'edit' : 'diff');
const source = ref();
const route = useRoute();
const requestedNote = route.query.note;
const target = ref(props.article?.section || props.change?.section || (props.view === 'create' ? route.query.section : '') || 'more');
const category = computed(() => props.sections.find(item => item.id === target.value));
const focusId = typeof requestedNote === 'string' && /^[a-f0-9]{32}$/.test(requestedNote) ? requestedNote : '';
const pinned = ref(null);
const resolve = ref(true);
const positionError = ref('');
const bytes = computed(() => new TextEncoder().encode(value.value.trim() + '\n').length);
const states = { pending:uiLabel('WikiEditor37'), queued:uiLabel('WikiEditor38'), publishing:uiLabel('WikiEditor39'), published:uiLabel('WikiEditor40'),
    conflict:uiLabel('WikiEditor41'), rejected:uiLabel('WikiEditor42'), cancelled:uiLabel('WikiEditor43') };
const decisions = { approve:uiLabel('WikiEditor27'), reject:uiLabel('WikiEditor44'), cancel:uiLabel('WikiEditor29') };
const url = '/docs/?doc=' + slug.value;
const refresh = () => location.reload();

async function locate(item) {
    const bounds = editorRange(value.value, props.article.markdown, item.location);
    if (!bounds) {
        positionError.value = uiLabel('WikiEditor45');
        return;
    }
    positionError.value = '';
    section.value = 'edit';
    await nextTick();
    const input = source.value;
    if (!input) return;
    input.focus({ preventScroll: true });
    input.setSelectionRange(...bounds);
    const prefix = value.value.slice(0, bounds[0]);
    const mirror = input.cloneNode(false);
    mirror.removeAttribute('id');
    mirror.setAttribute('aria-hidden', 'true');
    Object.assign(mirror.style, {
        position: 'absolute', visibility: 'hidden', height: '0', minHeight: '0', overflow: 'hidden',
        width: input.clientWidth + 'px', border: '0'
    });
    input.after(mirror);
    mirror.value = prefix + 'M';
    const line = parseFloat(getComputedStyle(input).lineHeight);
    input.scrollTop = Math.max(0, mirror.scrollHeight - 3 * line);
    mirror.remove();
    input.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
}

async function insertCode() {
    const input = source.value;
    const text = input.value;
    const start = input.selectionStart;
    const end = input.selectionEnd;
    const selected = text.slice(start, end);
    let width = 3;
    for (const match of selected.matchAll(/`+/g)) width = Math.max(width, match[0].length + 1);
    const fence = '`'.repeat(width);
    const before = text.slice(0, start);
    const after = text.slice(end);
    const prefix = before + (before && !before.endsWith('\n') ? '\n' : '') + fence;
    const suffix = fence + (after.startsWith('\n') ? '' : '\n') + after;
    value.value = prefix + 'text\n' + selected + (selected.endsWith('\n') ? '' : '\n') + suffix;
    await nextTick();
    if (input.isConnected) {
        input.focus();
        input.setSelectionRange(prefix.length, prefix.length + 4);
    }
}

function confirmDecision(decision) {
    action.value = decision;
    confirmation.value.showModal();
}

async function decide() {
    if (sending.value) return;
    if (action.value === 'reject' && reason.value.trim().length < 2) return;
    confirmation.value.close();
    sending.value = true;
    try {
        await api('docs/review', { id: props.change.id, decision: action.value, reason: reason.value }, props.session.csrf);
        location.href = '/docs/?view=' + props.view;
    } catch (error) {
        note.value = error.message;
    } finally {
        sending.value = false;
    }
}

async function propose() {
    if (sending.value) return;
    if (!base && !category.value) {
        note.value = uiLabel('WikiEditor46');
        return;
    }
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug.value) || slug.value.length > 64) {
        note.value = uiLabel('WikiEditor47');
        return;
    }
    const title = /^# ([^\r\n]{1,100})(?:\r?\n|$)/u.exec(value.value.trim());
    if (!title || !/[^\p{Z}\p{C}]/u.test(title[1]) || bytes.value > 32768) {
        note.value = uiLabel('WikiEditor48');
        return;
    }
    if (Array.from(summary.value.replace(/\s/g, '')).length < 2) {
        note.value = uiLabel('WikiEditor49');
        return;
    }
    sending.value = true;
    note.value = '';
    try {
        const validation = await verify(verifyDialog.value, props.session.captcha);
        const resolveNote = props.session.user.admin && pinned.value && resolve.value
            ? { id: pinned.value.id, version: pinned.value.version } : undefined;
        const result = await api('docs/propose', {
            slug: slug.value, markdown: value.value, base, summary: summary.value, validation, resolveNote,
            section: base ? undefined : target.value
        }, props.session.csrf);
        location.href = '/docs/?view=changes&change=' + result.id;
    } catch (error) {
        note.value = error.message;
    } finally {
        sending.value = false;
    }
}
</script>

<template>
  <section>
    <h1>{{ editing ? (existing ? uiLabel('WikiEditor1') : uiLabel('WikiEditor2')) : change.title }}</h1>
    <p v-if="editing" class="wiki-muted">{{ uiLabel('WikiEditor3') }}</p>
    <div v-else class="wiki-status">
      <strong>{{ states[change.status] }}</strong>
      <p>{{ change.summary }}</p>
      <p v-if="change.reason">{{ uiLabel('WikiEditor4') }} {{ change.reason }}</p>
    </div>
    <p v-if="article && article.current !== article.revision" class="wiki-status">{{ uiLabel('WikiEditor5') }}</p>
    <label v-if="editing" class="wiki-field">{{ uiLabel('WikiEditor6') }}
      <input v-model.trim="slug" maxlength="64" :placeholder="uiLabel('WikiEditor7')" :disabled="Boolean(existing)" autocomplete="off">
    </label>
    <WikiSectionPicker v-if="editing && !base" v-model="target" :sections="sections" :disabled="sending" />
    <p v-else-if="category && (change?.section || (editing && article))" class="wiki-section-source">
      {{ uiLabel('WikiEditor8') }}<span><WikiIcon :name="category.icon" />{{ category.title }}</span>
    </p>
    <WikiNotes v-if="view === 'edit' && article && article.revision === base" scope="editor" :session="session"
      :slug="slug" :revision="base" :focus-id="focusId" @pinned="pinned = $event" @locate="locate" />
    <p v-if="positionError" role="alert" class="wiki-error">{{ positionError }}</p>
    <div class="wiki-actions">
      <button v-if="editing" :aria-pressed="section === 'edit'" @click="section='edit'">{{ uiLabel('WikiEditor9') }}</button>
      <button :aria-pressed="section === 'preview'" @click="section='preview'">{{ uiLabel('WikiEditor10') }}</button>
      <button :aria-pressed="section === 'diff'" @click="section='diff'">{{ uiLabel('WikiEditor11') }}</button>
      <button v-if="editing && section === 'edit'" type="button" class="wiki-insert-code"
        :title="uiLabel('WikiEditor12')" @click="insertCode">{{ uiLabel('WikiEditor13') }}</button>
      <small>{{ bytes }}{{ uiLabel('WikiEditor14') }}</small>
    </div>
    <textarea v-if="editing" v-show="section==='edit'" ref="source" v-model="value" class="wiki-source" :aria-label="uiLabel('WikiEditor15')"
      :placeholder="uiLabel('WikiEditor16')" spellcheck="false"></textarea>
    <WikiMarkdown v-if="section==='preview'" class="wiki-card" :source="value" />
    <div v-if="section==='diff'" class="wiki-compare">
      <div><strong>{{ uiLabel('WikiEditor17') }}</strong><WikiCode v-if="original" :source="original" language="markdown" wrap /><p v-else>{{ uiLabel('WikiEditor18') }}</p></div>
      <div><strong>{{ uiLabel('WikiEditor19') }}</strong><WikiCode :source="value" language="markdown" wrap /></div>
    </div>
    <label v-if="editing" class="wiki-field">{{ uiLabel('WikiEditor20') }}
      <input v-model="summary" maxlength="160" :placeholder="uiLabel('WikiEditor21')">
    </label>
    <label v-if="editing && session.user.admin && pinned" class="wiki-note-check">
      <input v-model="resolve" type="checkbox" :disabled="sending">{{ uiLabel('WikiEditor22') }}
    </label>
    <p v-if="note" role="alert" class="wiki-error">{{ note }}</p>
    <div class="wiki-actions">
      <template v-if="editing">
        <button class="wiki-primary" :disabled="sending" @click="propose">
          {{ sending ? uiLabel('WikiEditor23') : session.user.admin ? uiLabel('WikiEditor24') : uiLabel('WikiEditor25') }}
        </button>
        <a v-if="base" :href="url" target="_blank" rel="noopener">{{ uiLabel('WikiEditor26') }}</a>
      </template>
      <template v-else-if="review && change.status==='pending'">
        <button class="wiki-primary" :disabled="sending" @click="confirmDecision('approve')">{{ uiLabel('WikiEditor27') }}</button>
        <button :disabled="sending" @click="confirmDecision('reject')">{{ uiLabel('WikiEditor28') }}</button>
      </template>
      <template v-else>
        <button v-if="change.status==='pending'" :disabled="sending" @click="confirmDecision('cancel')">{{ uiLabel('WikiEditor29') }}</button>
        <a v-if="['rejected','conflict','cancelled'].includes(change.status)" :href="url+'&view=edit&change='+change.id">{{ uiLabel('WikiEditor30') }}</a>
        <a v-if="change.status==='published' || change.previous" :href="url">{{ uiLabel('WikiEditor31') }}</a>
        <button v-if="['pending','queued','publishing'].includes(change.status)" @click="refresh">{{ uiLabel('WikiEditor32') }}</button>
      </template>
    </div>
    <dialog ref="verifyDialog" class="wiki-dialog">
      <div class="wiki-tools"><strong>{{ uiLabel('WikiEditor33') }}</strong><button @click="verifyDialog.close()">{{ uiLabel('WikiEditor34') }}</button></div>
    </dialog>
    <dialog ref="confirmation" class="wiki-dialog">
      <strong>{{ uiQuestion(decisions[action]) }}</strong><p>{{ change?.title }}</p>
      <label v-if="action==='reject'" class="wiki-field">{{ uiLabel('WikiEditor35') }}<input v-model="reason" maxlength="160"></label>
      <div class="wiki-actions">
        <button autofocus @click="confirmation.close()">{{ uiLabel('WikiEditor34') }}</button>
        <button class="wiki-primary" :disabled="sending || (action==='reject' && reason.trim().length<2)" @click="decide">{{ uiLabel('WikiEditor36') }}</button>
      </div>
    </dialog>
  </section>
</template>
