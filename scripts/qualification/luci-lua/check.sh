#!/bin/sh
# The LuCI 18.06 controller's rpc() (files/usr/share/hyper/luci-lua) under Lua 5.1 with lua-cjson,
# a ubus command first on PATH that records its arguments: LUA=lua5.1 sh check.sh
set -eu
here=$(CDPATH='' cd -- "$(dirname "$0")" && pwd)
root=$(CDPATH='' cd -- "$here/../../.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cat > "$tmp/ubus" <<'UBUS'
#!/bin/sh
printf '%s\n' "$@" > "$FAKE_UBUS_RECORD"
cat "$FAKE_UBUS_RECORD.out"
exit "$(cat "$FAKE_UBUS_RECORD.status")"
UBUS
chmod 755 "$tmp/ubus"
PATH="$tmp:$PATH" FAKE_UBUS_RECORD="$tmp/record" "${LUA:-lua5.1}" "$here/rpc_test.lua" "$root/files/usr/share/hyper/luci-lua/controller.lua"
