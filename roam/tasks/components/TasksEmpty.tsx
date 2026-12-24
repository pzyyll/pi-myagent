// The plugin's empty states through Elanor's EmptyState: the empty plan and filter results share its heading and body.

import { EmptyState } from "@earendil-works/elanor-react";

export function TasksEmpty({
	title,
	hint,
	level = 3,
	marker,
}: {
	readonly title: string;
	readonly hint?: string;
	readonly level?: 2 | 3 | 4;
	readonly marker?: "empty" | "none";
}) {
	return (
		<EmptyState.Root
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
