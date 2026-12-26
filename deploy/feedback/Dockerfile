ARG BASE=ubuntu:24.04
FROM ${BASE} AS runtime
RUN sed -i -E 's#http://(repo.huaweicloud.com|archive.ubuntu.com|security.ubuntu.com)/ubuntu#https://mirrors.tuna.tsinghua.edu.cn/ubuntu#g' /etc/apt/sources.list /etc/apt/sources.list.d/*.sources 2>/dev/null || true
RUN apt-get -o Acquire::Retries=3 update && DEBIAN_FRONTEND=noninteractive apt-get -y --no-install-recommends install php8.3-cli php8.3-fpm php8.3-curl php8.3-xml php8.3-gd php8.3-mbstring php8.3-zip php8.3-sqlite3 php8.3-intl php8.3-bcmath php8.3-mysql ca-certificates curl && apt-get clean && rm -rf /var/lib/apt/lists/*
WORKDIR /forum
RUN curl --fail --location --proto '=https' --proto-redir '=https' --retry 3 --max-time 180 https://github.com/flarum/installation-packages/releases/download/v2.1.0/flarum-v2.1.0-php8.3.tar.gz -o /tmp/flarum.tar.gz && echo 'a600066f026ef825c51799988637b77699b9301a02add6d4d2de2c9cce4fcebe  /tmp/flarum.tar.gz' | sha256sum -c - && tar -xzf /tmp/flarum.tar.gz --no-same-owner && rm /tmp/flarum.tar.gz && mv storage /initial-storage && mv public/assets /initial-assets && ln -s /data/storage storage && ln -s /data/assets public/assets && ln -s /data/config.php config.php
FROM runtime
COPY app /opt/feedback
RUN chmod 0755 /opt/feedback && chmod 0644 /opt/feedback/*
USER 33:33
ENTRYPOINT ["php","/opt/feedback/start.php"]
