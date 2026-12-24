// The v5 stage glyphs used in Kanban lane headers: hollow circle (todo), bullseye (in progress), diamond (review)
// and check (done). Decorative; the lane heading beside it carries the stage name for people reading it.

import type { TaskStage } from "../contract.ts";
import styles from "./tasks.module.css";

const GLYPHS: Record<TaskStage, string> = {
	todo: "○",
	in_progress: "◉",
	review: "◇",
	done: "✓",
};

export function StageGlyph({ stage }: { readonly stage: TaskStage }) {
	return (
		<span aria-hidden="true" className={styles.stageGlyph} data-lane-glyph="" data-stage={stage}>
			{GLYPHS[stage]}
		</span>
	);
}
