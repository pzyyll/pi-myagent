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

const KANBAN_ICON_PATH =
	"M19.5 2h-15A2.5 2.5 0 0 0 2 4.5v15A2.5 2.5 0 0 0 4.5 22h15a2.5 2.5 0 0 0 2.5-2.5v-15A2.5 2.5 0 0 0 19.5 2m-8.8 15.2a1.2 1.2 0 0 1-1.2 1.2H5.8c-.66 0-1.2-.54-1.2-1.2V5.8a1.2 1.2 0 0 1 1.2-1.2h3.7c.66 0 1.2.54 1.2 1.2zm8.7-5c0 .66-.54 1.2-1.2 1.2h-3.7c-.66 0-1.2-.54-1.2-1.2V5.8c0-.66.54-1.2 1.2-1.2h3.7c.66 0 1.2.54 1.2 1.2z";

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
			<path d={KANBAN_ICON_PATH} fill="currentColor" />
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
