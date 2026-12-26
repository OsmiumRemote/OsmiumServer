import { defineClientConfig } from 'vuepress/client';
import WikiLayout from './WikiLayout.vue';

export default defineClientConfig({
    enhance({ app }) {
        app.component('WikiLayout', WikiLayout);
    }
});
