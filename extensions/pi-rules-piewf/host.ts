/**
 * The piewf-host half: a settings validator (blocking, used by launch and `piewf doctor`) and a launch check that refuses to start an
 * agent whose policy cannot be applied. Only piewf's public extension API is used.
 */
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { NAMESPACE, parsePolicy } from "./policy.ts";

export const HOOK_NAME = "piRulesPiewfPolicy";
const HEADLINE = "pi-rules-piewf";
export const SUPPORTED_CONTRACT = 1;

interface PackageInfo {
	name: string;
	version?: string;
	filterContracts: readonly number[];
}

export function packageOfExtension(path: string): PackageInfo | undefined {
	// Built-in extensions ("builtin:codemode") are not files; resolving them would walk up from the working directory.
	if (!isAbsolute(path)) return undefined;
	let directory: string;
	try {
		directory = dirname(realpathSync(path));
	} catch {
		directory = dirname(path);
	}
	for (;;) {
		const manifest = join(directory, "package.json");
		if (existsSync(manifest)) {
			try {
				const parsed = JSON.parse(readFileSync(manifest, "utf8")) as { name?: unknown; version?: unknown; piRules?: { sessionFilterContracts?: unknown } };
				if (typeof parsed.name === "string") {
					const contracts = parsed.piRules?.sessionFilterContracts;
					return {
						name: parsed.name,
						...(typeof parsed.version === "string" ? { version: parsed.version } : {}),
						filterContracts: Array.isArray(contracts) ? contracts.filter((value): value is number => typeof value === "number") : [],
					};
				}
			} catch {
				// An unreadable manifest is skipped like a missing one.
			}
		}
		const parent = dirname(directory);
		if (parent === directory) return undefined;
		directory = parent;
	}
}

/** Problems that make the policy unappliable, from the extensions the child actually loaded. Empty when fine or not inspectable. */
export function childProblems(extensions: readonly string[]): string[] {
	const packages = extensions.map(packageOfExtension).filter((value): value is PackageInfo => value !== undefined);
	const problems: string[] = [];
	const rules = packages.find((entry) => entry.name === "pi-rules");
	if (!rules) {
		problems.push("pi-rules is not loaded in this agent: its extension selection excludes it. Add pi-rules to the agent's extensions (role frontmatter or workflow settings) or drop extensionSettings.pi-rules-piewf from this agent's effective settings.");
	} else if (!rules.filterContracts.includes(SUPPORTED_CONTRACT)) {
		const declared = rules.filterContracts.length > 0 ? `v${rules.filterContracts.join(", v")}` : "none";
		problems.push(`pi-rules${rules.version ? ` ${rules.version}` : ""} declares session filter contracts ${declared}, but pi-rules-piewf needs v${SUPPORTED_CONTRACT}. Update pi-rules to a release that supports contract v${SUPPORTED_CONTRACT}.`);
	}
	if (!packages.some((entry) => entry.name === "pi-rules-piewf")) {
		problems.push("pi-rules-piewf is not loaded in this agent, so it cannot deliver the policy to pi-rules and every Rule would stay enabled. Add pi-rules-piewf to the agent's extensions or drop extensionSettings.pi-rules-piewf from this agent's effective settings.");
	}
	return problems;
}

interface Transport {
	readonly id: string;
	createSession(prepared: unknown, context: unknown): Promise<{ dispose(): Promise<void>; getResourceInspection?(): { readonly extensions: readonly string[] } }>;
}

interface Registry {
	registerWorkflowExtension(extension: unknown): void;
	loadingRegistry(): { readonly frozen: boolean; registrations?(): ReadonlyArray<{ headline: string; source?: string }> };
}

export function describeSource(context: { source: string; settingsPath?: string }): string {
	if (context.source === "effective") return `effective settings of this agent: global or trusted project settings combined with its role${context.settingsPath ? `; settings file ${context.settingsPath}` : ""}`;
	return `${context.source} settings${context.settingsPath ? ` ${context.settingsPath}` : ""}`;
}

export function registerWithPiewf(registry: Registry, source: string): boolean {
	// An in-process child loads this package while the host registry is frozen: the host already registered it.
	const loading = registry.loadingRegistry();
	if (loading.frozen) return false;
	// Several sessions in one process without a piewf host to reset the registry load this package more than once.
	if (loading.registrations?.().some((entry) => entry.headline === HEADLINE && entry.source === source)) return false;
	registry.registerWorkflowExtension({
		version: "1.0.0",
		headline: HEADLINE,
		source,
		validateSettings(settings: Readonly<Record<string, unknown>>, context: { source: string; settingsPath?: string }) {
			parsePolicy(settings, describeSource(context));
		},
		agentSetupHooks: {
			[HOOK_NAME]: {
				setup(agent: { transport: Transport }, context: { settings: Readonly<Record<string, unknown>>; mode?: string }) {
					if (context.mode === "inspection") return;
					const policy = parsePolicy(context.settings);
					// Every explicit policy, even one that removes nothing, needs both packages: they validate it and report unmatched selectors.
					if (!policy) return;
					const inner = agent.transport;
					agent.transport = Object.create(inner, {
						createSession: {
							async value(prepared: unknown, transportContext: unknown) {
								const session = await inner.createSession(prepared, transportContext);
								// Transports that cannot list loaded extensions (external processes) are checked by the child itself.
								const inspection = session.getResourceInspection?.();
								const problems = inspection ? childProblems(inspection.extensions) : [];
								if (problems.length > 0) {
									await session.dispose().catch(() => undefined);
									throw new Error(`pi-rules-piewf cannot apply extensionSettings.${NAMESPACE}: ${problems.join(" ")}`);
								}
								return session;
							},
						},
					});
				},
			},
		},
	});
	return true;
}
