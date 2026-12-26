import { defineClientConfig } from 'vuepress/client';
import WikiPage from './WikiPage.vue';

export default defineClientConfig({
    enhance({ app }) {
        app.component('WikiPage', WikiPage);
    }
});
