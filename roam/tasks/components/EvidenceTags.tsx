// Evidence lines as compact tags: a path with +add / −delete counts, or a positive check line. Shared by the board
// cards and the detail drawer's evidence preview.

import { CheckIcon } from "@earendil-works/pi-roam/v1/web";
import styles from "./tasks.module.css";

export const EVIDENCE_DIFF = /^(.+?)\s+\+(\d+)\s+[-−](\d+)$/;

export function EvidenceTags({ lines, max }: { readonly lines: readonly string[]; readonly max?: number }) {
	const shown = max === undefined ? lines : lines.slice(0, max);
	const rest = max === undefined ? 0 : Math.max(0, lines.length - shown.length);
	return (
		<>
			{shown.map((line, index) => {
				const diff = EVIDENCE_DIFF.exec(line);
				if (diff !== null)
					return (
						<span className={styles.tag} data-evidence-tag="diff" key={`${index}-${line}`}>
							<span className={styles.tagFile}>{diff[1]}</span> <b className={styles.diffAdd}>{`+${diff[2]}`}</b>{" "}
							<b className={styles.diffDel}>{`−${diff[3]}`}</b>
						</span>
					);
				return (
					<span
						className={`${styles.tag} ${styles.tagPositive}`}
						data-evidence-tag="check"
						key={`${index}-${line}`}
					>
						<CheckIcon aria-hidden="true" className={styles.tagIcon} />
						<span>{line}</span>
					</span>
				);
			})}
			{rest > 0 ? (
				<span className={styles.tag} data-evidence-tag="more">
					{`+${rest}`}
				</span>
			) : null}
		</>
	);
}
