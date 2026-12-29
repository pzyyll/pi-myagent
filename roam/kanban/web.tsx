// Page facet for `myroam.kanban`:
// - registers the global Kanban button right below Search in `CodingRailSections` (`slot: "header"`, `order: 3`)
// - registers the `KanbanBoardKind` thing page (`area: "main"`) and Settings face (`KanbanSettings`)
// - registers `KanbanApprovalRequest`'s form in Pi Roam's native Inbox (`requestForm`)

import { Button } from "@earendil-works/elanor-react";
import { defineFacet, Translations, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { requestForm, thingPage, useMessages, useThing, useThings } from "@earendil-works/pi-roam/v1/web";
import { CodingRailSections } from "@earendil-works/pi-roam/v1/web/coding";
import { useOpenThing } from "@earendil-works/pi-roam/v1/web/kit";
import { ApprovalForm } from "./approval-form.tsx";
import { KanbanSettings, SETTINGS_READ } from "./bindings.tsx";
import { BOARD_READ, KanbanBoardPage } from "./board.tsx";
import {
	type BoardState,
	KanbanApprovalRequest,
	KanbanBoardKind,
	KanbanBoardView,
	decisionCountOf,
} from "./contract.ts";
import { messages } from "./messages.ts";
import { kanbanPlugin } from "./plugin.ts";
import styles from "./board.module.css";

function KanbanIcon() {
	return (
		<svg
			aria-hidden="true"
			focusable="false"
			height="1em"
			viewBox="0 0 24 24"
			width="1em"
			xmlns="http://www.w3.org/2000/svg"
		>
			<path d="M0 0h24v24H0z" fill="none" />
			<g fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5">
				<path d="M6 22H6.5C8.39 22 9.33 22 9.91 21.41C10.5 20.83 10.5 19.89 10.5 18V6C10.5 4.11 10.5 3.17 9.91 2.59C9.33 2 8.39 2 6.5 2H6C4.11 2 3.17 2 2.59 2.59C2 3.17 2 4.11 2 6V18C2 19.89 2 20.83 2.59 21.41C3.17 22 4.11 22 6 22Z" />
				<path d="M17.5 16H18C19.89 16 20.83 16 21.41 15.41C22 14.83 22 13.89 22 12V6C22 4.11 22 3.17 21.41 2.59C20.83 2 19.89 2 18 2H17.5C15.61 2 14.67 2 14.09 2.59C13.5 3.17 13.5 4.11 13.5 6V12C13.5 13.89 13.5 14.83 14.09 15.41C14.67 16 15.61 16 17.5 16Z" />
			</g>
		</svg>
	);
}

function RailKanbanCount({ workspace, thing }: { readonly workspace: WorkspaceId; readonly thing: string }) {
	const hold = useThing(KanbanBoardKind, workspace, thing as never, BOARD_READ);
	if (hold.kind !== "ready") return null;
	const board = hold.held.data.board as BoardState;
	const count = decisionCountOf(board).total;
	if (count <= 0) return null;
	return (
		<span className={styles.railCount} data-kanban-rail-count={count}>
			{count}
		</span>
	);
}

/** Single-line Elanor tertiary button placed below Search (`order: 3`) per `CodingRailSections` contract. */
function RailKanbanButton({ root }: { readonly root: WorkspaceId }) {
	const { t } = useMessages(messages);
	const listed = useThings(root, { kind: KanbanBoardKind, from: "here" });
	const openThing = useOpenThing();
	const row = listed.kind === "ready" ? listed.rows[0] : undefined;
	return (
		<Button
			className={styles.railButton}
			data-kanban-rail-entry=""
			density="compact"
			disabled={row === undefined}
			hierarchy="tertiary"
			iconStart={<KanbanIcon />}
			onClick={() => {
				if (row !== undefined) openThing(root, row.thing, row);
			}}
			type="button"
		>
			<span>{t("railLabel")}</span>
			{row === undefined ? null : <RailKanbanCount thing={row.thing} workspace={root} />}
		</Button>
	);
}

export default defineFacet((_host, self) => {
	self.contribute(CodingRailSections, [
		{
			slot: "header",
			part: kanbanPlugin.id("nav"),
			order: 3,
			component: RailKanbanButton,
		},
	]);

	thingPage(self, KanbanBoardKind, {
		title: messages.message("title"),
		icon: KanbanIcon,
		views: [
			{
				id: KanbanBoardView,
				title: messages.message("title"),
				area: "main",
				component: KanbanBoardPage,
				read: BOARD_READ,
			},
		],
		settings: {
			component: KanbanSettings,
			read: SETTINGS_READ,
		},
	});

	requestForm(self, KanbanApprovalRequest, ApprovalForm, {
		title: messages.message("approvalTitle"),
		icon: KanbanIcon,
	});

	self.contribute(Translations, messages.translations);
});
