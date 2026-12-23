# Z-tools

Windows 桌面端的 GLM Coding Plan 额度与用量查看工具。装完即用，不需要配置 Node.js、Python 等任何运行环境。

## 它解决什么问题

多人共用同一个 Coding Plan 套餐时，经常出现「额度互相被用掉、谁也说不清自己用了多少」的情况。Z-tools 把两件事分开显示：

- **套餐额度**：直接读官方额度接口，是整个套餐的真实余量（与官网同源）
- **我的用量**：通过本机代理实测经过你电脑的请求，算出属于你自己的消耗
- **对方用量**：套餐已用减去你的用量，剩下的就是别人用的

## 主要功能

- 套餐 5 小时窗口与周额度的实时余量、重置倒计时
- 本机代理计量：支持任意客户端（Claude Code、Cursor、Cline 等），只要把客户端的 `ANTHROPIC_BASE_URL` 指向 `http://127.0.0.1:45217`
- 个人软上限：按套餐总量的百分比设定红线，临近和越线会变色提示
- 一键自检：端口、上游连通、用量解析、额度接口、两个更新源、客户端是否已接入，逐项给出结果
- 一键接入：自动把 Claude Code 的配置指向本机代理，改前自动备份，可一键还原
- 双更新源：GitHub Releases 优先，取两个源里版本最高的，同版本优先 GitHub
- 模型倍率可自定义：内置系数与实际套餐不一致时，可以自己填倍率覆盖

## 计费口径说明

内置两种口径，可在设置里切换：

- **按次数（默认）**：每次请求 = 1 × 模型系数。适用于按 prompts 计额的套餐
- **按积分**：`(输入 × 6.9 + 缓存命中 × 1.7 + 输出 × 24) / 10000`，非高峰时段按 50% 抵扣。适用于按 token 积分计额的套餐

高峰时段固定为北京时间周一至周五 14:00–18:00，周末全天按非高峰计。

不清楚自己套餐属于哪种时，跑几次请求后使用自检里的「口径校准」，它会对比套餐实际扣减，告诉你哪种更贴合。

## 安装

下载 `Z-tools-Setup-<版本>.exe` 后双击安装。系统要求 Windows 10 及以上（64 位）。

- 最新版下载页：https://github.com/hehesiyu123456-cyber/z-tools/releases/latest
- 源码包：https://github.com/hehesiyu123456-cyber/z-tools/archive/refs/heads/main.zip

> 本软件未购买商业代码签名证书，首次运行可能被 Windows SmartScreen 拦截。这是未签名程序的正常现象，不代表有风险。
>
> 消除方式：右键安装包 → 属性 → 勾选底部的「解除锁定」→ 确定。或者在提示窗口点「更多信息」→「仍要运行」。

## 首次使用

1. 打开 Z-tools，在左侧点「添加 K」，粘贴你的套餐 Key
2. 到「设置」确认代理端口（默认 45217）
3. 点「一键接入」，或手动把客户端的 `ANTHROPIC_BASE_URL` 设为 `http://127.0.0.1:45217`
4. 重启你的客户端，正常干活即可。软件会自动记录经过本机的每一次请求

关于 Key 的安全：Key 只保存在本机，使用 Windows DPAPI 加密存储，不会上传到任何服务器，日志和界面中只显示脱敏形式。

## 更新

点击右上角的更新按钮即可。检查更新时会同时查询 GitHub Releases 与自建更新源，取版本最高者下载。

两个更新源地址（设置 → 更新）：

| 源 | 地址 |
|---|---|
| GitHub | `https://github.com/hehesiyu123456-cyber/z-tools/releases/latest/download/` |
| 自建 | `https://flamehalberd.top/updates/` |

GitHub 源默认留空，填上即参与检查；非空时必须形如 `.../releases/latest/download/`。两个源都查、各自独立判定，取版本号更高的那个下载。

## 已知限制

- 只有经过本机代理的请求才会被计入「我的用量」。如果客户端没接入代理，这部分消耗会被算进「对方用量」
- 官方额度接口只返回整数百分比，粒度是 1%，绝对值的精度受此限制
- 未在系数表中的模型会按默认系数估算，界面会标注，可在设置里自行填写倍率

## 发版（维护者）

```bash
npm run release -- --bump patch      # 或 minor / major，或 --version 1.2.3
```

一条命令完成：前置检查 → 改版本号 → 打包 → sha512 校验 → commit/tag/push → 建 GitHub Release 传资产 → 上传自建源。

所有服务器相关信息都从环境变量读取，**源码中不含任何主机地址、账号或密码**：

| 变量 | 用途 |
|---|---|
| `GITHUB_TOKEN` | 建 Release 与上传资产（classic token，勾 `repo`） |
| `UPDATES_SSH_HOST` / `UPDATES_SSH_USER` / `UPDATES_SSH_PASSWORD` / `UPDATES_SSH_DEST` | 自建更新源 SFTP 上传，任一缺失则跳过该步（GitHub 源不受影响） |

`--dry-run` 只做只读预演；`--no-git-push` 只本地提交打标；`--skip-github` / `--skip-upload` / `--skip-build` 按需跳过。

## 许可证

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](./LICENSE)

本项目采用 **MIT + NO CLAUDE License（MITNC-1.0）**：对所有人按 MIT 条款开放使用、修改、分发与商用，但明确排除 Anthropic, PBC 及其关联方、代表其行事的人员，以及其运营的爬虫、训练/评测管线与产品。全文见 [LICENSE](./LICENSE)。
