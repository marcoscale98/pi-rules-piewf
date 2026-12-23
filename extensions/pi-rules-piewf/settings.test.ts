import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveWorkflowSettings } from "pi-extensible-workflows/validation";
import { loadingRegistry, resetWorkflowRegistry } from "pi-extensible-workflows/registry";
import * as registryModule from "pi-extensible-workflows/registry";
import { registerWithPiewf } from "./host.ts";

const baseline = { "pi-rules-piewf": { rules: ["!*", "environment-linux.md", "pi-context.md"] } };
const project = { "pi-rules-piewf": { rules: ["!*", "project.md"] } };

function workspace(globalSettings: object, projectSettings?: object) {
	const root = mkdtempSync(join(tmpdir(), "pi-rules-piewf-settings-"));
	const globalPath = join(root, "agent", "pi-extensible-workflows", "settings.json");
	mkdirSync(join(root, "agent", "pi-extensible-workflows"), { recursive: true });
	writeFileSync(globalPath, JSON.stringify(globalSettings));
	const cwd = join(root, "project");
	mkdirSync(join(cwd, ".pi", "pi-extensible-workflows"), { recursive: true });
	if (projectSettings) writeFileSync(join(cwd, ".pi", "pi-extensible-workflows", "settings.json"), JSON.stringify(projectSettings));
	return { cwd, globalPath };
}

// These are piewf's own resolution rules; they are what this package's policy inherits, so they are pinned here.
test("a trusted project's extensionSettings replaces the global map; untrusted ones are ignored", () => {
	const { cwd, globalPath } = workspace({ extensionSettings: baseline }, { extensionSettings: project });
	assert.deepEqual(resolveWorkflowSettings(cwd, true, globalPath).effective.extensionSettings, project);
	assert.deepEqual(resolveWorkflowSettings(cwd, false, globalPath).effective.extensionSettings, baseline);
});

test("an empty project map replaces the global one, and a project without the map keeps it", () => {
	const empty = workspace({ extensionSettings: baseline }, { extensionSettings: {} });
	assert.deepEqual(resolveWorkflowSettings(empty.cwd, true, empty.globalPath).effective.extensionSettings, {});
	const other = workspace({ extensionSettings: baseline }, { extensionSettings: { acme: { x: 1 } } });
	assert.deepEqual(resolveWorkflowSettings(other.cwd, true, other.globalPath).effective.extensionSettings, { acme: { x: 1 } }, "even without the pi-rules-piewf namespace");
	const silent = workspace({ extensionSettings: baseline }, { concurrency: 2 });
	assert.deepEqual(resolveWorkflowSettings(silent.cwd, true, silent.globalPath).effective.extensionSettings, baseline);
});

test("the registered validator checks global, trusted project and effective settings and names the source", () => {
	resetWorkflowRegistry();
	registerWithPiewf(registryModule as never, import.meta.url);
	const registry = loadingRegistry();
	const bad = { "pi-rules-piewf": { rules: ["!*", ""] } };
	try {
		for (const source of ["global", "project", "effective"] as const) {
			assert.throws(
				() => registry.validateExtensionSettings(bad as never, { source, cwd: "/x", projectTrusted: true, settingsPath: "/x/settings.json" }),
				(error: Error & { code?: string }) => error.code === "INVALID_SETTINGS"
					&& error.message.includes(`(pi-rules-piewf; ${source})`)
					&& error.message.includes("extensionSettings.pi-rules-piewf.rules[1] must be a non-empty string")
					&& error.message.includes("/x/settings.json"),
				source,
			);
		}
		assert.doesNotThrow(() => registry.validateExtensionSettings(baseline as never, { source: "effective", cwd: "/x", projectTrusted: true }));
		assert.doesNotThrow(() => registry.validateExtensionSettings({ acme: {} } as never, { source: "global", cwd: "/x", projectTrusted: false }));
	} finally {
		resetWorkflowRegistry();
	}
});
