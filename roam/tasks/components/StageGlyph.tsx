// The v5 stage glyphs used in the board, list and activity: hollow circle (todo), bullseye (in progress), diamond (review)
// and check (done). Decorative; the text beside it carries the stage name for people reading it.

import type { TaskStage } from "../contract.ts";
import styles from "./tasks.module.css";

const GLYPHS: Record<TaskStage, string> = {
	todo: "○",
	in_progress: "◉",
	review: "◇",
	done: "✓",
};

export function StageGlyph({
	stage,
	marker = "lane",
}: {
	readonly stage?: TaskStage;
	readonly marker?: "lane" | "list" | "group" | "event";
}) {
	return (
		<span
			aria-hidden="true"
			className={styles.stageGlyph}
			data-stage={stage}
			{...(marker === "lane" ? { "data-lane-glyph": "" } : { [`data-tasks-${marker}-dot`]: "" })}
		>
			{stage === undefined ? "·" : GLYPHS[stage]}
		</span>
	);
}
