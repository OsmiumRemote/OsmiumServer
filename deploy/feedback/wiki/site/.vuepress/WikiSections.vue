<script setup>
import { uiLabel, uiLocale } from './language.js';
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { api, verify } from './client-api.js';
import { newDocumentRoute } from './directory.js';
import WikiIcon from './WikiIcon.vue';
import WikiReveal from './WikiReveal.vue';

const props = defineProps({
    session: { type: Object, required: true }, sections: { type: Array, required: true }, review: Boolean
});
const emit = defineEmits(['reload']);
const admin = props.session.user.admin;
const role = props.session.user.sectionRole;
const allowed = admin || role === 'contributor';
const heading = props.review ? uiLabel('WikiNavigation27') : admin ? uiLabel('WikiNavigation22') : uiLabel('WikiNavigation23');
const statusNames = { pending: uiLabel('WikiEditor37'), approved: uiLabel('WikiSections33'), rejected: uiLabel('WikiNotes39'), cancelled: uiLabel('WikiEditor43') };
const actions = { approve: uiLabel('WikiSections29'), reject: uiLabel('WikiSections34'), cancel: uiLabel('WikiEditor29') };
const title = ref('');
const icon = ref('');
const summary = ref('');
const icons = ref({});
const scope = ref(props.review ? 'pending' : 'mine');
const page = ref(1);
const more = ref(false);
const items = ref([]);
const loading = ref(true);
const busy = ref(false);
const captcha = ref();
const confirmation = ref();
const selected = ref();
const decision = ref('');
const reason = ref('');
const notice = ref('');
const error = ref('');
const listError = ref('');
const reviewError = ref('');
const name = computed(() => title.value.trim().replace(/\p{Zs}+/gu, ' '));
const validName = computed(() => /^[\p{L}\p{N}][\p{L}\p{N}\p{M}\p{Zs}_+#&.\/()（）-]{0,23}$/u.test(name.value));
const canonical = value => value.normalize('NFKC').replace(/\s+/gu, '').toLowerCase();
const duplicate = computed(() => name.value && props.sections.some(item => canonical(item.title) === canonical(name.value)));
const valid = computed(() => validName.value && !duplicate.value && Object.hasOwn(icons.value, icon.value));
const date = seconds => new Date(seconds * 1000).toLocaleString(uiLocale(), { dateStyle: 'medium', timeStyle: 'short' });
let disposed = false;

async function load(number = 1, filter = scope.value) {
    loading.value = true;
    listError.value = '';
    scope.value = filter;
    try {
        const data = await api('docs/sections?' + new URLSearchParams({ scope: filter, page: number }));
        if (disposed) return;
        if (number > 1 && !data.items.length) return await load(number - 1, filter);
        icons.value = Object.fromEntries(Object.entries(data.icons).map(([key, name]) =>
            [key, uiLabel('icon_' + key) || name]));
        items.value = data.items;
        more.value = data.more;
        page.value = number;
        if (data.items.some(item => item.status === 'approved' && !props.sections.some(section => section.id === item.id))) {
            emit('reload');
        }
    } catch (cause) {
        listError.value = cause.message;
    } finally {
        loading.value = false;
    }
}

async function submit() {
    if (!allowed || props.review || !valid.value || busy.value || loading.value) return;
    busy.value = true;
    error.value = notice.value = '';
    const request = { intent: admin ? 'create' : 'request', title: name.value, icon: icon.value, summary: summary.value.trim() };
    try {
        const validation = await verify(captcha.value, props.session.captcha);
        if (disposed) return;
        const result = await api('docs/sections', { ...request, validation }, props.session.csrf);
        if (disposed) return;
        title.value = icon.value = summary.value = '';
        if (result.status === 'approved') {
            notice.value = uiLabel('WikiSections35', request.title);
        } else {
            notice.value = uiLabel('WikiSections36', request.title);
        }
        await load();
        if (result.status === 'approved' && listError.value) emit('reload');
    } catch (cause) {
        error.value = cause.message;
    } finally {
        busy.value = false;
    }
}

async function ask(item, action) {
    if (busy.value || loading.value) return;
    selected.value = item;
    decision.value = action;
    reason.value = reviewError.value = '';
    await nextTick();
    if (confirmation.value && !confirmation.value.open) confirmation.value.showModal();
}

async function decide() {
    if (busy.value || !selected.value) return;
    const item = selected.value;
    const action = decision.value;
    busy.value = true;
    reviewError.value = notice.value = '';
    try {
        await api('docs/sections/review', { id: item.id, decision: action, reason: reason.value.trim() }, props.session.csrf);
        if (disposed) return;
        confirmation.value.close();
        if (action === 'approve' && scope.value === 'pending') emit('reload');
        notice.value = '“' + item.title + '”' + ({ approve: uiLabel('WikiSections37'), reject: uiLabel('WikiSections38'), cancel: uiLabel('WikiSections39') })[action];
        await load(page.value);
    } catch (cause) {
        reviewError.value = cause.message;
    } finally {
        busy.value = false;
    }
}

onMounted(() => load());
onBeforeUnmount(() => {
    disposed = true;
    captcha.value?.close();
    confirmation.value?.close();
});
</script>

<template>
  <section class="wiki-section-page">
    <div class="wiki-section-header">
      <h1>{{ heading }}</h1>
      <RouterLink v-if="admin" :to="{ path: '/', query: { view: review ? 'sections' : 'section-review' } }">
        <WikiIcon :name="review ? 'section' : 'review'" />{{ review ? uiLabel('WikiNavigation22') : uiLabel('WikiNavigation27') }}
      </RouterLink>
    </div>
    <p v-if="review" class="wiki-muted">{{ uiLabel('WikiSections1') }}</p>
    <p v-else-if="allowed" class="wiki-muted">
      {{ admin ? uiLabel('WikiSections2') : uiLabel('WikiSections3') }}
    </p>
    <p v-else-if="role === 'unavailable'" class="wiki-error" role="alert">{{ uiLabel('WikiSections4') }}</p>
    <p v-else class="wiki-muted">{{ uiLabel('WikiSections5') }}</p>
    <WikiReveal v-if="!review && allowed" :pending="loading && !Object.keys(icons).length" :lines="5" :label="uiLabel('WikiSections6')">
      <form v-if="Object.keys(icons).length" class="wiki-section-panel wiki-section-form" @submit.prevent="submit">
        <div class="wiki-section-top">
          <label class="wiki-field">
            <span>{{ uiLabel('WikiSections7') }} <small>{{ Array.from(name).length }} / 24</small></span>
            <input v-model="title" type="text" autocomplete="off" maxlength="24" :placeholder="uiLabel('WikiSections8')" required
              :disabled="busy" :aria-invalid="Boolean(name && (!validName || duplicate))">
          </label>
          <div class="wiki-section-example">
            <span>{{ uiLabel('WikiSections9') }}</span>
            <div><WikiIcon :name="icon || 'more'" /><strong>{{ name || uiLabel('WikiSections7') }}</strong><WikiIcon name="chevron" /></div>
          </div>
        </div>
        <p v-if="duplicate" class="wiki-error" role="alert">{{ uiLabel('WikiSections10') }}</p>
        <p v-else-if="name && !validName" class="wiki-error" role="alert">{{ uiLabel('WikiSections11') }}</p>
        <fieldset class="wiki-section-icons" :disabled="busy">
          <legend>{{ uiLabel('WikiSections12') }} <small>{{ icon ? uiLabel('WikiSections13', icons[icon]) : uiLabel('WikiSections14') }}</small></legend>
          <div class="wiki-icon-grid">
            <label v-for="(label, key) in icons" :key="key" :title="label">
              <input v-model="icon" type="radio" name="section-icon" :value="key" :aria-label="label" required>
              <span aria-hidden="true"><WikiIcon :name="key" /><WikiIcon v-if="icon === key" class="wiki-icon-chosen" name="check" /></span>
            </label>
          </div>
        </fieldset>
        <label class="wiki-field">
          <span>{{ admin ? uiLabel('WikiSections15') : uiLabel('WikiSections16') }} <small>{{ uiLabel('WikiSections17') }}</small></span>
          <input v-model="summary" maxlength="160" autocomplete="off" :disabled="busy" :placeholder="uiLabel('WikiSections18')">
        </label>
        <p v-if="error" class="wiki-error" role="alert">{{ error }}</p>
        <div class="wiki-actions">
          <button type="submit" class="wiki-primary" :disabled="!valid || busy || loading">
            <WikiIcon name="section" />{{ busy ? uiLabel('WikiSections19') : admin ? uiLabel('WikiSections20') : uiLabel('WikiSections21') }}
          </button>
        </div>
      </form>
    </WikiReveal>
    <p v-if="notice" role="status" class="wiki-section-notice"><WikiIcon name="check" />{{ notice }}</p>
    <div class="wiki-section-header wiki-section-subhead">
      <div v-if="review" class="wiki-section-tabs" role="group" :aria-label="uiLabel('WikiSections22')">
        <button v-for="(text, key) in { pending: uiLabel('WikiEditor37'), history: uiLabel('WikiSections23') }" :key="key"
          :aria-pressed="scope === key" :disabled="busy || loading" @click="load(1, key)">{{ text }}</button>
      </div>
      <h2 v-else>{{ admin ? uiLabel('WikiSections24') : uiLabel('WikiSections25') }}</h2>
      <button type="button" :disabled="loading || busy" @click="load(page)">{{ uiLabel('WikiNotes32') }}</button>
    </div>
    <WikiReveal :pending="loading" :lines="3" :label="uiLabel('WikiSections26')">
      <p v-if="listError" class="wiki-error" role="alert">{{ listError }}</p>
      <p v-else-if="!items.length" class="wiki-muted">{{ scope === 'pending' ? uiLabel('WikiSections27') : uiLabel('WikiPage27') }}</p>
      <template v-else>
        <article v-for="item in items" :key="item.id" class="wiki-section-panel wiki-section-request">
          <div class="wiki-section-header">
            <strong><WikiIcon :name="item.icon" />{{ item.title }}</strong>
            <span :data-status="item.status" class="wiki-section-state">{{ statusNames[item.status] }}</span>
          </div>
          <small>{{ item.author ? item.author + ' - ' : '' }}{{ date(item.created) }} - {{ uiLabel('WikiSections28') }} - {{ icons[item.icon] }}</small>
          <p v-if="item.summary">{{ item.summary }}</p>
          <p v-if="item.reason" class="wiki-note-reason">{{ uiLabel('WikiNotes13') }} {{ item.reason === '管理员已直接创建同名分区。' ? uiLabel('duplicateReason') : item.reason }}</p>
          <div v-if="item.status === 'pending'" class="wiki-actions">
            <template v-if="review">
              <button class="wiki-primary" @click="ask(item, 'approve')">{{ uiLabel('WikiSections29') }}</button>
              <button @click="ask(item, 'reject')">{{ uiLabel('WikiEditor28') }}</button>
            </template>
            <button v-else @click="ask(item, 'cancel')">{{ uiLabel('WikiEditor29') }}</button>
          </div>
          <RouterLink v-if="item.status === 'approved'" :to="newDocumentRoute(item.id)">
            <WikiIcon name="create" />{{ uiLabel('WikiNavigation9') }}
          </RouterLink>
        </article>
        <div v-if="page > 1 || more" class="wiki-actions">
          <button v-if="page > 1" :disabled="busy" @click="load(page - 1)">{{ uiLabel('WikiNotes28') }}</button>
          <span>{{ uiLabel('pagination7', page) }}</span>
          <button v-if="more" :disabled="busy" @click="load(page + 1)">{{ uiLabel('WikiNotes31') }}</button>
        </div>
      </template>
    </WikiReveal>
    <dialog ref="captcha" class="wiki-dialog" :aria-label="uiLabel('WikiEditor33')">
      <div class="wiki-tools"><strong>{{ uiLabel('WikiEditor33') }}</strong><button type="button" @click="captcha.close()">{{ uiLabel('WikiEditor34') }}</button></div>
    </dialog>
    <dialog ref="confirmation" class="wiki-dialog wiki-note-dialog" aria-labelledby="section-decision"
      @cancel="busy && $event.preventDefault()">
      <template v-if="selected">
        <h2 id="section-decision">{{ actions[decision] }}</h2>
        <div class="wiki-section-source"><span><WikiIcon :name="selected.icon" />{{ selected.title }}</span></div>
        <p v-if="selected.summary">{{ selected.summary }}</p>
        <p v-if="decision === 'approve'" class="wiki-muted">{{ uiLabel('WikiSections30') }}</p>
        <p v-else-if="decision === 'cancel'" class="wiki-muted">{{ uiLabel('WikiSections31') }}</p>
        <label v-else class="wiki-field">{{ uiLabel('WikiEditor35') }}<input v-model="reason" maxlength="160" :disabled="busy" :placeholder="uiLabel('WikiSections32')"></label>
        <p v-if="reviewError" class="wiki-error" role="alert">{{ reviewError }}</p>
        <div class="wiki-actions">
          <button autofocus :disabled="busy" @click="confirmation.close()">{{ uiLabel('WikiEditor34') }}</button>
          <button class="wiki-primary" :disabled="busy || (decision === 'reject' && reason.trim().length < 2)" @click="decide">
            {{ busy ? uiLabel('WikiSections19') : actions[decision] }}
          </button>
        </div>
      </template>
    </dialog>
  </section>
</template>
