ARG BASE=ubuntu:24.04
FROM node:24-bookworm-slim AS docs
WORKDIR /site
COPY wiki/package.json wiki/package-lock.json ./
RUN npm ci --no-audit --no-fund --ignore-scripts
COPY wiki/site ./site
RUN npm run site
FROM ${BASE} AS runtime
RUN sed -i -E 's#http://(repo.huaweicloud.com|archive.ubuntu.com|security.ubuntu.com)/ubuntu#https://mirrors.tuna.tsinghua.edu.cn/ubuntu#g' /etc/apt/sources.list /etc/apt/sources.list.d/*.sources 2>/dev/null || true
RUN apt-get -o Acquire::Retries=3 update && DEBIAN_FRONTEND=noninteractive apt-get -y --no-install-recommends install php8.3-cli php8.3-fpm php8.3-curl php8.3-xml php8.3-gd php8.3-mbstring php8.3-zip php8.3-sqlite3 php8.3-intl php8.3-bcmath php8.3-mysql ca-certificates curl && apt-get clean && rm -rf /var/lib/apt/lists/*
WORKDIR /forum
RUN curl --fail --location --proto '=https' --proto-redir '=https' --retry 3 --max-time 180 https://github.com/flarum/installation-packages/releases/download/v2.1.0/flarum-v2.1.0-php8.3.tar.gz -o /tmp/flarum.tar.gz && echo 'a600066f026ef825c51799988637b77699b9301a02add6d4d2de2c9cce4fcebe  /tmp/flarum.tar.gz' | sha256sum -c - && tar -xzf /tmp/flarum.tar.gz --no-same-owner && rm /tmp/flarum.tar.gz && mv storage /initial-storage && mv public/assets /initial-assets && ln -s /data/storage storage && ln -s /data/assets public/assets && ln -s /data/config.php config.php
FROM runtime AS effects
RUN curl --fail --location --proto '=https' --proto-redir '=https' --retry 3 --max-time 60 https://registry.npmjs.org/ba-click-fx/-/ba-click-fx-1.3.15.tgz -o /tmp/effects.tgz && \
    echo '442cce8531b2f08f5ea5af044769f551b9d9efbe4a1c9f267dae4b33eb9c5d0fdd16815274cf5918271f3662833410e920e16b955b932fb6debe2fae331b49a5  /tmp/effects.tgz' | sha512sum -c - && \
    tar -xOf /tmp/effects.tgz package/dist/ba-click-fx.js > /tmp/ba-click-fx-1.3.15.js && \
    tar -xOf /tmp/effects.tgz package/LICENSE package/THIRD_PARTY_NOTICES.md > /tmp/EFFECT-LICENSES
FROM runtime
COPY app /opt/feedback
COPY --from=docs /site/site/.vuepress/dist /opt/feedback-docs
COPY --from=docs /site/node_modules/markdown-it/dist/browser/markdown-it.esm.min.mjs /opt/feedback/markdown-it-15.2.1.js
COPY --from=docs /site/node_modules/dompurify/dist/purify.es.mjs /opt/feedback/dompurify-3.5.2.js
COPY --from=effects /tmp/ba-click-fx-1.3.15.js /tmp/EFFECT-LICENSES /opt/feedback/
RUN chmod 0755 /opt/feedback && chmod 0644 /opt/feedback/*
USER 33:33
ENTRYPOINT ["php","/opt/feedback/start.php"]
