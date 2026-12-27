// The start screen's ring follows the model trigger. A trigger that does not name exactly one offered account shows none.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { providerShown, shownAccount } from "../start-picker.ts";

const rows = [
	{
		provider: "go-1",
		name: "OpenCode Go",
		models: [{ name: "DeepSeek V4.1 Flash 1214" }, { name: "Other" }],
	},
	{
		provider: "go-2",
		name: "OpenCode Go backup",
		models: [{ name: "DeepSeek V4.1 Flash 1214" }],
	},
] as const;

describe("start composer account", () => {
	it("reads the model name and the account inside the picker's parentheses", () => {
		assert.deepEqual(shownAccount("DeepSeek V4.1 Flash 1214", "(OpenCode Go)"), {
			model: "DeepSeek V4.1 Flash 1214",
			account: "OpenCode Go",
		});
	});

	it("ignores a trigger that is still loading or names no account", () => {
		assert.equal(shownAccount(undefined, undefined), undefined);
		assert.equal(shownAccount("Choose a model", undefined), undefined);
		assert.equal(shownAccount("DeepSeek V4.1 Flash 1214", "OpenCode Go"), undefined);
		assert.equal(shownAccount("  ", "(OpenCode Go)"), undefined);
		assert.equal(shownAccount("DeepSeek V4.1 Flash 1214", "()"), undefined);
	});

	it("keeps an account name that itself contains parentheses", () => {
		assert.deepEqual(shownAccount("Model", "(Work (personal))"), {
			model: "Model",
			account: "Work (personal)",
		});
	});

	it("selects the one offered account the trigger names", () => {
		const shown = shownAccount("DeepSeek V4.1 Flash 1214", "(OpenCode Go)");
		assert.ok(shown);
		assert.equal(providerShown(rows, shown), "go-1");
	});

	it("selects nothing when the same model and account are offered twice", () => {
		const shown = shownAccount("DeepSeek V4.1 Flash 1214", "(OpenCode Go)");
		assert.ok(shown);
		const doubled = [rows[0], { ...rows[0], provider: "go-1b" }];
		assert.equal(providerShown(doubled, shown), undefined);
	});

	it("selects nothing when the named model is not on that account", () => {
		const shown = shownAccount("Missing", "(OpenCode Go)");
		assert.ok(shown);
		assert.equal(providerShown(rows, shown), undefined);
	});
});
