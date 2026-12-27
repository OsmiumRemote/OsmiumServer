<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRouter } from 'vuepress/client';
import { api, repository } from './client-api.js';
import { docRoute } from './directory.js';
import { lineLabel } from './passage.js';
import WikiIcon from './WikiIcon.vue';
import WikiReveal from './WikiReveal.vue';

const props = defineProps({
    scope: { type: String, required: true }, session: { type: Object, required: true },
    slug: String, focusId: String, revision: String
});
const emit = defineEmits(['locate', 'pinned']);
const router = useRouter();
const review = props.scope === 'review';
const editor = props.scope === 'editor';
const statuses = {
    pending: '待审核', private: '管理员处理中', shared: '供编写者参考',
    resolved: '已处理', rejected: '已退回', cancelled: '已撤回'
};
const filters = { pending: '待审核', private: '私下处理', shared: '已展示', resolved: '已处理', rejected: '已退回', failed: '同步失败' };
const actions = {
    share: '通过并展示', private: '我来修改', resolve: '标记已处理',
    reject: '退回意见', cancel: '撤回意见', github: '同步GitHub评论'
};
const descriptions = {
    share: '这条意见将出现在这篇文档的编辑器里，供后续编写者参考。正文保持原样。',
    private: '意见仅对提交者和管理员可见。接下来打开最新正文，由你自行编辑。',
    resolve: '编辑器将不再列出这条意见。已单独批准的GitHub评论会保留。',
    reject: '提交者可以查看退回原因。',
    cancel: '撤回后，管理员将不再审核这条意见。',
    github: '将原文摘录、行号链接和意见公开为原版本的GitHub提交评论。不会修改仓库文件或附带用户资料。'
};
const state = ref('pending');
const list = ref([]);
const page = ref(1);
const more = ref(false);
const loading = ref(true);
const error = ref('');
const dialog = ref();
const selected = ref();
const decision = ref('');
const reason = ref('');
const github = ref(false);
const busy = ref(false);
const failure = ref('');
const visible = computed(() => !editor || loading.value || list.value.length || error.value || props.focusId);
const format = unix => new Date(unix * 1000).toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
const sourceRoute = item => docRoute(item.slug, { revision: item.revision, lines: item.first + '-' + item.last });
const editRoute = item => docRoute(item.slug, { view: 'edit', note: item.id });
let disposed = false;

async function load(number = 1, filter = state.value) {
    const params = new URLSearchParams({ scope: props.scope, page: number });
    if (editor) {
        params.set('slug', props.slug);
        if (props.focusId) params.set('id', props.focusId);
    }
    if (review) params.set('status', filter);
    state.value = filter;
    loading.value = true;
    error.value = '';
    try {
        const result = await api('docs/notes?' + params);
        if (disposed) return;
        if (number > 1 && !result.items.length) return await load(number - 1, filter);
        list.value = result.items;
        more.value = result.more;
        page.value = number;
        if (editor && props.focusId) emit('pinned', list.value[0] || null);
    } catch (cause) {
        error.value = cause.message;
    } finally {
        loading.value = false;
    }
}

async function ask(item, action) {
    selected.value = item;
    decision.value = action;
    failure.value = reason.value = '';
    github.value = false;
    await nextTick();
    if (dialog.value && !dialog.value.open) dialog.value.showModal();
}

async function decide() {
    if (busy.value) return;
    const item = selected.value;
    const action = decision.value;
    busy.value = true;
    failure.value = '';
    try {
        await api('docs/notes/review', {
            id: item.id, version: item.version, action,
            github: action === 'share' && github.value, reason: reason.value
        }, props.session.csrf);
        if (disposed) return;
        dialog.value.close();
        if (action === 'private') await router.push(editRoute(item));
        else await load(page.value);
    } catch (cause) {
        failure.value = cause.message;
    } finally {
        busy.value = false;
    }
}

onMounted(() => load());
onBeforeUnmount(() => { disposed = true; });
</script>

<template>
  <section v-if="visible" class="wiki-notes" :class="{ 'wiki-writing-notes': editor }">
    <div v-if="editor" class="wiki-note-heading">
      <WikiIcon name="note" />
      <strong>{{ focusId ? '正在处理的意见' : '编写参考' }}</strong>
      <small>仅供参考，不会自动替换正文</small>
    </div>
    <template v-else>
      <h1>{{ review ? '审核修改意见' : '我的修改意见' }}</h1>
      <p class="wiki-muted">{{ review ? '通过后供编写者参考，或由管理员私下修改。同步到GitHub需单独确认。' :
        '这里显示你对文档段落提出的意见。直接编辑正文的提交记录在“我的修改”中。' }}</p>
      <div v-if="review" class="wiki-actions wiki-note-tabs" aria-label="筛选修改意见">
        <button v-for="(label, key) in filters" :key="key" type="button" :aria-pressed="state === key"
          :disabled="loading" @click="load(1, key)">{{ label }}</button>
      </div>
    </template>
    <WikiReveal :pending="loading" :lines="editor ? 1 : 4" label="正在加载修改意见">
      <div v-if="error" class="wiki-note-heading" role="alert">
        <span class="wiki-error">{{ error }}</span><button type="button" @click="load(page)">重试</button>
      </div>
      <template v-else>
        <p v-if="!list.length" class="wiki-muted">{{ editor ? '意见已处理或当前无法查看。' : review ? '当前分类暂无意见。' : '选中文档正文并右键，即可提出修改意见。' }}</p>
        <div v-else class="wiki-note-list">
          <article v-for="item in list" :key="item.id" class="wiki-note-card">
            <div class="wiki-note-heading">
              <RouterLink v-if="!editor && item.current" :to="docRoute(item.slug)">{{ item.title }}</RouterLink>
              <strong v-else-if="!editor">{{ item.title }}</strong>
              <span class="wiki-note-state" :data-status="item.status">{{ statuses[item.status] }}</span>
              <small v-if="item.author">{{ item.author }}</small>
              <small>{{ format(item.created) }}</small>
            </div>
            <div class="wiki-note-origin">
              <RouterLink v-if="item.current" :to="sourceRoute(item)" target="_blank" rel="noopener noreferrer">
                {{ lineLabel(item.first, item.last) }} - 查看原文
              </RouterLink>
              <a :href="repository + '/blob/' + item.revision + '/articles/' + item.slug + '.md#L' + item.first +
                (item.last === item.first ? '' : '-L' + item.last)" target="_blank" rel="noopener noreferrer">
                GitHub - {{ item.revision.slice(0, 7) }}<WikiIcon name="external" />
              </a>
            </div>
            <blockquote class="wiki-quote">{{ item.quote }}</blockquote>
            <p class="wiki-note-body">{{ item.message }}</p>
            <p v-if="item.reason" class="wiki-note-reason">退回原因 - {{ item.reason }}</p>
            <p v-if="!item.current" class="wiki-muted">原文档已移除。</p>
            <p v-else-if="!item.location || (editor && revision !== item.current)" class="wiki-muted">
              原段落已变化或位置不唯一，请对照原版本。
            </p>
            <small v-else-if="item.current !== item.revision">原段落在最新版的{{ lineLabel(...item.location) }}</small>
            <div v-if="item.comment || item.sync" class="wiki-note-heading">
              <a v-if="item.comment" :href="repository + '/commit/' + item.revision + '#commitcomment-' + item.comment"
                target="_blank" rel="noopener noreferrer">查看GitHub评论 <WikiIcon name="external" /></a>
              <small v-else-if="item.sync === 'failed'" class="wiki-error">GitHub评论同步失败</small>
              <small v-else>GitHub评论正在同步</small>
            </div>
            <div v-if="editor || review || item.status === 'pending'" class="wiki-actions">
              <template v-if="editor">
                <button v-if="item.location && item.current === revision" type="button" @click="$emit('locate', item)">
                  <WikiIcon name="locate" />定位原段落
                </button>
              </template>
              <template v-else-if="review">
                <template v-if="['pending', 'private'].includes(item.status)">
                  <button v-if="item.current" class="wiki-primary" @click="ask(item, 'share')">通过并展示</button>
                  <button v-if="item.current && item.status === 'pending'" @click="ask(item, 'private')">我来修改</button>
                  <button @click="ask(item, 'reject')">退回</button>
                </template>
                <template v-if="['private', 'shared'].includes(item.status)">
                  <RouterLink v-if="item.current" :to="editRoute(item)"><WikiIcon name="edit" />编辑原文</RouterLink>
                  <button @click="ask(item, 'resolve')">标记已处理</button>
                </template>
                <button v-if="item.current && ((item.status === 'shared' && !item.sync) || item.sync === 'failed')"
                  @click="ask(item, 'github')">{{ item.sync === 'failed' ? '重试同步' : '同步GitHub评论' }}</button>
              </template>
              <button v-else @click="ask(item, 'cancel')">撤回意见</button>
            </div>
          </article>
        </div>
        <div v-if="page > 1 || more || review" class="wiki-actions">
          <button v-if="page > 1" type="button" @click="load(page - 1)">上一页</button>
          <small v-if="page > 1 || more">第{{ page }}页</small>
          <button v-if="more" type="button" @click="load(page + 1)">下一页</button>
          <button v-if="review" type="button" @click="load(page)">刷新</button>
        </div>
      </template>
    </WikiReveal>
    <dialog v-if="!editor" ref="dialog" class="wiki-dialog wiki-note-dialog" aria-labelledby="wiki-decision"
      @cancel="busy && $event.preventDefault()">
      <template v-if="selected">
        <h2 id="wiki-decision">{{ actions[decision] }}</h2>
        <p>{{ descriptions[decision] }}</p>
        <blockquote class="wiki-quote">{{ selected.quote }}</blockquote>
        <p class="wiki-note-body">{{ selected.message }}</p>
        <label v-if="decision === 'share'" class="wiki-note-check">
          <input v-model="github" type="checkbox" :disabled="busy">同时公开为GitHub提交评论
        </label>
        <p v-if="github" class="wiki-muted">{{ descriptions.github }}</p>
        <label v-if="decision === 'reject'" class="wiki-field">退回原因
          <input v-model="reason" maxlength="160" :disabled="busy">
        </label>
        <p v-if="failure" class="wiki-error" role="alert">{{ failure }}</p>
        <div class="wiki-actions">
          <button type="button" autofocus :disabled="busy" @click="dialog.close()">取消</button>
          <button type="button" class="wiki-primary" :disabled="busy || (decision === 'reject' && reason.trim().length < 2)"
            @click="decide">{{ busy ? '正在处理…' : github ? '展示并同步GitHub' : actions[decision] }}</button>
        </div>
      </template>
    </dialog>
  </section>
</template>
