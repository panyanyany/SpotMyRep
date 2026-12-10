<div align="center">

# SpotMyRep

**开源、纯 Node.js + TypeScript 的本地健身动作生物力学分析工作台** — 零 Python、零数据库、视频永不上传。

[![CI](https://github.com/panyanyany/SpotMyRep/actions/workflows/ci.yml/badge.svg)](https://github.com/panyanyany/SpotMyRep/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-24%2B-339933.svg)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-Strict-3178C6.svg)](https://www.typescriptlang.org/)

[English](README.md) · [简体中文](README.zh-CN.md)

<br />

![SpotMyRep 实时生物力学遥测驾驶舱演示](docs/assets/demo.gif)

*浏览器本地 33 关键点姿态追踪、侧面分割掩码腰椎曲线、等比例蓝色标准幽灵、真实物理量（`cm`、`m/s`、`W`）与逐次遥测评分 — 全程 100% 本地运行。*

</div>

---

## 核心特性

- **100% 本地隐私安全**：在浏览器端直接通过官方 `@mediapipe/tasks-vision`（WASM + WebGL2 GPU，支持自动 CPU 回退）提取姿态与人体分割掩码，**训练视频绝不上传任何服务器**。
- **纯 Node.js + TypeScript**：零 Python、零 Conda、零外部 FFmpeg、零数据库，在 macOS / Windows / Linux 上开箱一致运行。
- **零硬件身高自校准与真实物理量**：输入身高、体重与负重，自动标定 `px/cm`，实时输出位移（`cm`）、速度（`m/s`）、组内速度衰减（`%`）、de Leva (1996) 机械功率（`W`）以及毫米级腰椎弧度变化（`mm` / `%`）。
- **等比例蓝色标准幽灵与合法变体识别**：自动识别合理技术变体（如过头推举变体 A/B、RDL 腘绳肌/臀部偏重）不误扣分，并按你的肢体比例生成同步运动的蓝色标准幽灵。
- **超长视频纯浏览器选段裁剪**：上传超过 45 秒的长录像自动弹出本地选段裁剪窗（零转码），自动跳过开头架手机与准备时间；配套自适应采样帧率（`20 / 15 / 12 fps`）与 4K CPU 推理等比缩放。
- **一键导出标注 MP4 与多页 A4 PDF 报告**：通过 WebCodecs + `mp4-muxer`（自动回退 `MediaRecorder`）直接合成 `1080×1566` 竖版带完整 HUD 遥测视频，并支持一键打印输出多页矢量 A4 报告。
- **声明式动作插件架构**：内置**站姿哑铃过头推举（正/侧双视角融合）**与**罗马尼亚硬拉（RDL）**双插件，随库附带**居家客厅 / 真实健身房 / 影棚标准**三套共 9 段示例视频。

---

## 本地快速开始（个人电脑免登录）

前提：**Node.js 24+** 与 **pnpm 10.33.0**。

```bash
git clone https://github.com/panyanyany/SpotMyRep.git
cd SpotMyRep
pnpm install
pnpm run setup:models
pnpm dev
```

打开浏览器访问 **`http://localhost:5173/zh/dashboard`**（英文界面 `http://localhost:5173/dashboard`）：

- **开箱即用**：首次进入自动加载内置的「居家客厅 / 真实健身房 / 影棚标准」示例视频（附预先提取的真实 MediaPipe 关键点与腰椎掩码边车数据），无需等待即可体验驾驶舱、蓝色幽灵、MP4 导出与 PDF 报告。
- **分析自己的录像**：点击「上传正面 / 上传侧面」，或直接将视频拖入页面，或按 `Ctrl/⌘+V` 粘贴视频即可在本地解析。
- **个人电脑免登录**：无 `.env` 运行 `pnpm dev`（或 `HOST_KIND=personal-computer` 回环开发）时自动启用免登录本地模式，无需配置账号密码。

---

## 多页 A4 打印级技术报告

<p align="center">
  <img src="docs/assets/report-preview.png" alt="SpotMyRep 多页 A4 生物力学技术报告预览" width="820" />
</p>

- 自动融合正面与侧面视角，输出带蓝色幽灵关键帧快照、双视角实测对比表、优先级改进建议与逐次速度衰减曲线的可打印报告。
- 预留服务端教练接口（`GET /api/coach/status`、`POST /api/coach/analyze`），默认内置离线确定性教练，后续可无缝接入 OpenAI / Anthropic / Gemini / Ollama 等 BYOK 大模型。

---

## 内置示例视频说明（无版权风险）

仓库 `public/samples/` 下的 9 段内置示例视频（覆盖居家客厅、真实健身房与影棚场景）均为 **AI 生成的合成演示素材**，并附带真实 MediaPipe 提取的 `.poses.json` 边车数据，不涉及真人肖像权或第三方视频版权问题。

---

## 扩展新的动作插件

动作插件位于 [`src/core/exercises/`](src/core/exercises/)，统一注册在 [`src/core/exercises/registry.ts`](src/core/exercises/registry.ts)。实现 [`ExercisePlugin`](src/core/exercises/types.ts) 接口后，即可自动复用：

- 实时深色遥测驾驶舱与垂直区间/腰椎仪表
- 等比例蓝色标准幽灵与防碰撞浮签
- `1080×1566` 竖版标注 MP4 导出
- 多页可打印 A4 PDF 报告

详细步骤与 PR 规范见 [CONTRIBUTING.md](CONTRIBUTING.md)（欢迎贡献深蹲、卧推、引体向上、划船等动作插件！）。

---

## 常用脚本

| 命令 | 说明 |
| --- | --- |
| `pnpm dev` | 同时启动前端 Vite 与后端 Hono 服务（本机无 `.env` 自动进入免登录模式） |
| `pnpm run setup:models` | 同步 MediaPipe WASM 运行时并下载 `pose_landmarker_full.task` 至 `public/models/`（传 `-- --heavy` 下载高精度版） |
| `pnpm build` | 构建前端（`dist/client`）与单进程后端（`dist/server/main.mjs`） |
| `pnpm start` | 加载 `.env` 并启动生产单进程服务 |
| `pnpm lint` / `pnpm check` / `pnpm test` | 运行 ESLint、TypeScript 严格类型检查与 Vitest 单元测试 |
| `pnpm run doctor` | 体检环境变量完整性与 `SESSION_SECRET` 强度（零密钥回显） |
| `pnpm hash-password` | 生成用于 VPS 部署的 `scrypt` 密码哈希 |
| `pnpm nginx:generate` | 生成单域名安全 NGINX 反向代理配置 |

---

## VPS 自托管（可选）

部署到 VPS（`HOST_KIND=development-vps` 或 `production-vps`）时，自动强制 fail-closed 校验并启用 HMAC-SHA256 签名 `HttpOnly` Cookie 鉴权、同源 CSRF 防护、登录限流及可选全站锁（`AUTH_REQUIRE_ALL=true`）。详见 [运行维护文档](devdocs/operations.md) 与 [环境变量说明](devdocs/env.md)。

---

## 致谢与免责声明

- **灵感致谢**：界面交互与生物力学报告设计致敬 Marta Byczek（`@bynia_m`）的动作分析演示。
- **免责声明**：SpotMyRep 仅用于个人训练动作观察与技术学习参考，不构成医疗诊断或专业运动康复建议。

## 开源协议

[MIT](LICENSE) © 2026 panyanyany
