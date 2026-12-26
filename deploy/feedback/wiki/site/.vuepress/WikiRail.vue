<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue';
import WikiIcon from './WikiIcon.vue';

const props = defineProps({ side: String, label: String });
const compact = ref(false);
const panel = ref();
let media;

function close() {
    if (panel.value?.open) panel.value.close();
}

function open() {
    if (compact.value && !panel.value.open) panel.value.showModal();
}

function resize() {
    close();
    compact.value = media.matches;
}

onMounted(() => {
    media = window.matchMedia(props.side === 'left' ? '(max-width: 880px)' : '(max-width: 1150px)');
    resize();
    media.addEventListener('change', resize);
});

onBeforeUnmount(() => {
    media.removeEventListener('change', resize);
    close();
});

defineExpose({ open, close });
</script>

<template>
  <div class="wiki-rail" :class="'wiki-' + side">
    <button v-if="compact" class="wiki-toggle" aria-haspopup="dialog" @click="open">
      <WikiIcon :name="side === 'left' ? 'menu' : 'outline'" />{{ label }}
    </button>
    <component :is="compact ? 'dialog' : 'aside'" ref="panel" class="wiki-panel" :aria-label="label" @click.self="close">
      <div class="wiki-panel-body" @click="$event.target.closest('a') && close()">
        <div class="wiki-panel-head">
          <strong>{{ label }}</strong>
          <button v-if="compact" aria-label="关闭目录" @click="close"><WikiIcon name="close" /></button>
        </div>
        <slot />
      </div>
    </component>
  </div>
</template>
