<script setup>
import { uiLabel } from './language.js';
import { computed, nextTick, ref } from 'vue';
import WikiIcon from './WikiIcon.vue';

const props = defineProps({
    sections: { type: Array, required: true }, modelValue: String, label: String, disabled: Boolean
});
const emit = defineEmits(['update:modelValue']);
const open = ref(false);
const trigger = ref();
const filter = ref('');
const selection = computed(() => props.sections.find(item => item.id === props.modelValue));
const options = computed(() => props.sections.filter(item => item.title.toLowerCase().includes(filter.value.trim().toLowerCase())));

async function close() {
    open.value = false;
    filter.value = '';
    await nextTick();
    trigger.value?.focus({ preventScroll: true });
}

function choose(id) {
    emit('update:modelValue', id);
    close();
}
</script>

<template>
  <div class="wiki-picker" @keydown.esc="open && close()">
    <button ref="trigger" type="button" class="wiki-picker-trigger" :aria-expanded="open" :disabled="disabled"
      @click="open ? close() : open = true">
      <span>{{ label || uiLabel('WikiEditor8') }}</span>
      <WikiIcon :name="selection?.icon || 'more'" /><strong>{{ selection?.title || uiLabel('WikiSectionPicker1') }}</strong>
      <WikiIcon name="chevron" />
    </button>
    <div v-if="open" class="wiki-picker-panel">
      <input v-if="sections.length > 8" v-model="filter" type="search" maxlength="24" :placeholder="uiLabel('WikiSectionPicker2')" :aria-label="uiLabel('WikiSectionPicker2')">
      <div class="wiki-picker-options" role="group" :aria-label="label || uiLabel('WikiEditor8')">
        <button v-for="item in options" :key="item.id" type="button" :disabled="disabled"
          :aria-pressed="modelValue === item.id" @click="choose(item.id)">
          <WikiIcon :name="item.icon" /><span>{{ item.title }}</span>
          <WikiIcon v-if="modelValue === item.id" name="check" />
        </button>
        <small v-if="!options.length">{{ uiLabel('WikiSectionPicker3') }}</small>
      </div>
    </div>
  </div>
</template>
