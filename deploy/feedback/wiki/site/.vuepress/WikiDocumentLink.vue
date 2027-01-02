<script setup>
import { uiLabel } from './language.js';
import { docRoute } from './directory.js';
import WikiIcon from './WikiIcon.vue';

defineProps({ item: { type: Object, required: true }, active: Boolean, outside: Boolean });
defineEmits(['menu']);
</script>

<template>
  <div class="wiki-document-link">
    <RouterLink class="wiki-nav-link" :to="docRoute(item.slug)" :aria-current="active ? 'page' : null"
      aria-haspopup="menu" @contextmenu.prevent="$emit('menu', $event, item)"
      @keydown.shift.f10.prevent="$emit('menu', $event, item)">
      <WikiIcon v-if="outside" name="guide" />{{ item.title }}
    </RouterLink>
    <button class="wiki-document-actions" type="button" aria-haspopup="menu"
      :aria-label="uiLabel('WikiDocumentLink1', item.title)" :title="uiLabel('WikiDocumentLink2')" @click="$emit('menu', $event, item)"
      @contextmenu.prevent="$emit('menu', $event, item)">
      <WikiIcon name="ellipsis" />
    </button>
  </div>
</template>
