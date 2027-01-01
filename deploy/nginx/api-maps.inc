map "$http_upgrade:$uri" $osmium_api_upgrade {
    default "";
    ~*^websocket:/(ws|internal/community-relay)?$ websocket;
}
map $osmium_api_upgrade $osmium_api_connection {
    default "";
    websocket upgrade;
}
map "$osmium_api_upgrade:$uri" $osmium_api_host {
    default $server_name;
    "websocket:/" api.osmiumremote.org;
    "websocket:/ws" api.osmiumremote.org;
}
