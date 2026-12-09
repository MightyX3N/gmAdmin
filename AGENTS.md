# AGENTS.md

Instructions for AI coding assistants working in this repository.

- Read [`docs/ai.md`](docs/ai.md) first: what gmAdmin is, how it works, where things are, how to make recipes, extensions and game support, and how to build and test.
- The skill in [`skills/gmadmin/SKILL.md`](skills/gmadmin/SKILL.md) is the short checklist version.
- Build: `npm install && npm run build`. Image: `docker build -t ghcr.io/mightyx3n/gmadmin:latest .`, run with `docker compose up -d`.
- Test on the real image, end to end, as a real user. Check phone and desktop layouts.
- The approved mockup decides the UI. No hardcoding. Fix existing code instead of rewriting it. Plain words in the UI.
- Don't commit or push unless asked.
- Update `docs/ai.md` (and the other docs) when you change how something works.
