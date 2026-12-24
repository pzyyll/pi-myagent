// The plugin's empty states through Elanor's EmptyState: the empty plan, filter results and empty board lanes share
// its heading and body; compact keeps a lane's drop target small.

import { EmptyState } from "@earendil-works/elanor-react";
import styles from "./tasks.module.css";

export function TasksEmpty({
	title,
	hint,
	level = 3,
	marker,
	compact,
	className,
}: {
	readonly title: string;
	readonly hint?: string;
	readonly level?: 2 | 3 | 4;
	readonly marker?: "empty" | "none";
	readonly compact?: boolean;
	readonly className?: string;
}) {
	return (
		<EmptyState.Root
			className={[styles.emptyRoot, compact === true ? styles.emptyCompact : "", className ?? ""]
				.filter(Boolean)
				.join(" ")}
			data-tasks-empty={marker === "empty" ? "" : undefined}
			data-tasks-no-matches={marker === "none" ? "" : undefined}
		>
			<EmptyState.Body>
				<EmptyState.Copy>
					<EmptyState.Title level={level}>{title}</EmptyState.Title>
					{hint === undefined ? null : <EmptyState.Description>{hint}</EmptyState.Description>}
				</EmptyState.Copy>
			</EmptyState.Body>
		</EmptyState.Root>
	);
}
