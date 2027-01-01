<script setup>
import { uiLabel, uiLocale } from './language.js';
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRouter } from 'vuepress/client';
import { api, repository } from './client-api.js';
import { docRoute } from './directory.js';
import { lineLabel } from './passage.js';
import WikiIcon from './WikiIcon.vue';
import WikiReveal from './WikiReveal.vue';

const props = defineProps({
    scope: { type: String, required: true }, session: { type: Object, required: true },
    slug: String, focusId: String, revision: String
});
const emit = defineEmits(['locate', 'pinned']);
const router = useRouter();
const review = props.scope === 'review';
const editor = props.scope === 'editor';
const statuses = {
    pending: uiLabel('WikiEditor37'), private: uiLabel('WikiNotes36'), shared: uiLabel('WikiNotes37'),
    resolved: uiLabel('WikiNotes38'), rejected: uiLabel('WikiNotes39'), cancelled: uiLabel('WikiEditor43')
};
const filters = { pending: uiLabel('WikiEditor37'), private: uiLabel('WikiNotes40'), shared: uiLabel('WikiNotes41'), resolved: uiLabel('WikiNotes38'), rejected: uiLabel('WikiNotes39'), failed: uiLabel('WikiNotes42') };
const actions = {
    share: uiLabel('WikiNotes21'), private: uiLabel('WikiNotes22'), resolve: uiLabel('WikiNotes24'),
    reject: uiLabel('WikiNotes43'), cancel: uiLabel('WikiNotes27'), github: uiLabel('WikiNotes26')
};
const descriptions = {
    share: uiLabel('WikiNotes44'),
    private: uiLabel('WikiNotes45'),
    resolve: uiLabel('WikiNotes46'),
    reject: uiLabel('WikiNotes47'),
    cancel: uiLabel('WikiNotes48'),
    github: uiLabel('WikiNotes49')
};
const state = ref('pending');
const list = ref([]);
const page = ref(1);
const more = ref(false);
const loading = ref(true);
const error = ref('');
const dialog = ref();
const selected = ref();
const decision = ref('');
const reason = ref('');
const github = ref(false);
const busy = ref(false);
const failure = ref('');
const visible = computed(() => !editor || loading.value || list.value.length || error.value || props.focusId);
const format = unix => new Date(unix * 1000).toLocaleString(uiLocale(), { dateStyle: 'medium', timeStyle: 'short' });
const sourceRoute = item => docRoute(item.slug, { revision: item.revision, lines: item.first + '-' + item.last });
const editRoute = item => docRoute(item.slug, { view: 'edit', note: item.id });
let disposed = false;

async function load(number = 1, filter = state.value) {
    const params = new URLSearchParams({ scope: props.scope, page: number });
    if (editor) {
        params.set('slug', props.slug);
        if (props.focusId) params.set('id', props.focusId);
    }
    if (review) params.set('status', filter);
    state.value = filter;
    loading.value = true;
    error.value = '';
    try {
        const result = await api('docs/notes?' + params);
        if (disposed) return;
        if (number > 1 && !result.items.length) return await load(number - 1, filter);
        list.value = result.items;
        more.value = result.more;
        page.value = number;
        if (editor && props.focusId) emit('pinned', list.value[0] || null);
    } catch (cause) {
        error.value = cause.message;
    } finally {
        loading.value = false;
    }
}

async function ask(item, action) {
    selected.value = item;
    decision.value = action;
    failure.value = reason.value = '';
    github.value = false;
    await nextTick();
    if (dialog.value && !dialog.value.open) dialog.value.showModal();
}

async function decide() {
    if (busy.value) return;
    const item = selected.value;
    const action = decision.value;
    busy.value = true;
    failure.value = '';
    try {
        await api('docs/notes/review', {
            id: item.id, version: item.version, action,
            github: action === 'share' && github.value, reason: reason.value
        }, props.session.csrf);
        if (disposed) return;
        dialog.value.close();
        if (action === 'private') await router.push(editRoute(item));
        else await load(page.value);
    } catch (cause) {
        failure.value = cause.message;
    } finally {
        busy.value = false;
    }
}

onMounted(() => load());
onBeforeUnmount(() => { disposed = true; });
</script>

<template>
  <section v-if="visible" class="wiki-notes" :class="{ 'wiki-writing-notes': editor }">
    <div v-if="editor" class="wiki-note-heading">
      <WikiIcon name="note" />
      <strong>{{ focusId ? uiLabel('WikiNotes1') : uiLabel('WikiNotes2') }}</strong>
      <small>{{ uiLabel('WikiNotes3') }}</small>
    </div>
    <template v-else>
      <h1>{{ review ? uiLabel('WikiNavigation28') : uiLabel('WikiNavigation25') }}</h1>
      <p class="wiki-muted">{{ review ? uiLabel('WikiNotes4') :
        uiLabel('WikiNotes5') }}</p>
      <div v-if="review" class="wiki-actions wiki-note-tabs" :aria-label="uiLabel('WikiNotes6')">
        <button v-for="(label, key) in filters" :key="key" type="button" :aria-pressed="state === key"
          :disabled="loading" @click="load(1, key)">{{ label }}</button>
      </div>
    </template>
    <WikiReveal :pending="loading" :lines="editor ? 1 : 4" :label="uiLabel('WikiNotes7')">
      <div v-if="error" class="wiki-note-heading" role="alert">
        <span class="wiki-error">{{ error }}</span><button type="button" @click="load(page)">{{ uiLabel('WikiNotes8') }}</button>
      </div>
      <template v-else>
        <p v-if="!list.length" class="wiki-muted">{{ editor ? uiLabel('WikiNotes9') : review ? uiLabel('WikiNotes10') : uiLabel('WikiNotes11') }}</p>
        <div v-else class="wiki-note-list">
          <article v-for="item in list" :key="item.id" class="wiki-note-card">
            <div class="wiki-note-heading">
              <RouterLink v-if="!editor && item.current" :to="docRoute(item.slug)">{{ item.title }}</RouterLink>
              <strong v-else-if="!editor">{{ item.title }}</strong>
              <span class="wiki-note-state" :data-status="item.status">{{ statuses[item.status] }}</span>
              <small v-if="item.author">{{ item.author }}</small>
              <small>{{ format(item.created) }}</small>
            </div>
            <div class="wiki-note-origin">
              <RouterLink v-if="item.current" :to="sourceRoute(item)" target="_blank" rel="noopener noreferrer">
                {{ lineLabel(item.first, item.last) }} {{ uiLabel('WikiNotes12') }}
              </RouterLink>
              <a :href="repository + '/blob/' + item.revision + '/articles/' + item.slug + '.md#L' + item.first +
                (item.last === item.first ? '' : '-L' + item.last)" target="_blank" rel="noopener noreferrer">
                GitHub - {{ item.revision.slice(0, 7) }}<WikiIcon name="external" />
              </a>
            </div>
            <blockquote class="wiki-quote">{{ item.quote }}</blockquote>
            <p class="wiki-note-body">{{ item.message }}</p>
            <p v-if="item.reason" class="wiki-note-reason">{{ uiLabel('WikiNotes13') }} {{ item.reason }}</p>
            <p v-if="!item.current" class="wiki-muted">{{ uiLabel('WikiNotes14') }}</p>
            <p v-else-if="!item.location || (editor && revision !== item.current)" class="wiki-muted">
              {{ uiLabel('WikiNotes15') }}
            </p>
            <small v-else-if="item.current !== item.revision">{{ uiLabel('WikiNotes16') }} {{ lineLabel(...item.location) }}</small>
            <div v-if="item.comment || item.sync" class="wiki-note-heading">
              <a v-if="item.comment" :href="repository + '/commit/' + item.revision + '#commitcomment-' + item.comment"
                target="_blank" rel="noopener noreferrer">{{ uiLabel('WikiNotes17') }} <WikiIcon name="external" /></a>
              <small v-else-if="item.sync === 'failed'" class="wiki-error">{{ uiLabel('WikiNotes18') }}</small>
              <small v-else>{{ uiLabel('WikiNotes19') }}</small>
            </div>
            <div v-if="editor || review || item.status === 'pending'" class="wiki-actions">
              <template v-if="editor">
                <button v-if="item.location && item.current === revision" type="button" @click="$emit('locate', item)">
                  <WikiIcon name="locate" />{{ uiLabel('WikiNotes20') }}
                </button>
              </template>
              <template v-else-if="review">
                <template v-if="['pending', 'private'].includes(item.status)">
                  <button v-if="item.current" class="wiki-primary" @click="ask(item, 'share')">{{ uiLabel('WikiNotes21') }}</button>
                  <button v-if="item.current && item.status === 'pending'" @click="ask(item, 'private')">{{ uiLabel('WikiNotes22') }}</button>
                  <button @click="ask(item, 'reject')">{{ uiLabel('WikiEditor28') }}</button>
                </template>
                <template v-if="['private', 'shared'].includes(item.status)">
                  <RouterLink v-if="item.current" :to="editRoute(item)"><WikiIcon name="edit" />{{ uiLabel('WikiNotes23') }}</RouterLink>
                  <button @click="ask(item, 'resolve')">{{ uiLabel('WikiNotes24') }}</button>
                </template>
                <button v-if="item.current && ((item.status === 'shared' && !item.sync) || item.sync === 'failed')"
                  @click="ask(item, 'github')">{{ item.sync === 'failed' ? uiLabel('WikiNotes25') : uiLabel('WikiNotes26') }}</button>
              </template>
              <button v-else @click="ask(item, 'cancel')">{{ uiLabel('WikiNotes27') }}</button>
            </div>
          </article>
        </div>
        <div v-if="page > 1 || more || review" class="wiki-actions">
          <button v-if="page > 1" type="button" @click="load(page - 1)">{{ uiLabel('WikiNotes28') }}</button>
          <small v-if="page > 1 || more">{{ uiLabel('pagination7', page) }}</small>
          <button v-if="more" type="button" @click="load(page + 1)">{{ uiLabel('WikiNotes31') }}</button>
          <button v-if="review" type="button" @click="load(page)">{{ uiLabel('WikiNotes32') }}</button>
        </div>
      </template>
    </WikiReveal>
    <dialog v-if="!editor" ref="dialog" class="wiki-dialog wiki-note-dialog" aria-labelledby="wiki-decision"
      @cancel="busy && $event.preventDefault()">
      <template v-if="selected">
        <h2 id="wiki-decision">{{ actions[decision] }}</h2>
        <p>{{ descriptions[decision] }}</p>
        <blockquote class="wiki-quote">{{ selected.quote }}</blockquote>
        <p class="wiki-note-body">{{ selected.message }}</p>
        <label v-if="decision === 'share'" class="wiki-note-check">
          <input v-model="github" type="checkbox" :disabled="busy">{{ uiLabel('WikiNotes33') }}
        </label>
        <p v-if="github" class="wiki-muted">{{ descriptions.github }}</p>
        <label v-if="decision === 'reject'" class="wiki-field">{{ uiLabel('WikiEditor35') }}
          <input v-model="reason" maxlength="160" :disabled="busy">
        </label>
        <p v-if="failure" class="wiki-error" role="alert">{{ failure }}</p>
        <div class="wiki-actions">
          <button type="button" autofocus :disabled="busy" @click="dialog.close()">{{ uiLabel('WikiEditor34') }}</button>
          <button type="button" class="wiki-primary" :disabled="busy || (decision === 'reject' && reason.trim().length < 2)"
            @click="decide">{{ busy ? uiLabel('WikiNotes34') : github ? uiLabel('WikiNotes35') : actions[decision] }}</button>
        </div>
      </template>
    </dialog>
  </section>
</template>
