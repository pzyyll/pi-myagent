// The tasks page on page stand-ins: the side pane registration, Timeline by default with the weighted progress, a
// board move and the same item in List, a tree update through the drawer, Activity events newest first, folded
// children, search, owner and priority filters, a rejected completion, archive/restore, the composer footer shortcut,
// the settings controls and phone/desktop light/dark rendering.

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
	allow,
	BACKGROUND_CONTEXT as context,
	constant,
	deny,
	forbidden,
	invalid,
	type SessionId,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import {
	type ComposerPart,
	ComposerParts,
	SessionSideProvider,
	SessionParts,
	ToolCards,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { type SidePartToken, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { DESKTOP, ids, PHONE } from "@earendil-works/pi-roam/v1/testing";
import {
	insertText,
	pageStandIns,
	type PageStandIns,
	type StandIn,
	standInValue,
} from "@earendil-works/pi-roam/v1/testing/page";
import { fireEvent, waitFor } from "@testing-library/dom";
import { TasksPane, TasksPanel } from "../components/TasksPanel.tsx";
import {
	type Command,
	type CommandId,
	type CommandOutcome,
	emptyTree,
	type TaskTree,
	type TasksSnapshot,
	TasksBoard,
	type TreeId,
} from "../contract.ts";
import { TaskError } from "../domain/task.ts";
import { applyCommand } from "../domain/transitions.ts";
import { errorMessage, type TaskErrorKey } from "../messages.ts";
import tasksWeb, { TaskProgressCard } from "../web.tsx";

const pi = ids.workspace("pi");
const conversation = ids.conversation("1");
const TREE = "main" as TreeId;

let page: PageStandIns | undefined;
afterEach(async () => {
	if (page !== undefined) {
		await page.close(context);
		page = undefined;
	}
});

let idSeq = 0;
function nextId(): string {
	return `id-${++idSeq}`;
}

function buildTree(inputs: Array<Record<string, unknown> & { readonly kind: Command["kind"] }>): TaskTree {
	let tree = emptyTree(TREE);
	for (const input of inputs) {
		const command = {
			...input,
			commandId: `cmd-${++idSeq}` as CommandId,
			tree: tree.id,
			expectedRevision: tree.revision,
		} as Command;
		tree = applyCommand(tree, command, {
			actor: { kind: "person", name: "Anna" },
			now: 1_700_000_000_000 as never,
			newId: () => nextId(),
		}).tree;
	}
	return tree;
}

function snapshotOf(session: SessionId, tree: TaskTree): TasksSnapshot {
	return {
		session,
		active: tree.id,
		trees: [{ id: tree.id, title: tree.title }],
		tree,
		revision: tree.revision,
	};
}

type BoardServer = {
	readonly standIn: StandIn;
	readonly calls: Command[];
	readonly tree: () => TaskTree;
	readonly setTree: (tree: TaskTree) => void;
	/** Applies a command as another writer (not recorded in the page's calls), as a concurrent agent would. */
	readonly remote: (
		session: SessionId,
		input: Record<string, unknown> & { readonly kind: Command["kind"] },
	) => CommandOutcome;
};

/** Serves TasksBoard on the stand-in server for each session's in-memory tree (the real domain applies commands). */
function boards(initial: Readonly<Record<string, TaskTree>>): BoardServer {
	const sessions = new Map<string, { tree: TaskTree; value: ReturnType<typeof standInValue<TasksSnapshot>> }>();
	for (const [session, tree] of Object.entries(initial)) {
		sessions.set(session, {
			tree,
			value: standInValue<TasksSnapshot>(snapshotOf(session as SessionId, tree)),
		});
	}
	const calls: Command[] = [];
	const standIn: StandIn = {
		serve(host) {
			host.serve(
				TasksBoard,
				({ session }, _principal, _admitted, self) => {
					const state = sessions.get(session);
					if (state === undefined) throw forbidden("no such session board");
					return {
						snapshot: state.value.watch(self),
						execute: async (args: { command: Command }): Promise<CommandOutcome> => {
							calls.push(args.command);
							try {
								const outcome = applyCommand(state.tree, args.command, {
									actor: { kind: "person", name: "Anna" },
									now: (1_700_000_000_000 + calls.length) as never,
									newId: () => nextId(),
								});
								state.tree = outcome.tree;
								state.value.set(snapshotOf(session, outcome.tree));
								return {
									tree: outcome.tree.id,
									revision: outcome.tree.revision,
									result: outcome.result,
									...(outcome.duplicate ? { duplicate: true } : {}),
								};
							} catch (error) {
								if (error instanceof TaskError) {
									const message = errorMessage(error.key as TaskErrorKey);
									throw error.reason === "forbidden"
										? forbidden(error.message, { message })
										: invalid("args", error.message, { message });
								}
								throw error;
							}
						},
					};
				},
				{ admit: ({ session }) => constant(sessions.has(session) ? allow({}) : deny("no access")) },
			);
		},
	};
	const first = Object.values(initial)[0] ?? emptyTree(TREE);
	const remote = (
		session: SessionId,
		input: Record<string, unknown> & { readonly kind: Command["kind"] },
	): CommandOutcome => {
		const state = sessions.get(session);
		if (state === undefined) throw new Error(`no such session ${session}`);
		const command = {
			...input,
			commandId: `remote-${++idSeq}` as CommandId,
			tree: state.tree.id,
			expectedRevision: state.tree.revision,
		} as Command;
		const outcome = applyCommand(state.tree, command, {
			actor: { kind: "person", name: "Remote" },
			now: (1_700_000_000_000 + idSeq) as never,
			newId: () => nextId(),
		});
		state.tree = outcome.tree;
		state.value.set(snapshotOf(session, outcome.tree));
		return {
			tree: outcome.tree.id,
			revision: outcome.tree.revision,
			result: outcome.result,
		};
	};
	return {
		standIn,
		calls,
		tree: () => [...sessions.values()][0]?.tree ?? first,
		remote,
		setTree: (tree) => {
			const state = [...sessions.values()][0];
			if (state !== undefined) {
				state.tree = tree;
				state.value.set(snapshotOf([...sessions.keys()][0] as SessionId, tree));
			}
		},
	};
}

const route = { value: undefined, inner: [] as readonly string[], go: () => {}, replace: () => {} };

async function openPanel(
	options: {
		readonly tree?: TaskTree;
		readonly session?: SessionId;
		readonly language?: string;
		readonly viewport?: typeof DESKTOP | typeof PHONE;
		readonly colorScheme?: "light" | "dark";
		readonly probe?: boolean;
	} = {},
) {
	const session = options.session ?? ids.session("s1");
	const tree = options.tree ?? emptyTree(TREE);
	const server = boards({ [session]: tree });
	page = await pageStandIns(
		{
			tree: { workspace: pi, kind: ids.kind("pi.things.pi"), name: "Pi" },
			serve: [server.standIn],
			facets: [{ name: "tasks", facet: tasksWeb }],
			builtIns: ["transcript", "preferences", "things"],
			language: options.language ?? "en",
			...(options.viewport === undefined ? {} : { viewport: options.viewport }),
			...(options.colorScheme === undefined ? {} : { colorScheme: options.colorScheme }),
		},
		context,
	);
	if (options.probe === true) {
		page.render(<PartsProbe />);
	} else {
		page.render(<TasksPanel conversation={conversation} route={route} session={session} />);
		await waitFor(() => assert.ok(document.querySelector("[data-tasks-toolbar]") !== null));
	}
	return { page, server, session };
}

function PartsProbe() {
	const parts = useRegistry(SessionParts) ?? [];
	const cards = useRegistry(ToolCards);
	const tools = cards === undefined ? [] : [...cards.keys()];
	return (
		<>
			<ul>
				{parts.map((part) => (
					<li
						data-part={part.part}
						data-slot={part.slot}
						data-title={part.slot === "side" ? part.title.key : ""}
						key={part.part}
					/>
				))}
			</ul>
			<ul>
				{tools.map((tool) => (
					<li data-tool-card={tool} key={tool} />
				))}
			</ul>
		</>
	);
}

async function choose(page: PageStandIns, label: string, optionLabel: string) {
	const trigger = page.screen.getByLabelText(label);
	await page.user.click(trigger);
	const option = await page.screen.findByRole("option", { name: optionLabel });
	await page.user.click(option);
}

async function openFilters(page: PageStandIns) {
	await page.user.click(page.screen.getByRole("button", { name: "Filters" }));
	await waitFor(() => assert.ok(document.querySelector("[data-tasks-filters-popup]") !== null));
}

async function closeFilters(page: PageStandIns) {
	if (document.querySelector("[data-tasks-filters-popup]") === null) return;
	await page.user.click(page.screen.getByRole("button", { name: "Filters" }));
	// Base UI removes a closed popover after its exit frame.
	await new Promise((resolve) => setTimeout(resolve, 30));
	await waitFor(() => assert.equal(document.querySelector("[data-tasks-filters-popup]"), null));
}

async function filterBy(page: PageStandIns, label: string, optionLabel: string) {
	await openFilters(page);
	await choose(page, label, optionLabel);
	await closeFilters(page);
}

async function openSettings(page: PageStandIns) {
	await page.user.click(page.screen.getByRole("button", { name: "Plan settings" }));
	await waitFor(() => assert.ok(document.querySelector("[data-tasks-settings-popup]") !== null));
}

function input(ariaLabel: string): HTMLInputElement {
	const found = document.querySelector<HTMLInputElement>(`input[aria-label="${ariaLabel}"]`);
	assert.ok(found !== null, `input ${ariaLabel}`);
	return found;
}

describe("the tasks side pane and composer shortcut", () => {
	it("registers the Tasks side pane through SessionParts and sidePart", async () => {
		const { page } = await openPanel({ probe: true });
		await waitFor(() => assert.ok(document.body.querySelector('[data-part="myroam.tasks.pane"]') !== null));
		const item = document.body.querySelector('[data-part="myroam.tasks.pane"]');
		assert.ok(item !== null, "the side pane is registered");
		assert.equal(item.getAttribute("data-slot"), "side");
		assert.equal(item.getAttribute("data-title"), "title");
		assert.equal(TasksPane.part, "myroam.tasks.pane");
		for (const tool of ["task_create", "task_update", "task_list", "task_get"])
			assert.ok(document.body.querySelector(`[data-tool-card="${tool}"]`) !== null, `a toolCard for ${tool}`);
		assert.deepEqual(page.errors, []);
	});

	it("draws an expandable transcript progress card from a task tool answer", async () => {
		page = await pageStandIns(
			{
				tree: { workspace: pi, kind: ids.kind("pi.things.pi"), name: "Pi" },
				facets: [{ name: "tasks", facet: tasksWeb }],
				builtIns: ["transcript", "preferences", "things"],
			},
			context,
		);
		page.render(
			<TaskProgressCard
				call={{
					output: JSON.stringify({
						progress: { percent: 75, completed: 1, total: 2 },
						tasks: [
							{ title: "Build", stage: "done" },
							{ title: "Ship", stage: "in_progress" },
						],
					}),
				}}
			/>,
		);
		await waitFor(() => assert.ok(document.body.querySelector("details[data-tasks-card]") !== null));
		const card = document.body.querySelector<HTMLDetailsElement>("details[data-tasks-card]");
		assert.ok(card !== null);
		assert.equal(card.hasAttribute("open"), false, "collapsed until expanded");
		assert.match(card.querySelector("summary")?.textContent ?? "", /75% · 1\/2/);
		assert.ok(card.textContent?.includes("Build · done"));
		assert.ok(card.textContent?.includes("Ship · in_progress"));
		assert.deepEqual(page.errors, []);
	});
});

describe("the tasks panel: views, board move, list, tree update and activity", () => {
	it("shows Timeline by default with 75% and one of two done; a board move appears in List, a drawer edit in the tree and Activity lists the event newest first", async () => {
		const tree = buildTree([
			{
				kind: "create",
				tasks: [
					{ title: "Finished", weight: 3, stage: "done", evidence: ["ok"] },
					{ title: "Moving", weight: 1, stage: "in_progress" },
				],
			},
		]);
		const { page, server } = await openPanel({ tree });
		const tasks = tree.tasks;
		const moving = tasks[1]!;
		const movingId = `[data-tree-task="${moving.id}"]`;

		// Timeline (task tree) is the default view; the progress measure is the whole tree's.
		assert.ok(document.querySelector('[data-tasks-view="tree"]') !== null);
		assert.equal(document.querySelector("[data-tasks-percent-text]")?.textContent, "75%");
		assert.equal(document.querySelector("[data-tasks-count]")?.textContent, "1 / 2 done");
		assert.ok(document.querySelector(movingId) !== null);

		// Kanban: the same item is in its stage lane.
		await page.user.click(page.screen.getByRole("button", { name: "Kanban" }));
		await waitFor(() => assert.ok(document.querySelector('[data-tasks-view="kanban"]') !== null));
		const lane = document.querySelector(`[data-lane="in_progress"]`);
		assert.ok(lane !== null);
		assert.ok(lane.querySelector(`[data-task-id="${moving.id}"]`) !== null);

		// A board move: the next-stage button moves it to Review (no evidence needed for review).
		const next = page.screen.getByRole("button", { name: `Next stage: ${moving.title}` });
		await page.user.click(next);
		await waitFor(() =>
			assert.ok(document.querySelector(`[data-lane="review"] [data-task-id="${moving.id}"]`) !== null),
		);
		assert.equal(lane.querySelector(`[data-task-id="${moving.id}"]`), null);
		assert.ok(
			server.calls.some((command) => command.kind === "move"),
			"the board move went through move",
		);

		// List: the same item shows in the Review group.
		await page.user.click(page.screen.getByRole("button", { name: "List" }));
		await waitFor(() => assert.ok(document.querySelector('[data-tasks-view="list"]') !== null));
		const reviewGroup = document.querySelector('[data-list-stage="review"]');
		assert.ok(reviewGroup !== null);
		assert.ok(reviewGroup.textContent?.includes(moving.title));
		assert.equal(document.querySelector('[data-list-stage="in_progress"] [data-task-id]'), null);

		// Tree update: edit the title in the detail drawer and see the tree show it.
		await page.user.click(page.screen.getByRole("button", { name: "Timeline" }));
		await waitFor(() => assert.ok(document.querySelector('[data-tasks-view="tree"]') !== null));
		await page.user.click(page.screen.getByRole("button", { name: moving.title }));
		await waitFor(() => assert.ok(document.querySelector("[data-tasks-detail]") !== null));
		const title = input("Title");
		await page.user.clear(title);
		await page.user.type(title, "Renamed in drawer");
		await page.user.click(page.screen.getByRole("button", { name: "Save" }));
		await waitFor(() => assert.equal(document.querySelector("[data-tasks-detail]"), null));
		await waitFor(() =>
			assert.ok(
				document.querySelector("[data-tree-task]")?.parentElement?.textContent?.includes("Renamed in drawer") ||
					document.body.textContent?.includes("Renamed in drawer"),
			),
		);
		assert.ok(document.body.textContent?.includes("Renamed in drawer"));

		// Activity: events newest first, the move is there.
		await choose(page, "Timeline view", "Activity");
		await waitFor(() => assert.ok(document.querySelector('[data-tasks-view="activity"]') !== null));
		const rows = [...document.querySelectorAll<HTMLElement>("[data-event-seq]")];
		assert.ok(rows.length >= 3, "events exist");
		const seqs = rows.map((row) => Number(row.getAttribute("data-event-seq")));
		assert.deepEqual(
			seqs,
			[...seqs].sort((a, b) => b - a),
			"newest first",
		);
		const stageEvent = rows.find((row) => row.getAttribute("data-event-kind") === "stage");
		assert.ok(stageEvent !== undefined, "one Activity event is the board move");
		assert.equal(stageEvent.querySelector("[data-event-title]")?.textContent, "Renamed in drawer");
		assert.match(stageEvent.querySelector("[data-event-detail]")?.textContent ?? "", /In progress/);
		assert.match(stageEvent.querySelector("[data-event-detail]")?.textContent ?? "", /Review/);
		assert.equal(stageEvent.querySelector("[data-event-number]")?.textContent, "#02");
		assert.deepEqual(page.errors, []);
	});
});

describe("the tasks panel: filters, folding and the denominator", () => {
	it("folds children, searches, filters by owner and priority, and keeps the whole-tree denominator", async () => {
		const tree = buildTree([
			{
				kind: "create",
				tasks: [
					{ key: "p", title: "Parent task" },
					{ key: "c1", parentKey: "p", title: "Child one" },
					{ key: "c2", parentKey: "p", title: "Child two" },
					{ key: "x", title: "Owner task", owner: "Ann", priority: "high", stage: "done", evidence: ["ok"] },
					{ key: "y", title: "Low task", priority: "low", stages: [] },
				],
			},
		]);
		const { page } = await openPanel({ tree });
		const parent = tree.tasks[0]!;
		assert.equal(document.querySelector("[data-tasks-count]")?.textContent, "1 / 3 done");

		// Folding hides the children; unfolding brings them back.
		const fold = page.screen.getByRole("button", { name: `Show or hide children: ${parent.title}` });
		assert.equal(fold.getAttribute("aria-expanded"), "true");
		assert.ok(document.body.textContent?.includes("Child one"));
		await page.user.click(fold);
		await waitFor(() =>
			assert.equal(document.querySelector(`[data-tree-task="${parent.id}"] [aria-expanded="false"]`) !== null, true),
		);
		assert.equal(fold.getAttribute("aria-expanded"), "false");
		assert.equal(page.screen.queryByText("Child one"), null);
		await page.user.click(fold);
		await waitFor(() => assert.ok(page.screen.queryByText("Child one") !== null));

		// Search narrows the tree; the progress count keeps the whole tree's denominator.
		const search = input("Search tasks");
		await page.user.type(search, "Child one");
		await waitFor(() => assert.equal(page.screen.queryByText("Child two"), null));
		assert.ok(page.screen.queryByText("Child one") !== null);
		assert.equal(page.screen.queryByText("Parent task"), null);
		assert.equal(document.querySelector("[data-tasks-count]")?.textContent, "1 / 3 done");
		assert.equal(document.querySelector("[data-tasks-percent-text]")?.textContent, "33.3%");
		await page.user.clear(search);
		await waitFor(() => assert.ok(page.screen.queryByText("Child two") !== null));

		// Owner filter shows only Ann's task; priority filters match their own.
		await filterBy(page, "Owner", "Ann");
		await waitFor(() => assert.equal(page.screen.queryByText("Parent task"), null));
		assert.ok(page.screen.queryByText("Owner task") !== null);
		assert.equal(document.querySelector("[data-tasks-count]")?.textContent, "1 / 3 done");
		await filterBy(page, "Owner", "Any owner");
		await waitFor(() => assert.ok(page.screen.queryByText("Parent task") !== null));

		await filterBy(page, "Priority", "High");
		await waitFor(() => assert.equal(page.screen.queryByText("Low task"), null));
		assert.ok(page.screen.queryByText("Owner task") !== null);
		assert.equal(document.querySelector("[data-tasks-count]")?.textContent, "1 / 3 done");
		await filterBy(page, "Priority", "Low");
		await waitFor(() => assert.ok(page.screen.queryByText("Low task") !== null));
		assert.equal(page.screen.queryByText("Owner task"), null);
		assert.deepEqual(page.errors, []);
	});
});

describe("the tasks panel: refusals, archive and restore", () => {
	it("shows a rejected completion in the open drawer, then saves it with evidence; archives and restores the task", async () => {
		const tree = buildTree([
			{
				kind: "create",
				tasks: [{ title: "Finish me", stage: "in_progress", steps: [{ title: "Only step" }] }],
			},
		]);
		const task = tree.tasks[0]!;
		const { page } = await openPanel({ tree });

		// Open the detail drawer and try to complete without evidence: the server refuses and the drawer stays open.
		await page.user.click(page.screen.getByRole("button", { name: "Finish me" }));
		await waitFor(() => assert.ok(document.querySelector("[data-tasks-detail]") !== null));
		await choose(page, "Status", "Done");
		await page.user.click(page.screen.getByRole("button", { name: "Save" }));
		await waitFor(() => assert.ok(document.body.textContent?.includes("verifiable evidence")));
		assert.ok(document.querySelector("[data-tasks-detail]") !== null, "the drawer stays open on refusal");

		// Check the step, add evidence and save: it completes and the drawer closes.
		const checkbox = document.querySelector<HTMLInputElement>('input[type="checkbox"][aria-label^="Step title"]');
		assert.ok(checkbox !== null);
		await page.user.click(checkbox);
		const evidence = document.querySelector<HTMLTextAreaElement>(
			'textarea[aria-label="Evidence — one verifiable result per line"]',
		);
		assert.ok(evidence !== null);
		await page.user.click(evidence);
		insertText(evidence, "check green");
		await waitFor(() => assert.equal(evidence.value, "check green"));
		await page.user.click(page.screen.getByRole("button", { name: "Save" }));
		await waitFor(() => assert.equal(document.querySelector("[data-tasks-detail]"), null));
		await waitFor(() => assert.equal(document.querySelector("[data-tasks-percent-text]")?.textContent, "100%"));
		assert.equal(document.querySelector("[data-tasks-count]")?.textContent, "1 / 1 done");

		// Archive it: it leaves the default view; the archived filter shows it again; restore brings it back.
		await page.user.click(page.screen.getByRole("button", { name: "Finish me" }));
		await waitFor(() => assert.ok(document.querySelector("[data-tasks-detail]") !== null));
		await page.user.click(page.screen.getByRole("button", { name: "Archive" }));
		await waitFor(() => assert.equal(document.querySelector("[data-tasks-detail]"), null));
		await waitFor(() => assert.equal(page.screen.queryByRole("button", { name: "Finish me" }), null));
		await filterBy(page, "Stage filter", "Archived");
		await waitFor(() => assert.ok(page.screen.queryByRole("button", { name: "Finish me" }) !== null));
		await page.user.click(page.screen.getByRole("button", { name: "Finish me" }));
		await waitFor(() => assert.ok(document.querySelector("[data-tasks-detail]") !== null));
		await page.user.click(page.screen.getByRole("button", { name: "Restore" }));
		await waitFor(() => assert.equal(document.querySelector("[data-tasks-detail]"), null));
		await filterBy(page, "Stage filter", "All tasks");
		await waitFor(() => assert.ok(page.screen.queryByRole("button", { name: "Finish me" }) !== null));
		assert.equal(task.id, tree.tasks[0]!.id);
		assert.deepEqual(page.errors, []);
	});
});

describe("the tasks panel: sibling order and Kanban reorder", () => {
	it("keeps the original tree order in Timeline by task number while Kanban reorders, with an order event in Activity", async () => {
		let tree = buildTree([
			{
				kind: "create",
				tasks: [
					{ title: "First sibling", stage: "in_progress" },
					{ title: "Second sibling", stage: "in_progress" },
				],
			},
		]);
		const [first, second] = tree.tasks;
		// Put the second created task before the first in Kanban order.
		tree = applyCommand(
			tree,
			{
				kind: "move",
				commandId: "reorder-setup" as CommandId,
				tree: tree.id,
				expectedRevision: tree.revision,
				task: second!.id,
				order: 5,
			} as Command,
			{ actor: { kind: "person", name: "Anna" }, now: 1_700_000_100_000 as never, newId: () => nextId() },
		).tree;
		const { page, server } = await openPanel({ tree });
		const treeOrder = () =>
			[...document.querySelectorAll<HTMLElement>("[data-tree-task]")].map((node) =>
				node.getAttribute("data-tree-task"),
			);
		assert.deepEqual(treeOrder(), [first!.id, second!.id], "Timeline keeps the original tree (number) order");

		// Kanban shows its lane order; moving the second card down in its lane keeps the tree order.
		await page.user.click(page.screen.getByRole("button", { name: "Kanban" }));
		await waitFor(() => assert.ok(document.querySelector('[data-tasks-view="kanban"]') !== null));
		const laneOrder = () =>
			[...document.querySelectorAll<HTMLElement>('[data-lane="in_progress"] [data-task-id]')].map((node) =>
				node.getAttribute("data-task-id"),
			);
		assert.deepEqual(laneOrder(), [second!.id, first!.id]);
		await page.user.click(page.screen.getByRole("button", { name: `Move down: ${second!.title}` }));
		await waitFor(() => assert.deepEqual(laneOrder(), [first!.id, second!.id]));
		assert.ok(server.calls.some((command) => command.kind === "move" && command.order !== undefined));

		// Back in the Timeline, the original tree order is still by task number.
		await page.user.click(page.screen.getByRole("button", { name: "Timeline" }));
		await waitFor(() => assert.ok(document.querySelector('[data-tasks-view="tree"]') !== null));
		assert.deepEqual(treeOrder(), [first!.id, second!.id], "the tree order did not follow the Kanban reorder");
		await choose(page, "Timeline view", "Activity");
		await waitFor(() => assert.ok(document.querySelector('[data-tasks-view="activity"]') !== null));
		const orderEvent = document.querySelector('[data-event-kind="order"]');
		assert.ok(orderEvent !== null, "the reorder is an Activity event");
		assert.equal(orderEvent.querySelector("[data-event-title]")?.textContent, second!.title);
		assert.match(orderEvent.querySelector("[data-event-detail]")?.textContent ?? "", /reordered/);
		assert.equal(orderEvent.querySelector("[data-event-number]")?.textContent, "#02");
		assert.deepEqual(page.errors, []);
	});
});

describe("the tasks panel: a concurrent remote change conflicts instead of being overwritten", () => {
	it("shows a conflict and keeps the remote change when the drawer saves a stale draft", async () => {
		const tree = buildTree([{ kind: "create", tasks: [{ title: "Conflict target", note: "initial" }] }]);
		const task = tree.tasks[0]!;
		const { page, server, session } = await openPanel({ tree });
		await page.user.click(page.screen.getByRole("button", { name: "Conflict target" }));
		await waitFor(() => assert.ok(document.querySelector("[data-tasks-detail]") !== null));

		// The agent (or another person) changes the task while the drawer is open; the page sees the new snapshot.
		server.remote(session, { kind: "update", task: task.id, note: "changed elsewhere" });
		await waitFor(() => assert.ok(document.body.textContent?.includes("updated notes")));

		// The user edits another field and saves. The draft is based on the old revision: the save is refused, the
		// drawer stays open with a conflict message and the remote change survives.
		const title = input("Title");
		await page.user.clear(title);
		await page.user.type(title, "Local title");
		await page.user.click(page.screen.getByRole("button", { name: "Save" }));
		await waitFor(() => assert.ok(document.body.textContent?.includes("changed elsewhere")));
		assert.ok(document.querySelector("[data-tasks-detail]") !== null, "the drawer stays open on a conflict");
		const after = server.tree().tasks[0]!;
		assert.equal(after.note, "changed elsewhere", "the remote change is kept");
		assert.equal(after.title, "Conflict target", "the stale draft did not overwrite it");
		assert.deepEqual(page.errors, []);
	});
});

describe("the tasks panel: discussion and control requests in the drawer", () => {
	it("posts a board-only comment without sending, sends explicitly with delivery state, and keeps a pause request pending", async () => {
		const tree = buildTree([{ kind: "create", tasks: [{ title: "Discuss me", stage: "in_progress" }] }]);
		const { page, server } = await openPanel({ tree });
		const openDrawer = async () => {
			await page.user.click(page.screen.getByRole("button", { name: "Discuss me" }));
			await waitFor(() => assert.ok(document.querySelector("[data-tasks-detail]") !== null));
		};
		const commentBox = () => {
			const box = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment"]');
			assert.ok(box !== null);
			return box;
		};
		await openDrawer();

		await page.user.click(commentBox());
		insertText(commentBox(), "Board only words");
		await page.user.click(page.screen.getByRole("button", { name: "Comment only" }));
		await waitFor(() => assert.ok(document.body.textContent?.includes("Saved on the board only")));
		assert.ok(document.body.textContent?.includes("Board only words"));
		const boardCall = server.calls.find((call) => call.kind === "comment");
		assert.equal(boardCall?.kind, "comment");
		assert.notEqual((boardCall as { deliver?: boolean }).deliver, true);
		await waitFor(() => assert.equal(commentBox().value, ""));

		// A fresh drawer for the explicit send (the previous comment is still in the thread).
		await page.user.click(page.screen.getByRole("button", { name: "Cancel" }));
		await waitFor(() => assert.equal(document.querySelector("[data-tasks-detail]"), null));
		await openDrawer();
		await page.user.click(commentBox());
		insertText(commentBox(), "Send this to the agent");
		await waitFor(() => assert.equal(commentBox().value, "Send this to the agent"));
		await page.user.click(page.screen.getByRole("button", { name: "Comment and send to agent" }));
		await waitFor(() => assert.ok(document.querySelector('[data-comment-delivery="pending"]') !== null));
		assert.ok(document.body.textContent?.includes("Waiting to be delivered…"));
		assert.ok(server.calls.some((call) => call.kind === "comment" && call.deliver === true));

		await page.user.click(page.screen.getByRole("button", { name: "Pause" }));
		await waitFor(() => assert.ok(document.querySelector('[data-control-pending="pause"]') !== null));
		assert.match(document.body.textContent ?? "", /Pause requested — waiting for the agent/);
		assert.ok(server.calls.some((call) => call.kind === "request-control" && call.action === "pause"));
		assert.deepEqual(page.errors, []);
	});
});

describe("the tasks panel: settings and themes", () => {
	it("updates the planning mode, reminder interval and run mode from the panel", async () => {
		const tree = buildTree([{ kind: "create", tasks: [{ title: "Plan me" }] }]);
		const { page, server } = await openPanel({ tree });
		await openSettings(page);
		await choose(page, "Planning", "Always");
		await waitFor(() =>
			assert.ok(server.calls.some((call) => call.kind === "settings" && call.planning === "always")),
		);
		const interval = input("Reminder interval (active steps)");
		await page.user.clear(interval);
		await page.user.type(interval, "12");
		await page.user.tab();
		await waitFor(() =>
			assert.ok(server.calls.some((call) => call.kind === "settings" && call.reminderInterval === 12)),
		);
		await choose(page, "Run mode", "Code mode");
		await waitFor(() =>
			assert.ok(server.calls.some((call) => call.kind === "settings" && call.toolMode === "codemode")),
		);
		assert.deepEqual(page.errors, []);
	});

	it("renders at phone and desktop widths in light and dark schemes, and in Chinese", async () => {
		const tree = buildTree([{ kind: "create", tasks: [{ title: "Theme check", stage: "in_progress" }] }]);
		for (const [viewport, colorScheme, language] of [
			[PHONE, "light", "en"],
			[PHONE, "dark", "en"],
			[DESKTOP, "light", "en"],
			[DESKTOP, "dark", "zh"],
		] as const) {
			const opened = await openPanel({ tree, viewport, colorScheme, language });
			const title = "Tasks";
			assert.ok(document.body.textContent?.includes(title));
			assert.ok(document.querySelector("[data-tasks-panel]") !== null);
			assert.deepEqual(opened.page.errors, []);
			await opened.page.close(context);
			page = undefined;
		}
	});
});

describe("the tasks panel: v5 shell, controls and footer", () => {
	it("shows the logo, session title, done/waiting summary, icon views, compact toolbar and collapsed settings", async () => {
		const tree = buildTree([
			{
				kind: "create",
				tasks: [
					{ key: "a", title: "Done task", stage: "done", evidence: ["ok"] },
					{ key: "b", title: "Waiting task", stage: "review", requiresReview: true },
					{ key: "c", title: "Doing task", stage: "in_progress" },
					{ key: "d", title: "Todo task", steps: [{ title: "Todo step" }] },
				],
			},
		]);
		const { page } = await openPanel({ tree });
		assert.ok(document.querySelector("[data-tasks-logo]") !== null, "the three-bar logo is present");
		assert.equal(document.querySelector("[data-tasks-logo]")?.children.length, 3);
		assert.equal(document.querySelector("[data-tasks-context]")?.textContent, "/ this session");
		assert.ok(document.querySelector("[data-tasks-new-task]") !== null, "the primary new-task action");
		assert.equal(document.querySelector("[data-tasks-count]")?.textContent, "1 / 4 done");
		assert.match(document.querySelector("[data-tasks-waiting]")?.textContent ?? "", /1 waiting for you/);
		const tabs = [...document.querySelectorAll("[data-tasks-toolbar] [role=group] button")];
		assert.deepEqual(
			tabs.map((tab) => tab.textContent?.trim()),
			["Kanban", "List", "Timeline"],
			"v5 tab order with Timeline by default",
		);
		for (const tab of tabs) assert.ok(tab.querySelector("svg") !== null, "each view tab has an icon");
		assert.equal(document.querySelectorAll("[data-tasks-toolbar] select").length, 0, "no native selects");
		assert.ok(page.screen.getByLabelText("Timeline view") !== null);
		assert.ok(page.screen.getByLabelText("Search tasks") !== null);
		assert.equal(document.querySelector("[data-tasks-filters-popup]"), null, "extra filters stay closed");
		assert.equal(document.querySelector("[data-tasks-settings-popup]"), null, "settings stay collapsed");
		assert.equal(
			document.querySelector("[data-tasks-summary]")?.getAttribute("aria-label"),
			"Done · In progress · Review · Hollow: To do",
		);
		assert.ok(document.querySelector("[data-tasks-footer-settings]") !== null);
		assert.ok(document.querySelector("[data-tasks-stale-select]") !== null);
		assert.match(
			page.screen.getByLabelText("In-progress task update reminder").textContent ?? "",
			/30 min without update/,
		);
		assert.ok(document.body.textContent?.includes("Synced"));
		assert.equal(
			document.body.textContent?.includes("Manual: only when a person asks"),
			false,
			"the long planning hint is not shown until settings open",
		);

		// The tree is a rounded surface card with its own percent, bar, connector dots and no task numbers in titles.
		const card = document.querySelector("[data-tasks-tree-card]");
		assert.ok(card !== null, "the tree card exists");
		assert.equal(card.querySelector("[data-tasks-percent-text]")?.textContent, "25%");
		assert.ok(card.querySelector("[data-tasks-tree-bar][role=progressbar]") !== null);
		assert.equal(document.querySelectorAll("[role=progressbar]").length, 1, "the tree card carries the bar");
		const firstTitle = card.querySelector("[data-tasks-tree-title]");
		assert.equal(firstTitle?.textContent, "Done task");
		assert.equal(firstTitle?.textContent?.includes("#0"), false, "tree titles have no # number");
		for (const stage of ["done", "review", "in_progress", "todo"])
			assert.ok(card.querySelector(`[data-tasks-tree-dot][data-stage="${stage}"]`) !== null, `a ${stage} dot`);
		assert.ok(card.querySelector("[data-tree-step]") !== null, "task steps render as tree leaves");
		assert.ok(card.querySelector("[data-tree-task] [data-tree-ratio]") !== null, "percent is in each row");
		await page.user.click(page.screen.getByRole("button", { name: "Collapse all" }));
		assert.equal(card.querySelector("[data-tree-step]"), null);
		await page.user.click(page.screen.getByRole("button", { name: "Expand all" }));
		assert.ok(card.querySelector("[data-tree-step]"));
		// The single footer settings entry opens the planning, reminder and plan controls.
		await openSettings(page);
		assert.ok(document.querySelector("[data-tasks-settings-popup]") !== null);
		assert.ok(document.body.textContent?.includes("Manual: only when a person asks"));
		assert.ok(page.screen.getByLabelText("Planning") !== null);
		assert.ok(page.screen.getByLabelText("Reminder interval (active steps)") !== null);
		assert.ok(page.screen.getByRole("button", { name: "Pause plan" }) !== null);
		assert.deepEqual(page.errors, []);
	});

	it("keeps the extra stage, owner and priority filters in the toolbar popover", async () => {
		const tree = buildTree([
			{
				kind: "create",
				tasks: [
					{ title: "Owner task", owner: "Ann", priority: "high" },
					{ title: "Other task", priority: "low" },
				],
			},
		]);
		const { page } = await openPanel({ tree });
		assert.equal(page.screen.queryByLabelText("Owner"), null, "owner filter stays out of the toolbar row");
		assert.equal(page.screen.queryByLabelText("Priority"), null, "priority filter stays out of the toolbar row");
		await openFilters(page);
		assert.ok(page.screen.getByLabelText("Stage filter") !== null);
		assert.ok(page.screen.getByLabelText("Owner") !== null);
		assert.ok(page.screen.getByLabelText("Priority") !== null);
		assert.equal(page.screen.queryByRole("button", { name: "Clear filters" }), null);
		await choose(page, "Owner", "Ann");
		await waitFor(() => assert.ok(page.screen.queryByRole("button", { name: "Clear filters" }) !== null));
		await page.user.click(page.screen.getByRole("button", { name: "Clear filters" }));
		await new Promise((resolve) => setTimeout(resolve, 30));
		await waitFor(() => assert.equal(document.querySelector("[data-tasks-filters-popup]"), null));
		assert.ok(page.screen.queryByText("Other task") !== null, "clearing filters shows all tasks");
		assert.deepEqual(page.errors, []);
	});
});

describe("the tasks panel: v5 board, list, activity and drawer layout", () => {
	it("renders four Kanban lanes with counts, card metadata, badges, evidence, empty drop targets, drag and move", async () => {
		const tree = buildTree([
			{
				kind: "create",
				tasks: [
					{
						title: "Card done",
						stage: "done",
						owner: "Ann",
						note: "Card note",
						evidence: ["src/app.ts +12 -3", "tests green"],
						steps: [
							{ title: "Step one", done: true },
							{ title: "Step two", done: true },
						],
					},
					{
						title: "Card doing",
						stage: "in_progress",
						priority: "high",
						requiresReview: true,
						steps: [
							{ title: "Doing step", done: true },
							{ title: "Later step", done: false },
						],
					},
				],
			},
		]);
		const { page, server } = await openPanel({ tree });
		await page.user.click(page.screen.getByRole("button", { name: "Kanban" }));
		await waitFor(() => assert.ok(document.querySelector('[data-tasks-view="kanban"]') !== null));
		const lanes = [...document.querySelectorAll<HTMLElement>("[data-lane]")];
		assert.deepEqual(
			lanes.map((lane) => lane.getAttribute("data-lane")),
			["todo", "in_progress", "review", "done"],
			"four stage lanes in board order",
		);
		assert.equal(document.querySelector('[data-lane="done"] [data-tasks-lane-count]')?.textContent, "1");
		assert.equal(document.querySelector('[data-lane="in_progress"] [data-tasks-lane-count]')?.textContent, "1");
		assert.equal(document.querySelector('[data-lane="todo"] [data-tasks-lane-count]')?.textContent, "0");
		const laneGlyphs = [...document.querySelectorAll<HTMLElement>("[data-lane] [data-lane-glyph]")].map((node) => [
			node.getAttribute("data-stage"),
			node.textContent,
		]);
		assert.deepEqual(laneGlyphs, [
			["todo", "○"],
			["in_progress", "◉"],
			["review", "◇"],
			["done", "✓"],
		]);
		assert.equal(
			document.querySelector('[data-lane="todo"] [data-tasks-lane-empty]'),
			null,
			"empty lanes have no placeholder",
		);
		assert.equal(document.querySelector('[data-lane="todo"]')?.textContent?.includes("Drop here"), false);

		const done = document.querySelector<HTMLElement>('[data-tasks-kanban-card][data-task-stage="done"]');
		assert.ok(done !== null);
		assert.match(done.querySelector("[data-tasks-card-meta]")?.textContent ?? "", /#01/);
		assert.equal(done.querySelector("[data-tasks-card-done]")?.getAttribute("aria-label"), "Done");
		assert.equal(done.querySelector("[data-tasks-card-note]")?.textContent, "Card note");
		assert.equal(done.querySelector("[data-tasks-card-owner]")?.textContent, "Ann");
		assert.match(done.querySelector("[data-tasks-card-steps]")?.textContent ?? "", /2\/2/);
		const evidence = done.querySelector("[data-tasks-card-evidence]");
		assert.match(evidence?.textContent ?? "", /2/);
		assert.equal(evidence?.getAttribute("title"), "2 evidence items");
		assert.equal(done.querySelector("[data-evidence-tag]"), null, "cards show counts, not evidence previews");
		const doing = document.querySelector<HTMLElement>('[data-tasks-kanban-card][data-task-stage="in_progress"]');
		assert.ok(doing !== null);
		assert.equal(doing.getAttribute("data-priority"), "high");
		const high = doing.querySelector('[data-badge="high"]');
		assert.ok(high?.hasAttribute("data-priority-dot"), "priority is a dot");
		assert.equal(high?.getAttribute("aria-label"), "High");
		assert.equal(high?.textContent, "", "priority text is not visible on the card");
		const review = doing.querySelector('[data-badge="review"]');
		assert.equal(review?.getAttribute("aria-label"), "Needs review");
		assert.equal(review?.textContent, "", "review text is not visible on the card");
		assert.ok(review?.querySelector("svg") !== null, "the review mark is an eye icon");
		await page.user.hover(review!);
		await waitFor(() => assert.equal(document.querySelector("[role=tooltip]")?.textContent, "Needs review"));
		await page.user.unhover(review!);
		assert.equal(doing.textContent?.includes("Unassigned"), false, "an unassigned owner is omitted");
		assert.match(doing.querySelector("[data-tasks-card-steps]")?.textContent ?? "", /1\/2/);
		assert.equal(doing.querySelector("[data-evidence-tag]"), null);

		// Drag the doing card into the empty todo lane; the same move command records it.
		const dataTransfer = {
			setData: () => {},
			getData: () => "",
			effectAllowed: "move",
		};
		assert.equal(
			document.querySelector('[data-lane="todo"]')?.getAttribute("data-drop-over"),
			null,
			"no drop feedback before dragging",
		);
		fireEvent.dragStart(doing!, { dataTransfer });
		const todoLane = document.querySelector<HTMLElement>('[data-lane="todo"]')!;
		fireEvent.dragOver(todoLane, { dataTransfer });
		await waitFor(() =>
			assert.notEqual(todoLane.getAttribute("data-drop-over"), null, "the lane shows drop feedback while hovered"),
		);
		fireEvent.drop(todoLane, { dataTransfer, clientY: 0 });
		await waitFor(() =>
			assert.ok(
				server.calls.some((call) => call.kind === "move" && call.stage === "todo"),
				"drag runs move",
			),
		);
		await waitFor(() =>
			assert.ok(document.querySelector('[data-lane="todo"] [data-task-id]') !== null, "the card moved to todo"),
		);
		assert.deepEqual(page.errors, []);
	});

	it("renders Low, Normal and High priority dots and shows their text in a hover tooltip", async () => {
		for (const [priority, label] of [
			["low", "Low"],
			["normal", "Normal"],
			["high", "High"],
		] as const) {
			const tree = buildTree([
				{
					kind: "create",
					tasks: [{ title: `${label} task`, stage: "in_progress", priority }],
				},
			]);
			const opened = await openPanel({ tree });
			await opened.page.user.click(opened.page.screen.getByRole("button", { name: "Kanban" }));
			await waitFor(() => assert.ok(document.querySelector('[data-tasks-view="kanban"]') !== null));
			const card = document.querySelector<HTMLElement>(`[data-tasks-kanban-card][data-priority="${priority}"]`);
			assert.ok(card !== null, `${priority} card is present`);
			const dot = card.querySelector<HTMLElement>(`[data-priority-dot="${priority}"]`);
			assert.ok(dot !== null, `${priority} dot is present`);
			assert.equal(dot.getAttribute("aria-label"), label);
			assert.equal(dot.textContent, "", `${priority} text is hidden on the card`);
			await opened.page.user.hover(dot);
			await waitFor(() => assert.equal(document.querySelector("[role=tooltip]")?.textContent, label));
			assert.deepEqual(opened.page.errors, []);
			await opened.page.close(context);
			page = undefined;
		}
	});

	it("renders List groups, compact rows and Activity day groups in the v5 information order", async () => {
		const tree = buildTree([
			{
				kind: "create",
				tasks: [
					{ title: "Done row", stage: "done", owner: "Ann", evidence: ["ok"] },
					{
						title: "Doing row",
						stage: "in_progress",
						owner: "Li",
						steps: [
							{ title: "A", done: true },
							{ title: "B", done: false },
						],
					},
				],
			},
		]);
		const { page } = await openPanel({ tree });
		await page.user.click(page.screen.getByRole("button", { name: "List" }));
		await waitFor(() => assert.ok(document.querySelector('[data-tasks-view="list"]') !== null));
		assert.deepEqual(
			[...document.querySelectorAll("[data-list-stage]")].map((node) => node.getAttribute("data-list-stage")),
			["in_progress", "done"],
			"empty list groups are omitted",
		);
		assert.equal(page.screen.getByRole("progressbar").getAttribute("aria-valuenow"), "75");
		assert.ok(!document.querySelector('[role="progressbar"] [data-tasks-segment="in_progress"]'));
		const row = document.querySelector<HTMLElement>('[data-list-stage="in_progress"] [data-list-row]');
		assert.ok(row !== null);
		assert.equal(row.querySelector("[data-tasks-list-dot]")?.textContent, "◉");
		assert.equal(row.querySelector("[data-tasks-list-number]")?.textContent, "#02");
		assert.equal(row.querySelector("[data-tasks-list-title]")?.textContent?.trim(), "Doing row");
		assert.match(row.textContent ?? "", /1\/2/);
		assert.equal(row.querySelector("[data-tasks-list-owner]")?.textContent, "Li");
		assert.ok(row.querySelector("svg") !== null);
		assert.equal(row.textContent?.includes("Unassigned"), false);

		await page.user.click(page.screen.getByRole("button", { name: "Timeline" }));
		await waitFor(() => assert.ok(document.querySelector('[data-tasks-view="tree"]') !== null));
		await choose(page, "Timeline view", "Activity");
		await waitFor(() => assert.ok(document.querySelector('[data-tasks-view="activity"]') !== null));
		const day = document.querySelector("[data-event-day]");
		assert.ok(day !== null, "Activity events are grouped under a day heading");
		const event = document.querySelector<HTMLElement>('[data-event-kind="create"]');
		assert.ok(event !== null);
		assert.ok(event.querySelector("[data-event-time]") !== null);
		assert.equal(event.querySelector("[data-tasks-event-dot]")?.textContent, "◉");
		assert.equal(event.querySelector("[data-event-title]")?.textContent, "Doing row");
		assert.match(event.querySelector("[data-event-detail]")?.textContent ?? "", /In progress/);
		assert.equal(event.querySelector("[data-event-actor]")?.textContent, "Anna");
		assert.ok(event.querySelector("[data-event-number]") !== null);
		assert.deepEqual(page.errors, []);
	});

	it("orders the drawer fields, keeps steps, evidence preview, discussion, history and sticky actions", async () => {
		const tree = buildTree([
			{
				kind: "create",
				tasks: [
					{
						title: "Drawer task",
						stage: "in_progress",
						owner: "Ann",
						note: "Some note",
						steps: [{ title: "Step one", done: true }],
						evidence: ["src/app.ts +5 -2", "tests green"],
					},
				],
			},
		]);
		const { page } = await openPanel({ tree });
		await page.user.click(page.screen.getByRole("button", { name: "Drawer task" }));
		await waitFor(() => assert.ok(document.querySelector("[data-tasks-detail]") !== null));
		const drawer = document.querySelector("[data-tasks-detail]")!;
		assert.equal(drawer.getAttribute("role"), "dialog");
		assert.equal(drawer.getAttribute("data-swipe-direction"), null);
		const order = [...drawer.querySelectorAll("[data-detail-field]")].map((node) =>
			node.getAttribute("data-detail-field"),
		);
		assert.deepEqual(order, [
			"title",
			"note",
			"steps",
			"evidence",
			"result",
			"discussion",
			"stage",
			"owner",
			"priority",
			"weight",
			"review",
			"block",
			"control",
			"history",
		]);
		assert.equal(drawer.querySelectorAll("[data-step-row]").length, 1);
		const preview = drawer.querySelector("[data-evidence-preview]");
		assert.ok(preview !== null);
		assert.ok(preview.querySelector('[data-evidence-tag="diff"]') !== null);
		assert.ok(preview.querySelector('[data-evidence-tag="check"]') !== null);
		assert.equal(drawer.querySelector('textarea[aria-label="Evidence — one verifiable result per line"]'), null);
		await page.user.click(page.screen.getByRole("button", { name: "Edit lines" }));
		assert.ok(drawer.querySelector('textarea[aria-label="Evidence — one verifiable result per line"]') !== null);
		await page.user.click(page.screen.getByRole("button", { name: "Done" }));
		assert.ok(drawer.querySelector("[data-evidence-preview]") !== null);

		// Block reason stays collapsed until requested; Activity collapses and expands in the rail.
		assert.equal(drawer.querySelector('input[aria-label="Block reason — clear to unblock"]'), null);
		await page.user.click(page.screen.getByRole("button", { name: "+ Mark blocked…" }));
		assert.ok(drawer.querySelector('input[aria-label="Block reason — clear to unblock"]') !== null);
		await page.user.click(page.screen.getByRole("button", { name: "Clear" }));
		assert.equal(drawer.querySelector('input[aria-label="Block reason — clear to unblock"]'), null);

		assert.ok(drawer.querySelector("[data-tasks-discussion]") !== null);
		const historyToggle = drawer.querySelector<HTMLButtonElement>("[data-tasks-history] button");
		assert.ok(historyToggle !== null);
		assert.equal(historyToggle.getAttribute("aria-expanded"), "true");
		await page.user.click(historyToggle);
		assert.equal(historyToggle.getAttribute("aria-expanded"), "false");
		assert.equal(drawer.querySelector("[data-tasks-history] ul"), null);
		await page.user.click(historyToggle);
		assert.ok(drawer.querySelector("[data-tasks-history] ul") !== null);

		const actions = drawer.querySelector("[data-detail-actions]");
		assert.ok(actions !== null);
		assert.ok(actions?.textContent?.includes("Archive"));
		assert.ok(actions?.textContent?.includes("Cancel"));
		assert.ok(actions?.textContent?.includes("Save"));
		assert.deepEqual(page.errors, []);
	});

	it("shows the stale banner from updatedAt, changes the view-local threshold, and selects the opened card", async () => {
		const tree = buildTree([
			{ kind: "create", tasks: [{ title: "Stale working", stage: "in_progress", owner: "Ann" }] },
		]);
		tree.tasks[0]!.updatedAt = (Date.now() - 45 * 60_000 - 5_000) as never;
		const { page, server } = await openPanel({ tree });
		const threshold = page.screen.getByLabelText("In-progress task update reminder");
		assert.match(threshold.textContent ?? "", /30 min without update/);
		const alerts = document.querySelector("[data-tasks-alerts]");
		assert.ok(alerts !== null, "the stale banner is above the view");
		assert.match(alerts.textContent ?? "", /#01 Stale working · no update for 45 min/);
		assert.match(alerts.textContent ?? "", /View task →/);
		const callsBefore = server.calls.length;
		await choose(page, "In-progress task update reminder", "60 min without update");
		await waitFor(() =>
			assert.equal(document.querySelector("[data-tasks-alerts]"), null, "60 minutes hides a 45 minute task"),
		);
		assert.equal(server.calls.length, callsBefore, "the stale threshold is view-local, not a task command");
		await choose(page, "In-progress task update reminder", "15 min without update");
		await waitFor(() => assert.ok(document.querySelector("[data-tasks-alerts]") !== null));
		await choose(page, "In-progress task update reminder", "30 min without update");
		await waitFor(() => assert.ok(document.querySelector("[data-tasks-alerts]") !== null));
		await page.user.click(page.screen.getByRole("button", { name: "Kanban" }));
		await waitFor(() => assert.ok(document.querySelector('[data-tasks-view="kanban"]') !== null));
		await page.user.click(document.querySelector<HTMLElement>("[data-tasks-alert]")!);
		await waitFor(() => assert.ok(document.querySelector("[data-tasks-detail]") !== null));
		assert.equal(
			document.querySelector('[data-tasks-kanban-card][data-selected="true"]')?.getAttribute("data-task-id"),
			tree.tasks[0]!.id,
		);
		await page.user.click(page.screen.getByRole("button", { name: "Cancel" }));
		await waitFor(() => assert.equal(document.querySelector("[data-tasks-detail]"), null));
		assert.ok(
			document.querySelector('[data-tasks-kanban-card][data-selected="true"]') !== null,
			"the selected card keeps its outline after the drawer closes",
		);
		const card = document.querySelector<HTMLElement>("[data-tasks-kanban-card]");
		assert.ok(card?.querySelector("[data-tasks-card-actions]") !== null);
		assert.ok(card?.querySelector('[aria-label^="Move down:"]') !== null, "actions keep accessible names");
		assert.deepEqual(page.errors, []);
	});

	it("opens New task, discards a cancelled draft and saves the first task", async () => {
		const { page } = await openPanel({ tree: emptyTree(TREE) });
		const open = () => page.user.click(page.screen.getByRole("button", { name: "New task" }));
		await open();
		await page.user.type(input("Title"), "Discard me");
		await page.user.click(page.screen.getByRole("button", { name: "Cancel" }));
		await open();
		assert.equal(input("Title").value, "");
		await page.user.type(input("Title"), "First task");
		assert.equal(document.querySelector("[data-tasks-discussion]"), null, "new task hides empty discussion");
		assert.equal(document.querySelector("[data-tasks-history]"), null, "new task hides empty activity");
		await page.user.click(page.screen.getByRole("button", { name: "Create task" }));
		await waitFor(() => assert.ok(page.screen.getByRole("button", { name: "First task" })));
		assert.equal(document.querySelector("[data-tasks-count]")?.textContent, "0 / 1 done");
		assert.deepEqual(page.errors, []);
	});

	it("shows the empty plan state with the v5 header and summary intact", async () => {
		const { page } = await openPanel({ tree: emptyTree(TREE) });
		assert.ok(document.querySelector("[data-tasks-empty]") !== null);
		assert.match(document.querySelector("[data-tasks-empty]")?.textContent ?? "", /No tasks yet/);
		assert.equal(document.querySelector("[data-tasks-count]")?.textContent, "0 / 0 done");
		assert.match(document.querySelector("[data-tasks-waiting]")?.textContent ?? "", /0 waiting for you/);
		assert.equal(document.querySelector("[data-tasks-tree-card]"), null);
		assert.ok(document.querySelector("[data-tasks-logo]") !== null);
		assert.deepEqual(page.errors, []);
	});
});

function ComposerFooterCount() {
	const parts = useRegistry(ComposerParts);
	let count = 0;
	for (const { value } of parts?.values() ?? []) {
		if (value.slot === "footer" && value.part.startsWith("myroam.tasks.")) count += 1;
	}
	return <div data-test-tasks-footer-count={count} />;
}

describe("the composer footer shortcut", () => {
	it("does not register a Tasks progress shortcut in the composer footer", async () => {
		page = await pageStandIns(
			{
				tree: { workspace: pi, kind: ids.kind("pi.things.pi"), name: "Pi" },
				facets: [{ name: "tasks", facet: tasksWeb }],
				builtIns: ["transcript", "preferences", "things"],
				language: "en",
			},
			context,
		);
		page.render(<ComposerFooterCount />);
		await waitFor(() => assert.ok(document.querySelector("[data-test-tasks-footer-count]") !== null));
		assert.equal(
			document.querySelector("[data-test-tasks-footer-count]")?.getAttribute("data-test-tasks-footer-count"),
			"0",
			"composer footer shows no Tasks progress shortcut",
		);
		assert.deepEqual(page.errors, []);
	});
});

function ComposerBelowMount({
	where,
}: {
	readonly where: {
		readonly workspace: WorkspaceId;
		readonly session?: SessionId;
		readonly conversation?: typeof conversation;
	};
}) {
	const parts = useRegistry(ComposerParts);
	const found: Extract<ComposerPart, { readonly slot: "below" }>[] = [];
	for (const { value } of parts?.values() ?? []) {
		if (value.slot === "below" && value.part.startsWith("myroam.tasks.")) found.push(value);
	}
	return (
		<div data-test-below-count={found.length}>
			{found.map((entry) => {
				const Component = entry.component;
				return <Component focus={() => {}} insert={() => {}} key={entry.part} where={where} />;
			})}
		</div>
	);
}

describe("Tasks Mini in the composer below slot", () => {
	it("registers in composer slot below, hides without tasks/session/access, and clears stale state on session switch", async () => {
		const sessionA = ids.session("miniA");
		const sessionB = ids.session("miniB");
		const sessionDenied = ids.session("miniDenied");
		const treeA = buildTree([
			{
				kind: "create",
				tasks: [{ title: "Session A task", stage: "in_progress" }],
			},
		]);
		const server = boards({ [sessionA]: treeA, [sessionB]: emptyTree(TREE) });
		page = await pageStandIns(
			{
				tree: { workspace: pi, kind: ids.kind("pi.things.pi"), name: "Pi" },
				serve: [server.standIn],
				facets: [{ name: "tasks", facet: tasksWeb }],
				builtIns: ["transcript", "preferences", "things"],
				language: "en",
			},
			context,
		);
		const side = { area: "mini", open: () => {} } as never;
		const renderSession = (session: SessionId | undefined) => {
			page!.render(
				<SessionSideProvider value={side}>
					<ComposerBelowMount
						where={
							session === undefined
								? { workspace: pi as unknown as WorkspaceId }
								: { workspace: session as unknown as WorkspaceId, session, conversation }
						}
					/>
				</SessionSideProvider>,
			);
		};
		renderSession(sessionA);
		await waitFor(() => assert.ok(document.querySelector("[data-test-below-count]") !== null));
		assert.equal(
			document.querySelector("[data-test-below-count]")?.getAttribute("data-test-below-count"),
			"1",
			"Tasks Mini is registered in composer slot below",
		);
		const bar = await waitFor(() => {
			const found = document.querySelector<HTMLButtonElement>("[data-tasks-mini]");
			assert.ok(found !== null, "Tasks Mini renders for a session with tasks");
			return found;
		});
		assert.match(bar.textContent ?? "", /Session A/);

		renderSession(sessionB);
		await waitFor(() => assert.ok(document.querySelector("[data-tasks-mini]") === null));
		assert.equal(document.body.textContent?.includes("Session A task"), false);
		assert.equal(document.body.textContent?.includes("Session A"), false);
		assert.equal(document.body.textContent?.includes("0%"), false);

		renderSession(undefined);
		await waitFor(() => assert.ok(document.querySelector("[data-tasks-mini]") === null));

		renderSession(sessionDenied);
		await waitFor(() => assert.ok(document.querySelector("[data-tasks-mini]") === null));
		assert.equal(document.body.textContent?.includes("Session A"), false);
		assert.deepEqual(page.errors, []);
	});

	it("shows weighted 75% progress, done/in-progress segments only, truncated title with full tooltip, and updates current task without archived items", async () => {
		const session = ids.session("miniProgress");
		const longTitle = "按 Widget v5 逐屏验收 Tasks 全部界面";
		let tree = buildTree([
			{
				kind: "create",
				tasks: [
					{ key: "arch", title: "Archived active", stage: "in_progress", weight: 10 },
					{ key: "done1", title: "Weighted done", stage: "done", weight: 3, evidence: ["ok"] },
					{ key: "doing1", title: longTitle, stage: "in_progress", weight: 1 },
					{ key: "child1", parentKey: "doing1", title: "Child in progress", stage: "in_progress" },
				],
			},
		]);
		const archivedTask = tree.tasks[0]!;
		const doingTask = tree.tasks[2]!;
		tree = applyCommand(
			tree,
			{
				kind: "archive",
				commandId: "archive-setup" as CommandId,
				tree: tree.id,
				expectedRevision: tree.revision,
				task: archivedTask.id,
				archived: true,
			} as Command,
			{ actor: { kind: "person", name: "Anna" }, now: 1_700_000_000_500 as never, newId: () => nextId() },
		).tree;
		const server = boards({ [session]: tree });
		page = await pageStandIns(
			{
				tree: { workspace: pi, kind: ids.kind("pi.things.pi"), name: "Pi" },
				serve: [server.standIn],
				facets: [{ name: "tasks", facet: tasksWeb }],
				builtIns: ["transcript", "preferences", "things"],
				language: "en",
			},
			context,
		);
		const side = { area: "mini", open: () => {} } as never;
		page.render(
			<SessionSideProvider value={side}>
				<ComposerBelowMount where={{ workspace: session as unknown as WorkspaceId, session, conversation }} />
			</SessionSideProvider>,
		);
		const bar = await waitFor(() => {
			const found = document.querySelector<HTMLButtonElement>("[data-tasks-mini]");
			assert.ok(found !== null);
			return found;
		});
		assert.equal(bar.querySelector("[data-tasks-mini-title]")?.textContent, "按 Widget v5 逐屏验收 Tasks 全 ...");
		assert.ok(bar.getAttribute("aria-label")?.includes(longTitle), "accessible name keeps full title");
		assert.equal(bar.querySelector("[data-tasks-mini-percent]")?.textContent, "75%");
		assert.equal(bar.querySelector<HTMLElement>('[data-tasks-segment="done"]')?.style.inlineSize, "75%");
		assert.equal(bar.querySelector<HTMLElement>('[data-tasks-segment="in_progress"]')?.style.inlineSize, "25%");
		assert.equal(bar.querySelectorAll("[data-tasks-segment]").length, 2, "only done and in-progress segments");
		assert.ok(bar.querySelector("svg[data-tasks-mini-arrow]") !== null, "plain arrow icon is rendered");

		// Hovering the track does not open the tooltip; hovering the title text opens it immediately.
		const track = bar.querySelector<HTMLElement>("[data-tasks-mini-track]");
		const titleEl = bar.querySelector<HTMLElement>("[data-tasks-mini-title]");
		assert.ok(track !== null && titleEl !== null);
		await page.user.hover(track);
		await new Promise((resolve) => setTimeout(resolve, 150));
		assert.equal(document.querySelector('[role="tooltip"]'), null, "track hover does not open tooltip");
		await page.user.hover(titleEl);
		await new Promise((resolve) => setTimeout(resolve, 100));
		assert.equal(document.querySelector('[role="tooltip"]')?.textContent, longTitle);
		await page.user.unhover(titleEl);

		// Move the active task to todo: remainder stays empty (not painted blue).
		server.remote(session, { kind: "move", task: doingTask.id, stage: "todo" });
		await waitFor(() => assert.ok(bar.querySelector('[data-tasks-segment="in_progress"]') === null));
		assert.equal(bar.querySelector<HTMLElement>('[data-tasks-segment="done"]')?.style.inlineSize, "75%");
		assert.equal(bar.querySelector("[data-tasks-mini-percent]")?.textContent, "75%");
		assert.equal(bar.querySelector("[data-tasks-mini-title]")?.textContent, "按 Widget v5 逐屏验收 Tasks 全 ...");

		// Complete child and parent: every visible task is done, so the last done top-level task becomes current.
		server.remote(session, { kind: "update", task: tree.tasks[3]!.id, stage: "done", evidence: ["ok"] });
		server.remote(session, { kind: "update", task: doingTask.id, stage: "done", evidence: ["ok"] });
		await waitFor(() => assert.equal(bar.querySelector("[data-tasks-mini-percent]")?.textContent, "100%"));
		assert.equal(bar.querySelector<HTMLElement>('[data-tasks-segment="done"]')?.style.inlineSize, "100%");
		assert.equal(bar.querySelector("[data-tasks-mini-title]")?.textContent, "按 Widget v5 逐屏验收 Tasks 全 ...");

		// Add a later done top-level task: last done top-level task wins.
		server.remote(session, {
			kind: "create",
			tasks: [{ title: "Final done", stage: "done", evidence: ["ok"] }],
		});
		await waitFor(() => assert.equal(bar.querySelector("[data-tasks-mini-title]")?.textContent, "Final done"));
		assert.deepEqual(page.errors, []);
	});

	it("opens the Tasks side pane without a task detail dialog on click and keyboard", async () => {
		const session = ids.session("miniOpen");
		const tree = buildTree([
			{
				kind: "create",
				tasks: [
					{ title: "Done first", stage: "done", evidence: ["ok"] },
					{ title: "Open target", stage: "in_progress" },
				],
			},
		]);
		const server = boards({ [session]: tree });
		page = await pageStandIns(
			{
				tree: { workspace: pi, kind: ids.kind("pi.things.pi"), name: "Pi" },
				serve: [server.standIn],
				facets: [{ name: "tasks", facet: tasksWeb }],
				builtIns: ["transcript", "preferences", "things"],
				language: "en",
			},
			context,
		);
		const opened: { part: string; value: unknown }[] = [];
		const { useState } = await import("react");
		function Harness() {
			const parts = useRegistry(SessionParts) ?? [];
			const taskParts = parts.filter(
				(part): part is Extract<typeof part, { readonly slot: "side" }> =>
					part.slot === "side" && part.part.startsWith("myroam.tasks."),
			);
			const [piece, setPiece] = useState<readonly string[] | undefined>(undefined);
			const hostEntry = taskParts[0];
			const side = {
				area: "mini-open",
				open: (token: SidePartToken<unknown>, value?: unknown) => {
					opened.push({ part: token.part, value });
					const found = taskParts.find((part) => part.part === token.part);
					if (found !== undefined) setPiece(found.pieceOf(value));
				},
			} as never;
			const Pane = hostEntry?.component;
			return (
				<div data-task-side-count={taskParts.length}>
					<SessionSideProvider value={side}>
						<ComposerBelowMount where={{ workspace: session as unknown as WorkspaceId, session, conversation }} />
					</SessionSideProvider>
					{piece !== undefined && Pane !== undefined ? (
						<Pane
							conversation={conversation}
							onPiece={(next) => setPiece(next)}
							piece={piece}
							session={session}
						/>
					) : null}
				</div>
			);
		}
		page.render(<Harness />);
		const bar = await waitFor(() => {
			const found = document.querySelector<HTMLButtonElement>("[data-tasks-mini]");
			assert.ok(found !== null);
			return found;
		});
		assert.equal(document.querySelector("[data-task-side-count]")?.getAttribute("data-task-side-count"), "1");

		await page.user.click(bar);
		assert.equal(opened.length, 1);
		assert.equal(opened[0]?.part, "myroam.tasks.pane");
		assert.equal(opened[0]?.value, undefined, "opens the Tasks pane without a task id");
		await waitFor(() => assert.ok(document.querySelector("[data-tasks-panel]") !== null));
		assert.equal(document.querySelector("[data-tasks-detail]"), null, "does not open a task detail dialog");

		bar.focus();
		await page.user.keyboard("{Enter}");
		assert.equal(opened.length, 2);
		assert.equal(opened[1]?.part, "myroam.tasks.pane");
		assert.equal(opened[1]?.value, undefined);
		assert.equal(document.querySelector("[data-tasks-detail]"), null);
		assert.deepEqual(page.errors, []);
	});
});
