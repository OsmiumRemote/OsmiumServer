<script setup>
defineProps({ pending: Boolean, lines: Number, label: String });
</script>

<template>
  <div class="wiki-reveal" :aria-busy="pending">
    <Transition name="wiki-swap">
      <div v-if="pending" class="wiki-placeholder" :aria-label="label" role="status">
        <i v-for="i in lines" :key="i"></i>
      </div>
      <div v-else class="wiki-ready"><slot /></div>
    </Transition>
  </div>
</template>
