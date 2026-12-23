/**
 * How the child learns its effective piewf `extensionSettings`. Public piewf contract only:
 * - in-process transports: `event.settings` on `session_start`;
 * - external-process transports: the JSON file named by `PI_EXTENSIBLE_WORKFLOWS_SETTINGS_FILE`;
 * - this package's own session record, only to survive a reload that carries no settings.
 */
import { readFileSync } from "node:fs";

export const SETTINGS_FILE_ENV = "PI_EXTENSIBLE_WORKFLOWS_SETTINGS_FILE";
export const POLICY_RECORD_TYPE = "pi-rules-piewf:policy";

export type Delivery =
	| { kind: "none" }
	| { kind: "settings"; via: "in-process" | "external-process" | "session record"; settings: Readonly<Record<string, unknown>> }
	| { kind: "error"; message: string };

interface BranchEntry {
	type?: string;
	customType?: string;
	data?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The settings last recorded in the session, if any. `{}` means "no policy" and supersedes earlier records. */
export function latestRecord(branch: readonly BranchEntry[]): Readonly<Record<string, unknown>> | undefined {
	for (let index = branch.length - 1; index >= 0; index--) {
		const entry = branch[index];
		if (entry?.type === "custom" && entry.customType === POLICY_RECORD_TYPE && isRecord(entry.data) && isRecord(entry.data.settings)) return entry.data.settings;
	}
	return undefined;
}

/**
 * The session record only bridges a reload, whose `session_start` carries no settings. Any other start without a delivery is an
 * ordinary session, even if its session file once belonged to a piewf agent.
 */
export function readDelivery(
	event: { settings?: unknown; reason?: string },
	environment: Record<string, string | undefined>,
	branch: readonly BranchEntry[],
): Delivery {
	if (event.settings !== undefined) {
		if (!isRecord(event.settings)) return { kind: "error", message: "piewf delivered extension settings that are not a JSON object" };
		return { kind: "settings", via: "in-process", settings: event.settings };
	}
	const file = environment[SETTINGS_FILE_ENV];
	if (file) {
		let parsed: unknown;
		try {
			parsed = JSON.parse(readFileSync(file, "utf8"));
		} catch (error) {
			return { kind: "error", message: `cannot read the extension settings file from ${SETTINGS_FILE_ENV} (${file}): ${error instanceof Error ? error.message : String(error)}` };
		}
		if (!isRecord(parsed)) return { kind: "error", message: `${SETTINGS_FILE_ENV} (${file}) does not contain a JSON object` };
		return { kind: "settings", via: "external-process", settings: parsed };
	}
	if (event.reason === "reload") {
		const recorded = latestRecord(branch);
		if (recorded) return { kind: "settings", via: "session record", settings: recorded };
	}
	return { kind: "none" };
}
