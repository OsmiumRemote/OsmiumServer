<script setup>
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import WikiRail from './WikiRail.vue';

const props = defineProps({ content: { type: Object, required: true } });
const entries = ref([]);
const active = ref('');
const list = ref();
let headings = [];
let frame = 0;
let observer;

function update() {
    frame = 0;
    if (!headings.length) return;
    const start = document.querySelector('.vp-navbar')?.getBoundingClientRect().bottom || 0;
    const bottom = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2;
    let current = headings[0];
    for (const heading of headings) {
        if (heading.getBoundingClientRect().top > start + 64) break;
        current = heading;
    }
    if (bottom && window.scrollY > 0) {
        const target = headings.find(node => '#' + encodeURIComponent(node.id) === location.hash);
        current = target && target.getBoundingClientRect().top >= start - 1 ? target : headings.at(-1);
    }
    active.value = current.id;
}

function onScroll() {
    if (!frame) frame = requestAnimationFrame(update);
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
    const target = [...props.content.querySelectorAll('[id]')].find(node => '#' + encodeURIComponent(node.id) === location.hash);
    if (target) target.scrollIntoView({ behavior: 'instant' });
    update();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('hashchange', onScroll);
    window.addEventListener('resize', onScroll);
    observer = new ResizeObserver(onScroll);
    observer.observe(props.content);
});

onBeforeUnmount(() => {
    observer?.disconnect();
    cancelAnimationFrame(frame);
    window.removeEventListener('scroll', onScroll);
    window.removeEventListener('hashchange', onScroll);
    window.removeEventListener('resize', onScroll);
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
