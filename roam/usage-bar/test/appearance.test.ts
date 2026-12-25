// The usage stylesheet colors each level with the matching Elanor semantic token.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";

const css = readFileSync(new URL("../usage.module.css", import.meta.url), "utf8");

it("colors ring segments and panel rows by usage level with semantic tokens", () => {
	assert.match(css, /\.segment\[data-level="warning"\]\s*\{[^}]*var\(--semantic-color-text-warning\)/s);
	assert.match(css, /\.segment\[data-level="critical"\]\s*\{[^}]*var\(--semantic-color-text-negative\)/s);
	assert.doesNotMatch(css, /\.segment\[data-level="ok"\]/);
	assert.doesNotMatch(css, /\.window\[data-level="ok"\]/);
	assert.match(
		css,
		/\.window\[data-level="warning"\] \.track > div,\s*\.window\[data-level="warning"\] \.remaining\s*\{[^}]*var\(--semantic-color-text-warning\)/s,
	);
	assert.match(
		css,
		/\.window\[data-level="critical"\] \.track > div,\s*\.window\[data-level="critical"\] \.remaining\s*\{[^}]*var\(--semantic-color-text-negative\)/s,
	);
});
