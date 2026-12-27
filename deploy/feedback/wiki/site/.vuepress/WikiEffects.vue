<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue';

const toggle = ref();
let dispose;
onMounted(async () => {
    const source = new URL('/effects.js', location.origin);
    const { bindEffects } = await import(source.href);
    if (toggle.value) dispose = bindEffects(toggle.value);
});
onBeforeUnmount(() => dispose?.());
</script>

<template>
  <div class="vp-nav-item">
    <button ref="toggle" id="pointer-effects" type="button" class="vp-color-mode-switch"
      aria-label="鼠标特效" aria-pressed="false">
      <svg viewBox="0 0 24 24" class="icon" aria-hidden="true" fill="none"
        stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
        <path d="M9.3 5.8Q10 3.4 10.7 5.8C11.8 10.2 12.8 11.2 17.2 12.3Q19.6 13 17.2 13.7C12.8 14.8 11.8 15.8 10.7 20.2Q10 22.6 9.3 20.2C8.2 15.8 7.2 14.8 2.8 13.7Q.4 13 2.8 12.3C7.2 11.2 8.2 10.2 9.3 5.8Z" />
        <path class="spark" d="M18.5 2.5Q19 5.5 22 6Q19 6.5 18.5 9.5Q18 6.5 15 6Q18 5.5 18.5 2.5Z" fill="currentColor" />
        <path class="off" d="M3 3l18 18" />
      </svg>
    </button>
  </div>
</template>

<style scoped>
[aria-pressed=true] .off, [aria-pressed=false] .spark {display:none}
</style>
