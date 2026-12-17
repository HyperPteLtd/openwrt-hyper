-- LuCI 18.06 and 19.07 (Lean's LEDE and its forks among them) read Lua controllers only: no
-- menu.d and no JavaScript views. The package installs this controller there alone, as
-- /usr/lib/lua/luci/controller/hyper.lua, with the page view/hyper/router.htm. The page loads
-- the same interface as later LuCI and calls the service through rpc() below.
module("luci.controller.hyper", package.seeall)

function index()
	entry({"admin", "services", "hyper"}, template("hyper/router"), _("Hyper VPN"), 55)
	-- No title: never in the menu.
	entry({"admin", "services", "hyper", "rpc"}, call("rpc"))
end

-- What uhttpd's ubus endpoint does for later LuCI, which these firmwares often leave unset
-- (uhttpd's ubus_prefix): ask rpcd whether the LuCI session may call the method, then call it.
-- The reply is the endpoint's JSON-RPC frame. The ubus command converts JSON as the endpoint
-- does, which libubus-lua does not: it keeps empty arrays and objects apart.
function rpc()
	local http = require "luci.http"
	local jsonc = require "luci.jsonc"
	local util = require "luci.util"
	local context = require("luci.dispatcher").context

	local function frame(text)
		http.prepare_content("application/json")
		http.write('{"jsonrpc":"2.0","id":1,' .. text .. '}')
	end
	local function fail(code, message)
		frame(string.format('"error":{"code":%d,"message":"%s"}', code, message))
	end

	if http.getenv("REQUEST_METHOD") ~= "POST" then
		return fail(-32600, "Invalid request")
	end
	-- From the request's source: http.content() keeps 8 KiB only. ubus takes the parameters as
	-- one argument, which Linux allows 128 KiB: twice what uhttpd's endpoint accepts.
	local size = tonumber(http.getenv("CONTENT_LENGTH") or "")
	if not size or size < 1 or size > 262144 then
		return fail(-32600, "Invalid request")
	end
	local source, parts, total = http.source(), {}, 0
	while total < size do
		-- uhttpd's source gives an empty piece, not nil, when the client stops short.
		local chunk = source()
		if not chunk or chunk == "" then break end
		total = total + #chunk
		parts[#parts + 1] = chunk
	end
	local request = total == size and jsonc.parse(table.concat(parts))
	if type(request) ~= "table" then
		return fail(-32700, "Parse error")
	end
	-- The page's token: another site's page cannot read it.
	if not context.authtoken or request.token ~= context.authtoken then
		return fail(-32002, "Access denied")
	end
	local method, params = request.method, request.params
	if type(method) ~= "string" or not method:match("^[a-z_]+$") or type(params) ~= "string" or
	   not params:match("^%s*{") or params:find("%z") or type(jsonc.parse(params)) ~= "table" then
		return fail(-32602, "Invalid params")
	end
	local access = util.ubus("session", "access", {
		ubus_rpc_session = context.authsession, scope = "ubus", object = "hyper", ["function"] = method
	})
	if type(access) ~= "table" or access.access ~= true then
		return fail(-32002, "Access denied")
	end
	local quoted = "'" .. params:gsub("'", "'\\''") .. "'"
	local pipe = io.popen("ubus -t 30 call hyper " .. method .. " " .. quoted .. " 2>/dev/null; printf '\\n%s' $?")
	local out = pipe and pipe:read("*a") or ""
	if pipe then pipe:close() end
	local data, status = out:match("^(.-)\n?(%d+)$")
	status = tonumber(status)
	if not status then
		return fail(-32603, "Internal error")
	end
	-- As the endpoint names an object it cannot find.
	if status == 4 then
		return fail(-32000, "Object not found")
	end
	if status ~= 0 or not data:match("^%s*{") then
		return frame(string.format('"result":[%d]', status))
	end
	frame('"result":[0,' .. data .. ']')
end
