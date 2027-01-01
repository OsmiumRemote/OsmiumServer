if ($http_sec_websocket_protocol ~* "osmium-storage-v2") { return 403; }
proxy_http_version 1.1;
proxy_set_header Host $osmium_api_host;
proxy_set_header X-Forwarded-Host $server_name;
proxy_set_header X-Forwarded-Proto https;
proxy_set_header X-Osmium-Peer-IP $remote_addr;
proxy_set_header X-Helper "";
proxy_set_header X-Osmium-Edge "";
proxy_set_header X-Osmium-Edge-Address "";
proxy_set_header Upgrade $osmium_api_upgrade;
proxy_set_header Connection $osmium_api_connection;
proxy_connect_timeout 5s;
proxy_read_timeout 180s;
proxy_send_timeout 120s;
proxy_buffering off;
proxy_cache off;
gzip off;
location = / {
    if ($request_method !~ ^(GET|HEAD)$) { return 405; }
    if ($osmium_api_upgrade = "") { rewrite ^ /health last; }
    proxy_pass http://127.0.0.1:49468;
}
location = /ws {
    if ($osmium_api_upgrade = "") { return 404; }
    proxy_pass http://127.0.0.1:49468;
}
location = /internal/community-relay {
    client_max_body_size 256k;
    proxy_request_buffering off;
    proxy_pass http://127.0.0.1:49468;
}
location ^~ /internal/ { return 404; }
location ^~ /release {
    if ($uri !~ ^/release(/|/workspace)?$) { return 404; }
    if ($request_method !~ ^(GET|HEAD)$) { return 404; }
    return 302 https://update-management.osmium.org.cn$uri;
}
location / { proxy_pass http://127.0.0.1:49468; }
