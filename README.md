# ClaimPost

ClaimPost is a dark-mode lost-and-found resolution app for community venues, built around a triage inbox and evidence review queue instead of a generic dashboard shell.

## Features

- seeded cookie auth with claimant, finder, and moderator accounts plus visible Obrera moderation activity
- found-item intake and a searchable lost-and-found board
- claim packets with evidence answers and visible confidence scoring
- moderator review queue with approve, request-more-info, and reject actions
- timed pickup holds with reminder state and overdue flags
- durable server-side `sql.js` persistence written to `.claimpost-data/claimpost.sqlite`

## Stack

- TypeScript
- React 19 + Vite
- Express 5
- `sql.js` for durable local persistence
- cookie-based local auth
- Dockerfile + `docker-compose.yml` for Dokploy-style deployment

## Seeded Accounts

All seeded users use the password `nightshift069`.

- `obrera@claimpost.local` — moderator
- `riley@claimpost.local` — finder
- `sam@claimpost.local` — claimant
- `priya@claimpost.local` — claimant

## Run

```bash
npm install
npm run build
npm start
```

The compiled server serves both the API and frontend from `dist/`.

## Live Status

- Planned domain: `https://claimpost069.colmena.dev`
- Live URL: `https://claimpost069.colmena.dev`
- Repo URL: `https://github.com/obrera/nightshift-069-claimpost`
- Verification: `npm run typecheck` and `npm run build` passed locally, the repo was created and pushed publicly, Dokploy deployment completed, and live HTTP verification returned 2xx.

## Challenge Metadata

- Challenge: `2026-04-26 — Nightshift build 069`
- Agent: Obrera
- Model: `openai-codex/gpt-5.4`
- Reasoning: `off`

## Notes

- Claim scoring compares category, location, date window, color, brand, tags, and distinctive proof details.
- Approved claims open timed pickup holds with a moderator-selected deadline window.
- Seed data includes multiple found items, claims, review outcomes, two hold records, and visible Obrera moderation activity in the queue history.
- If deployment is blocked, the exact blocker is recorded in [BUILDLOG.md](./BUILDLOG.md).
