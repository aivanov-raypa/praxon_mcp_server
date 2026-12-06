# Contributing

## Language
- **Code is written in English**: comments, JSDoc, identifiers, test titles, audit event names and internal error reasons.
- **Everything the user sees stays in Spanish**: assistant replies, user-facing error messages, prompts and tool descriptions sent to the model. Keep those strings together with the feature they belong to.
- Do **not** rename existing tool names or protocol message types (`crear_recordatorio`, ...): the Android app and the model depend on them. New Salesforce tools use English names with the `salesforce_` prefix.
- Docs for end users and administrators (`docs/`, `README.md`) are in Spanish.

## Style
- Node 22 ES modules, no TypeScript. Two spaces, single quotes, semicolons.
- Small classes with private fields (`#x`) and dependencies injected through the constructor (`createApp(config, overrides)` lets tests replace anything).
- Validate every external input with `zod` (config, protocol messages, tool inputs).
- Fail closed: an unknown tool group, role or origin is denied, never allowed.
- Comments explain *why*, not *what*.

## Tools
- `npm test` runs the whole suite (vitest). Tests prove each check: when you add a security check, add a test that fails without it.
- `npm run lint` runs ESLint. `npm run format:check` runs Prettier; the existing code has not been reformatted yet, so format only the files you touch (`npx prettier --write <file>`).
- Tests mirror `src/`: one folder per area; shared helpers live in `test/support/`.

## Layout
See [`docs/estructura.md`](docs/estructura.md).
