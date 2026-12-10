<div align="center">

# SpotMyRep

**Local-first, pure Node.js + TypeScript gym form biomechanics analyzer** — zero Python, zero database, zero video upload.

[![CI](https://github.com/panyanyany/SpotMyRep/actions/workflows/ci.yml/badge.svg)](https://github.com/panyanyany/SpotMyRep/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-24%2B-339933.svg)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-Strict-3178C6.svg)](https://www.typescriptlang.org/)

[English](README.md) · [简体中文](README.zh-CN.md)

<br />

![SpotMyRep Live Biomechanics Telemetry Cockpit](docs/assets/demo.gif)

*Live in-browser 33-landmark pose tracking, side-view segmentation lumbar curve, proportional Blue Ghost overlay, real physical units (`cm`, `m/s`, `W`), and per-rep telemetry — running 100% locally.*

</div>

---

## Why SpotMyRep?

- **100% Local & Private**: Runs `@mediapipe/tasks-vision` (WASM + WebGL2 GPU with automatic CPU fallback) directly inside your browser. Your training videos **never leave your device**.
- **Pure Node.js + TypeScript**: No Python, no Conda, no FFmpeg binary, no database. Works identically on macOS, Windows, and Linux.
- **Real Biomechanics & Self-Calibration**: Enter your height, body weight, and load to auto-calibrate `px/cm` and compute bar velocity (`m/s`), set velocity loss (`%`), de Leva (1996) mechanical power (`W`), and millimeter-level lumbar arch delta (`mm` / `%`) via real side-view body segmentation masks.
- **Proportional Blue Ghost & Valid Technique Variants**: Detects legitimate coaching variants (e.g. Variant A vs Variant B press depth, hamstring-bias vs glute-bias RDL) without unfair penalties and animates a proportional Blue Ghost synced to your body dimensions.
- **Long-Video Clip Trimmer**: Uploading a clip longer than 45s automatically opens a zero-dependency in-browser range trimmer with adaptive FPS sampling (`20 / 15 / 12 fps`) and automatic 4K CPU downscaling.
- **Export Annotated MP4 & Multi-Page A4 PDF**: Export `1080×1566` vertical HUD videos directly from the browser via WebCodecs + `mp4-muxer` (with `MediaRecorder` fallback), or print crisp vector A4 multi-view coaching reports.
- **Declarative Exercise Plugin Architecture**: Ships with **Standing Dumbbell Overhead Press** (front + side fusion) and **Romanian Deadlift (RDL)** (side view) plus 9 built-in sample clips across **Home Living Room**, **Commercial Gym**, and **Studio** scenes.

---

## Quick Start (Zero Login on Personal Computers)

Requirements: **Node.js 24+** and **pnpm 10.33.0**.

```bash
git clone https://github.com/panyanyany/SpotMyRep.git
cd SpotMyRep
pnpm install
pnpm run setup:models
pnpm dev
```

Open **`http://localhost:5173/dashboard`** (or **`http://localhost:5173/zh/dashboard`** for Simplified Chinese):

- **Instant Demo**: Loads built-in **Home**, **Gym**, and **Studio** sample clips with pre-extracted MediaPipe pose & lumbar mask sidecars so you can explore the cockpit, Blue Ghost, MP4 export, and PDF report immediately.
- **Analyze Your Own Clips**: Click **Front Clip / Side Clip**, drag & drop a video anywhere on the page, or press `Ctrl/⌘+V` to paste a video file.
- **No Credentials Locally**: When running `pnpm dev` without `.env` (or with `HOST_KIND=personal-computer` on loopback), SpotMyRep automatically starts in zero-login local mode.

---

## Multi-Page A4 Coaching Report

<p align="center">
  <img src="docs/assets/report-preview.png" alt="SpotMyRep Multi-Page Printable A4 Technique Report" width="820" />
</p>

- Fuses front and side views into a single print-ready report with representative Blue Ghost keyframes, a data-driven comparison table, prioritized form fixes, and per-rep velocity trend charts.
- Includes reserved server endpoints (`GET /api/coach/status`, `POST /api/coach/analyze`) defaulting to an offline deterministic coach—ready to plug in BYOK LLMs (OpenAI, Anthropic, Gemini, Ollama) later.

---

## Built-In Sample Clips (Zero Copyright Risk)

All 9 built-in sample videos under `public/samples/` (Home Living Room, Commercial Gym, and Studio scenes for Overhead Press and RDL) are **AI-generated synthetic demonstration clips** with pre-computed MediaPipe landmark and lumbar mask sidecars (`.poses.json`). No real-person portrait rights or third-party footage copyrights are involved.

---

## Extending with New Exercise Plugins

Exercise plugins live under [`src/core/exercises/`](src/core/exercises/) and register in [`src/core/exercises/registry.ts`](src/core/exercises/registry.ts). Implementing the [`ExercisePlugin`](src/core/exercises/types.ts) interface automatically wires your exercise into:

- Real-time dark telemetry cockpit & vertical range/lumbar gauges
- Proportional Blue Ghost overlay & collision-free callout chips
- `1080×1566` annotated MP4 export
- Multi-page printable A4 PDF report

See [CONTRIBUTING.md](CONTRIBUTING.md) for the step-by-step plugin checklist (Squat, Bench Press, Pull-Up, and Row PRs are very welcome!).

---

## Common Scripts

| Command | Description |
| --- | --- |
| `pnpm dev` | Start Vite client + Hono API server together (zero-login local mode when no `.env`) |
| `pnpm run setup:models` | Sync MediaPipe WASM runtime and download `pose_landmarker_full.task` to `public/models/` (pass `-- --heavy` for heavy variant) |
| `pnpm build` | Build frontend (`dist/client`) and single-process Node server (`dist/server/main.mjs`) |
| `pnpm start` | Start production single-process server loading `.env` |
| `pnpm lint` / `pnpm check` / `pnpm test` | Run ESLint, strict TypeScript typecheck, and Vitest unit suite |
| `pnpm run doctor` | Audit environment configuration and `SESSION_SECRET` strength (zero secret echo) |
| `pnpm hash-password` | Generate `scrypt` password hashes for VPS deployment |
| `pnpm nginx:generate` | Generate hardened single-domain NGINX reverse proxy config |

---

## Self-Hosting on a VPS (Optional)

When deployed on a VPS (`HOST_KIND=development-vps` or `production-vps`), SpotMyRep enforces **fail-closed HMAC-SHA256 signed `HttpOnly` Cookie authentication**, same-origin CSRF checks, login rate limiting, and optional full-site lock (`AUTH_REQUIRE_ALL=true`). See [devdocs/operations.md](devdocs/operations.md) and [devdocs/env.md](devdocs/env.md) for PM2 and NGINX templates.

---

## Credits & Disclaimer

- **Inspiration**: Inspired by Marta Byczek (`@bynia_m`)'s biomechanics telemetry HUD and coaching report showcase.
- **Disclaimer**: SpotMyRep is an open-source training feedback tool for educational and self-coaching purposes only. It is **not** a medical device or a substitute for a qualified strength coach or physical therapist.

## License

[MIT](LICENSE) © 2026 panyanyany
