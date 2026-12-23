# AGENTS.md

## Scope

Optional Pi package that applies role-based Rule policies from Pi-extensible-workflows (piewf) to `pi-rules` through its session filter contract v1. Read [README.md](README.md) before changing user-facing behavior. The contract itself is specified in the `pi-rules` repository (`specs/pi-rules.md`, "Session Filter Contract").

## Project structure

- `extensions/pi-rules-piewf/index.ts` — child-side extension: reads delivered settings, registers the single filter, fails closed.
- `extensions/pi-rules-piewf/policy.ts` — policy format, validation, selectors (piewf's public `./utils` matcher).
- `extensions/pi-rules-piewf/delivery.ts` — in-process, external-process and session-record delivery of effective settings.
- `extensions/pi-rules-piewf/host.ts` — piewf registration: settings validator and the launch check.
- `extensions/pi-rules-piewf/*.test.ts`, `test-support.ts` — offline tests (faux provider, local OpenAI-compatible stub, real `pi` and `piewf` processes).
- `docs/architecture.d2` — diagram.

## Rules

- Public contracts only: piewf's documented extension API and settings delivery, Pi's public extension API and event bus. No private imports, no process-global state for the filter, no separate settings file.
- Never let an active policy fall back to an unrestricted catalog.
- Tests must be isolated (`sandbox()` in `test-support.ts`), offline and run with explicit finite timeouts.
- New files under `extensions/` need an exception in `.gitignore`.
