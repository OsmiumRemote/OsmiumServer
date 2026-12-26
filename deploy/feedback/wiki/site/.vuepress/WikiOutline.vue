<script setup>
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import WikiRail from './WikiRail.vue';

const props = defineProps({ content: { type: Object, required: true } });
const entries = ref([]);
const active = ref('');
const list = ref();
let headings = [];
let start = 0;
let frame = 0;
let observer;

function anchorTarget() {
    if (!location.hash) return null;
    try {
        const target = document.getElementById(decodeURIComponent(location.hash.slice(1)));
        return props.content.contains(target) ? target : null;
    } catch {
        return null;
    }
}

function update() {
    frame = 0;
    if (!headings.length) return;
    const bottom = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2;
    let low = 0;
    let high = headings.length;
    while (low + 1 < high) {
        const index = Math.floor((low + high) / 2);
        if (headings[index].getBoundingClientRect().top > start + 16) high = index;
        else low = index;
    }
    let current = headings[low];
    if (bottom && window.scrollY > 0) {
        const target = anchorTarget();
        current = headings.includes(target) && target.getBoundingClientRect().top >= start - 2 ? target : headings.at(-1);
    }
    active.value = current.id;
}

function onScroll() {
    if (!frame) frame = requestAnimationFrame(update);
}

function onResize() {
    start = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0;
    onScroll();
}

watch(active, () => {
    const item = list.value?.querySelector('[aria-current]');
    if (!item || list.value.scrollHeight <= list.value.clientHeight) return;
    const link = item.getBoundingClientRect();
    const pane = list.value.getBoundingClientRect();
    if (link.top < pane.top || link.bottom > pane.bottom) list.value.scrollTop += link.top - pane.top - 12;
}, { flush: 'post' });

onMounted(() => {
    headings = [...props.content.querySelectorAll('h2[id],h3[id],h4[id]')];
    entries.value = headings.map(node => ({
        id: node.id,
        title: node.textContent.trim() || node.querySelector('img')?.alt || '章节',
        level: node.tagName.toLowerCase()
    }));
    const target = anchorTarget();
    if (target) nextTick(() => {
        if (target.isConnected) target.scrollIntoView({ behavior: 'instant' });
    });
    onResize();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('hashchange', onScroll);
    window.addEventListener('resize', onResize);
    observer = new ResizeObserver(onResize);
    observer.observe(props.content);
});

onBeforeUnmount(() => {
    observer?.disconnect();
    cancelAnimationFrame(frame);
    window.removeEventListener('scroll', onScroll);
    window.removeEventListener('hashchange', onScroll);
    window.removeEventListener('resize', onResize);
});
</script>

<template>
  <WikiRail v-if="entries.length" side="right" label="本页目录">
    <nav ref="list" class="wiki-outline" aria-label="本页章节">
      <a v-for="item in entries" :key="item.id" :href="'#' + encodeURIComponent(item.id)" :class="item.level"
        :aria-current="active === item.id ? 'location' : null">{{ item.title }}</a>
    </nav>
    <slot />
  </WikiRail>
</template>
