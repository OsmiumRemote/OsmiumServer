<script setup>
import { uiLabel, uiLocale } from './language.js';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRoute } from 'vuepress/client';
import { api, login, repository } from './client-api.js';
import { docRoute, groupDocuments, listDocuments, newDocumentRoute } from './directory.js';
import WikiReading from './WikiReading.vue';
import WikiNotes from './WikiNotes.vue';
import WikiSections from './WikiSections.vue';
import WikiSectionMove from './WikiSectionMove.vue';
import WikiCode from './WikiCode.vue';
import WikiEditor from './WikiEditor.vue';
import WikiIcon from './WikiIcon.vue';
import WikiOutline from './WikiOutline.vue';
import WikiPeople from './WikiPeople.vue';
import WikiReveal from './WikiReveal.vue';

const props = defineProps({
    view: String, slug: String, directory: Object, groups: Array, session: Object, sessionError: String
});
const emit = defineEmits(['opened', 'load', 'reload']);
const { view, slug } = props;
const route = useRoute();
const query = new URLSearchParams(route.fullPath.split('#')[0].slice(route.path.length));
const revision = query.get('revision') || '';
const proposal = query.get('change') || '';
const currentPage = Math.max(1, Math.min(10000, Number.parseInt(query.get('page'), 10) || 1));
const review = view === 'review';
const notes = view === 'notes' || view === 'note-review';
const sections = view === 'sections' || view === 'section-review';
const content = ref();
const loading = ref(true);
const error = ref('');
const documentData = ref(null);
const rows = ref([]);
const searchSections = ref([]);
const more = ref(false);
const search = (query.get('q') || '').trim();
const overview = view === 'home' && !search && currentPage === 1;
const listing = computed(() => overview ? props.groups : groupDocuments(rows.value, searchSections.value, false, currentPage === 1 ? search : ''));
const needsDirectory = overview || ['create','edit','move','changes','review'].includes(view);
const pending = computed(() => loading.value || (needsDirectory && !props.directory.page && props.directory.loading));
const problem = computed(() => error.value || (needsDirectory && !props.directory.page && props.directory.error));
const reading = computed(() => !problem.value && !pending.value && (view === 'article' || view === 'home'));
const group = computed(() => props.directory.sections.find(item => item.id === documentData.value?.section));
const sectionTitles = computed(() => new Map(props.directory.sections.map(item => [item.id, item.title])));
const neighbors = computed(() => {
    const items = props.groups.flatMap(group => group.pages);
    const index = items.findIndex(item => item.slug === slug);
    return index === -1 ? {} : { previous: items[index - 1], next: items[index + 1] };
});
const hints = new Map([
    ['community', uiLabel('WikiPage31')],
    ['contributing', uiLabel('WikiPage32')]
]);
const selected = ref(null);
const privateView = notes || sections || ['edit', 'create', 'review', 'changes', 'move'].includes(view);
const pages = delta => {
    const params = new URLSearchParams(query);
    params.set('page', currentPage + delta);
    return { path: '/', query: Object.fromEntries(params) };
};
const time = value => new Date(value * 1000).toLocaleString(uiLocale(), { dateStyle: 'medium', timeStyle: 'short' });
const label = { home:uiLabel('WikiPage33'), create:uiLabel('WikiEditor2'), edit:uiLabel('WikiEditor1'), review:uiLabel('WikiNavigation26'), changes:uiLabel('WikiNavigation24'),
    history:uiLabel('WikiNavigation17'), notes:uiLabel('WikiNavigation25'), 'note-review':uiLabel('WikiNavigation28'), move:uiLabel('WikiPage34'),
    sections:props.session.user?.admin ? uiLabel('WikiNavigation22') : uiLabel('WikiNavigation23'), 'section-review':uiLabel('WikiNavigation27') };
const states = { pending:uiLabel('WikiEditor37'), queued:uiLabel('WikiPage35'), publishing:uiLabel('WikiPage36'), published:uiLabel('WikiEditor40'), rejected:uiLabel('WikiEditor42'), conflict:uiLabel('WikiPage37'), cancelled:uiLabel('WikiEditor43') };
const title = computed(() => documentData.value?.title || label[view] || uiLabel('WikiPage33'));
const sourceView = ref(false);
const body = computed(() => (documentData.value?.markdown || '').replace(/^# [^\n]*(?:\n|$)/, '').trimEnd());
const proposalPath = 'docs/changes?review=' + (review ? '1' : '0');
const changeURL = id => '/docs/?view=' + view + '&change=' + id;
const validSlug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
let disposed = false;
onBeforeUnmount(() => { disposed = true; });

onMounted(async () => {
    try {
        if (slug && (!validSlug.test(slug) || slug.length > 64)) throw new Error(uiLabel('WikiPage38'));
        if (revision && !/^[a-f0-9]{40}$/.test(revision)) throw new Error(uiLabel('WikiPage39'));
        if (privateView && props.sessionError) throw new Error(props.sessionError);
        if (privateView && !props.session.user) return;
        if (['review','note-review','section-review','move'].includes(view) && !props.session.user.admin) {
            throw new Error(uiLabel('WikiPage40'));
        }
        if (proposal) {
            if (!['changes','review','edit'].includes(view) || !/^[a-f0-9]{32}$/.test(proposal)) throw new Error(uiLabel('WikiPage41'));
            selected.value = await api(proposalPath + '&id=' + proposal);
            if (view === 'edit') {
                if (selected.value.slug !== slug) throw new Error(uiLabel('WikiPage42'));
                if (selected.value.previous) documentData.value = await api('docs/page/' + slug);
            }
        } else if (view === 'article' || view === 'edit' || view === 'move') {
            if (!slug) throw new Error(uiLabel('WikiPage43'));
            if (view === 'move' && revision) throw new Error(uiLabel('WikiPage44'));
            documentData.value = await api('docs/page/' + slug + (revision ? '?revision=' + revision : ''));
            if (view === 'edit' && revision && documentData.value.current !== revision) {
                const latest = await api('docs/page/' + slug);
                documentData.value.latestMarkdown = latest.markdown;
                documentData.value.current = latest.revision;
            }
        } else if (!notes && !sections && view !== 'create' && !overview) {
            let endpoint;
            if (view === 'history' && slug) endpoint = 'docs/page/' + slug + '/history?all=1';
            else if (view === 'changes' || review) endpoint = proposalPath;
            else if (view !== 'home') throw new Error(uiLabel('WikiPage45'));
            const list = view === 'home' ? await listDocuments(search, currentPage) : await api(endpoint + '&page=' + currentPage);
            rows.value = list.items;
            searchSections.value = list.sections || [];
            more.value = list.more;
        }
        if (disposed) return;
        if (documentData.value) emit('opened', { slug, title: documentData.value.title });
        document.title = uiLabel('WikiPage46', title.value);
    } catch (reason) {
        error.value = reason.message;
    } finally {
        loading.value = false;
    }
});
</script>

<template>
  <div ref="content" class="wiki-content">
    <WikiReveal :pending="pending" :lines="7" :label="uiLabel('WikiLayout1')">
      <section v-if="problem" class="wiki-card" role="alert">
        <h1>{{ uiLabel('WikiPage1') }}</h1><p>{{ problem }}</p><a href="/docs/">{{ uiLabel('WikiPage2') }}</a>
      </section>
      <section v-else-if="privateView && !session.user" class="wiki-card">
        <h1>{{ uiLabel('WikiPage3') }}</h1><p>{{ uiLabel('WikiPage4') }}</p>
        <button class="wiki-primary" @click="login">{{ uiLabel('WikiPage5') }}</button>
      </section>
      <section v-else-if="view === 'home'" class="wiki-index">
        <template v-if="search">
          <RouterLink to="/" :aria-current="null" class="wiki-back">{{ uiLabel('WikiPage6') }}</RouterLink>
          <h1>{{ uiLabel('WikiPage7') }}</h1>
          <p class="wiki-muted">{{ uiLabel('WikiPage8', search) }}</p>
        </template>
        <template v-else>
          <h1>{{ uiLabel('WikiPage9') }}</h1>
          <p>{{ uiLabel('WikiPage10') }}</p>
        </template>
        <section v-for="category in listing" :key="category.id">
          <h2 :id="'group-' + category.id" class="wiki-section-title"><WikiIcon :name="category.icon" />{{ category.title }}</h2>
          <div v-if="!category.total" class="wiki-empty-group">
            <small>{{ uiLabel('WikiPage11') }}</small>
            <RouterLink :to="newDocumentRoute(category.id)"><WikiIcon name="create" />{{ uiLabel('WikiNavigation10') }}</RouterLink>
          </div>
          <button v-else-if="!category.pages.length && directory.more" :disabled="directory.loading" @click="$emit('load')">
            {{ uiLabel('WikiNavigation11') }}
          </button>
          <RouterLink v-for="item in category.pages" :key="item.slug" class="wiki-entry" :to="docRoute(item.slug)" :aria-current="null">
            <div>
              <strong>{{ item.title }}</strong>
              <small>{{ hints.get(item.slug) || uiLabel('WikiPage12', time(item.created)) }}</small>
            </div>
            <WikiIcon name="arrow" />
          </RouterLink>
        </section>
        <p v-if="!listing.length" class="wiki-muted">{{ search ? uiLabel('WikiPage13') : uiLabel('WikiPage14') }}</p>
        <button v-if="overview && (directory.more || directory.error)" :disabled="directory.loading" class="wiki-load" @click="$emit('load')">
          {{ directory.error ? uiLabel('WikiPage15') : directory.loading ? uiLabel('WikiNavigation14') : uiLabel('WikiNavigation11') }}
        </button>
      </section>
      <section v-else-if="view === 'article' && documentData">
        <nav class="wiki-crumb" :aria-label="uiLabel('WikiPage16')">
          <RouterLink to="/" :aria-current="null">{{ uiLabel('WikiNavigation5') }}</RouterLink>
          <WikiIcon name="chevron" />
          <span><WikiIcon v-if="group" :name="group.icon" /> {{ group?.title || uiLabel('WikiPage17') }}</span>
        </nav>
        <h1>{{ documentData.title }}</h1>
        <div class="wiki-meta">
          <small v-if="body">{{ uiLabel('WikiPage18') }} {{ time(documentData.created) }}</small>
          <RouterLink v-if="body" :to="docRoute(slug, { view: 'history' })" :aria-current="null"><WikiIcon name="history" />{{ uiLabel('WikiNavigation17') }}</RouterLink>
          <button type="button" class="wiki-source-toggle" :aria-pressed="sourceView" @click="sourceView = !sourceView">
            <WikiIcon :name="sourceView ? 'guide' : 'code'" />{{ sourceView ? uiLabel('WikiPage19') : uiLabel('WikiPage20') }}
          </button>
          <RouterLink v-if="documentData.current === documentData.revision" :to="docRoute(slug, { view: 'edit' })" :aria-current="null">
            <WikiIcon name="edit" />{{ uiLabel('WikiNavigation15') }}
          </RouterLink>
          <RouterLink v-if="session.user?.admin && documentData.current === documentData.revision" :to="docRoute(slug, { view: 'move' })">
            <WikiIcon name="move" />{{ uiLabel('WikiNavigation18') }}
          </RouterLink>
        </div>
        <div v-if="documentData.current !== documentData.revision" class="wiki-status">
          {{ uiLabel('WikiPage21') }}<RouterLink :to="docRoute(slug)" :aria-current="null">{{ uiLabel('WikiPage22') }}</RouterLink>
          <RouterLink :to="docRoute(slug, { view: 'edit', revision: documentData.revision })" :aria-current="null">{{ uiLabel('WikiPage23') }}</RouterLink>
        </div>
        <WikiCode v-if="sourceView" :source="documentData.markdown" language="markdown" wrap />
        <WikiReading v-else-if="body" :source="body" :article="documentData" :session="session" />
        <WikiPeople v-if="body" :slug="slug" />
        <nav v-if="body && (neighbors.previous || neighbors.next)" class="wiki-neighbors" :aria-label="uiLabel('WikiPage24')">
          <RouterLink v-if="neighbors.previous" :to="docRoute(neighbors.previous.slug)" :aria-current="null">
            <small>{{ uiLabel('WikiPage25') }}</small>{{ neighbors.previous.title }}
          </RouterLink>
          <RouterLink v-if="neighbors.next" class="wiki-next" :to="docRoute(neighbors.next.slug)" :aria-current="null">
            <small>{{ uiLabel('WikiPage26') }}</small>{{ neighbors.next.title }}
          </RouterLink>
        </nav>
      </section>
      <WikiSections v-else-if="sections" :session="session" :review="view === 'section-review'"
        :sections="directory.sections" @reload="emit('reload')" />
      <WikiSectionMove v-else-if="view === 'move' && documentData" :article="documentData" :sections="directory.sections"
        :session="session" @reload="emit('reload')" />
      <WikiNotes v-else-if="notes" :session="session" :scope="view === 'note-review' ? 'review' : 'mine'" />
      <WikiEditor v-else-if="view === 'edit' || view === 'create' || selected"
        :session="session" :article="documentData" :change="selected" :review="review" :view="view" :sections="directory.sections" />
      <section v-else>
        <h1>{{ title }}</h1>
        <p v-if="view === 'history'"><RouterLink :to="docRoute(slug)" :aria-current="null">{{ uiLabel('WikiEditor26') }}</RouterLink></p>
        <p v-if="!rows.length" class="wiki-muted">{{ uiLabel('WikiPage27') }}</p>
        <a v-for="row in rows" :key="row.id || row.revision" class="wiki-card wiki-record"
          :href="row.id ? changeURL(row.id) : '/docs/?doc='+slug+'&revision='+row.revision">
          <strong>{{ row.title || row.summary || row.revision.slice(0,7) }}</strong>
          <span v-if="row.status" class="wiki-state">{{ states[row.status] }}</span>
          <span v-if="row.section" class="wiki-state">{{ sectionTitles.get(row.section) }}</span>
          <p v-if="row.id">{{ row.summary }}</p>
          <small>{{ row.author || row.authors?.join(' / ') }} - {{ time(row.created) }}</small>
        </a>
      </section>
      <div v-if="!notes && !sections && !selected && !problem && (currentPage > 1 || more)" class="wiki-actions">
        <RouterLink v-if="currentPage > 1" :to="pages(-1)" :aria-current="null">{{ uiLabel('WikiNotes28') }}</RouterLink>
        <span>{{ uiLabel('pagination7', currentPage) }}</span>
        <RouterLink v-if="more" :to="pages(1)" :aria-current="null">{{ uiLabel('WikiNotes31') }}</RouterLink>
      </div>
    </WikiReveal>
  </div>
  <WikiOutline v-if="reading && content && !sourceView" :key="listing.length" :content="content">
    <div class="wiki-resources">
      <a v-if="view === 'article'" :href="'/new?doc=' + slug"><WikiIcon name="community" />{{ uiLabel('WikiNavigation19') }}</a>
      <a v-else href="/"><WikiIcon name="community" />{{ uiLabel('WikiPage28') }}</a>
      <a :href="view === 'article' ? repository + '/edit/main/articles/' + slug + '.md' : repository"
        target="_blank" rel="noopener noreferrer"><WikiIcon name="external" />{{ view === 'article' ? uiLabel('WikiPage29') : uiLabel('WikiPage30') }}</a>
    </div>
  </WikiOutline>
</template>
