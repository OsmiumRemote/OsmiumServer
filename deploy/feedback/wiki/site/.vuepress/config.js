import { defineUserConfig } from 'vuepress';
import { viteBundler } from '@vuepress/bundler-vite';
import { hopeTheme } from 'vuepress-theme-hope';

export default defineUserConfig({
    base: '/docs/',
    lang: 'zh-CN',
    title: 'Osmium文档',
    description: '查阅远控指南、参与文档编写，并关联反馈社区中的问题。',
    head: [['script', { src: '/osmium-ui.js', 'data-site': 'wiki' }], ['link', { rel: 'icon', href: '/logo.png' }], ['link', { rel: 'stylesheet', href: '/blueaka.css?v=2' }]],
    bundler: viteBundler({
        viteOptions: {
            ssr: { noExternal: [/^@vuepress\//] },
            worker: { format: 'es', rolldownOptions: { output: { charset: 'ascii' } } }
        }
    }),
    theme: hopeTheme({
        hostname: 'https://feedback.osmium.org.cn',
        logo: '/logo.png',
        focus: false,
        navbarAutoHide: 'none',
        navbarLayout: {
            start: ['Brand'],
            center: ['Links'],
            end: ['Language', 'Repo', 'WikiEffects', 'Outlook', 'Search']
        },
        navbar: [
            { text: '文档首页', link: '/' },
            { text: '反馈社区', link: 'https://feedback.osmium.org.cn/', target: '_self' },
            { text: 'GitHub', link: 'https://github.com/OsmiumRemote/OsmiumDocs' }
        ],
        sidebar: false,
        breadcrumb: false,
        editLink: false,
        lastUpdated: false,
        contributors: false,
        pageInfo: false,
        toc: false,
        print: false,
        fullscreen: false,
        externalLinkIcon: false,
        plugins: { git: false, seo: false, sitemap: false },
        footer: [
            '<span data-powered-by>基于<a href="https://vuejs.press/zh/" target="_blank" rel="noopener noreferrer">VuePress</a>和<a href="https://theme-hope.vuejs.press/zh/" target="_blank" rel="noopener noreferrer">Theme Hope</a>运行</span>',
            '<a href="https://beian.miit.gov.cn/" target="_blank" rel="noopener noreferrer">吉ICP备2026012278号-2</a>'
        ].join(''),
        displayFooter: true,
        copyright: false
    })
});
