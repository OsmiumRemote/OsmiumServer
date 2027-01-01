<script setup>
import { uiLabel } from './language.js';
import { computed, onBeforeUnmount, ref } from 'vue';
import { useRouter } from 'vuepress/client';
import { api, verify } from './client-api.js';
import { docRoute } from './directory.js';
import WikiIcon from './WikiIcon.vue';
import WikiSectionPicker from './WikiSectionPicker.vue';

const props = defineProps({
    session: { type: Object, required: true }, article: { type: Object, required: true },
    sections: { type: Array, required: true }
});
const emit = defineEmits(['reload']);
const router = useRouter();
const source = computed(() => props.sections.find(item => item.id === props.article.section));
const choices = computed(() => props.sections.filter(item => item.id !== props.article.section));
const target = ref('');
const busy = ref(false);
const error = ref('');
const captcha = ref();
let disposed = false;

async function move() {
    if (busy.value || !source.value || !target.value) return;
    busy.value = true;
    error.value = '';
    try {
        const validation = await verify(captcha.value, props.session.captcha);
        if (disposed) return;
        await api('docs/sections/move', {
            slug: props.article.slug, revision: props.article.current, from: source.value.id, to: target.value, validation
        }, props.session.csrf);
        if (disposed) return;
        emit('reload');
        await router.replace(docRoute(props.article.slug));
    } catch (cause) {
        error.value = cause.message;
    } finally {
        busy.value = false;
    }
}

onBeforeUnmount(() => {
    disposed = true;
    captcha.value?.close();
});
</script>

<template>
  <section class="wiki-section-page wiki-section-move">
    <h1>{{ uiLabel('WikiNavigation18') }}</h1>
    <p class="wiki-muted">{{ uiLabel('WikiSectionMove1') }}</p>
    <div class="wiki-section-panel">
      <div class="wiki-section-source">
        <span v-if="source"><WikiIcon :name="source.icon" />{{ source.title }}</span>
        <WikiIcon name="chevron" /><strong>{{ article.title }}</strong>
      </div>
      <WikiSectionPicker v-model="target" :label="uiLabel('WikiSectionMove2')" :sections="choices" :disabled="busy" />
      <p v-if="error || !source" class="wiki-error" role="alert">{{ error || uiLabel('WikiSectionMove3') }}</p>
      <div class="wiki-actions">
        <button class="wiki-primary" type="button" :disabled="busy || !target || !source" @click="move">
          {{ busy ? uiLabel('WikiSectionMove4') : uiLabel('WikiSectionMove5') }}
        </button>
        <RouterLink :to="docRoute(article.slug)">{{ uiLabel('WikiSectionMove6') }}</RouterLink>
      </div>
    </div>
    <dialog ref="captcha" class="wiki-dialog" :aria-label="uiLabel('WikiEditor33')">
      <div class="wiki-tools"><strong>{{ uiLabel('WikiEditor33') }}</strong><button type="button" @click="captcha.close()">{{ uiLabel('WikiEditor34') }}</button></div>
    </dialog>
  </section>
</template>
