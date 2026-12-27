<script setup>
defineProps({ name: { type: String, required: true } });

const paths = {
    section: 'M3 6a2 2 0 0 1 2-2h5l2.3 3H19a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM12 10.5v6M9 13.5h6',
    move: 'M3 6a2 2 0 0 1 2-2h5l2.3 3H19a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Zm5 7.5h8m-3-3 3 3-3 3',
    desktop: 'M4 4h16a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm8 13v4m-4 0h8',
    phone: 'M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Zm3 3h2m-2 14h2',
    network: 'M2 8a15.5 15.5 0 0 1 20 0M5 11.5a11 11 0 0 1 14 0M8.5 15a5.5 5.5 0 0 1 7 0M13 19a1 1 0 1 1-2 0 1 1 0 1 1 2 0Z',
    server: 'M5 3h14a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm0 11h14a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2ZM7 6.5h.1m0 11H7',
    cloud: 'M6 19a4.5 4.5 0 0 1-.6-8.9A7 7 0 0 1 19 9.5 4.9 4.9 0 0 1 18 19Z',
    shield: 'm12 2 8 3v6c0 5.8-4.3 9.3-8 11-3.7-1.7-8-5.2-8-11V5Zm-3.4 9.8 2.4 2.4 4.7-4.8',
    key: 'M14 14a6 6 0 1 0-4-4L2.5 17.5V22H7v-3h3v-2l3-3ZM17 7h.01',
    keyboard: 'M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 12h.01M10 12h.01M14 12h.01M18 12h.01M8 15.3h8',
    gamepad: 'M8 6h8c3 0 4 2.3 5 6.8l.8 4c.6 3-2.6 4.3-4.3 2.1L15 16H9l-2.5 2.9c-1.7 2.2-4.9.9-4.3-2.1l.8-4C4 8.3 5 6 8 6Zm-1 3v4m-2-2h4m6 .8h.01M18 10h.01',
    audio: 'M3 14v-2a9 9 0 0 1 18 0v2M3 14a2 2 0 0 1 2-2h2v8H5a2 2 0 0 1-2-2Zm18 0a2 2 0 0 0-2-2h-2v8h2a2 2 0 0 0 2-2Z',
    settings: 'M3 6h4m4 0h10M3 12h10m4 0h4M3 18h4m4 0h10M11 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0Zm6 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0Zm-6 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z',
    terminal: 'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm2 5 3 3-3 3m6 0h4',
    tools: 'M21 7a6 6 0 0 1-7.5 7L7 20.5A2.5 2.5 0 0 1 3.5 17l6.5-6.5A6 6 0 0 1 17 3l-4 4 4 4Z',
    note: 'M4 3h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-9l-6 4v-4H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM7 8h10M7 12h6',
    bulb: 'M9 17h6c0-4 4-4 4-9A7 7 0 0 0 5 8c0 5 4 5 4 9Zm1 3h4m-3 2h2M9.5 9.5 12 12l2.5-2.5M12 12v5',
    locate: 'M9 3H5a2 2 0 0 0-2 2v4m12-6h4a2 2 0 0 1 2 2v4m0 6v4a2 2 0 0 1-2 2h-4m-6 0H5a2 2 0 0 1-2-2v-4M7 10h10m-10 4h7',
    code: 'm7 7-5 5 5 5m10-10 5 5-5 5m-3-13-4 16',
    wrap: 'M3 5h18M3 10h13a4 4 0 0 1 0 8h-5m3-3-3 3 3 3M3 16h4',
    copy: 'M9 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2ZM3 16V4a2 2 0 0 1 2-2h10',
    link: 'M10 13a5 5 0 0 0 7.1 0l3-3A5 5 0 0 0 13 2.9l-1.7 1.7M14 11a5 5 0 0 0-7.1 0l-3 3A5 5 0 0 0 11 21.1l1.7-1.7',
    check: 'm4 12 5 5L20 6',
    menu: 'M3 5h18M3 12h18M3 19h18',
    outline: 'M3 5h1m4 0h13M3 12h1m4 0h13M3 19h1m4 0h13',
    close: 'm6 6 12 12M18 6 6 18',
    search: 'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0ZM16 16l5 5',
    home: 'm3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1Z',
    guide: 'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14',
    community: 'M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-6 4v-4a2 2 0 0 1-1-2V6a2 2 0 0 1 2-2ZM7 9h10M7 13h6',
    more: 'M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z',
    create: 'M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Zm0 0v6h6M9 14h6m-3-3v6',
    history: 'M3 5v5h5M3 10a9 9 0 1 1 1 7M12 7v6l3 2',
    review: 'M4 5a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1ZM8 12l3 3 6-6',
    user: 'M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4 21a8 6 0 0 1 16 0',
    logout: 'M10 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5M9 12h12m-5-5 5 5-5 5',
    arrow: 'M5 12h14m-6-6 6 6-6 6',
    chevron: 'm9 6 6 6-6 6',
    external: 'M14 3h7v7M21 3 10 14M9 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4',
    edit: 'M14 5l5 5m-2-8 5 5L8 21l-6 1 1-6Z'
};
</script>

<template>
  <svg class="wiki-icon" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor"
    stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" aria-hidden="true">
    <g v-if="name === 'ellipsis'" fill="currentColor" stroke="none">
      <circle v-for="x in [5,12,19]" :key="x" :cx="x" cy="12" r="2" />
    </g>
    <path v-else :d="paths[name]" />
  </svg>
</template>
