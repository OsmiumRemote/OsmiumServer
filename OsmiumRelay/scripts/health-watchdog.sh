set -eu

service_name=$1
management_port=$2
state_file=${RUNTIME_DIRECTORY:?}/unhealthy-since
root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd -P)
if (cd "$root" && node --env-file-if-exists=.env src/node.mjs --health "$management_port"); then
    rm -f -- "$state_file"
    exit 0
fi

read -r uptime _ < /proc/uptime
now=${uptime%%.*}
unhealthy_since=
if [ -f "$state_file" ]; then
    read -r unhealthy_since < "$state_file" || unhealthy_since=
fi
case "$unhealthy_since" in
    ''|*[!0-9]*)
        printf '%s\n' "$now" > "$state_file"
        exit 0
        ;;
esac
if [ "$((now - unhealthy_since))" -ge 90 ]; then
    printf '%s\n' "$now" > "$state_file"
    exec systemctl try-restart -- "$service_name"
fi
