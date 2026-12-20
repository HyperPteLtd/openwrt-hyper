# 开发指南

[返回 README](../README.md)

## 代码结构

| 目录 | 内容 |
| --- | --- |
| `cmd/hyperd/` | 路由器管理进程：rpcd 对象 `hyper`、启停与接管、后台任务、定时同步与更新、0.x 设置迁移 |
| `cmd/hyper-kernel`、`hyper-net`、`hyper-subscription` | 由 hyperd 调用的子命令：内核安装与校验、网络辅助、账户与订阅 |
| `internal/` | 各模块：`router`（配置生成与接管）、`kernel`（内核存储与事务）、`subscription` 与 `hypersync`（Hyper 账户订阅）、`account`、`links`（分享链接转换）、`release`（发布命名） |
| `files/` | 装入软件包的文件：init 脚本、网络接管脚本、rpcd 插件与 ACL、LuCI 页面（`www/luci-static/resources/hyper/`）、随包规则集 |
| `packaging/openwrt/` | SDK 打包、安装钩子、插件自更新、内核获取与安装测试 |
| `scripts/` | 内核锁定文件 `core.lock`、LuCI 检查、发布版本脚本、真机/容器验证工具 |

所有命令从仓库根目录执行。Go 版本见 `go.mod`；hyperd 只面向 Linux，Go 测试需在 Linux 主机、虚拟机或容器中运行

## 测试

```sh
go test -race ./...
node scripts/check-luci.mjs
```

`check-luci.mjs` 按浏览器加载的方式检查 LuCI 页面：`view/` 下为 LuCI 求值的函数体，其余为 ES 模块，并确认相对导入存在。页面就是 LuCI 原生 JavaScript，没有构建步骤。它同时用 [i18n.mjs](../scripts/qualification/ui/i18n.mjs) 检查英文：页面上的每段文字都写成 `t('中文')`（带参数时 `t('当前 {version}', { version })`，同一中文在不同处英文不同时用 `tc('上下文', '中文')`），[en.js](../files/www/luci-static/resources/hyper/en.js) 以中文为键给出英文（随 `{n}` 变化的英文写成 `[单数, 复数]`）；缺英文、多余的键或 `t()` 之外的中文都会失败（注释和正则表达式除外）。语言由 [i18n.js](../files/www/luci-static/resources/hyper/i18n.js) 按 LuCI 的语言决定，账户接口的服务端文字按同一语言请求。`cmd/hyperd` 的 `TestEmittedCodesReadInChinese` 读取 Go 源码，hyperd 报出的错误码或任务名在页面没有中文时失败

页面在浏览器中的检查需要 Playwright（`npm install playwright` 与 `npx playwright install chromium`）：

```sh
HYPER_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs node scripts/qualification/ui/check.mjs
```

它用 [fixture.js](../scripts/qualification/ui/fixture.js) 扮演已登录（及未登录）的路由器和 Hyper 服务，逐页以中文和英文、深色和浅色打开，页面报错、页面无法加载、出现 null 或英文页面出现界面自身的中文时失败，并检查设置弹窗的五个标签、邀请、账户菜单、邮箱验证码登录、签到和手机宽度；截图保存在 `build/ui-check`。没有 Playwright 自带的浏览器时，`HYPER_BROWSER_CHANNEL=chrome` 改用已安装的 Chrome

修改页面时可以在本机预览，不需要路由器：

```sh
node scripts/qualification/ui/serve.mjs 4173
```

打开 `http://127.0.0.1:4173/`，地址后加 `?lang=en`、`?light`、`?signedout` 查看英文、浅色和未登录时的样子。`/luci18` 是 LuCI 18.06 的页面：渲染软件包的模板，每次调用经 HTTP 发给扮演 Lua 控制器的接口（[luci18.mjs](../scripts/qualification/ui/luci18.mjs)），`check.mjs` 也逐页检查它

LuCI 18.06 控制器的 `rpc()` 用 Lua 5.1 和 lua-cjson 测试（CI 同样运行），假的 `ubus` 记录收到的参数：

```sh
LUA=lua5.1 sh scripts/qualification/luci-lua/check.sh
```

界面按 Hyper VPN 2.0 macOS 设计稿实现：配色和字号取自 hyper-desktop 的 DESIGN.md（[hyper.css](../files/www/luci-static/resources/hyper/hyper.css) 把通用样式的颜色换成 Hyper 的，并给出侧边栏和各页），图标由 hyper-desktop 的 `ui/hyper/icons` 生成 [art.js](../files/www/luci-static/resources/hyper/art.js)，图片在 `hyper/img`（已压缩，合计约 520 KB）

安装测试和实验室脚本需要不依赖账户的订阅：设置 `HYPER_FIXTURE_DIR`（路由器上从不设置）后，`fixture` 类型的订阅从 `<目录>/<订阅 ID>.yaml` 读取；由 `/etc/init.d/hyper start` 启动时，init 脚本会把调用者的这个变量传给服务

CI 还以 root 在独立网络命名空间里运行 core.lock 固定的内核（`internal/control`、`internal/router` 的真实内核测试），用 shellcheck 检查路由器脚本，并在官方 OpenWrt rootfs 容器中安装软件包（[install-test.sh](../packaging/openwrt/install-test.sh)）：离线安装、LuCI 与 rpcd 调用、daemon 首次启动下载并选用内核、插件自更新的各项校验、从最新正式版升级以及卸载

## 路由器运行结构

procd 运行 `hyperd serve` 与 `hyperd guard`。rpcd 插件 `/usr/libexec/rpcd/hyper` 把调用交给 serve。设置在 `/etc/config/hyper` 的 `hyper.main`，设备标识在 `hyper.account.device_id`；路由意图（模式、设备与自定义规则）在 `/etc/hyper/private/intent.json`，登录会话在 `/etc/hyper/session`，订阅在 `/etc/hyper/sources`

- `hyper-subscription` 用设备会话从 `/v1/public/user/subscribe` 获取有效订阅令牌，通过 `/v1/common/site/config` 中的 `subscribe.subscribe_path` 确定同站下发路径，旧部署默认使用 `/api/subscribe`。下发返回 403 时重新读取令牌并更换临时密钥重试一次。
- 路由器从加密配置或分享链接生成一个 Hyper 选择组，另用登录会话读取分流规则目录。同步按间隔或每天定时（`update_hours`、`update_at`）。首次同步失败时可在「全球线路」重试。缺少订阅令牌时可在该页重新登录。
- 重新登录或协议更换后，若原来选中的节点已从 Hyper 订阅中消失，智能和全局模式分别回到各自的默认线路。同步成功后才清理失效的选择。自定义策略组、设备策略和规则显式引用的目标缺失时仍会阻止更新。
- 网络接管由 `files/usr/libexec/hyper/network` 完成，TProxy 或 TUN 按防火墙自动选择；仅 DNS 保护（`dns_only`）只接管 DNS
- `router_self` 决定路由器自身流量是否经过内核；关闭时 DNS 保护返回真实地址
- 插件每天检查一次新版本（`auto_check`），`auto_update` 开启时自动安装。安装在独立会话中运行，输出写入 `/var/run/hyper/plugin-update.*`，服务重启不会中断包管理器

### 从 0.x 升级

本版本与上游一样只依赖 libc、luci-base、procd 和 busybox，因此 0.x 离线更新无需新依赖。0.x 及 1.1.1 之前声明的依赖（fw4 的 TProxy 模块、TUN 驱动、ip-full 等）升级后保留：opkg 看新包的 Recommends，apk 由插件的更新程序在同一次安装中保留。新包的 preinst 停止 0.x 服务并释放它的接管。`/etc/config/hyper` 是 conffile，升级后仍是 0.x 的分区；hyperd 首次启动时（[legacy.go](../cmd/hyperd/legacy.go)）把它们迁移为 `hyper.main` 和路由意图，自定义关键词名单变为自定义规则，关闭的分流规则在登录状态下交给账户订阅，然后删除 0.x 的文件。会话和设备标识不变

## 内核

路由器自己下载内核，与插件分开更新。[core.lock](../scripts/core.lock) 的 `CORE_REPO` 和 `CORE_LINE` 在构建时写入 hyperd（`internal/kernel` 的 `Repository`、`ReleaseLine`）：只认该发布线的正式版（`<line>-vX.Y.Z`），以版本号 `vX.Y.Z` 记录和显示。每次下载都按原发布的 SHA-256 校验，GitHub 不可达时改用加速地址

首次启动时 hyperd 下载最新正式版：优先放闪存，空间不足时放内存，重启后重新下载；路由器已开启（例如从 0.x 升级）时下载后直接选用。没有内核的路由器（开机时 WAN 未就绪、离线安装）每 10 分钟重试一次。「工具箱 · 路由器设置」可检查更新、更新到新版本和切换存储位置

早期版本（2026 年 11 月的 1.0.0）随包安装的内核（记录中没有仓库、按版本命名）继续有效，放在内存的会从对应发布重新下载

`CORE_TAG` 与 `CORE_SHA256` 固定测试用的内核：CI 在回环上运行它，[fetch-core.sh](../packaging/openwrt/fetch-core.sh) 下载并校验。更新时修改 `CORE_TAG` 以及该发布 sha256sums 中各架构的 `CORE_SHA256` 行

## 支持的架构

每个正式版为两种固件格式各提供 14 个包架构：

| 架构类别 | 包架构 |
| --- | --- |
| ARM64 | `aarch64_cortex-a53`、`aarch64_cortex-a72`、`aarch64_generic` |
| ARMv7 | `arm_cortex-a7_neon-vfpv4`、`arm_cortex-a9_vfpv3-d16`、`arm_cortex-a15_neon-vfpv4` |
| ARMv5 / v6 | `arm_arm926ej-s`、`arm_arm1176jzf-s_vfp` |
| x86 | `x86_64`、`i386_pentium4` |
| MIPS | `mips_24kc`、`mipsel_24kc` |
| LoongArch | `loongarch64_generic` |
| RISC-V | `riscv64_riscv64`（23.05 / 24.10）、`riscv64_generic`（25.12） |

包架构必须匹配路由器的 `DISTRIB_ARCH`。CPU 档位映射见 [runtime-abi](../packaging/openwrt/runtime-abi)

## 打包

本地打包需要能运行 Linux x86_64 容器的 Docker 与 buildx：

```sh
HYPER_PACKAGE_ARCH=aarch64_cortex-a53 sh packaging/openwrt/build.sh 24.10.8 x86_64 1.0.0 dist/feed
```

`build.sh` 编译 hyperd，在对应版本的官方 SDK 中生成 IPK（24.10）或 APK（25.12）。软件包内容是预编译程序，任一架构的 SDK 都可为所有架构打包，CI 用 x86_64 SDK。`HYPER_FEED_MODE=test` 同时生成 0.0.0 升级测试包；[release-names.sh](../packaging/openwrt/release-names.sh) 把输出改为发布文件名

## 版本与发布

发布文件名沿用 0.x：`23.05-24.10_luci-app-hyper_<版本>_<架构>.ipk`、`25.12+_luci-app-hyper-<版本>-<架构>.apk` 和 `sha256sums`，路由器的更新程序与 0.x 的都按此查找

`main` 提交按 Conventional Commits 决定下一版本：`fix:`、`perf:`、`refactor:` 递增 Patch，`feat:` 递增 Minor，`BREAKING CHANGE:` / `feat!:` 递增 Major，其余只运行 CI。维护者也可推送 `vX.Y.Z` 标签指定版本。全部测试通过后才创建 GitHub Release；发布前确认构建提交仍是 `main` 最新提交，见 [check-target.sh](../scripts/release/check-target.sh)

## 许可证与来源

- 插件采用 [GPL-3.0-or-later](../LICENSE)
- 内核为 mihomo（GPL-3.0-or-later），路由器从 [core.lock](../scripts/core.lock) 的 `CORE_REPO` 发布下载，插件不分发内核
- hyperd 链接的 Go 模块许可证由 `hyper-release licenses` 收集并随包安装

报告问题时不要提交登录凭据、订阅链接或未经脱敏的用户数据

## 发往 Hyper 服务器的请求头

账户 API 请求使用 `HyperVPN/<插件版本> (OpenWrt; <OpenWrt 版本>; <架构>) mihomo/<内核版本>`，并带 `Accept-Language`、`X-Device-Platform: Linux`、百分号编码的 `X-Device-Name` 和 `X-Device-Model`。插件版本由 build-runtime.sh 写入，内核版本读自内核状态文件，尚未安装时为 0。`Login-Type: device` 用于登录和注册。下发时沿用产品和内核标识，省略设备头和登录 JWT。旧版按国家读取的分享链接使用 `luci-app-hyper (OpenWrt)`。

[订阅回归测试](../internal/cli/subscriptioncli/hyper_test.go) 的 `TestNaiveDelivery` 覆盖令牌轮换、加密 mihomo 配置和 Base64 分享链接，检查 HTTPS 与 QUIC 两种 Naive 节点都出现在 LuCI 的选择组。完整配置直接保留代理字段。分享链接由内置的 `internal/links` 解析，参考 `openweir/subconv v1.2.5` 的 Naive 选项，没有新增运行时依赖。协议可用性以当前内核的实际探测结果为准。

## 与上游同步

代码来自上游 [openweir/openwrt](https://github.com/openweir/openwrt)，统一改名为 hyper 后在这里独立维护。当前代码对应上游 `50c29a7`（v1.6.2）。仓库历史从 1.0.0 重新开始，与上游没有共同的提交，同步时自己构造合并基准：

```sh
git -C <上游仓库> archive 50c29a7 | tar -x -C /tmp/base
git -C <上游仓库> archive <新的上游提交> | tar -x -C /tmp/next
for d in /tmp/base /tmp/next; do (cd $d && rm -rf .github README.md README.zh-CN.md packaging/openwrt/README.md docs); node scripts/upstream/rename.mjs $d; done
git diff --no-index /tmp/base /tmp/next > /tmp/upstream.patch   # 去掉路径前缀后 git apply -3
```

[rename.mjs](../scripts/upstream/rename.mjs) 把上游的 openweir 换成 hyper，模块和仓库换成本仓库，内核（openweir/mihomo）和 subconv 保留原名。应用补丁时保留 Hyper 账户相关的改动（外部订阅导入不要），并把这里的 `50c29a7` 改成新的上游提交
