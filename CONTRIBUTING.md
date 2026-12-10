# Contributing to SpotMyRep

Thanks for your interest in contributing to **SpotMyRep**! The highest-impact way to contribute is adding new declarative **Exercise Plugins** (such as Back Squat, Bench Press, Pull-Up, Bent-Over Row, or Deadlift) or improving biomechanics accuracy and browser UX.

## Local Development Setup

Requirements: **Node.js 24+** and **pnpm 10.33.0**.

```bash
git clone https://github.com/panyanyany/SpotMyRep.git
cd SpotMyRep
pnpm install
pnpm run setup:models
pnpm dev
```

No `.env` or credentials are required on a personal computer—`pnpm dev` automatically runs in local no-login mode on `http://localhost:5173/dashboard`.

## Adding a New Exercise Plugin

SpotMyRep uses a declarative plugin registry under `src/core/exercises/`:

1. Review `src/core/exercises/types.ts` (`ExercisePlugin` interface) and an existing implementation such as `src/core/exercises/rdl.ts` or `src/core/exercises/overhead-press.ts`.
2. Create `src/core/exercises/<your-exercise>.ts` implementing:
   - `supportedViews`: declare only views that have real biomechanical rules (e.g. `['side']` or `['front', 'side']`).
   - `analyzeView`: pure TypeScript rep segmentation (use dual-threshold hysteresis to avoid double-counting plateaus), joint/bar-path/lumbar rules, proportional Blue Ghost frame generation, and `hasValidReps` / `overallScore: null` honesty for 0-rep clips.
   - `fuseViews`: data-driven multi-view summary, comparison table, and coaching cues derived directly from measured rep rules.
   - `generateDemoFrames`: deterministic synthetic fallback frames for unit tests and offline fallback.
3. Register your plugin in `src/core/exercises/registry.ts`.
4. Add unit tests in `tests/unit/biomechanics.test.ts` covering:
   - Valid reps & expected variant detection
   - 0-rep static clip honesty (`overallScore === null`)
   - Defective form frames verifying that `fuseViews` flags errors dynamically (no hardcoded pass verdicts)

## Verification Before Opening a PR

Run the full check suite locally before submitting:

```bash
pnpm lint && pnpm check && pnpm test && pnpm build
```

## Guidelines

- Keep everything **pure Node.js + TypeScript** (zero Python, zero external database dependencies).
- Keep user video processing **100% local in the browser**—never send raw user videos to remote servers.
- Do not commit `.env`, API keys, or binary models under `public/models/` (gitignored).
- Use clear English commit messages (Conventional Commits style preferred, e.g. `feat(exercise): add barbell back squat plugin`).
