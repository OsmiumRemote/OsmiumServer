<script setup>
import { uiLabel } from './language.js';
import { onBeforeUnmount, onMounted, ref } from 'vue';
import WikiIcon from './WikiIcon.vue';

const props = defineProps({ side: String, label: String });
const compact = ref(false);
const panel = ref();
const expanded = ref(false);
const direction = props.side === 'left' ? 1 : -1;
let media;
let gesture;
let closingTimer;

function display(progress) {
    panel.value.style.setProperty('--openness', progress);
}

function finish() {
    clearTimeout(closingTimer);
    gesture = null;
    expanded.value = false;
    if (panel.value?.open) panel.value.close();
    panel.value?.removeAttribute('data-dragging');
    panel.value?.style.removeProperty('--openness');
}

function mount() {
    clearTimeout(closingTimer);
    const node = panel.value;
    if (!node.open) {
        node.showModal();
        const selected = node.querySelector('[aria-current]');
        if (selected) selected.scrollIntoView({ block: 'nearest', behavior: 'instant' });
        node.getBoundingClientRect();
    }
}

function settle(show) {
    const node = panel.value;
    gesture = null;
    clearTimeout(closingTimer);
    node.removeAttribute('data-dragging');
    expanded.value = show;
    display(show ? 1 : 0);
    if (show) return;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) finish();
    else closingTimer = setTimeout(finish, 320);
}

function open() {
    if (!compact.value) return;
    mount();
    settle(true);
}

function close() {
    if (panel.value?.open) settle(false);
}

function moved(event) {
    if (event.propertyName === 'transform' && !expanded.value && !gesture) finish();
}

function resize() {
    finish();
    compact.value = media.matches;
}

function start(event) {
    if (!compact.value || event.touches.length !== 1 || event.defaultPrevented) return cancel();
    const node = panel.value;
    const touch = event.touches[0];
    const edge = direction > 0 ? touch.clientX : window.innerWidth - touch.clientX;
    if (node.open && !expanded.value) return;
    if (!node.open && (edge > 36 || document.querySelector('dialog[open]'))) return;
    if (event.target.closest('input, textarea, select, [contenteditable], pre, table, video, iframe')) return;
    gesture = { x: touch.clientX, y: touch.clientY, started: event.timeStamp, wasOpen: node.open, dragging: false };
}

function move(event) {
    if (!gesture) return;
    if (event.touches.length !== 1 || !event.cancelable) return cancel();
    const touch = event.touches[0];
    const distance = (touch.clientX - gesture.x) * direction * (gesture.wasOpen ? -1 : 1);
    if (!gesture.dragging) {
        const vertical = Math.abs(touch.clientY - gesture.y);
        if (Math.max(Math.abs(distance), vertical) < 8) return;
        if (distance <= vertical * 1.25) return cancel();
        gesture.dragging = true;
        panel.value.setAttribute('data-dragging', '');
        mount();
        gesture.width = panel.value.offsetWidth;
    }
    event.preventDefault();
    gesture.fraction = Math.max(0, Math.min(1, distance / gesture.width));
    display(gesture.wasOpen ? 1 - gesture.fraction : gesture.fraction);
}

function end(event) {
    if (!gesture?.dragging) return cancel();
    if (event.cancelable) event.preventDefault();
    const distance = gesture.fraction * gesture.width;
    const speed = distance / Math.max(1, event.timeStamp - gesture.started);
    const commit = gesture.fraction >= .32 || (distance >= 28 && speed > .45);
    settle(gesture.wasOpen !== commit);
}

function cancel() {
    if (gesture?.dragging) settle(gesture.wasOpen);
    else gesture = null;
}

onMounted(() => {
    media = window.matchMedia(props.side === 'left' ? '(max-width: 880px)' : '(max-width: 1150px)');
    resize();
    media.addEventListener('change', resize);
    document.addEventListener('touchstart', start, { passive: true });
    document.addEventListener('touchmove', move, { passive: false });
    document.addEventListener('touchend', end, { passive: false });
    document.addEventListener('touchcancel', cancel);
});

onBeforeUnmount(() => {
    media.removeEventListener('change', resize);
    document.removeEventListener('touchstart', start);
    document.removeEventListener('touchmove', move);
    document.removeEventListener('touchend', end);
    document.removeEventListener('touchcancel', cancel);
    finish();
});

defineExpose({ open, close });
</script>

<template>
  <div class="wiki-rail" :class="'wiki-' + side">
    <button v-if="compact" class="wiki-toggle" aria-haspopup="dialog" :aria-expanded="expanded" @click="open">
      <WikiIcon :name="side === 'left' ? 'menu' : 'outline'" />{{ label }}
    </button>
    <component :is="compact ? 'dialog' : 'aside'" ref="panel" class="wiki-panel" :aria-label="label"
      @click.self="close" @cancel.prevent="close" @transitionend.self="moved">
      <div class="wiki-panel-body" @click="$event.target.closest('a') && close()">
        <div class="wiki-panel-head">
          <strong>{{ label }}</strong>
          <button v-if="compact" :aria-label="uiLabel('WikiRail1')" @click="close"><WikiIcon name="close" /></button>
        </div>
        <slot />
      </div>
    </component>
  </div>
</template>
