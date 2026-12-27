<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { api, verify } from './client-api.js';
import { newDocumentRoute } from './directory.js';
import WikiIcon from './WikiIcon.vue';
import WikiReveal from './WikiReveal.vue';

const props = defineProps({
    session: { type: Object, required: true }, sections: { type: Array, required: true }, review: Boolean
});
const emit = defineEmits(['reload']);
const admin = props.session.user.admin;
const role = props.session.user.sectionRole;
const allowed = admin || role === 'contributor';
const heading = props.review ? '审核分区' : admin ? '新建分区' : '申请新建分区';
const statusNames = { pending: '待审核', approved: '已创建', rejected: '已退回', cancelled: '已撤回' };
const actions = { approve: '批准并创建', reject: '退回申请', cancel: '撤回申请' };
const title = ref('');
const icon = ref('');
const summary = ref('');
const icons = ref({});
const scope = ref(props.review ? 'pending' : 'mine');
const page = ref(1);
const more = ref(false);
const items = ref([]);
const loading = ref(true);
const busy = ref(false);
const captcha = ref();
const confirmation = ref();
const selected = ref();
const decision = ref('');
const reason = ref('');
const notice = ref('');
const error = ref('');
const listError = ref('');
const reviewError = ref('');
const name = computed(() => title.value.trim().replace(/\p{Zs}+/gu, ' '));
const validName = computed(() => /^[\p{L}\p{N}][\p{L}\p{N}\p{M}\p{Zs}_+#&.\/()（）-]{0,23}$/u.test(name.value));
const canonical = value => value.normalize('NFKC').replace(/\s+/gu, '').toLowerCase();
const duplicate = computed(() => name.value && props.sections.some(item => canonical(item.title) === canonical(name.value)));
const valid = computed(() => validName.value && !duplicate.value && Object.hasOwn(icons.value, icon.value));
const date = seconds => new Date(seconds * 1000).toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
let disposed = false;

async function load(number = 1, filter = scope.value) {
    loading.value = true;
    listError.value = '';
    scope.value = filter;
    try {
        const data = await api('docs/sections?' + new URLSearchParams({ scope: filter, page: number }));
        if (disposed) return;
        if (number > 1 && !data.items.length) return await load(number - 1, filter);
        icons.value = data.icons;
        items.value = data.items;
        more.value = data.more;
        page.value = number;
        if (data.items.some(item => item.status === 'approved' && !props.sections.some(section => section.id === item.id))) {
            emit('reload');
        }
    } catch (cause) {
        listError.value = cause.message;
    } finally {
        loading.value = false;
    }
}

async function submit() {
    if (!allowed || props.review || !valid.value || busy.value || loading.value) return;
    busy.value = true;
    error.value = notice.value = '';
    const request = { intent: admin ? 'create' : 'request', title: name.value, icon: icon.value, summary: summary.value.trim() };
    try {
        const validation = await verify(captcha.value, props.session.captcha);
        if (disposed) return;
        const result = await api('docs/sections', { ...request, validation }, props.session.csrf);
        if (disposed) return;
        title.value = icon.value = summary.value = '';
        if (result.status === 'approved') {
            notice.value = '已创建“' + request.title + '”，可以在此分区新建文档。';
        } else {
            notice.value = '“' + request.title + '”已提交，等待管理员审核。';
        }
        await load();
        if (result.status === 'approved' && listError.value) emit('reload');
    } catch (cause) {
        error.value = cause.message;
    } finally {
        busy.value = false;
    }
}

async function ask(item, action) {
    if (busy.value || loading.value) return;
    selected.value = item;
    decision.value = action;
    reason.value = reviewError.value = '';
    await nextTick();
    if (confirmation.value && !confirmation.value.open) confirmation.value.showModal();
}

async function decide() {
    if (busy.value || !selected.value) return;
    const item = selected.value;
    const action = decision.value;
    busy.value = true;
    reviewError.value = notice.value = '';
    try {
        await api('docs/sections/review', { id: item.id, decision: action, reason: reason.value.trim() }, props.session.csrf);
        if (disposed) return;
        confirmation.value.close();
        if (action === 'approve' && scope.value === 'pending') emit('reload');
        notice.value = '“' + item.title + '”' + ({ approve: '已创建。', reject: '已退回。', cancel: '已撤回。' })[action];
        await load(page.value);
    } catch (cause) {
        reviewError.value = cause.message;
    } finally {
        busy.value = false;
    }
}

onMounted(() => load());
onBeforeUnmount(() => {
    disposed = true;
    captcha.value?.close();
    confirmation.value?.close();
});
</script>

<template>
  <section class="wiki-section-page">
    <div class="wiki-section-header">
      <h1>{{ heading }}</h1>
      <RouterLink v-if="admin" :to="{ path: '/', query: { view: review ? 'sections' : 'section-review' } }">
        <WikiIcon :name="review ? 'section' : 'review'" />{{ review ? '新建分区' : '审核分区' }}
      </RouterLink>
    </div>
    <p v-if="review" class="wiki-muted">通过后，分区将显示在文档目录和概览中。</p>
    <p v-else-if="allowed" class="wiki-muted">
      {{ admin ? '创建后立即公开。可以在新分区编写文档，或从侧栏移动已有文档。' : '为相关文档建议一个分区，由管理员审核后公开。' }}
    </p>
    <p v-else-if="role === 'unavailable'" class="wiki-error" role="alert">暂时无法确认贡献者身份，请稍后刷新页面。</p>
    <p v-else class="wiki-muted">已绑定GitHub的Osmium项目贡献者可以申请新建分区。</p>
    <WikiReveal v-if="!review && allowed" :pending="loading && !Object.keys(icons).length" :lines="5" label="正在加载分区图标">
      <form v-if="Object.keys(icons).length" class="wiki-section-panel wiki-section-form" @submit.prevent="submit">
        <div class="wiki-section-top">
          <label class="wiki-field">
            <span>分区名称 <small>{{ Array.from(name).length }} / 24</small></span>
            <input v-model="title" type="text" autocomplete="off" maxlength="24" placeholder="例如网络与连接" required
              :disabled="busy" :aria-invalid="Boolean(name && (!validName || duplicate))">
          </label>
          <div class="wiki-section-example">
            <span>目录预览</span>
            <div><WikiIcon :name="icon || 'more'" /><strong>{{ name || '分区名称' }}</strong><WikiIcon name="chevron" /></div>
          </div>
        </div>
        <p v-if="duplicate" class="wiki-error" role="alert">已有同名分区，请更换名称。</p>
        <p v-else-if="name && !validName" class="wiki-error" role="alert">请以文字或数字开头，避免使用特殊符号。</p>
        <fieldset class="wiki-section-icons" :disabled="busy">
          <legend>分区图标 <small>{{ icon ? '已选' + icons[icon] : '必选' }}</small></legend>
          <div class="wiki-icon-grid">
            <label v-for="(label, key) in icons" :key="key" :title="label">
              <input v-model="icon" type="radio" name="section-icon" :value="key" :aria-label="label" required>
              <span aria-hidden="true"><WikiIcon :name="key" /><WikiIcon v-if="icon === key" class="wiki-icon-chosen" name="check" /></span>
            </label>
          </div>
        </fieldset>
        <label class="wiki-field">
          <span>{{ admin ? '创建说明' : '申请说明' }} <small>选填</small></span>
          <input v-model="summary" maxlength="160" autocomplete="off" :disabled="busy" placeholder="简要说明准备收录哪些文档">
        </label>
        <p v-if="error" class="wiki-error" role="alert">{{ error }}</p>
        <div class="wiki-actions">
          <button type="submit" class="wiki-primary" :disabled="!valid || busy || loading">
            <WikiIcon name="section" />{{ busy ? '处理中…' : admin ? '创建分区' : '提交申请' }}
          </button>
        </div>
      </form>
    </WikiReveal>
    <p v-if="notice" role="status" class="wiki-section-notice"><WikiIcon name="check" />{{ notice }}</p>
    <div class="wiki-section-header wiki-section-subhead">
      <div v-if="review" class="wiki-section-tabs" role="group" aria-label="审核状态">
        <button v-for="(text, key) in { pending: '待审核', history: '审核记录' }" :key="key"
          :aria-pressed="scope === key" :disabled="busy || loading" @click="load(1, key)">{{ text }}</button>
      </div>
      <h2 v-else>{{ admin ? '我的创建记录' : '我的分区申请' }}</h2>
      <button type="button" :disabled="loading || busy" @click="load(page)">刷新</button>
    </div>
    <WikiReveal :pending="loading" :lines="3" label="正在加载分区申请">
      <p v-if="listError" class="wiki-error" role="alert">{{ listError }}</p>
      <p v-else-if="!items.length" class="wiki-muted">{{ scope === 'pending' ? '没有待审核的分区申请。' : '暂无记录。' }}</p>
      <template v-else>
        <article v-for="item in items" :key="item.id" class="wiki-section-panel wiki-section-request">
          <div class="wiki-section-header">
            <strong><WikiIcon :name="item.icon" />{{ item.title }}</strong>
            <span :data-status="item.status" class="wiki-section-state">{{ statusNames[item.status] }}</span>
          </div>
          <small>{{ item.author ? item.author + ' - ' : '' }}{{ date(item.created) }} - {{ icons[item.icon] }}图标</small>
          <p v-if="item.summary">{{ item.summary }}</p>
          <p v-if="item.reason" class="wiki-note-reason">退回原因 - {{ item.reason }}</p>
          <div v-if="item.status === 'pending'" class="wiki-actions">
            <template v-if="review">
              <button class="wiki-primary" @click="ask(item, 'approve')">批准并创建</button>
              <button @click="ask(item, 'reject')">退回</button>
            </template>
            <button v-else @click="ask(item, 'cancel')">撤回申请</button>
          </div>
          <RouterLink v-if="item.status === 'approved'" :to="newDocumentRoute(item.id)">
            <WikiIcon name="create" />在此分区新建文档
          </RouterLink>
        </article>
        <div v-if="page > 1 || more" class="wiki-actions">
          <button v-if="page > 1" :disabled="busy" @click="load(page - 1)">上一页</button>
          <span>第{{ page }}页</span>
          <button v-if="more" :disabled="busy" @click="load(page + 1)">下一页</button>
        </div>
      </template>
    </WikiReveal>
    <dialog ref="captcha" class="wiki-dialog" aria-label="安全验证">
      <div class="wiki-tools"><strong>安全验证</strong><button type="button" @click="captcha.close()">取消</button></div>
    </dialog>
    <dialog ref="confirmation" class="wiki-dialog wiki-note-dialog" aria-labelledby="section-decision"
      @cancel="busy && $event.preventDefault()">
      <template v-if="selected">
        <h2 id="section-decision">{{ actions[decision] }}</h2>
        <div class="wiki-section-source"><span><WikiIcon :name="selected.icon" />{{ selected.title }}</span></div>
        <p v-if="selected.summary">{{ selected.summary }}</p>
        <p v-if="decision === 'approve'" class="wiki-muted">此分区及所选图标将对所有读者公开。</p>
        <p v-else-if="decision === 'cancel'" class="wiki-muted">撤回后，管理员将不再审核这条申请。</p>
        <label v-else class="wiki-field">退回原因<input v-model="reason" maxlength="160" :disabled="busy" placeholder="申请人可以查看此原因"></label>
        <p v-if="reviewError" class="wiki-error" role="alert">{{ reviewError }}</p>
        <div class="wiki-actions">
          <button autofocus :disabled="busy" @click="confirmation.close()">取消</button>
          <button class="wiki-primary" :disabled="busy || (decision === 'reject' && reason.trim().length < 2)" @click="decide">
            {{ busy ? '处理中…' : actions[decision] }}
          </button>
        </div>
      </template>
    </dialog>
  </section>
</template>
