<script setup>
import { uiLabel } from './language.js';
import { computed, nextTick, ref, watch } from 'vue';
import { useRoute } from 'vuepress/client';
import { api, login } from './client-api.js';
import WikiIcon from './WikiIcon.vue';

const props = defineProps({ session: { type: Object, required: true } });
const route = useRoute();
const root = ref();
const trigger = ref();
const action = ref();
const expanded = ref(false);
const pending = ref(false);
const error = ref('');
const avatarFailed = ref(false);
const avatar = computed(() => {
    const src = props.session.user?.avatar;
    return !avatarFailed.value && typeof src === 'string' && src.length <= 92000 &&
        /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(src) ? src : '';
});

function close() {
    expanded.value = false;
}

async function open() {
    expanded.value = true;
    await nextTick();
    if (expanded.value) action.value?.focus({ preventScroll: true });
}

function escape(event) {
    if (!expanded.value) return;
    event.preventDefault();
    event.stopPropagation();
    close();
    trigger.value?.focus({ preventScroll: true });
}

function outside(event) {
    if (!root.value?.contains(event.target)) close();
}

watch(() => route.fullPath, close);
watch(expanded, (visible, _, cleanup) => {
    if (!visible) return;
    const panel = root.value?.closest('dialog');
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside, true);
    panel?.addEventListener('close', close);
    cleanup(() => {
        document.removeEventListener('pointerdown', outside, true);
        document.removeEventListener('focusin', outside, true);
        panel?.removeEventListener('close', close);
    });
});

async function logout() {
    if (pending.value) return;
    pending.value = true;
    error.value = '';
    try {
        await api('logout', {}, props.session.csrf);
    } catch (reason) {
        pending.value = false;
        error.value = reason.name === 'Error' ? reason.message : uiLabel('WikiAccount6');
        return;
    }
    try { sessionStorage.removeItem('feedbackReturn'); } catch {}
    if (['create', 'edit', 'changes', 'review', 'notes', 'note-review', 'sections', 'section-review', 'move'].includes(route.query.view)) {
        location.replace('/docs/');
    } else location.reload();
}
</script>

<template>
  <div ref="root" class="wiki-account" @keydown.esc="escape">
    <template v-if="session.user">
      <button ref="trigger" class="wiki-nav-link wiki-account-trigger" type="button" aria-haspopup="menu"
        :aria-expanded="expanded" aria-controls="wiki-account-menu" :aria-label="uiLabel('WikiAccount1', session.user.name)"
        @click="expanded ? close() : open()" @keydown.down.prevent="open" @keydown.up.prevent="open">
        <img v-if="avatar" class="wiki-avatar" width="24" height="24" :src="avatar" alt=""
          @load="$event.target.classList.add('ready')" @error="avatarFailed = true">
        <WikiIcon v-else name="user" />
        <span :title="session.user.name">{{ session.user.name }}</span>
        <WikiIcon name="chevron" />
      </button>
      <Transition name="wiki-account-pop">
        <div v-show="expanded" id="wiki-account-menu" class="wiki-account-menu" role="menu" :aria-label="uiLabel('WikiAccount2')">
          <button ref="action" type="button" role="menuitem" tabindex="-1" class="wiki-nav-link" :aria-busy="pending"
            :aria-disabled="pending" @click="logout" @keydown.tab="close">
            <WikiIcon name="logout" />{{ pending ? uiLabel('WikiAccount3') : uiLabel('WikiAccount4') }}
          </button>
          <p v-if="error" class="wiki-error" role="alert">{{ error }}</p>
        </div>
      </Transition>
    </template>
    <button v-else type="button" class="wiki-nav-link" @click="login"><WikiIcon name="user" />{{ uiLabel('WikiAccount5') }}</button>
  </div>
</template>
