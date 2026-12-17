# Hyper for OpenWrt

[![CI](https://github.com/HyperPteLtd/openwrt-hyper/actions/workflows/ci.yml/badge.svg)](https://github.com/HyperPteLtd/openwrt-hyper/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/HyperPteLtd/openwrt-hyper)](https://github.com/HyperPteLtd/openwrt-hyper/releases/latest)

在 LuCI 中登录 Hyper VPN，为接入路由器的设备统一管理代理与 DNS。界面与 Hyper VPN 2.0 macOS 客户端一致，跟随 LuCI 主题显示浅色或深色

- 邮箱验证码登录，登录后自动同步线路和分流规则；会员套餐、消息、每日签到、邀请好友和账户设备都在插件里
- 智能分流与全局代理，DNS 保护（可只保护 DNS），区域绕过，按设备选择代理或直连，每台设备的当天流量
- 全球线路：收藏、最近使用、搜索、测速和自动选择最快的线路
- 工具箱：DNS 服务器、规则管理（服务下发的规则可按需停用）、网络诊断、局域网设备、连接与日志、路由器设置
- 常用设置自动选好：自动选择 TProxy 或 TUN，支持 fw4、fw3 和 IPv6，识别旁路由，防火墙规则被清掉后自动恢复
- 内核与插件分开更新：首次连接前自动下载内核，支持全部协议；故障时自动回退直连，支持检查更新与自动更新

## 安装

需要 LuCI，18.06 及以后的版本都可以（Lean 的 LEDE 等用旧版 LuCI 的固件也能用）。推荐 fw4；fw3（如 Lean 的 LEDE）上路由器自身流量、Fake-IP 和地区分流不可用。安装包只依赖固件自带的组件，固件缺少的模块（如 TProxy、TUN）由插件的环境检查列出，并给出安装命令。先查看路由器信息：

```sh
cat /etc/openwrt_release
```

按 `DISTRIB_RELEASE` 选择格式，按 `DISTRIB_ARCH` 匹配文件名中的架构。支持的架构见[开发指南](docs/development.md#支持的架构)

| OpenWrt | 包管理器 | 下载文件 |
| --- | --- | --- |
| 23.05 / 24.10，以及其他用 opkg 的固件 | opkg | `23.05-24.10_luci-app-hyper_<版本>_<架构>.ipk` |
| 25.12 | apk | `25.12+_luci-app-hyper-<版本>-<架构>.apk` |

从 [GitHub Releases](https://github.com/HyperPteLtd/openwrt-hyper/releases/latest) 下载对应的一个安装包，上传到 `/tmp`，然后通过 SSH 安装

**OpenWrt 23.05 / 24.10**

```sh
opkg install /tmp/23.05-24.10_luci-app-hyper_*.ipk
```

**OpenWrt 25.12**

```sh
apk add --no-network --allow-untrusted /tmp/25.12+_luci-app-hyper-*.apk
```

APK 未由固件信任的仓库签名，因此安装时需要 `--allow-untrusted`

内核完整支持所有协议，解压后约 60–80 MB（视架构而定）。插件首次启动时自动下载最新正式版，优先放在闪存，闪存不够时放在内存（需要 512 MB 内存），重启后重新下载。开机时网络未就绪导致下载失败的，每 10 分钟重试一次。在概览的「更新」卡片中可以检查内核更新、切换存储位置

### 从 0.x 升级

直接安装新版本即可，旧版本内置的更新也会安装它。升级时先停止旧服务并释放网络接管，首次启动时迁移开关、局域网接口、运行模式、设备设置、自定义直连/代理关键词和关闭的分流规则，保留登录状态

## 使用

1. 在 LuCI 打开 **服务 → Hyper VPN**，点侧边栏底部的 **登录或注册**，用邮箱验证码登录，线路和分流规则会自动同步
2. 在 **连接** 选择智能或全局模式并连接；首次连接前路由器会自动下载内核
3. 在 **全球线路** 选择线路和测速，在 **工具箱** 配置 DNS、管理规则、诊断网络、设置每台设备和路由器，在 **偏好设置** 调整故障回退、开机自动连接和自动更新

服务地址自动获取，无需填写。设置修改后立即生效。界面语言跟随路由器的 LuCI 语言（**系统 → 系统 → 语言**），支持中文和英文

## 开发与许可证

构建、测试、打包与发布见[开发指南](docs/development.md)

[提交 Issue](https://github.com/HyperPteLtd/openwrt-hyper/issues) 时请提供固件版本、架构、插件版本和复现步骤，并遮盖账号、令牌等敏感信息

插件采用 [GPL-3.0-or-later](LICENSE)，内核的来源见[开发指南](docs/development.md#内核)
