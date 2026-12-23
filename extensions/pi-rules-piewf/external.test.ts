import { test } from "node:test";
import { strict as assert } from "node:assert";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { INTEGRATION_ENTRY, mockModel, PI_RULES_ENTRY, ruleBlocks, sandbox, type Sandbox, type MockModel } from "./test-support.ts";

const hasPi = spawnSync("pi", ["--version"], { timeout: 20_000 }).status === 0;
const options = { skip: hasPi ? false : "the pi executable is not on PATH", timeout: 120_000 };

/** A real Pi process started like an external-process transport starts its child: settings arrive as a JSON file named in the environment. */
async function externalChild(box: Sandbox, model: MockModel, settings: unknown, extensions: string[], name: string) {
	const env: Record<string, string> = { ...process.env as Record<string, string>, HOME: box.home, PI_CODING_AGENT_DIR: box.agentDir, PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1" };
	delete env.PI_EXTENSIBLE_WORKFLOWS_SETTINGS_FILE;
	if (settings !== undefined) {
		const file = join(box.home, `${name}-settings.json`);
		writeFileSync(file, typeof settings === "string" ? settings : JSON.stringify(settings));
		env.PI_EXTENSIBLE_WORKFLOWS_SETTINGS_FILE = file;
	}
	const args = ["-p", "--no-session", "--no-extensions", ...extensions.flatMap((entry) => ["--extension", entry]), "--model", "mock/m", "--no-skills", "--no-context-files", "--no-tools", `task ${name}.`];
	const output = await new Promise<{ stderr: string; code: number | null }>((resolve) => {
		const child = spawn("pi", args, { cwd: box.home, env, stdio: ["ignore", "ignore", "pipe"] });
		let stderr = "";
		child.stderr.on("data", (chunk) => { stderr += chunk; });
		const timer = setTimeout(() => child.kill("SIGKILL"), 90_000);
		child.on("close", (code) => { clearTimeout(timer); resolve({ stderr, code }); });
	});
	const own = model.requests.map((request, index) => ({ request, index })).filter(({ request }) => JSON.stringify(request.messages).includes(`task ${name}.`));
	const last = own.at(-1)?.index;
	return { ...output, requests: own.length, rules: last === undefined ? [] : ruleBlocks(model, last).map((path) => path.split("/rules/")[1] ?? path) };
}

const RULES = { "environment-linux.md": "Linux.", "pi-context.md": "Pi.", "commit.md": "Commit." };
const POLICY = { "pi-rules-piewf": { rules: ["!*", "environment-linux.md", "pi-context.md"] } };

test("an external-process child applies the delivered settings file; concurrent children stay isolated", options, async () => {
	const box = sandbox();
	box.rules(RULES);
	const model = await mockModel(box.agentDir);
	try {
		const both = [PI_RULES_ENTRY, INTEGRATION_ENTRY];
		const [restricted, ordinary, none, wide] = await Promise.all([
			externalChild(box, model, POLICY, both, "restricted"),
			externalChild(box, model, undefined, both, "ordinary"),
			externalChild(box, model, { "pi-rules-piewf": { rules: ["!*"] } }, both, "none"),
			externalChild(box, model, {}, both, "wide"),
		]);
		assert.deepEqual(restricted.rules, ["environment-linux.md", "pi-context.md"]);
		assert.deepEqual(ordinary.rules, ["commit.md", "environment-linux.md", "pi-context.md"]);
		assert.deepEqual(none.rules, []);
		assert.equal(none.requests, 1, "an empty policy still runs the agent");
		assert.deepEqual(wide.rules, ["commit.md", "environment-linux.md", "pi-context.md"]);
	} finally {
		await model.close();
	}
});

test("an external-process child fails closed when delivery or pi-rules is broken", options, async () => {
	const box = sandbox();
	box.rules(RULES);
	const model = await mockModel(box.agentDir);
	try {
		const withoutRules = await externalChild(box, model, POLICY, [INTEGRATION_ENTRY], "no-rules");
		assert.match(withoutRules.stderr, /pi-rules did not acknowledge the Rule policy/);
		assert.equal(withoutRules.requests, 0);

		const corrupt = await externalChild(box, model, "{not json", [PI_RULES_ENTRY, INTEGRATION_ENTRY], "corrupt");
		assert.match(corrupt.stderr, /cannot read the extension settings file from PI_EXTENSIBLE_WORKFLOWS_SETTINGS_FILE/);
		assert.equal(corrupt.requests, 0);

		const invalid = await externalChild(box, model, { "pi-rules-piewf": { rules: [1] } }, [PI_RULES_ENTRY, INTEGRATION_ENTRY], "invalid");
		assert.match(invalid.stderr, /rules\[0\] must be a non-empty string/);
		assert.equal(invalid.requests, 0);
	} finally {
		await model.close();
	}
});

const hasDoctor = spawnSync("piewf", ["--version"], { timeout: 20_000 }).status === 0;

test("piewf doctor reports an invalid policy as a blocking diagnostic and accepts a valid one", { skip: hasDoctor ? false : "the piewf executable is not on PATH", timeout: 120_000 }, async () => {
	const box = sandbox();
	writeFileSync(join(box.agentDir, "settings.json"), JSON.stringify({ packages: [join(PI_RULES_ENTRY, "..", "..", ".."), join(INTEGRATION_ENTRY, "..", "..", "..")] }));
	mkdirSync(join(box.agentDir, "pi-extensible-workflows"), { recursive: true });
	const doctor = (settings: object) => {
		writeFileSync(join(box.agentDir, "pi-extensible-workflows", "settings.json"), JSON.stringify({ extensionSettings: settings }));
		const run = spawnSync("piewf", ["doctor", "--json"], { cwd: box.home, timeout: 90_000, encoding: "utf8", env: { ...process.env, HOME: box.home, PI_CODING_AGENT_DIR: box.agentDir, PI_OFFLINE: "1" } });
		return JSON.parse(run.stdout) as { diagnostics: Array<{ severity: string; code: string; message: string }> };
	};
	const invalid = doctor({ "pi-rules-piewf": { rules: ["!*", "!"] } });
	assert.ok(invalid.diagnostics.some((entry) => entry.severity === "error" && entry.code === "SETTINGS_INVALID" && /pi-rules-piewf; effective\).*rules\[1\] "!" is not a valid selector/.test(entry.message)));
	assert.deepEqual(doctor({ "pi-rules-piewf": { rules: ["!*", "a.md", "renamed.md"] } }).diagnostics, [], "unmatched selectors are not a doctor diagnostic: piewf has no public channel for extension warnings");
});
