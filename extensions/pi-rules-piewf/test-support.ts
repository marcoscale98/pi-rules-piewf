import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager, type ExtensionFactory } from "@earendil-works/pi-coding-agent";

const here = dirname(fileURLToPath(import.meta.url));
/** The pi-rules checkout under test: `PI_RULES_DIR`, else the checkout next to this one. Only the tests need it, consumers never do. */
export const PI_RULES_ROOT = resolve(process.env.PI_RULES_DIR ?? join(here, "..", "..", "..", "pi-rules"));
if (!existsSync(join(PI_RULES_ROOT, "extensions", "pi-rules", "index.ts"))) {
	throw new Error(`The tests need a pi-rules checkout with session filter contract v1: set PI_RULES_DIR (looked in ${PI_RULES_ROOT}).`);
}
export const PI_RULES_ENTRY = join(PI_RULES_ROOT, "extensions", "pi-rules", "index.ts");
export const INTEGRATION_ENTRY = join(here, "index.ts");

export interface Sandbox {
	home: string;
	agentDir: string;
	rules(rules: Record<string, string>): void;
}

/** An isolated HOME. Tests that start sessions are serial within a file; concurrent sessions of one test share the same Rules. */
export function sandbox(): Sandbox {
	const home = mkdtempSync(join(tmpdir(), "pi-rules-piewf-"));
	const agentDir = join(home, ".pi", "agent");
	mkdirSync(agentDir, { recursive: true });
	return {
		home,
		agentDir,
		rules(rules) {
			for (const [identity, body] of Object.entries(rules)) {
				const path = join(agentDir, "rules", identity);
				mkdirSync(dirname(path), { recursive: true });
				writeFileSync(path, body);
			}
		},
	};
}

/** Points every default location of Pi, pi-rules and piewf at the sandbox so no test can read the developer's real configuration. */
export function isolate(box: Sandbox): void {
	process.env.HOME = box.home;
	process.env.PI_CODING_AGENT_DIR = box.agentDir;
	process.env.PI_OFFLINE = "1";
	delete process.env.PI_EXTENSIBLE_WORKFLOWS_SETTINGS_FILE;
}

async function faux() {
	const searchPaths = createRequire(import.meta.resolve("@earendil-works/pi-coding-agent")).resolve.paths("@earendil-works/pi-ai") ?? [];
	const fauxPath = searchPaths.map((path) => join(path, "@earendil-works/pi-ai/dist/providers/faux.js")).find(existsSync);
	if (!fauxPath) throw new Error("Pi's AI dependency must be installed");
	return import(pathToFileURL(fauxPath).href);
}

export interface ChildOptions {
	/** Effective piewf settings, delivered exactly like piewf's in-process transport: `session_start.settings`. Undefined for an ordinary session. */
	settings?: Record<string, unknown>;
	extensions?: Array<string | ExtensionFactory>;
	/** Scripted model replies. Defaults to plain answers. */
	script?: (helpers: { text(value: string): unknown; read(path: string): unknown }) => unknown[];
	tools?: string[];
	/** Reuse a session manager, as a resumed or reopened session file would. */
	sessionManager?: SessionManager;
}

/** A session that loads real extension files through Pi's loader, with an offline faux model. */
export async function startChild(box: Sandbox, options: ChildOptions = {}) {
	const { fauxProvider, fauxAssistantMessage } = await faux();
	const provider = fauxProvider({ models: [{ id: "model-a" }], tokensPerSecond: Infinity });
	const { fauxToolCall } = await faux();
	// What each provider call received, to show which Rule messages really reached the model.
	const contexts: string[] = [];
	const steps = options.script
		? options.script({ text: (value) => fauxAssistantMessage(value), read: (path) => fauxAssistantMessage(fauxToolCall("read", { path })) })
		: Array.from({ length: 4 }, () => fauxAssistantMessage("Done."));
	provider.setResponses(steps.map((step) => (context: { messages: unknown }) => { contexts.push(JSON.stringify(context.messages)); return step; }));
	const modelRuntime = await ModelRuntime.create({ authPath: join(box.agentDir, "auth.json"), modelsPath: null });
	modelRuntime.registerNativeProvider(provider.provider);
	const settingsManager = SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false } });
	const extensions = options.extensions ?? [PI_RULES_ENTRY, INTEGRATION_ENTRY];
	const resourceLoader = new DefaultResourceLoader({
		cwd: box.home, agentDir: box.agentDir, settingsManager,
		noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true,
		additionalExtensionPaths: extensions.filter((entry): entry is string => typeof entry === "string"),
		extensionFactories: extensions.filter((entry): entry is ExtensionFactory => typeof entry !== "string"),
		agentsFilesOverride: () => ({ agentsFiles: [] }),
	});
	isolate(box);
	await resourceLoader.reload();
	const { session } = await createAgentSession({
		cwd: box.home, agentDir: box.agentDir, modelRuntime, model: provider.getModel(), resourceLoader, settingsManager,
		sessionManager: options.sessionManager ?? SessionManager.inMemory(box.home), tools: options.tools ?? [],
		...(options.settings === undefined ? {} : { sessionStartEvent: { type: "session_start", reason: "startup", settings: options.settings } as never }),
	});
	const errors: Array<{ extensionPath: string; event: string; error: string }> = [];
	await session.bindExtensions({ onError: (error) => errors.push(error as never) });
	return {
		session,
		errors,
		provider,
		contexts,
		/** Identities of the Rule messages on the active branch, in order. */
		loaded(): string[] {
			return session.sessionManager.getBranch().flatMap((entry) => {
				if (entry.type !== "custom_message" || entry.customType !== "pi-rules") return [];
				const details = entry.details as { identity?: string; rules?: Array<{ identity: string }> };
				return details.rules ? details.rules.map((rule) => rule.identity) : [details.identity ?? ""];
			});
		},
		async close() { session.dispose(); },
	};
}

// ---- Real piewf in-process transport against a local OpenAI-compatible server (no network, no paid calls) -------------

import { createServer, type Server } from "node:http";

export interface MockModel {
	/** Request bodies in arrival order. Rule messages are visible here, exactly as a provider would receive them. */
	requests: Array<{ messages: Array<{ role: string; content: unknown }> }>;
	close(): Promise<void>;
}

/** Writes models.json for a local provider and serves canned streaming replies. */
export async function mockModel(agentDir: string): Promise<MockModel> {
	const requests: MockModel["requests"] = [];
	const server: Server = createServer((request, response) => {
		let body = "";
		request.on("data", (chunk) => { body += chunk; });
		request.on("end", () => {
			const parsed = JSON.parse(body) as { messages: Array<{ role: string; content: unknown }>; tools?: Array<{ function: { name: string } }> };
			requests.push(parsed);
			response.writeHead(200, { "content-type": "text/event-stream" });
			const chunk = (delta: object, finish: string | null) => `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 0, model: "m", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
			// A workflow agent must finish through its result tool; plain sessions just answer.
			const submit = parsed.tools?.some((tool) => tool.function.name === "workflow_result") && parsed.messages.at(-1)?.role !== "tool";
			if (submit) {
				response.write(chunk({ role: "assistant", tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "workflow_result", arguments: JSON.stringify({ result: "ok" }) } }] }, null));
				response.write(chunk({}, "tool_calls"));
			} else {
				response.write(chunk({ role: "assistant", content: "Done." }, null));
				response.write(chunk({}, "stop"));
			}
			response.write(`data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 0, model: "m", choices: [], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })}\n\n`);
			response.end("data: [DONE]\n\n");
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address() as { port: number };
	writeFileSync(join(agentDir, "models.json"), JSON.stringify({ providers: { mock: { baseUrl: `http://127.0.0.1:${port}/v1`, api: "openai-completions", apiKey: "unused", models: [{ id: "m" }] } } }));
	return { requests, close: () => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }) };
}

/** Text of every `<system-reminder>` Rule block that reached the provider, by Rule path. */
export function ruleBlocks(model: MockModel, request = model.requests.length - 1): string[] {
	const text = JSON.stringify(model.requests[request]?.messages ?? []);
	return [...text.matchAll(/Contents of ([^:]+?\.md):/g)].map((match) => match[1] ?? "");
}

import { WorkflowAgentExecutor } from "pi-extensible-workflows";
import { loadingRegistry, resetWorkflowRegistry } from "pi-extensible-workflows/registry";
import * as registryModule from "pi-extensible-workflows/registry";
import { registerWithPiewf } from "./host.ts";

export const INTEGRATION_ROOT = join(here, "..", "..");

export interface PiewfHost {
	box: Sandbox;
	model: MockModel;
	/** Validators and hooks exactly as the host registry holds them after this package registered. */
	run(options: PiewfRun): Promise<PiewfOutcome>;
	close(): Promise<void>;
}

export interface PiewfRun {
	/** Effective settings of the agent: what piewf computed from global, project and role settings. */
	settings: Record<string, unknown>;
	/** Extension selectors as a role or call sets them (ordered, `!` removes). */
	extensions?: string[];
	/** Role resolved by the real @piewf/pi-ext-roles preparation hook from `<agentDir>/pi-ext-roles/roles/<role>.md`. */
	role?: string;
	/** Global piewf settings file content, e.g. extensionSettings; trusted project settings go to `<cwd>/.pi/pi-extensible-workflows/settings.json`. */
	/** A nested agent inherits its parent's effective settings; piewf passes them through this option. */
	inherited?: Record<string, unknown>;
	label?: string;
	/** A captured launch configuration, as piewf passes to retry and resume. Settings in it win over the root's current settings. */
	configuration?: unknown;
	/** Receives the configuration piewf froze for this agent, which retry and resume reuse. */
	capture?: (configuration: unknown) => void;
}

export interface PiewfOutcome {
	error?: { code?: string; message: string };
	/** Rule files that reached the provider in the agent's last request. */
	rules: string[];
	/** Number of provider requests this run made. */
	requests: number;
}

/** A real piewf host registry and executor (public API) running agents through piewf's own in-process transport. */
export async function piewfHost(box: Sandbox, packages: string[] = [PI_RULES_ROOT, INTEGRATION_ROOT], withRoles = false): Promise<PiewfHost> {
	writeFileSync(join(box.agentDir, "settings.json"), JSON.stringify({ packages }));
	const model = await mockModel(box.agentDir);
	isolate(box);
	resetWorkflowRegistry();
	registerWithPiewf(registryModule as never, import.meta.url);
	if (withRoles) {
		const { registerWorkflowRoles } = await import("@piewf/pi-ext-roles/workflow");
		registerWorkflowRoles({ events: { on: () => () => {}, emit() {} } } as never, registryModule as never, import.meta.url);
	}
	const registry = loadingRegistry();
	registry.freeze();
	return {
		box,
		model,
		async run(run) {
			isolate(box);
			const executor = new WorkflowAgentExecutor({
				cwd: box.home, model: { provider: "mock", model: "m" }, tools: new Set(), agentDir: box.agentDir, extensionSettings: run.settings, knownModels: new Set(["mock/m"]), availableModels: new Set(["mock/m"]),
				validateExtensionSettings: (settings: never, context: never) => registry.validateExtensionSettings(settings, context),
				agentSetupHooks: registry.agentSetupHooks(), agentPreparationHooks: registry.agentPreparationHooks(),
			} as never);
			const options = { label: run.label ?? "agent", workflowName: "test", ...(run.role || run.extensions ? { agentOptions: { ...(run.role ? { role: run.role } : {}), ...(run.extensions ? { extensions: run.extensions } : {}) } } : {}), ...(run.inherited ? { inheritedExtensionSettings: run.inherited } : {}), ...(run.configuration ? { configuration: run.configuration } : {}), ...(run.capture ? { onConfiguration: run.capture } : {}) };
			let error: PiewfOutcome["error"];
			try {
				await executor.execute(`task ${options.label}.`, options as never);
			} catch (caught) {
				error = { ...(typeof (caught as { code?: unknown }).code === "string" ? { code: (caught as { code: string }).code } : {}), message: caught instanceof Error ? caught.message : String(caught) };
			}
			// Concurrent runs share one server: attribute requests by the task text that only this run sends.
			const own = model.requests.map((request, index) => ({ request, index })).filter(({ request }) => JSON.stringify(request.messages).includes(`task ${options.label}.`));
			const last = own.at(-1)?.index;
			return { ...(error ? { error } : {}), rules: last === undefined ? [] : ruleBlocks(model, last).map((path) => path.split("/rules/")[1] ?? path), requests: own.length };
		},
		async close() { await model.close(); resetWorkflowRegistry(); },
	};
}

/** Captures console output while `run` executes, so reported errors and warnings can be asserted. */
export async function captureConsole<T>(run: () => Promise<T>): Promise<{ value: T; errors: string[]; warnings: string[] }> {
	const errors: string[] = [];
	const warnings: string[] = [];
	const original = { error: console.error, warn: console.warn };
	console.error = (...args: unknown[]) => { errors.push(args.join(" ")); };
	console.warn = (...args: unknown[]) => { warnings.push(args.join(" ")); };
	try {
		return { value: await run(), errors, warnings };
	} finally {
		console.error = original.error;
		console.warn = original.warn;
	}
}
