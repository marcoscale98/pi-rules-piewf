# pi-rules-piewf

**Different agents, different Rules.**

An optional companion to [`pi-rules`](https://github.com/marcoscale98/pi-rules). It lets [Pi-extensible-workflows](https://github.com/vekexasia/pi-extensible-workflows) (piewf) decide which Rules each workflow agent, nested agent and standalone subagent sees. A researcher can get your environment guidance without the developer's commit instructions, and you do not have to switch `pi-rules` off to get there.

Your own Pi session and every ordinary Pi session stay exactly as they are. Rules guide the model, they are not access control.

> **Read this first.** If `pi-rules-piewf` is **not installed** (or is excluded from an agent's extensions), piewf happily accepts the `pi-rules-piewf` settings and `pi-rules` cannot tell: **every normally applicable Rule stays eligible**. Nothing warns you. Install the package everywhere the policy should apply, and check [Troubleshooting](#troubleshooting).

## Install

**Prerequisites:** [`pi-rules`](https://github.com/marcoscale98/pi-rules) 1.0.0 or newer, piewf, Node.js 22.19 or newer, Git and npm.

```sh
pi install https://github.com/marcoscale98/pi-rules
# Optional, with a compatible piewf installation:
pi install https://github.com/marcoscale98/pi-rules-piewf
```

To follow the default branch, install without a ref and run `pi update --extensions` to update. To pin, add a ref (`pi install git:github.com/marcoscale98/pi-rules-piewf@<tag-or-commit>`): `pi update` never moves a pinned ref, so change it by installing the new ref. No release tag exists yet; tags will be created when a release is published. The two packages update independently. They need to share a **filter contract version** (both 1.0.0 releases speak v1), not matching package versions.

Install and enable it in the Pi session that launches agents **and** make sure agents load it. A policy cannot enable an extension that an agent's resource selection excludes. If you narrow an agent's `extensions` (role frontmatter, workflow settings or call options), keep both `pi-rules` and `pi-rules-piewf` selected, or the launch fails with an explanation.

## Configure a policy

The policy lives in piewf's normal `extensionSettings`, under the `pi-rules-piewf` namespace:

- global: `~/.pi/agent/pi-extensible-workflows/settings.json`
- trusted project: `<project>/.pi/pi-extensible-workflows/settings.json`
- a role: `extensionSettings` in the role's frontmatter

Baseline for every agent:

```json
{
  "extensionSettings": {
    "pi-rules-piewf": {
      "rules": ["!*", "environment-linux.md", "pi-context.md"]
    }
  }
}
```

A `developer` role that adds the contribution guidelines (for example `~/.pi/agent/pi-ext-roles/roles/developer.md`, with [`@piewf/pi-ext-roles`](https://github.com/vekexasia/pi-ext-roles) enabled):

```yaml
---
description: Implements changes
extensionSettings:
  pi-rules-piewf:
    rules:
      - "!*"
      - environment-linux.md
      - pi-context.md
      - github-contribution-guidelines.md
---
```

The developer repeats both baseline Rules on purpose: **settings replace, selector lists do not concatenate.**

### How selectors work

Selectors are piewf's own resource selectors, matched against the **normalized relative identity** of each Rule (its path under the Rules directory, with directories and `.md`, for example `git/commit.md`), not an absolute path or a bare file name. Every discovered Rule starts enabled. Entries are evaluated in order: a `!` entry removes matches, a later positive entry re-enables them. `*` and `!*` cover every Rule, nested ones included. The order of your selectors never changes the order in which Rules activate.

| `rules` | Eligible Rules |
| --- | --- |
| `[]` or `["*"]` | All |
| `["git.md"]` | All (a positive selector alone does not restrict anything) |
| `["!*"]` | None |
| `["!git/**"]` | All except the `git` group |
| `["!*", "git/**", "!git/private.md"]` | Only the `git` group, minus the private Rule |

A selector that matches nothing, for example after you renamed a Rule, is not an error. It simply never undoes earlier entries: `["!*", "missing.md"]` selects nothing.

The policy only narrows what `pi-rules` already discovered. Trust checks, source precedence and collision resolution happen first (a filtered winner never reveals a lower-priority Rule with the same name), and `os`, `models` and `paths` conditions still apply afterwards.

### Inheritance

1. Start with the global settings. A **trusted** project that declares `extensionSettings` replaces the whole global map, even if its map is empty or lacks `pi-rules-piewf`. Untrusted project settings are ignored.
2. A role replaces each top-level namespace it declares and inherits the rest. A role with `extensionSettings: {}` changes nothing.
3. A nested agent inherits its parent's effective settings, then applies its own role. Global and project settings are not applied again.
4. With no effective policy, `pi-rules` behaves normally. A role may replace a restrictive baseline with all Rules (`rules: []`).

Retry and resume use the policy captured at launch, even if you have edited the settings since. A brand-new launch picks up the current settings. Rule *files* are not frozen and current trust checks still apply.

## Validation and diagnostics

- Malformed policies are rejected before the agent exists, both at launch and in `piewf doctor`: a `rules` value that is not an array, an entry that is not a non-empty string, a malformed selector, or an unknown field. The message names the namespace, the field or selector, the reason and the settings source. Nothing falls back to "all Rules".
- Unmatched selectors are reported as a warning in the agent's own session (UI notification, or standard error when there is no UI), once per selector. They are **not** shown by `piewf doctor`, see [Limitations](#limitations).
- If an agent cannot apply its policy, the agent refuses to run and says why. It never continues with an unrestricted catalog.

## Troubleshooting

| Symptom | Cause and remedy |
| --- | --- |
| Agents see every Rule although a policy is set | `pi-rules-piewf` is not installed, or the agent's extension selection excludes it. This is the [known limitation](#read-this-first): piewf accepts the settings, nothing applies them. Install it and include it in the agent's extensions. |
| Launch fails with "pi-rules is not loaded in this agent" | A role or call excludes `pi-rules`. Add it back to the agent's `extensions`, or drop `extensionSettings.pi-rules-piewf` from that agent's settings. |
| Launch fails with "pi-rules ... declares session filter contracts none" | The installed `pi-rules` predates the filter. Update `pi-rules` to a release that supports contract v1. |
| "pi-rules did not acknowledge the Rule policy" in an agent | In an external-process agent (such as Herdr) `pi-rules` is not loaded or too old. The agent refuses to run. Enable a compatible `pi-rules` for it. |
| "pi-rules rejected the Rule policy: duplicate" | Another integration already registered a session filter. Only one is allowed per session. |
| "pi-rules requires/supports contract" error | The two packages share no filter contract version. Update the older one. |
| "cannot use pi-extensible-workflows" | The package's dependencies are missing. Run `npm install` in the `pi-rules-piewf` package directory (`~/.pi/agent/git/github.com/marcoscale98/pi-rules-piewf`). |
| Selector warning "matches no discovered Rule" | A renamed or missing Rule. Update the selector, or ignore it, it does no harm. |

## Tested versions

| Release | Pi | piewf | `pi-rules` | Contract |
| --- | --- | --- | --- | --- |
| `pi-rules-piewf` 1.0.0 | 1.9.0 | 6.4.0 | 1.0.0 | session filter v1 |

Also exercised: `@piewf/pi-ext-roles` 0.2.1 for the role examples and the `piewf` 6.4.0 CLI for `piewf doctor`. These are the exact versions the checks ran against, not minimums and not claims for the rest of a series. A different version of Pi or piewf alone does not block a launch: what is checked is the capability (the shared contract and a loaded, compatible `pi-rules`). The package asks only for `@earendil-works/pi-coding-agent` `*` and carries its own `pi-extensible-workflows` 6.4.0 dependency for the registration API, the same way other piewf extensions do; piewf's registry is process-wide, so keep the piewf you installed and this dependency on compatible versions.

## How it works

1. piewf computes each agent's effective settings (global, trusted project, role, parent) and validates them with this package's validator.
2. In-process agents receive them on `session_start`; external-process agents (Herdr) receive them as the JSON file piewf names in `PI_EXTENSIBLE_WORKFLOWS_SETTINGS_FILE`.
3. In the agent, this package registers **one session filter** with `pi-rules` over Pi's event bus (contract in the [`pi-rules` specification](https://github.com/marcoscale98/pi-rules/blob/main/specs/pi-rules.md)). `pi-rules` applies the selectors to its winning Rules and activates only what is kept.
4. For in-process agents the host also checks, before the session runs, that the agent actually loaded compatible copies of both packages.

See [docs/architecture.d2](docs/architecture.d2) for the diagram.

## Limitations

- **Native `pi-role` launches are out of scope.** That CLI ignores role extension settings.
- **No hard enforcement.** Rules are context, not security.
- **`piewf doctor` shows blocking validation errors but not unmatched selectors.** piewf has no public way for an extension to add a non-blocking diagnostic, and a settings validator can only throw. Unmatched selectors are reported in the agent's session instead.
- **Validation errors cannot name the role.** piewf's validator receives the *effective* settings, merged from several layers, and no role name. The message says which layer kind and settings file apply.
- **External-process agents are checked by the agent, not before launch.** piewf's public session object does not list loaded extensions for external transports, so the host cannot pre-check them. The agent itself refuses to run and reports the problem on its own standard error or pane.
- **Failures inside an in-process agent are not shown by piewf.** piewf does not forward extension errors raised while an agent starts, so this package refuses the agent's prompts and prints the error to the process's standard error.
- **Reload.** A reload carries no settings. This package keeps a small record of the latest explicit delivery in the agent's session and uses it only to bridge a reload. A later explicit delivery (including an empty one) replaces it, and an ordinary start of the session never uses it.
- **Failed delivery and older `pi-rules`.** When the policy cannot be applied the agent refuses prompts and offers no Rules, and this package strips `pi-rules` messages from provider requests. A `pi-rules` older than the filter contract is therefore kept away from the provider too, but it can still write those messages into the session. A provider call that another extension starts before this package's own `session_start` has run, with an older `pi-rules`, is the one case not covered.
- **Standalone subagents** share piewf's execution path with workflow agents, but the automated checks drive workflow and nested agents through piewf's executor and do not start the `subagents_*` tools. The Herdr transport is covered by a real external Pi process using the documented settings file, not by Herdr itself.

## Development

```sh
npm install
npm test
```

The suite is offline: sessions use Pi's faux provider or a local OpenAI-compatible stub, and external-process checks spawn the installed `pi` and `piewf` executables (skipped when absent). It needs a `pi-rules` checkout with session filter contract v1: by default the one next to this one (`../pi-rules`), or the one named by `PI_RULES_DIR`. Consumers never need it: the manifest has no dependency on `pi-rules`. Run with an explicit timeout, for example `timeout 300 npm test`.

TypeScript check:

```sh
npx -p typescript@5.9 tsc --noEmit --target es2023 --module esnext --moduleResolution bundler \
  --allowImportingTsExtensions --skipLibCheck --types node --strict extensions/pi-rules-piewf/*.ts
```

New files under `extensions/` need an exception in `.gitignore`.
