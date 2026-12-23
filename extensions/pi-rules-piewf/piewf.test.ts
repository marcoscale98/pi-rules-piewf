import { test } from "node:test";
import { strict as assert } from "node:assert";
import { cpSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { INTEGRATION_ROOT, PI_RULES_ROOT, piewfHost, sandbox } from "./test-support.ts";

const RULES = {
	"environment-linux.md": "Linux.",
	"pi-context.md": "Pi.",
	"github-contribution-guidelines.md": "Contribute.",
	"commit-instructions.md": "Commit.",
};
const ALL = Object.keys(RULES).sort();
const BASELINE = { "pi-rules-piewf": { rules: ["!*", "environment-linux.md", "pi-context.md"] } };
const DEVELOPER_RULES = ["!*", "environment-linux.md", "pi-context.md", "github-contribution-guidelines.md"];
const DEVELOPER = { "pi-rules-piewf": { rules: DEVELOPER_RULES } };

function writeRole(agentDir: string, name: string, frontmatter: string): void {
	mkdirSync(join(agentDir, "pi-ext-roles", "roles"), { recursive: true });
	writeFileSync(join(agentDir, "pi-ext-roles", "roles", `${name}.md`), `---\ndescription: ${name}\n${frontmatter}---\nYou are the ${name}.\n`);
}

test("workflow agents receive exactly the Rules of their effective policy", { timeout: 60_000 }, async () => {
	const box = sandbox();
	box.rules(RULES);
	const host = await piewfHost(box);
	try {
		const researcher = await host.run({ settings: BASELINE, label: "researcher" });
		assert.equal(researcher.error, undefined);
		assert.deepEqual(researcher.rules, ["environment-linux.md", "pi-context.md"]);

		const developer = await host.run({ settings: DEVELOPER, label: "developer" });
		assert.deepEqual(developer.rules, ["environment-linux.md", "github-contribution-guidelines.md", "pi-context.md"]);

		const unconfigured = await host.run({ settings: {}, label: "unconfigured" });
		assert.deepEqual(unconfigured.rules, ALL, "no effective policy keeps normal Rule behaviour");

		const none = await host.run({ settings: { "pi-rules-piewf": { rules: ["!*"] } }, label: "none" });
		assert.equal(none.error, undefined);
		assert.deepEqual(none.rules, [], "explicit none is not the same as no policy");
		assert.equal(none.requests > 0, true);
	} finally {
		await host.close();
	}
});

test("roles replace each namespace they declare; omitted namespaces and empty maps inherit", { timeout: 60_000 }, async () => {
	const box = sandbox();
	box.rules(RULES);
	writeRole(box.agentDir, "developer", `extensionSettings:\n  pi-rules-piewf:\n    rules:\n${DEVELOPER_RULES.map((rule) => `      - ${JSON.stringify(rule)}`).join("\n")}\n`);
	writeRole(box.agentDir, "empty", "extensionSettings: {}\n");
	writeRole(box.agentDir, "other-namespace", "extensionSettings:\n  acme:\n    enabled: true\n");
	writeRole(box.agentDir, "everything", "extensionSettings:\n  pi-rules-piewf:\n    rules: []\n");
	writeRole(box.agentDir, "plain", "");
	const host = await piewfHost(box, undefined, true);
	try {
		const developer = await host.run({ settings: BASELINE, role: "developer", label: "developer" });
		assert.deepEqual(developer.rules, ["environment-linux.md", "github-contribution-guidelines.md", "pi-context.md"], "selector lists replace, they do not concatenate");
		for (const role of ["empty", "other-namespace", "plain"]) {
			const outcome = await host.run({ settings: BASELINE, role, label: role });
			assert.equal(outcome.error, undefined, role);
			assert.deepEqual(outcome.rules, ["environment-linux.md", "pi-context.md"], `${role} keeps the inherited baseline`);
		}
		const everything = await host.run({ settings: BASELINE, role: "everything", label: "everything" });
		assert.deepEqual(everything.rules, ALL, "a role may replace a restrictive baseline with all Rules");
	} finally {
		await host.close();
	}
});

test("nested agents inherit their parent's effective settings before applying their own role", { timeout: 60_000 }, async () => {
	const box = sandbox();
	box.rules(RULES);
	writeRole(box.agentDir, "developer", `extensionSettings:\n  pi-rules-piewf:\n    rules:\n${DEVELOPER_RULES.map((rule) => `      - ${JSON.stringify(rule)}`).join("\n")}\n`);
	const host = await piewfHost(box, undefined, true);
	try {
		// The root settings are the developer policy; the parent (a researcher) passes its own effective settings down.
		const inherited = await host.run({ settings: DEVELOPER, inherited: BASELINE, label: "nested" });
		assert.deepEqual(inherited.rules, ["environment-linux.md", "pi-context.md"], "global and project settings are not applied again");
		const replaced = await host.run({ settings: BASELINE, inherited: BASELINE, role: "developer", label: "nested-role" });
		assert.deepEqual(replaced.rules, ["environment-linux.md", "github-contribution-guidelines.md", "pi-context.md"]);
	} finally {
		await host.close();
	}
});

test("concurrent siblings keep distinct policies", { timeout: 60_000 }, async () => {
	const box = sandbox();
	box.rules(RULES);
	const host = await piewfHost(box);
	try {
		const runs = await Promise.all([
			host.run({ settings: BASELINE, label: "s1" }),
			host.run({ settings: DEVELOPER, label: "s2" }),
			host.run({ settings: { "pi-rules-piewf": { rules: ["!*"] } }, label: "s3" }),
			host.run({ settings: {}, label: "s4" }),
			host.run({ settings: { "pi-rules-piewf": { rules: ["!commit-instructions.md"] } }, label: "s5" }),
		]);
		assert.deepEqual(runs.map((run) => run.error), [undefined, undefined, undefined, undefined, undefined]);
		assert.deepEqual(runs.map((run) => run.rules), [
			["environment-linux.md", "pi-context.md"],
			["environment-linux.md", "github-contribution-guidelines.md", "pi-context.md"],
			[],
			ALL,
			["environment-linux.md", "github-contribution-guidelines.md", "pi-context.md"],
		]);
	} finally {
		await host.close();
	}
});

test("retry and resume reuse the captured policy; a fresh launch picks up edited settings", { timeout: 60_000 }, async () => {
	const box = sandbox();
	box.rules(RULES);
	const host = await piewfHost(box);
	try {
		let captured: unknown;
		const first = await host.run({ settings: BASELINE, label: "first", capture: (configuration) => { captured = configuration; } });
		assert.deepEqual(first.rules, ["environment-linux.md", "pi-context.md"]);
		assert.ok(captured, "piewf froze the launch configuration");

		// The settings were edited after launch: the retry still runs under the captured policy.
		const retry = await host.run({ settings: DEVELOPER, label: "retry", configuration: captured });
		assert.equal(retry.error, undefined);
		assert.deepEqual(retry.rules, ["environment-linux.md", "pi-context.md"]);

		const fresh = await host.run({ settings: DEVELOPER, label: "fresh" });
		assert.deepEqual(fresh.rules, ["environment-linux.md", "github-contribution-guidelines.md", "pi-context.md"]);
	} finally {
		await host.close();
	}
});

test("rejects malformed effective settings before any session exists", { timeout: 60_000 }, async () => {
	const box = sandbox();
	box.rules(RULES);
	const host = await piewfHost(box);
	try {
		const cases: Array<[string, unknown, RegExp]> = [
			["not-array", { "pi-rules-piewf": { rules: "git.md" } }, /extensionSettings\.pi-rules-piewf\.rules must be an array/],
			["bad-entry", { "pi-rules-piewf": { rules: ["!*", 7] } }, /rules\[1\] must be a non-empty string/],
			["empty-selector", { "pi-rules-piewf": { rules: ["!*", "!"] } }, /rules\[1\] "!" is not a valid selector: Empty minimatch pattern/],
			["unknown-field", { "pi-rules-piewf": { rule: [] } }, /pi-rules-piewf\.rule is not a supported field/],
			["not-object", { "pi-rules-piewf": ["!*"] }, /must be an object/],
		];
		for (const [label, settings, message] of cases) {
			const outcome = await host.run({ settings: settings as never, label });
			assert.equal(outcome.error?.code, "INVALID_SETTINGS", label);
			assert.match(outcome.error?.message ?? "", message, label);
			assert.match(outcome.error?.message ?? "", /pi-rules-piewf; effective\)/, "identifies the extension and the source");
			assert.equal(outcome.requests, 0, `${label}: no agent starts and no Rule falls back to the full catalog`);
		}
	} finally {
		await host.close();
	}
});

test("fails the launch when the agent's extension selection cannot apply the policy", { timeout: 60_000 }, async () => {
	const box = sandbox();
	box.rules(RULES);
	const host = await piewfHost(box);
	try {
		const excludesRules = await host.run({ settings: BASELINE, extensions: ["!**/extensions/pi-rules/index.ts"], label: "no-rules" });
		assert.match(excludesRules.error?.message ?? "", /pi-rules-piewf cannot apply extensionSettings\.pi-rules-piewf: pi-rules is not loaded in this agent/);
		assert.match(excludesRules.error?.message ?? "", /Add pi-rules to the agent's extensions/);
		assert.equal(excludesRules.requests, 0, "the agent never reached a provider");

		const excludesIntegration = await host.run({ settings: BASELINE, extensions: ["!**/extensions/pi-rules-piewf/index.ts"], label: "no-integration" });
		assert.match(excludesIntegration.error?.message ?? "", /pi-rules-piewf is not loaded in this agent/);
		assert.equal(excludesIntegration.requests, 0);

		// Every explicit policy needs both extensions, including one that removes nothing: it must still be validated and reported on.
		for (const [label, rules] of [["empty", []], ["star", ["*"]], ["positive", ["environment-linux.md"]]] as const) {
			const explicit = await host.run({ settings: { "pi-rules-piewf": { rules: [...rules] } }, extensions: ["!**/extensions/pi-rules/index.ts"], label });
			assert.match(explicit.error?.message ?? "", /pi-rules is not loaded in this agent/, label);
			assert.equal(explicit.requests, 0, label);
		}
		const noPolicy = await host.run({ settings: {}, extensions: ["!**/extensions/pi-rules/index.ts"], label: "no-policy" });
		assert.equal(noPolicy.error, undefined, "without an effective policy the agent is unaffected");
	} finally {
		await host.close();
	}
});

test("checks the capability, not the package version, of the loaded pi-rules", { timeout: 60_000 }, async () => {
	const box = sandbox();
	box.rules(RULES);
	const stale = join(box.home, "stale-pi-rules");
	cpSync(join(PI_RULES_ROOT, "extensions"), join(stale, "extensions"), { recursive: true });
	symlinkSync(join(PI_RULES_ROOT, "node_modules"), join(stale, "node_modules"));
	const manifest = JSON.parse(readFileSync(join(PI_RULES_ROOT, "package.json"), "utf8"));
	const write = (extra: object) => writeFileSync(join(stale, "package.json"), JSON.stringify({ ...manifest, ...extra }));

	write({ version: "0.1.0", piRules: undefined });
	const host = await piewfHost(box, [stale, INTEGRATION_ROOT]);
	try {
		const old = await host.run({ settings: BASELINE, label: "old" });
		assert.match(old.error?.message ?? "", /pi-rules 0\.1\.0 declares session filter contracts none, but pi-rules-piewf needs v1/);
		assert.equal(old.requests, 0);

		// A different version number alone is fine: the shared contract is what counts.
		write({ version: "7.3.0", piRules: { sessionFilterContracts: [1, 2] } });
		const compatible = await host.run({ settings: BASELINE, label: "compatible" });
		assert.equal(compatible.error, undefined);
		assert.deepEqual(compatible.rules, ["environment-linux.md", "pi-context.md"]);
	} finally {
		await host.close();
	}
});
