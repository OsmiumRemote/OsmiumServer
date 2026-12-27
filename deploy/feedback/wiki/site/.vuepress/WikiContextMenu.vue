<script setup>
import { nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { useRoute } from 'vuepress/client';

defineProps({ label: { type: String, required: true } });
const route = useRoute();
const menu = ref();
const visible = ref(false);
const position = ref({});
let trigger, panel;

function dismiss(event) {
    if (!menu.value?.contains(event.target)) close();
}

function close(restore = false) {
    if (!visible.value) return;
    visible.value = false;
    document.removeEventListener('pointerdown', dismiss, true);
    document.removeEventListener('focusin', dismiss, true);
    document.removeEventListener('scroll', dismiss, true);
    window.removeEventListener('resize', close);
    panel?.removeEventListener('close', close);
    if (restore === true && trigger?.isConnected) trigger.focus({ preventScroll: true });
    trigger = panel = null;
}

function items() {
    return Array.from(menu.value.querySelectorAll('[role="menuitem"]:not(:disabled)'));
}

function navigate(event) {
    if (event.key === 'Tab') return close();
    if (event.key === 'Escape') {
        event.stopPropagation();
        event.preventDefault();
        close(true);
        return;
    }
    const entries = items();
    if (!entries.length) return;
    const index = entries.indexOf(document.activeElement);
    let target;
    switch (event.key) {
        case 'ArrowDown': target = (index + 1) % entries.length; break;
        case 'ArrowUp': target = (index + entries.length - 1) % entries.length; break;
        case 'Home': target = 0; break;
        case 'End': target = entries.length - 1; break;
        default: return;
    }
    event.preventDefault();
    entries[target].focus();
}

async function open(event) {
    close();
    const source = event.currentTarget;
    const box = source.getBoundingClientRect();
    const point = event.type === 'contextmenu' && (event.clientX || event.clientY);
    const x = point ? event.clientX : box.left + 10;
    const y = point ? event.clientY : box.bottom + 5;
    trigger = source;
    panel = source.closest('dialog');
    visible.value = true;
    await nextTick();
    if (!visible.value || !menu.value || trigger !== source) return;
    const viewport = panel?.getBoundingClientRect();
    const width = viewport?.width ?? document.documentElement.clientWidth;
    const height = viewport?.height ?? window.innerHeight;
    const left = x - (viewport?.left || 0);
    const top = y - (viewport?.top || 0);
    const node = menu.value;
    const edge = 10;
    const header = panel ? null : document.querySelector('.vp-navbar')?.getBoundingClientRect();
    const footer = panel ? null : document.querySelector('.vp-footer-wrapper')?.getBoundingClientRect();
    const safeTop = Math.max(edge, (header?.bottom ?? 0) + 6);
    const safeBottom = Math.min(height - edge, (footer?.top ?? height) - 6);
    node.style.maxHeight = Math.max(1, safeBottom - safeTop) + 'px';
    position.value = {
        left: Math.max(edge, Math.min(left, width - node.offsetWidth - edge)) + 'px',
        top: Math.max(safeTop, Math.min(top, safeBottom - node.offsetHeight)) + (panel?.scrollTop || 0) + 'px'
    };
    document.addEventListener('pointerdown', dismiss, true);
    document.addEventListener('focusin', dismiss, true);
    document.addEventListener('scroll', dismiss, true);
    window.addEventListener('resize', close);
    panel?.addEventListener('close', close);
    items()[0]?.focus({ preventScroll: true });
}

watch(() => route.fullPath, () => close());
onBeforeUnmount(() => close());
defineExpose({ open, close });
</script>

<template>
  <Transition name="wiki-context-pop">
    <div v-if="visible" ref="menu" class="wiki-context" role="menu" :aria-label="label" :style="position"
      @keydown="navigate" @contextmenu.prevent @click="$event.target.closest('[role=menuitem]') && close()">
      <slot />
    </div>
  </Transition>
</template>
