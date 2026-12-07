# QC-Reframe

Chrome MV3 extension (`browser-extension/`, WXT + React 19 + TypeScript) and its local Node bridge (`browser-extension/bridge/`). Commands are in `browser-extension/package.json`; the full regression is `.github/workflows/ci.yml`. Run tests through `npm test` (it loads the offline network guard) after `npm run build`.

Automated checks enforce most rules. These they cannot:

- Never make real reverse or image-generation model calls (they spend quota) unless the task explicitly asks; tests and preview use synthetic data.
- Fail explicitly: no silent fallback or automatic retry to another model, Agent, image channel or key.
- Accepted and historical tasks run on their frozen snapshot; old records missing a field keep their old meaning. Storage or protocol changes must handle old records and a service restart.
- Put a business rule in the module that owns it and test it through that module's interface; UI, routes and preview only adapt. Never mass-rename the `alchemy` / `qc-alchemy` / `ALCHEMY_*` identifiers.
- Write the failing test first, from the requirement: product behaviour as `user: Given … When … Then …`, including a failure path. Never weaken assertions, lengthen timeouts, skip tests or accept visual baselines to get green.
- Report evidence as it is: synthetic preview, real extension, real model and remote CI are different claims; built is not installed.
- Ignored files (`.local/`, `.output/`) are user data: no `git clean -fdx`, no killing processes you did not start, no real user data in fixtures.
- When docs or code contradict the user's request, say so; never change product behaviour silently.
- A step only the maintainer's Mac can run (real model calls, the installed extension, the local service, human visual review): list it as an unchecked item under `## 待本机验证` in the PR body and add the `needs-local-verify` label. On the Mac, `node agent-tool/local-verify.mjs` lists that backlog.
