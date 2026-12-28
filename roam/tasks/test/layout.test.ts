// The stylesheet contract behind the v5 layout regression tests: semantic tokens only, no fixed breakpoints or
// hard-coded theme values, an intrinsic auto-fit board, and the prototype's status and progress colours.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const css = readFileSync(new URL("../components/tasks.module.css", import.meta.url), "utf8");

describe("the tasks stylesheet follows the semantic v5 layout contract", () => {
	it("uses semantic tokens only with no hard-coded colours, sizes or breakpoints", () => {
		assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/, "no hex colours");
		assert.doesNotMatch(css, /\brgba?\(|\bhsla?\(/, "no raw colour functions");
		assert.doesNotMatch(
			css,
			/@media(?!\s*\(prefers-reduced-motion:\s*reduce\))|@container|container-type/,
			"no fixed breakpoints, container queries or non-motion media queries",
		);
		assert.doesNotMatch(css, /\b[0-9.]+(?:px|rem|em)\b/, "no hard-coded length units");
		assert.match(css, /--semantic-color-background-fill-primary/);
		assert.match(css, /--semantic-dimension-space-gap-small/);
	});

	it("gives in-progress shares a token-only shimmer and stops it for reduced motion", () => {
		assert.match(css, /\.segInProgress\s*\{[^}]*overflow:\s*hidden/s);
		assert.match(css, /\.segInProgress\s*\{[^}]*isolation:\s*isolate/s);
		assert.match(
			css,
			/\.segInProgress::after\s*\{[^}]*linear-gradient\([^;]*\bin oklab\b[^;]*var\(--semantic-color-logo-symbol-4\)[^;]*var\(--semantic-color-icon-on-primary-fill\)/s,
		);
		assert.match(css, /\.segInProgress::after\s*\{[^}]*mix-blend-mode:\s*screen/s);
		assert.match(css, /\.segInProgress::after\s*\{[^}]*animation:\s*tasks-in-progress-shimmer\b/s);
		assert.match(css, /@keyframes tasks-in-progress-shimmer\s*\{[^}]*translateX\(/s);
		assert.match(
			css,
			/@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.segInProgress::after\s*\{[^}]*animation:\s*none/s,
		);
	});

	it("keeps the intrinsic layout and v5 colour semantics", () => {
		assert.match(css, /\.board\s*\{[^}]*grid-template-columns:\s*repeat\(\s*auto-fit/s);
		assert.match(css, /\.segDone\s*\{[^}]*var\(--semantic-color-text-positive\)/);
		assert.match(css, /\.segInProgress\s*\{[^}]*var\(--semantic-color-background-fill-primary\)/);
		assert.match(css, /\.statusDot\s*\{[^}]*var\(--semantic-color-border-primary\)/);
		assert.match(css, /\.statusDot\[data-stage="done"\][^{]*\{[^}]*text-positive/);
		assert.match(css, /\.statusDot\[data-stage="in_progress"\][^{]*\{[^}]*background-fill-primary/);
		assert.match(css, /\.branchTitle\s*\{[^}]*var\(--semantic-typography-ui-primary\)/);
		assert.match(css, /\.panel\s*\{[^}]*min-block-size: 100%/s);
		assert.match(css, /\.panelDetail\s*\{[^}]*flex:\s*1 0 auto/s);
		assert.match(css, /\.content\s*\{[^}]*flex: 1 1 auto/s);
		assert.match(css, /\.boardWrap\s*\{[^}]*flex: 1 1 auto/s);
		assert.match(css, /\.board\s*\{[^}]*align-items: stretch/s);
		assert.match(css, /\.cardActions\s*\{[^}]*opacity: 0/s);
		assert.match(css, /\.card:hover \.cardActions,\s*\.card:focus-within \.cardActions\s*\{[^}]*opacity: 1/s);
		assert.match(css, /\.cardSelected\s*\{[^}]*border-information/s);
		assert.match(css, /\.stageGlyph\[data-stage="todo"\]/);
	});

	it("renders working Kanban cards with a token-only dual-meteor SVG perimeter beam that stops for reduced motion", () => {
		assert.doesNotMatch(css, /tasks-card-orbit|--tasks-card-angle/);
		assert.match(
			css,
			/\.card\[data-tasks-kanban-card\]\[data-working\]\s*\{[^}]*--tasks-beam-track:\s*light-dark\(/s,
		);
		assert.match(css, /\.cardWorkingSvg\s*\{[^}]*pointer-events:\s*none/s);
		assert.match(css, /\.cardWorkingSvg\s+rect\s*\{[^}]*vector-effect:\s*non-scaling-stroke/s);
		assert.match(css, /\.cardWorkingHalo\s*\{[^}]*stroke-dasharray:\s*12 38/s);
		assert.match(css, /\.cardWorkingTail\s*\{[^}]*stroke-dasharray:\s*22 28/s);
		assert.match(css, /\.cardWorkingCore\s*\{[^}]*stroke-dasharray:\s*9 41/s);
		assert.match(css, /\.cardWorkingHead\s*\{[^}]*stroke-dasharray:\s*2\.2 47\.8/s);
		assert.match(css, /\.card\[data-tasks-kanban-card\]\[data-working\]:hover\s+\.cardWorkingHalo\b/);
		assert.match(
			css,
			/@media \(prefers-reduced-motion: reduce\)\s*\{[^}]*\.card\[data-tasks-kanban-card\]\[data-working\]\s*\{[^}]*border-color:\s*var\(--semantic-color-border-information\)/s,
		);
		assert.match(
			css,
			/@media \(prefers-reduced-motion: reduce\)\s*\{[\s\S]*?\.cardWorkingSvg\s*\{[^}]*display:\s*none/s,
		);
	});

	it("gives working tree dots a token-only dual-stream ring and active row accent that stop for reduced motion", () => {
		assert.match(
			css,
			/\.statusDot\[data-tasks-tree-dot\]\[data-working\]\s*\{[^}]*--tasks-dot-ring-base:\s*light-dark\(/s,
		);
		assert.match(
			css,
			/\.statusDotStream,\s*\.statusDotBloom\s*\{[^}]*conic-gradient\([^}]*animation:\s*tasks-dot-spin\b/s,
		);
		assert.match(
			css,
			/\.statusDotCore\s*\{[^}]*background:\s*var\(--semantic-color-background-fill-primary\);[^}]*animation:\s*tasks-dot-core-breathe\b/s,
		);
		assert.doesNotMatch(css, /\.statusDotCore\s*\{[^}]*radial-gradient\(/s);
		assert.match(
			css,
			/\.branchTarget\[data-working\]\s*\{[^}]*linear-gradient\([^;]*\bin oklab\b[^}]*box-shadow:\s*inset\b/s,
		);
		assert.match(css, /\.branchTarget\[data-working\]:hover\s*\{[^}]*box-shadow:\s*inset\b/s);
		assert.match(
			css,
			/@media \(prefers-reduced-motion: reduce\)\s*\{[^}]*\.statusDotStream\s*\{[^}]*animation:\s*none[\s\S]*?\.statusDotBloom\s*\{[^}]*animation:\s*none[\s\S]*?\.statusDotCore\s*\{[^}]*animation:\s*none/s,
		);
	});
});
