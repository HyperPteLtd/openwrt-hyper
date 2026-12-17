-- The LuCI 18.06 controller's rpc() against LuCI's modules played here and a ubus command that
-- records what it was given: run by check.sh, which puts that command first on PATH.
local cjson = require "cjson"
local controller = assert(arg[1], "usage: rpc_test.lua controller.lua")
local record = assert(os.getenv("FAKE_UBUS_RECORD"))
local failures = 0

local request, written, ubus_calls, access = {}, nil, {}, true
package.loaded["luci.http"] = {
	getenv = function(name) return request.env[name] end,
	source = function()
		local body, at, past = request.body, 1, 0
		-- In pieces, as uhttpd hands them over, then empty ones as it does at the end.
		return function()
			if at > #body then
				past = past + 1
				assert(past < 100, "read past the end of the body")
				return ""
			end
			local piece = body:sub(at, at + 4095)
			at = at + 4096
			return piece
		end
	end,
	prepare_content = function(mime) assert(mime == "application/json") end,
	write = function(text) written = (written or "") .. text end,
}
package.loaded["luci.jsonc"] = {
	parse = function(text)
		local ok, value = pcall(cjson.decode, text)
		return ok and value or nil
	end,
}
package.loaded["luci.util"] = {
	ubus = function(object, method, data)
		ubus_calls[#ubus_calls + 1] = { object = object, method = method, data = data }
		return { access = access }
	end,
}
package.loaded["luci.dispatcher"] = { context = { authtoken = "token", authsession = "0123456789abcdef0123456789abcdef" } }

-- index(): the page in the menu and the call beside it, without a title.
local entries = {}
_G.entry = function(path, target, title, order)
	local node = { path = table.concat(path, "/"), target = target, title = title, order = order }
	entries[#entries + 1] = node
	return node
end
_G.template = function(name) return "template:" .. name end
_G.call = function(name) return "call:" .. name end
_G._ = function(text) return text end
dofile(controller)
local hyper = package.loaded["luci.controller.hyper"]
hyper.index()

local function check(name, ok, detail)
	if not ok then
		failures = failures + 1
		io.stderr:write("FAIL " .. name .. (detail and (": " .. detail) or "") .. "\n")
	end
end
check("page entry", entries[1] and entries[1].path == "admin/services/hyper" and entries[1].target == "template:hyper/router" and entries[1].title == "Hyper VPN")
check("call entry", entries[2] and entries[2].path == "admin/services/hyper/rpc" and entries[2].target == "call:rpc" and entries[2].title == nil)

local function run(body, opts)
	opts = opts or {}
	request = { body = body, env = { REQUEST_METHOD = opts.method or "POST", CONTENT_LENGTH = tostring(opts.length or #body) } }
	written, ubus_calls, access = nil, {}, opts.access ~= false
	os.remove(record)
	-- What the fake command answers, beside its record.
	local f = assert(io.open(record .. ".out", "w"))
	f:write(opts.out or "")
	f:close()
	f = assert(io.open(record .. ".status", "w"))
	f:write(tostring(opts.status or 0))
	f:close()
	hyper.rpc()
	local f2 = io.open(record, "r")
	local args = f2 and f2:read("*a")
	if f2 then f2:close() end
	assert(written, "no reply")
	return cjson.decode(written), args
end
local function body(method, params, token)
	return cjson.encode({ token = token or "token", method = method, params = params })
end

-- A call, its reply and the exact arguments ubus got: empty arrays and objects kept apart.
local params = '{"args":[],"policy":{},"text":"it\'s $(reboot) `id` \\"q\\""}'
local reply, args = run(body("save_rules", params), { out = '{\n\t"ok": true,\n\t"list": []\n}\n' })
check("reply frame", reply.jsonrpc == "2.0" and reply.result[1] == 0 and reply.result[2].ok == true, cjson.encode(reply))
check("empty array kept", written:find('"list": %[%]') ~= nil, written)
check("arguments", args == "-t\n30\ncall\nhyper\nsave_rules\n" .. params .. "\n", args)
check("session asked", ubus_calls[1] and ubus_calls[1].object == "session" and ubus_calls[1].method == "access" and
	ubus_calls[1].data["function"] == "save_rules" and ubus_calls[1].data.object == "hyper" and ubus_calls[1].data.scope == "ubus" and
	ubus_calls[1].data.ubus_rpc_session == "0123456789abcdef0123456789abcdef")

-- More than LuCI's 8 KiB form limit and uhttpd's 64 KiB for its ubus endpoint, within the
-- 128 KiB Linux allows one argument.
local big = '{"args":["' .. string.rep("x", 100000) .. '"]}'
reply, args = run(body("save_rules", big), { out = '{"saved":true}' })
check("large body", reply.result and reply.result[1] == 0 and args and #args > 100000, written)

-- Successful empty reply: status 0 alone, as uhttpd's ubus endpoint answers.
reply = run(body("cancel_tests", "{}"))
check("empty reply", #reply.result == 1 and reply.result[1] == 0, written)

-- ubus statuses.
reply = run(body("status", "{}"), { status = 6 })
check("status 6", #reply.result == 1 and reply.result[1] == 6, written)
reply = run(body("status", "{}"), { status = 4 })
check("object not found", reply.error and reply.error.code == -32000 and reply.error.message == "Object not found", written)

-- Refusals: no ubus call is made.
local function refused(name, code, b, opts)
	local r, a = run(b, opts)
	check(name, r.error and r.error.code == code and a == nil, written)
end
refused("token", -32002, body("status", "{}", "other"))
refused("missing token", -32002, cjson.encode({ method = "status", params = "{}" }))
refused("method", -32602, body("status;reboot", "{}"))
refused("method case", -32602, body("Status", "{}"))
refused("array params", -32602, body("status", "[]"))
refused("object params", -32602, cjson.encode({ token = "token", method = "status", params = {} }))
refused("bad params", -32602, body("status", "{nope"))
refused("access", -32002, body("status", "{}"), { access = false })
refused("get", -32600, body("status", "{}"), { method = "GET" })
refused("no length", -32600, body("status", "{}"), { length = 0 })
refused("short body", -32700, body("status", "{}"), { length = 4000 })
refused("not json", -32700, "<html>")

if failures > 0 then
	os.exit(1)
end
print("LuCI 18.06 rpc(): every check passed")
