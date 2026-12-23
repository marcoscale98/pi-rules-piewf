import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { latestRecord, POLICY_RECORD_TYPE, readDelivery } from "./delivery.ts";

const CHANNEL = "pi-rules:session-filter";
const CONTRACT = 1;
const OWNER = "pi-rules-piewf";
const NAMESPACE_KEY = "pi-rules-piewf";

export interface Dependencies {
	policy: typeof import("./policy.ts");
	register(): boolean;
}

export interface IntegrationOptions {
	environment?: Record<string, string | undefined>;
	/** Test seam: how the piewf-dependent modules are loaded. Failing here is the "piewf is missing" case. */
	loadDependencies?: () => Promise<Dependencies>;
}

async function loadDependencies(): Promise<Dependencies> {
	const policy = await import("./policy.ts");
	const host = await import("./host.ts");
	const registry = (await import("pi-extensible-workflows/registry")) as unknown as Parameters<typeof host.registerWithPiewf>[0];
	if (typeof registry.registerWorkflowExtension !== "function" || typeof registry.loadingRegistry !== "function") {
		throw new Error("the installed pi-extensible-workflows does not export the workflow extension registry");
	}
	return { policy, register: () => host.registerWithPiewf(registry, import.meta.url) };
}

type Reply = { status: "accepted"; contract: number } | { status: "rejected"; reason: string; supported?: readonly number[]; message?: string };

function report(ctx: ExtensionContext, message: string, type: "warning" | "error"): void {
	if (ctx.hasUI) ctx.ui.notify(message, type);
	else if (type === "error") console.error(message);
	else console.warn(message);
}

/**
 * Child-side half. In a piewf child it reads the effective policy piewf delivered and registers one session filter with pi-rules.
 * Ordinary sessions receive no delivery and are left untouched. Any failure with an active policy blocks the agent's prompts
 * and reports an actionable error: an active integration never lets an unrestricted catalog through.
 */
export default async function piRulesPiewf(pi: ExtensionAPI, options: IntegrationOptions = {}): Promise<void> {
	const environment = options.environment ?? process.env;
	let dependencyError: string | undefined;
	let registrationError: string | undefined;
	let policyModule: Dependencies["policy"] | undefined;
	try {
		const dependencies = await (options.loadDependencies ?? loadDependencies)();
		policyModule = dependencies.policy;
		try {
			// An in-process child finds the registry frozen: the host already registered this package.
			dependencies.register();
		} catch (error) {
			registrationError = `pi-rules-piewf could not register its settings validator and launch check with piewf: ${error instanceof Error ? error.message : String(error)}. Rule policies will not be validated at launch.`;
		}
	} catch (error) {
		dependencyError = `pi-rules-piewf cannot use pi-extensible-workflows (${error instanceof Error ? error.message : String(error)}). Install its dependencies in the pi-rules-piewf package directory, or remove the package if you do not use Pi-extensible-workflows.`;
	}

	let blocked: string | undefined;
	const reportedUnmatched = new Set<string>();

	const requestFilter = (filter: (identities: readonly string[]) => readonly string[]): Reply | undefined => {
		let reply: Reply | undefined;
		pi.events.emit(CHANNEL, { contract: CONTRACT, owner: OWNER, filter, reply: (value: Reply) => { reply = value; } });
		return reply;
	};

	// While blocked the agent refuses prompts, and no pi-rules message may reach a provider even when something else starts a turn.
	pi.on("input", async () => (blocked === undefined ? { action: "continue" as const } : { action: "handled" as const }));
	pi.on("context", async (event) => {
		if (blocked === undefined) return;
		const messages = (event.messages as Array<{ role?: string; customType?: string }>).filter((message) => !(message.role === "custom" && message.customType === "pi-rules"));
		return messages.length === event.messages.length ? undefined : { messages: messages as never };
	});

	pi.on("session_shutdown", async () => {
		blocked = undefined;
		reportedUnmatched.clear();
	});

	pi.on("session_start", async (event, ctx) => {
		blocked = undefined;
		reportedUnmatched.clear();
		const branch = ctx.sessionManager.getBranch();
		/**
		 * Refuses the agent and, where pi-rules is there to listen, makes it offer no Rules at all: a compatible pi-rules
		 * is told to keep nothing, and the context hook above removes whatever an older one may have committed.
		 */
		const block = (message: string, restrictRules = true) => {
			blocked = message;
			report(ctx, message, "error");
			try {
				pi.appendEntry(`${OWNER}:error`, { message });
			} catch {
				// The error was already reported.
			}
			if (restrictRules) requestFilter(() => []);
		};
		// The record bridges a reload only. Keep it equal to the latest explicit delivery so an old policy can never come back.
		const record = (namespace: unknown) => {
			const effective = namespace === undefined ? {} : { [NAMESPACE_KEY]: namespace };
			if (JSON.stringify(latestRecord(branch) ?? {}) === JSON.stringify(effective)) return;
			try {
				pi.appendEntry(POLICY_RECORD_TYPE, { settings: effective });
			} catch {
				// Only needed to survive a reload; the policy itself is already in force.
			}
		};

		const delivery = readDelivery(event as { settings?: unknown; reason?: string }, environment, branch);
		if (registrationError) report(ctx, registrationError, "error");
		if (delivery.kind === "none") {
			record(undefined);
			if (dependencyError) report(ctx, dependencyError, "error");
			return;
		}
		if (delivery.kind === "error") {
			block(`pi-rules-piewf: ${delivery.message}. The Rule policy cannot be applied, so this agent will not run. Check the piewf version and its extension settings delivery.`);
			return;
		}
		const namespace = delivery.settings[NAMESPACE_KEY];
		if (delivery.via !== "session record") record(namespace);
		if (namespace === undefined) {
			if (dependencyError) report(ctx, dependencyError, "error");
			return;
		}
		// From here on the policy is explicit, whatever it selects: every failure must keep Rules out.
		if (dependencyError || !policyModule) {
			block(dependencyError ?? "pi-rules-piewf: the policy module is unavailable.");
			return;
		}
		const { parsePolicy, selectIdentities, unmatchedSelectors } = policyModule;
		let policy;
		try {
			policy = parsePolicy(delivery.settings, `delivered by piewf (${delivery.via})`);
		} catch (error) {
			block(`pi-rules-piewf: invalid Rule policy: ${error instanceof Error ? error.message : String(error)}. Fix extensionSettings.${NAMESPACE_KEY} in the settings or role that applies to this agent.`);
			return;
		}
		const activePolicy = policy!;
		const reply = requestFilter((identities) => {
			for (const selector of unmatchedSelectors(activePolicy, identities)) {
				if (reportedUnmatched.has(selector)) continue;
				reportedUnmatched.add(selector);
				report(ctx, `pi-rules-piewf: selector ${JSON.stringify(selector)} matches no discovered Rule (renamed or missing?). Selectors are never undone by later entries.`, "warning");
			}
			return selectIdentities(activePolicy, identities);
		});
		if (!reply) {
			block(`pi-rules-piewf: pi-rules did not acknowledge the Rule policy. pi-rules is not loaded in this agent or is too old for session filter contract v${CONTRACT}. Enable a pi-rules release that supports contract v${CONTRACT} in this agent's extensions.`, false);
		} else if (reply.status === "rejected") {
			const supported = reply.supported?.length ? ` (pi-rules supports v${reply.supported.join(", v")})` : "";
			block(`pi-rules-piewf: pi-rules rejected the Rule policy: ${reply.reason}${supported}. ${reply.message ?? ""}`.trim(), false);
		}
	});
}
