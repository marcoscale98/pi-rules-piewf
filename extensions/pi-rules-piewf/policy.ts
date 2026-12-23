/**
 * Policy format, validation and selector evaluation for `extensionSettings.pi-rules-piewf.rules`.
 *
 * Selector semantics are piewf's own resource selectors (`selectResourcesByLayers`), reused from its public `./utils` export,
 * so `!*`, `*`, nested identities and ordering behave exactly like piewf's skills and extensions selectors.
 */
import { selectResourcesByLayers, unmatchedResourcePatterns, validateResourcePattern } from "pi-extensible-workflows/utils";

export const NAMESPACE = "pi-rules-piewf";

export interface RulesPolicy {
	readonly rules: readonly string[];
}

const ALL_SELECTORS = new Set(["*", "!*"]);

function describeOrigin(origin: string): string {
	return origin ? ` (${origin})` : "";
}

/**
 * Returns the validated policy, or `undefined` when the namespace is absent.
 * Throws an Error naming the namespace, the field or selector, and the reason. Never falls back to "all Rules".
 */
export function parsePolicy(settings: Readonly<Record<string, unknown>> | undefined, origin = ""): RulesPolicy | undefined {
	const value = settings?.[NAMESPACE];
	if (value === undefined) return undefined;
	const where = `extensionSettings.${NAMESPACE}`;
	const suffix = describeOrigin(origin);
	if (value === null || typeof value !== "object" || Array.isArray(value)) {
		throw new Error(`${where} must be an object with a "rules" array${suffix}`);
	}
	const record = value as Record<string, unknown>;
	for (const key of Object.keys(record)) {
		if (key !== "rules") throw new Error(`${where}.${key} is not a supported field; only "rules" is supported${suffix}`);
	}
	if (record.rules === undefined) return { rules: [] };
	if (!Array.isArray(record.rules)) throw new Error(`${where}.rules must be an array of selector strings${suffix}`);
	const rules: string[] = [];
	for (const [index, entry] of record.rules.entries()) {
		const field = `${where}.rules[${String(index)}]`;
		if (typeof entry !== "string" || !entry.trim()) throw new Error(`${field} must be a non-empty string${suffix}`);
		const selector = entry.trim();
		try {
			validateResourcePattern(selector);
		} catch (error) {
			throw new Error(`${field} ${JSON.stringify(selector)} is not a valid selector: ${error instanceof Error ? error.message : String(error)}${suffix}`);
		}
		rules.push(selector);
	}
	return { rules };
}

/** Ordered selectors over the winning identities. The result keeps the input order, which pi-rules ignores anyway. */
export function selectIdentities(policy: RulesPolicy, identities: readonly string[]): string[] {
	return selectResourcesByLayers([policy.rules], identities);
}

/** Valid selectors that match no discovered identity. `*` and `!*` are never reported: they are whole-catalog switches. */
export function unmatchedSelectors(policy: RulesPolicy, identities: readonly string[]): string[] {
	return unmatchedResourcePatterns(policy.rules.filter((selector) => !ALL_SELECTORS.has(selector)), identities);
}
