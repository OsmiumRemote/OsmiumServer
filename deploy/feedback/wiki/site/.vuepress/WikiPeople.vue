<script setup>
import { uiLabel } from './language.js';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { api } from './client-api.js';
import WikiIcon from './WikiIcon.vue';
import WikiReveal from './WikiReveal.vue';

const props = defineProps({ slug: { type: String, required: true } });
const credits = ref({ items: [], loading: true, more: false, page: 0 });
const references = ref({ items: [], loading: true, more: false, page: 0 });
const reference = ref();
const citation = computed(() => '[[doc:' + props.slug + ']]');
const copyState = ref('');
let resetCopy;

async function load(state, route) {
    state.loading = true;
    state.error = false;
    try {
        const page = await api('docs/page/' + props.slug + '/' + route + '?page=' + (state.page + 1));
        state.items.push(...page.items);
        state.page++;
        state.more = page.more;
    } catch {
        state.error = true;
    } finally {
        state.loading = false;
    }
}

async function copy() {
    const element = reference.value;
    clearTimeout(resetCopy);
    try {
        await navigator.clipboard.writeText(citation.value);
        if (!element.isConnected) return;
        copyState.value = 'copied';
    } catch {
        if (!element.isConnected) return;
        window.getSelection()?.selectAllChildren(element);
        copyState.value = 'manual';
    }
    resetCopy = setTimeout(() => { copyState.value = ''; }, 2400);
}

onBeforeUnmount(() => clearTimeout(resetCopy));
onMounted(() => {
    load(credits.value, 'credits');
    load(references.value, 'references');
});
</script>

<template>
  <aside class="wiki-related">
    <section class="wiki-citation" aria-labelledby="wiki-references">
      <h2 id="wiki-references"><WikiIcon name="link" />{{ uiLabel('WikiPeople1') }}</h2>
      <div class="wiki-citation-bar">
        <code id="reference-text" ref="reference">[[doc:<span>{{ slug }}</span>]]</code>
        <button type="button" class="wiki-citation-copy" :class="{ copied: copyState === 'copied' }"
          :aria-label="copyState === 'copied' ? uiLabel('WikiCode4') : uiLabel('WikiPeople2')" :title="uiLabel('WikiPeople2')" @click="copy">
          <WikiIcon :name="copyState === 'copied' ? 'check' : 'copy'" />
          <span aria-live="polite">{{ copyState === 'copied' ? uiLabel('WikiCode4') : uiLabel('WikiPeople2') }}</span>
        </button>
      </div>
      <p v-if="copyState === 'manual'" class="wiki-muted" role="status">{{ uiLabel('WikiPeople3') }}</p>
      <WikiReveal :pending="references.loading && !references.page" :lines="1" :label="uiLabel('WikiPeople4')">
        <div class="wiki-citation-info">
          <span><WikiIcon name="community" />{{ references.items.length || references.error ? uiLabel('WikiPeople5') : uiLabel('WikiPeople6') }}</span>
          <a :href="'/new?doc=' + slug">{{ uiLabel('WikiPeople7') }}<WikiIcon name="arrow" /></a>
        </div>
        <a v-for="row in references.items" :key="row.post" class="wiki-reference"
          :href="'/d/' + row.topic + '?post=' + row.post">
          <span>{{ row.issueNumber ? '#' + row.issueNumber : 'F-' + row.topic }}</span><span>{{ row.title }}</span><WikiIcon name="chevron" />
        </a>
        <button v-if="references.more || references.error" class="wiki-reference-more" :disabled="references.loading"
          @click="load(references,'references')">
          {{ references.error ? uiLabel('WikiPeople8') : references.loading ? uiLabel('WikiNavigation14') : uiLabel('WikiPeople9') }}
        </button>
      </WikiReveal>
    </section>
    <h2 id="wiki-credits">{{ uiLabel('WikiPeople10') }}</h2>
    <WikiReveal :pending="credits.loading && !credits.page" :lines="1" :label="uiLabel('WikiPeople11')">
      <div class="wiki-authors">
        <component :is="person.url ? 'a' : 'span'" v-for="person in credits.items"
          :key="person.source + ':' + person.name + ':' + person.avatar" :href="person.url"
          class="wiki-author" :target="person.url ? '_blank' : null" rel="noopener noreferrer">
          <img v-if="person.avatar" :src="person.avatar" alt="" width="30" height="30" referrerpolicy="no-referrer"
            loading="lazy" class="wiki-avatar" @load="$event.target.classList.add('ready')" @error="$event.target.hidden=true">
          <strong>{{ person.name }}</strong>
          <small v-if="person.source === 'github'">GitHub</small>
          <small v-else-if="person.contributor">{{ uiLabel('WikiPeople12') }}</small>
        </component>
      </div>
      <button v-if="credits.more || credits.error" :disabled="credits.loading" @click="load(credits,'credits')">
        {{ credits.error ? uiLabel('WikiNotes8') : credits.loading ? uiLabel('WikiNavigation14') : uiLabel('WikiPeople13') }}
      </button>
      <p v-else-if="!credits.items.length" class="wiki-muted">{{ uiLabel('WikiPeople14') }}</p>
    </WikiReveal>
  </aside>
</template>
