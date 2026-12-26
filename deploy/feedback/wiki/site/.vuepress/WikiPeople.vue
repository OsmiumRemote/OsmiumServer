<script setup>
import { onMounted, ref } from 'vue';
import { api } from './client-api.js';
import WikiReveal from './WikiReveal.vue';

const props = defineProps({ slug: { type: String, required: true } });
const credits = ref({ items: [], loading: true, more: false, page: 0 });
const references = ref({ items: [], loading: true, more: false, page: 0 });
const copied = ref(false);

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
    try {
        await navigator.clipboard.writeText('[[doc:' + props.slug + ']]');
        copied.value = true;
        setTimeout(() => { copied.value = false; }, 2500);
    } catch {
        window.getSelection()?.selectAllChildren(document.getElementById('reference-text'));
    }
}

onMounted(() => {
    load(credits.value, 'credits');
    load(references.value, 'references');
});
</script>

<template>
  <aside class="wiki-related">
    <h2 id="wiki-references">引用这篇文档</h2>
    <div class="wiki-actions">
      <code id="reference-text">[[doc:{{ slug }}]]</code>
      <button @click="copy">{{ copied ? '已复制' : '复制引用' }}</button>
    </div>
    <WikiReveal :pending="references.loading && !references.page" :lines="2" label="正在加载相关反馈">
      <a v-for="row in references.items" :key="row.post" class="wiki-reference"
         :href="'/d/' + row.topic + '?post=' + row.post">#{{ row.topic }} - {{ row.title }}</a>
      <button v-if="references.more || references.error" :disabled="references.loading" @click="load(references,'references')">
        {{ references.error ? '重试' : references.loading ? '加载中…' : '更多相关反馈' }}
      </button>
      <p v-else-if="!references.items.length" class="wiki-muted">暂时没有引用这篇文档的反馈。</p>
    </WikiReveal>
    <h2 id="wiki-credits">文档编写者</h2>
    <WikiReveal :pending="credits.loading && !credits.page" :lines="1" label="正在加载编写者">
      <div class="wiki-authors">
        <component :is="person.url ? 'a' : 'span'" v-for="person in credits.items"
          :key="person.source + ':' + person.name + ':' + person.avatar" :href="person.url"
          class="wiki-author" :target="person.url ? '_blank' : null" rel="noopener noreferrer">
          <img v-if="person.avatar" :src="person.avatar" alt="" width="30" height="30" referrerpolicy="no-referrer"
            loading="lazy" class="wiki-avatar" @load="$event.target.classList.add('ready')" @error="$event.target.hidden=true">
          <strong>{{ person.name }}</strong>
          <small v-if="person.source === 'github'">GitHub</small>
          <small v-else-if="person.contributor">贡献者</small>
        </component>
      </div>
      <button v-if="credits.more || credits.error" :disabled="credits.loading" @click="load(credits,'credits')">
        {{ credits.error ? '重试' : credits.loading ? '加载中…' : '更多编写者' }}
      </button>
      <p v-else-if="!credits.items.length" class="wiki-muted">暂无公开署名。</p>
    </WikiReveal>
  </aside>
</template>
