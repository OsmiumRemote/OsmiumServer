import { defineClientConfig } from 'vuepress/client';
import WikiLayout from './WikiLayout.vue';
import WikiEffects from './WikiEffects.vue';

export default defineClientConfig({
    enhance({ app }) {
        app.component('WikiLayout', WikiLayout);
        app.component('WikiEffects', WikiEffects);
    }
});
