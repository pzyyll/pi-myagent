// The human sign-off marker shown wherever a task's `requiresReview` permission matters. Its person-check glyph
// is inlined from Material Symbols (Apache-2.0, as repackaged by Elanor) because the icon subpath is not exported
// to plugins; the text lives in a hover/focus tooltip and the trigger's accessible name.

import { Tooltip } from "@earendil-works/elanor-react";
import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { messages } from "../messages.ts";
import styles from "./tasks.module.css";

const PERSON_CHECK_PATH =
	"M695-456 576-575l51-51 68 68 153-152 51 50-204 204Zm-311-24q-60 0-102-42t-42-102q0-60 42-102t102-42q60 0 102 42t42 102q0 60-42 102t-102 42ZM96-192v-92q0-25.78 12.5-47.39T143-366q55-32 116-49t125-17q64 0 125 17t116 49q22 13 34.5 34.61T672-284v92H96Zm72-72h432v-20q0-6.47-3.03-11.76-3.02-5.3-7.97-8.24-47-27-99-41.5T384-360q-54 0-106 14.5T179-304q-4.95 2.94-7.98 8.24Q168-290.47 168-284v20Zm216.21-288Q414-552 435-573.21t21-51Q456-654 434.79-675t-51-21Q354-696 333-674.79t-21 51Q312-594 333.21-573t51 21ZM384-312Zm0-312Z";

/** The decorative person-check glyph; callers provide the text. */
export function PersonCheckGlyph({ className = styles.reviewIcon }: { readonly className?: string }) {
	return (
		<svg
			aria-hidden="true"
			className={className}
			fill="currentColor"
			focusable="false"
			viewBox="0 -960 960 960"
			xmlns="http://www.w3.org/2000/svg"
		>
			<path d={PERSON_CHECK_PATH} />
		</svg>
	);
}

/** The task's human sign-off marker with its label in a hover/focus tooltip. */
export function ReviewMark() {
	const { t } = useMessages(messages);
	const label = t("reviewBadge");
	return (
		<Tooltip.Root disableHoverablePopup>
			<Tooltip.Trigger
				delay={0}
				render={<span aria-label={label} className={styles.reviewMark} data-badge="review" role="img" />}
			>
				<PersonCheckGlyph />
			</Tooltip.Trigger>
			<Tooltip.Portal>
				<Tooltip.Positioner side="top">
					<Tooltip.Popup data-tasks-review-tip="" role="tooltip">
						{label}
					</Tooltip.Popup>
				</Tooltip.Positioner>
			</Tooltip.Portal>
		</Tooltip.Root>
	);
}
