// The whole-plan work control: one icon toggle before the header summary counts, showing Pause for active work,
// Resume for paused work, and a neutral pending glyph while the agent is reaching its next safe boundary. Its
// accessible name and title say the action or pending state; it starts no direct write and never interrupts an active run.

import { IconButton } from "@earendil-works/elanor-react";
import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { messages } from "../messages.ts";
import styles from "./tasks.module.css";

// Material Symbols paths (Apache-2.0, as repackaged by Elanor) are inlined because the icon subpaths are not exported
// to plugins.
const PAUSE_PATH =
	"M528-192v-576h240v576H528Zm-336 0v-576h240v576H192Zm408-72h96v-432h-96v432Zm-336 0h96v-432h-96v432Zm0-432v432-432Zm336 0v432-432Z";
const PLAY_PATH = "M336-216v-528l408 264-408 264Zm73-265Zm-1 133 204-132-204-132v264Z";
const PENDING_PATH =
	"M263.79-408Q234-408 213-429.21t-21-51Q192-510 213.21-531t51-21Q294-552 315-530.79t21 51Q336-450 314.79-429t-51 21Zm216 0Q450-408 429-429.21t-21-51Q408-510 429.21-531t51-21Q510-552 531-530.79t21 51Q552-450 530.79-429t-51 21Zm216 0Q666-408 645-429.21t-21-51Q624-510 645.21-531t51-21Q726-552 747-530.79t21 51Q768-450 746.79-429t-51 21Z";

function PlanGlyph({ kind }: { readonly kind: "pause" | "resume" | "pending" }) {
	const path = kind === "pause" ? PAUSE_PATH : kind === "resume" ? PLAY_PATH : PENDING_PATH;
	return (
		<svg
			aria-hidden="true"
			fill="currentColor"
			focusable="false"
			viewBox="0 -960 960 960"
			xmlns="http://www.w3.org/2000/svg"
		>
			<path d={path} />
		</svg>
	);
}

export type PlanControlProps = {
	readonly action: "pause" | "resume";
	readonly pending: boolean;
	readonly busy: boolean;
	readonly onRequest: (action: "pause" | "resume") => void;
};

/** The plan's one icon state toggle: Pause, Resume, or the disabled pending glyph. */
export function PlanControl({ action, pending, busy, onRequest }: PlanControlProps) {
	const { t } = useMessages(messages);
	const label = pending
		? t(action === "pause" ? "pausePending" : "resumePending")
		: t(action === "pause" ? "pausePlan" : "resumePlan");
	const hint = pending ? label : `${label} · ${t(action === "pause" ? "pausePlanHint" : "resumePlanHint")}`;
	const glyph = pending ? "pending" : action === "pause" ? "pause" : "resume";
	return (
		<IconButton
			aria-label={label}
			className={styles.planToggle}
			data-action={action}
			data-control-pending={pending ? action : undefined}
			data-pending={pending ? "true" : undefined}
			data-tasks-plan-control=""
			density="compact"
			disabled={pending || busy}
			hierarchy="tertiary"
			onClick={() => {
				if (!pending && !busy) onRequest(action);
			}}
			title={hint}
			type="button"
		>
			<PlanGlyph kind={glyph} />
		</IconButton>
	);
}
