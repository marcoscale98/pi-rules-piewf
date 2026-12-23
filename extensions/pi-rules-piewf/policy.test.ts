import { test } from "node:test";
import { strict as assert } from "node:assert";
import { selectResourcesByLayers } from "pi-extensible-workflows/utils";
import { parsePolicy, selectIdentities, unmatchedSelectors } from "./policy.ts";

const IDENTITIES = ["git.md", "git/commit.md", "git/private.md", "docs/readme.md", "readme.md", "nested/deep/readme.md"];
const select = (rules: string[], identities = IDENTITIES) => selectIdentities(parsePolicy({ "pi-rules-piewf": { rules } })!, identities);

test("selects eligible Rules from the ordered selectors, as in the specification table", () => {
	assert.deepEqual(select([]), IDENTITIES);
	assert.deepEqual(select(["*"]), IDENTITIES);
	assert.deepEqual(select(["git.md"]), IDENTITIES, "a positive selector alone does not restrict the initial set");
	assert.deepEqual(select(["!*"]), []);
	assert.deepEqual(select(["!git/**"]), ["git.md", "docs/readme.md", "readme.md", "nested/deep/readme.md"]);
	assert.deepEqual(select(["!*", "git/**", "!git/private.md"]), ["git/commit.md"]);
});

test("evaluates in order: later positives re-enable, later negatives remove, missing selectors never undo earlier ones", () => {
	assert.deepEqual(select(["!git/**", "git/commit.md"]), ["git.md", "git/commit.md", "docs/readme.md", "readme.md", "nested/deep/readme.md"]);
	assert.deepEqual(select(["!*", "git.md", "!git.md"]), []);
	assert.deepEqual(select(["!*", "missing.md"]), [], "an unmatched selector selects nothing and never restores the catalog");
	assert.deepEqual(select(["*", "!*"]), []);
	assert.deepEqual(select(["!*", "*"]), IDENTITIES);
});

test("matches normalized relative identities, so equal basenames stay distinct", () => {
	assert.deepEqual(select(["!*", "readme.md"]), ["readme.md"]);
	assert.deepEqual(select(["!*", "docs/readme.md"]), ["docs/readme.md"]);
	assert.deepEqual(select(["!*", "nested/**"]), ["nested/deep/readme.md"]);
	assert.deepEqual(select(["!readme.md"]), IDENTITIES.filter((identity) => identity !== "readme.md"));
	assert.deepEqual(select(["!*", "**/readme.md"]), ["docs/readme.md", "readme.md", "nested/deep/readme.md"]);
});

test("is the piewf resource selector, not a lookalike", () => {
	const layers = [
		["!*", "git/**", "!git/private.md"], ["!**/readme.md", "docs/*"], ["*"], [], ["!*", "{git,docs}/*.md"], ["!nested/**", "nested/deep/readme.md", "!git.md"],
	];
	for (const rules of layers) assert.deepEqual(select(rules), selectResourcesByLayers([rules], IDENTITIES), JSON.stringify(rules));
});

test("reports valid selectors that match no discovered Rule, except the whole-catalog switches", () => {
	const policy = parsePolicy({ "pi-rules-piewf": { rules: ["!*", "git/commit.md", "renamed.md", "old/**"] } })!;
	assert.deepEqual(unmatchedSelectors(policy, IDENTITIES), ["renamed.md", "old/**"]);
	assert.deepEqual(unmatchedSelectors(parsePolicy({ "pi-rules-piewf": { rules: ["!*"] } })!, []), []);
});

test("treats a missing namespace as no policy and an empty namespace as no restriction", () => {
	assert.equal(parsePolicy({}), undefined);
	assert.equal(parsePolicy({ other: { rules: ["!*"] } }), undefined);
	assert.deepEqual(parsePolicy({ "pi-rules-piewf": {} }), { rules: [] });
});

test("rejects malformed policies naming the namespace, field, selector and reason", () => {
	const origin = "global settings /x/settings.json";
	const cases: Array<[unknown, RegExp]> = [
		[[], /extensionSettings\.pi-rules-piewf must be an object with a "rules" array/],
		["!*", /must be an object/],
		[null, /must be an object/],
		[{ rules: "!*" }, /extensionSettings\.pi-rules-piewf\.rules must be an array of selector strings/],
		[{ rules: { a: 1 } }, /rules must be an array/],
		[{ rules: ["!*", 3] }, /rules\[1\] must be a non-empty string/],
		[{ rules: ["!*", "  "] }, /rules\[1\] must be a non-empty string/],
		[{ rules: ["!*", "!"] }, /rules\[1\] "!" is not a valid selector: Empty minimatch pattern "!"/],
		[{ rules: ["!*"], extra: 1 }, /pi-rules-piewf\.extra is not a supported field/],
	];
	for (const [value, message] of cases) {
		assert.throws(() => parsePolicy({ "pi-rules-piewf": value } as never, origin), (error: Error) => message.test(error.message) && error.message.endsWith(`(${origin})`), JSON.stringify(value));
	}
});
