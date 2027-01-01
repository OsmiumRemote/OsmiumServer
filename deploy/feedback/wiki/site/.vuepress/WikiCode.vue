<script setup>
import { uiLabel } from './language.js';
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import WikiIcon from './WikiIcon.vue';
import { highlight } from './syntax.js';

const props = defineProps({
    source: { type: String, required: true },
    language: { type: String, default: '' },
    wrap: Boolean
});
const code = ref();
const wrapped = ref(props.wrap);
const status = ref('');
const runs = shallowRef();
const label = ref('');
const numbers = computed(() => {
    if (wrapped.value) return '';
    const lines = props.source.split('\n').length - Number(props.source.endsWith('\n'));
    return lines > 1 ? Array.from({ length: lines }, (_, i) => i + 1).join('\n') : '';
});
let reset;

async function copy() {
    const element = code.value;
    try {
        await navigator.clipboard.writeText(props.source);
        if (!element.isConnected) return;
        status.value = uiLabel('WikiCode4');
    } catch {
        if (!element.isConnected) return;
        const selection = window.getSelection();
        selection?.selectAllChildren(element);
        status.value = selection?.toString() ? uiLabel('WikiCode7') : uiLabel('WikiCode8');
    }
    clearTimeout(reset);
    reset = setTimeout(() => { status.value = ''; }, 2400);
}

onMounted(() => {
    watch([() => props.source, () => props.language], ([source, name], _, cleanup) => {
        clearTimeout(reset);
        const language = name.toLowerCase();
        label.value = /^(?:text|txt|plain|plaintext|none)?$/.test(language) ? uiLabel('WikiCode9') : name;
        status.value = '';
        runs.value = null;
        let observer, cancel, disposed = false;
        const start = () => {
            if (disposed) return;
            observer?.disconnect();
            cancel = highlight(source, language, result => {
                if (result.label) label.value = result.label;
                if (result.runs) runs.value = result.runs;
            });
        };
        if (language && 'IntersectionObserver' in window) {
            observer = new IntersectionObserver(entries => {
                if (entries.some(entry => entry.isIntersecting)) start();
            }, { rootMargin: '360px' });
            observer.observe(code.value);
        } else start();
        cleanup(() => {
            disposed = true;
            observer?.disconnect();
            cancel?.();
        });
    }, { immediate: true, flush: 'post' });
});
onBeforeUnmount(() => clearTimeout(reset));
</script>

<template>
  <figure class="wiki-code" :class="{ 'is-wrapped': wrapped }">
    <figcaption>
      <span class="wiki-code-name"><WikiIcon name="code" />{{ label }}</span>
      <button type="button" :aria-label="uiLabel('WikiCode1')" :title="wrapped ? uiLabel('WikiCode2') : uiLabel('WikiCode1')"
        :aria-pressed="wrapped" @click="wrapped = !wrapped"><WikiIcon name="wrap" /></button>
      <button type="button" class="wiki-copy" :title="uiLabel('WikiCode3')" :aria-label="uiLabel('WikiCode3')" :disabled="!source" @click="copy">
        <WikiIcon :name="status === uiLabel('WikiCode4') ? 'check' : 'copy'" /><span aria-live="polite">{{ status || uiLabel('WikiCode5') }}</span>
      </button>
    </figcaption>
    <pre tabindex="0" :aria-label="uiLabel('WikiCode6', label)"><span v-if="numbers" class="wiki-line-numbers" aria-hidden="true">{{ numbers }}</span><code ref="code"><template v-if="runs"><span v-for="(run, i) in runs" :key="i" :style="{ '--token-day': run.day, '--token-night': run.night }">{{ run.text }}</span></template><template v-else>{{ source }}</template></code></pre>
  </figure>
</template>
