# Changelog

## 1.0.0

First release. Supports **session filter contract v1** of `pi-rules` 1.0.0.

- Role- and settings-based Rule policies for Pi-extensible-workflows agents through `extensionSettings.pi-rules-piewf.rules`, with piewf's ordered resource selectors over normalized relative Rule identities.
- Validation at launch and in `piewf doctor`; launch refused when the agent's extension selection cannot apply the policy.
- Fails closed: an agent that cannot apply its policy refuses to run instead of seeing every Rule.

Tested against Pi 1.9.0, piewf 6.4.0 and `pi-rules` 1.0.0 (plus `@piewf/pi-ext-roles` 0.2.1 for roles). Known limitation: without this package installed, piewf accepts the settings and every Rule stays eligible.
