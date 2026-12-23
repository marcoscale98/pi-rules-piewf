import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { latestRecord, POLICY_RECORD_TYPE, readDelivery, SETTINGS_FILE_ENV } from "./delivery.ts";

const settingsFile = (content: string) => {
	const path = join(mkdtempSync(join(tmpdir(), "pi-rules-piewf-delivery-")), "settings.json");
	writeFileSync(path, content);
	return path;
};

test("an ordinary session has no delivery", () => {
	assert.deepEqual(readDelivery({}, {}, []), { kind: "none" });
});

test("reads in-process settings from the session start event, which win over the environment and the record", () => {
	const file = settingsFile('{"other":1}');
	const record = [{ type: "custom", customType: POLICY_RECORD_TYPE, data: { settings: { old: 1 } } }];
	assert.deepEqual(readDelivery({ settings: { a: 1 } }, { [SETTINGS_FILE_ENV]: file }, record), { kind: "settings", via: "in-process", settings: { a: 1 } });
	assert.deepEqual(readDelivery({ settings: {} }, {}, record), { kind: "settings", via: "in-process", settings: {} }, "an empty map is a delivery, not an absence");
});

test("reads external-process settings from the file piewf names", () => {
	assert.deepEqual(readDelivery({}, { [SETTINGS_FILE_ENV]: settingsFile('{"pi-rules-piewf":{"rules":["!*"]}}') }, []), {
		kind: "settings", via: "external-process", settings: { "pi-rules-piewf": { rules: ["!*"] } },
	});
});

test("reports unreadable or malformed deliveries instead of guessing", () => {
	const missing = readDelivery({}, { [SETTINGS_FILE_ENV]: "/nonexistent/settings.json" }, []);
	assert.equal(missing.kind, "error");
	assert.match((missing as { message: string }).message, /cannot read the extension settings file from PI_EXTENSIBLE_WORKFLOWS_SETTINGS_FILE/);
	const notObject = readDelivery({}, { [SETTINGS_FILE_ENV]: settingsFile("[1]") }, []);
	assert.match((notObject as { message: string }).message, /does not contain a JSON object/);
	assert.equal(readDelivery({}, { [SETTINGS_FILE_ENV]: settingsFile("{nope") }, []).kind, "error");
	assert.equal(readDelivery({ settings: "x" }, {}, []).kind, "error");
});

test("uses this package's own record only to bridge a reload", () => {
	const record = [
		{ type: "custom", customType: POLICY_RECORD_TYPE, data: { settings: { first: 1 } } },
		{ type: "message" },
		{ type: "custom", customType: POLICY_RECORD_TYPE, data: { settings: { last: 1 } } },
	];
	assert.deepEqual(readDelivery({ reason: "reload" }, {}, record), { kind: "settings", via: "session record", settings: { last: 1 } });
	for (const reason of ["startup", "resume", "new", "fork", undefined]) {
		assert.deepEqual(readDelivery({ reason }, {}, record), { kind: "none" }, `a ${reason} start without delivery is an ordinary session`);
	}
	assert.deepEqual(readDelivery({ reason: "reload", settings: {} }, {}, record), { kind: "settings", via: "in-process", settings: {} }, "an explicit delivery beats the record");
	assert.deepEqual(latestRecord(record), { last: 1 });
	assert.equal(latestRecord([]), undefined);
});
