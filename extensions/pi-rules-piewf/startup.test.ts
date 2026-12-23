import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import integration from "./index.ts";
import { captureConsole, INTEGRATION_ENTRY, PI_RULES_ENTRY, sandbox, startChild } from "./test-support.ts";

const policy = (...rules: string[]) => ({ "pi-rules-piewf": { rules } });
const RULES = { "environment-linux.md": "Linux.", "pi-context.md": "Pi.", "commit.md": "Commit.", "git/private.md": "Private." };

async function loadedBy(settings: Record<string, unknown> | undefined, extensions?: Array<string | ((pi: ExtensionAPI) => void)>) {
	const box = sandbox();
	box.rules(RULES);
	const child = await startChild(box, { ...(settings ? { settings } : {}), ...(extensions ? { extensions: extensions as never } : {}) });
	try {
		await child.session.prompt("hello");
		return { loaded: child.loaded(), errors: child.errors, calls: child.provider.state.callCount };
	} finally {
		await child.close();
	}
}

test("the policy applies whichever extension loads first", { timeout: 30_000 }, async () => {
	const expected = ["environment-linux.md", "pi-context.md"];
	assert.deepEqual((await loadedBy(policy("!*", "environment-linux.md", "pi-context.md"), [PI_RULES_ENTRY, INTEGRATION_ENTRY])).loaded, expected);
	assert.deepEqual((await loadedBy(policy("!*", "environment-linux.md", "pi-context.md"), [INTEGRATION_ENTRY, PI_RULES_ENTRY])).loaded, expected);
});

test("ordinary sessions, unconfigured children and non-restricting policies keep every Rule", { timeout: 60_000 }, async () => {
	const all = ["commit.md", "environment-linux.md", "git/private.md", "pi-context.md"];
	assert.deepEqual((await loadedBy(undefined)).loaded, all, "ordinary parent session");
	assert.deepEqual((await loadedBy({})).loaded, all, "child with an empty settings map");
	assert.deepEqual((await loadedBy({ acme: { enabled: true } })).loaded, all, "child with other namespaces only");
	for (const rules of [[], ["*"], ["commit.md"]]) {
		assert.deepEqual((await loadedBy(policy(...rules))).loaded, all, JSON.stringify(rules));
	}
});

test("an empty result is an explicit policy, distinct from no policy", { timeout: 30_000 }, async () => {
	const none = await loadedBy(policy("!*"));
	assert.deepEqual(none.loaded, []);
	assert.equal(none.calls, 1, "the agent still runs, just without Rules");
	assert.deepEqual((await loadedBy(policy("!*", "missing.md"))).loaded, []);
	assert.deepEqual((await loadedBy(policy("!git/**"))).loaded, ["commit.md", "environment-linux.md", "pi-context.md"]);
});

test("excluded Rules never activate after reads or a reload; unmatched selectors are surfaced", { timeout: 60_000 }, async () => {
	const box = sandbox();
	box.rules({ "keep.md": "Keep.", "private.md": "Private.", "ts.md": "---\npaths: '*.ts'\n---\nTS.", "private-ts.md": "---\npaths: '*.ts'\n---\nPrivate TS." });
	mkdirSync(join(box.home, "src"), { recursive: true });
	writeFileSync(join(box.home, "src", "a.ts"), "export {};");
	writeFileSync(join(box.home, "src", "b.ts"), "export {};");
	const { value: child, warnings } = await captureConsole(async () => {
		const started = await startChild(box, {
			settings: policy("!private*", "gone.md"), tools: ["read"],
			script: ({ text, read }) => [read("src/a.ts"), text("Read."), read("src/b.ts"), text("Read again.")],
		});
		await started.session.prompt("hello");
		return started;
	});
	try {
		assert.deepEqual(child.loaded(), ["keep.md", "ts.md"], "the read activated the selected path Rule and not its excluded twin");
		assert.ok(warnings.some((warning) => /selector "gone\.md" matches no discovered Rule/.test(warning)), "the stale selector is reported, not fatal");
		await child.session.reload();
		await child.session.prompt("again");
		assert.deepEqual(child.loaded(), ["keep.md", "ts.md"], "a reload without delivered settings recovers the policy from the session");
		assert.deepEqual(child.errors, []);
	} finally {
		await child.close();
	}
});

test("fails closed with an actionable error when the policy cannot be applied", { timeout: 60_000 }, async () => {
	// Loaded between pi-rules and the integration, so its session_start runs first and holds the one filter slot.
	const rivalPath = join(sandbox().home, "rival.ts");
	writeFileSync(rivalPath, `export default (pi) => pi.on("session_start", () => pi.events.emit("pi-rules:session-filter", { contract: 1, owner: "rival", filter: () => ["commit.md"], reply: () => {} }));`);
	const preContract = (pi: ExtensionAPI) => {
		pi.on("before_agent_start", () => ({ message: { customType: "pi-rules", content: "leak", display: true, details: { identity: "leak.md" } } }));
	};
	const missingPiewf = (pi: ExtensionAPI) => integration(pi, { loadDependencies: async () => { throw new Error("Cannot find package 'pi-extensible-workflows'"); } });
	const cases: Array<[string, Record<string, unknown>, Array<string | ((pi: ExtensionAPI) => unknown)>, RegExp]> = [
		["pi-rules absent", policy("!*"), [INTEGRATION_ENTRY], /pi-rules did not acknowledge the Rule policy.*Enable a pi-rules release/],
		["pre-contract pi-rules", policy("!*"), [preContract as never, INTEGRATION_ENTRY], /pi-rules did not acknowledge/],
		["second filter", policy("!*"), [PI_RULES_ENTRY, rivalPath, INTEGRATION_ENTRY], /pi-rules rejected the Rule policy: duplicate \(pi-rules supports v1\).*already holds it/],
		["invalid policy", { "pi-rules-piewf": { rules: "!*" } }, [PI_RULES_ENTRY, INTEGRATION_ENTRY], /invalid Rule policy: extensionSettings\.pi-rules-piewf\.rules must be an array.*Fix extensionSettings\.pi-rules-piewf/],
		["piewf missing", policy("!*"), [PI_RULES_ENTRY, missingPiewf], /cannot use pi-extensible-workflows \(Cannot find package/],
	];
	for (const [name, settings, extensions, message] of cases) {
		const box = sandbox();
		box.rules(RULES);
		const { value, errors } = await captureConsole(async () => {
			const child = await startChild(box, { settings, extensions: extensions as never });
			try {
				await child.session.prompt("hello");
				return { loaded: child.loaded(), calls: child.provider.state.callCount };
			} finally {
				await child.close();
			}
		});
		assert.deepEqual(value, { loaded: [], calls: 0 }, `${name}: no Rule is loaded and the agent never reaches the model`);
		assert.ok(errors.some((error) => message.test(error)), `${name}: ${JSON.stringify(errors)}`);
	}
});

test("reports a dependency error in sessions that have no policy at all", { timeout: 30_000 }, async () => {
	const box = sandbox();
	box.rules(RULES);
	const { value, errors } = await captureConsole(async () => {
		const child = await startChild(box, { extensions: [PI_RULES_ENTRY, (pi: ExtensionAPI) => integration(pi, { loadDependencies: async () => { throw new Error("gone"); } })] });
		try {
			await child.session.prompt("hello");
			return child.loaded();
		} finally {
			await child.close();
		}
	});
	assert.equal(value.length, 4, "an ordinary session still gets every Rule");
	assert.ok(errors.some((error) => /pi-rules-piewf cannot use pi-extensible-workflows \(gone\)/.test(error)));
});

test("known limitation: without pi-rules-piewf installed, piewf accepts the settings and every Rule stays eligible", { timeout: 30_000 }, async () => {
	const result = await loadedBy(policy("!*"), [PI_RULES_ENTRY]);
	assert.deepEqual(result.loaded, ["commit.md", "environment-linux.md", "git/private.md", "pi-context.md"]);
});

test("concurrent sessions in one process keep distinct policies", { timeout: 60_000 }, async () => {
	const box = sandbox();
	box.rules(RULES);
	const children = await Promise.all([policy("!*", "commit.md"), policy("!commit.md"), policy("!*"), undefined].map((settings) => startChild(box, settings ? { settings } : {})));
	try {
		for (const child of children) await child.session.prompt("hello");
		assert.deepEqual(children.map((child) => child.loaded()), [
			["commit.md"],
			["environment-linux.md", "git/private.md", "pi-context.md"],
			[],
			["commit.md", "environment-linux.md", "git/private.md", "pi-context.md"],
		]);
	} finally {
		await Promise.all(children.map((child) => child.close()));
	}
});

test("every explicit policy is checked, including ones that remove nothing", { timeout: 60_000 }, async () => {
	for (const rules of [[], ["*"], ["commit.md"]]) {
		const box = sandbox();
		box.rules(RULES);
		const { value, errors } = await captureConsole(async () => {
			const child = await startChild(box, { settings: policy(...rules), extensions: [INTEGRATION_ENTRY] });
			try {
				await child.session.prompt("hello");
				return child.provider.state.callCount;
			} finally {
				await child.close();
			}
		});
		assert.equal(value, 0, `${JSON.stringify(rules)}: without pi-rules the agent refuses to run`);
		assert.ok(errors.some((error) => /pi-rules did not acknowledge/.test(error)), JSON.stringify(rules));
	}
	// A positive-only policy still reports selectors that match nothing, and a missing dependency still stops the agent.
	const box = sandbox();
	box.rules(RULES);
	const { value: warnings } = await captureConsole(async () => {
		const child = await startChild(box, { settings: policy("renamed.md", "commit.md") });
		await child.close();
	});
	assert.ok(warnings === undefined);
	const reported = await captureConsole(async () => {
		const child = await startChild(box, { settings: policy("renamed.md") });
		await child.close();
	});
	assert.ok(reported.warnings.some((warning) => /selector "renamed\.md" matches no discovered Rule/.test(warning)));
	const missing = await captureConsole(async () => {
		const child = await startChild(box, { settings: policy(), extensions: [PI_RULES_ENTRY, (pi: ExtensionAPI) => integration(pi, { loadDependencies: async () => { throw new Error("gone"); } })] });
		try {
			await child.session.prompt("hello");
			return { loaded: child.loaded(), calls: child.provider.state.callCount };
		} finally {
			await child.close();
		}
	});
	assert.deepEqual(missing.value, { loaded: [], calls: 0 });
	assert.ok(missing.errors.some((error) => /cannot use pi-extensible-workflows \(gone\)/.test(error)));
});

test("a recorded policy never outlives a later explicit delivery or reaches an ordinary session", { timeout: 60_000 }, async () => {
	const { SessionManager } = await import("@earendil-works/pi-coding-agent");
	const ALL = ["commit.md", "environment-linux.md", "git/private.md", "pi-context.md"];
	const box = sandbox();
	box.rules(RULES);
	const sessionManager = SessionManager.inMemory(box.home);

	// 1. A child starts under a restrictive policy: it is recorded in the session.
	const first = await startChild(box, { settings: policy("!*", "commit.md"), sessionManager });
	await first.close();

	// 2. The same session is resumed with an explicit empty map: that supersedes the record, also across a reload.
	const resumed = await startChild(box, { settings: {}, sessionManager });
	try {
		await resumed.session.reload();
		await resumed.session.prompt("hello");
		assert.deepEqual([...new Set(resumed.loaded())].sort(), ALL, "the explicit no-policy delivery wins after a reload");
	} finally {
		await resumed.close();
	}

	// 3. Reopened as an ordinary Pi session, an old policy must not apply, not even after a reload.
	const box2 = sandbox();
	box2.rules(RULES);
	const manager2 = SessionManager.inMemory(box2.home);
	await (await startChild(box2, { settings: policy("!*"), sessionManager: manager2 })).close();
	const ordinary = await startChild(box2, { sessionManager: manager2 });
	try {
		await ordinary.session.reload();
		await ordinary.session.prompt("hello");
		assert.deepEqual([...new Set(ordinary.loaded())].sort(), ALL, "an ordinary session ignores a stale record, before and after reload");
	} finally {
		await ordinary.close();
	}
});

test("failed delivery keeps Rules out of provider calls that extensions start, in either load order", { timeout: 90_000 }, async () => {
	const kickerFor = (home: string) => {
		const path = join(home, "kicker.ts");
		writeFileSync(path, `export default (pi) => pi.on("session_start", () => { pi.sendMessage({ customType: "kick", content: "go", display: true }, { triggerTurn: true }); });`);
		return path;
	};
	const orders: Array<Array<"K" | "P" | "I">> = [["K", "P", "I"], ["P", "K", "I"], ["P", "I", "K"], ["K", "I", "P"], ["I", "K", "P"], ["I", "P", "K"]];
	for (const order of orders) {
		for (const [name, settings, expected] of [
			["valid policy", policy("!*", "commit.md"), ["commit.md"]],
			["invalid policy", { "pi-rules-piewf": { rules: "!*" } }, []],
		] as const) {
			const box = sandbox();
			box.rules(RULES);
			const map = { K: kickerFor(box.home), P: PI_RULES_ENTRY, I: INTEGRATION_ENTRY };
			const { value: child } = await captureConsole(async () => {
				const started = await startChild(box, { settings, extensions: order.map((entry) => map[entry]) });
				await started.session.agent.waitForIdle();
				await new Promise((resolve) => setTimeout(resolve, 200));
				return started;
			});
			try {
				const label = `${name}, order ${order.join(",")}`;
				// Rules held back during startup may commit at the end of the early turn; none outside the policy may.
				assert.ok(child.loaded().every((identity) => (expected as readonly string[]).includes(identity)), `${label}: committed ${JSON.stringify(child.loaded())}`);
				const leaked = child.contexts.some((context) => /Contents of .*\/rules\/(?!commit\.md)/.test(context));
				assert.equal(leaked, false, `${label}: an excluded Rule reached the provider`);
				if (name === "invalid policy") assert.equal(child.contexts.some((context) => context.includes("Contents of")), false, `${label}: no Rule reached the provider`);
			} finally {
				await child.close();
			}
		}
	}
});

test("a pre-contract pi-rules cannot get Rules to the provider once delivery has failed", { timeout: 60_000 }, async () => {
	for (const order of [["O", "I", "K"], ["I", "O", "K"], ["O", "K", "I"]] as const) {
		const box = sandbox();
		const files = {
			// Commits a Rule message at startup like a pi-rules without the filter contract would.
			O: join(box.home, "old-pi-rules.ts"),
			K: join(box.home, "kicker.ts"),
		};
		writeFileSync(files.O, `export default (pi) => pi.on("session_start", () => { pi.sendMessage({ customType: "pi-rules", content: "<system-reminder>Contents of /x/rules/leak.md:\\nLEAK</system-reminder>", display: true, details: { identity: "leak.md" } }, { triggerTurn: false }); });`);
		writeFileSync(files.K, `export default (pi) => pi.on("session_start", () => { pi.sendMessage({ customType: "kick", content: "go", display: true }, { triggerTurn: true }); });`);
		const map = { ...files, I: INTEGRATION_ENTRY };
		const { value: child } = await captureConsole(async () => {
			const started = await startChild(box, { settings: policy("!*"), extensions: order.map((entry) => map[entry]) });
			await started.session.agent.waitForIdle();
			await new Promise((resolve) => setTimeout(resolve, 200));
			return started;
		});
		try {
			const leaked = child.contexts.some((context) => context.includes("LEAK"));
			assert.equal(leaked, false, `order ${order.join(",")}`);
		} finally {
			await child.close();
		}
	}
});
