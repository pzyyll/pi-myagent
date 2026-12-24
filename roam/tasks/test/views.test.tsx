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
	forbidden,
	invalid,
	type SessionId,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { SessionSideProvider, SessionParts, ToolCards } from "@earendil-works/pi-roam/v1/web/transcript";
import { type SidePartToken, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { DESKTOP, ids, PHONE } from "@earendil-works/pi-roam/v1/testing";
import {
	insertText,
	pageStandIns,
	type PageStandIns,
	type StandIn,
	standInValue,
} from "@earendil-works/pi-roam/v1/testing/page";
import { waitFor } from "@testing-library/dom";
import { TaskFooter } from "../components/TaskFooter.tsx";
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
				{ admit: () => constant(allow({})) },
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
		await waitFor(() => assert.ok(document.querySelector("[data-tasks-panel]") !== null));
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
		await page.user.click(page.screen.getByRole("button", { name: new RegExp(`#02 ${moving.title}`) }));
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
		await page.user.click(page.screen.getByRole("button", { name: "Activity" }));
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
		assert.match(stageEvent.textContent ?? "", /moved #02/);
		assert.match(stageEvent.textContent ?? "", /In progress/);
		assert.match(stageEvent.textContent ?? "", /Review/);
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
		await choose(page, "Owner", "Ann");
		await waitFor(() => assert.equal(page.screen.queryByText("Parent task"), null));
		assert.ok(page.screen.queryByText("Owner task") !== null);
		assert.equal(document.querySelector("[data-tasks-count]")?.textContent, "1 / 3 done");
		await choose(page, "Owner", "Any owner");
		await waitFor(() => assert.ok(page.screen.queryByText("Parent task") !== null));

		await choose(page, "Priority", "High");
		await waitFor(() => assert.equal(page.screen.queryByText("Low task"), null));
		assert.ok(page.screen.queryByText("Owner task") !== null);
		assert.equal(document.querySelector("[data-tasks-count]")?.textContent, "1 / 3 done");
		await choose(page, "Priority", "Low");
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
		await page.user.click(page.screen.getByRole("button", { name: /#01 Finish me/ }));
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
		await page.user.click(page.screen.getByRole("button", { name: /#01 Finish me/ }));
		await waitFor(() => assert.ok(document.querySelector("[data-tasks-detail]") !== null));
		await page.user.click(page.screen.getByRole("button", { name: "Archive" }));
		await waitFor(() => assert.equal(document.querySelector("[data-tasks-detail]"), null));
		await waitFor(() => assert.equal(page.screen.queryByRole("button", { name: /#01 Finish me/ }), null));
		await choose(page, "Filter", "Archived");
		await waitFor(() => assert.ok(page.screen.queryByRole("button", { name: /#01 Finish me/ }) !== null));
		await page.user.click(page.screen.getByRole("button", { name: /#01 Finish me/ }));
		await waitFor(() => assert.ok(document.querySelector("[data-tasks-detail]") !== null));
		await page.user.click(page.screen.getByRole("button", { name: "Restore" }));
		await waitFor(() => assert.equal(document.querySelector("[data-tasks-detail]"), null));
		await choose(page, "Filter", "All tasks");
		await waitFor(() => assert.ok(page.screen.queryByRole("button", { name: /#01 Finish me/ }) !== null));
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
		await page.user.click(page.screen.getByRole("button", { name: "Activity" }));
		await waitFor(() => assert.ok(document.querySelector('[data-tasks-view="activity"]') !== null));
		const orderEvent = document.querySelector('[data-event-kind="order"]');
		assert.ok(orderEvent !== null, "the reorder is an Activity event");
		assert.match(orderEvent.textContent ?? "", /reordered #02 Second sibling/);
		assert.deepEqual(page.errors, []);
	});
});

describe("the tasks panel: a concurrent remote change conflicts instead of being overwritten", () => {
	it("shows a conflict and keeps the remote change when the drawer saves a stale draft", async () => {
		const tree = buildTree([{ kind: "create", tasks: [{ title: "Conflict target", note: "initial" }] }]);
		const task = tree.tasks[0]!;
		const { page, server, session } = await openPanel({ tree });
		await page.user.click(page.screen.getByRole("button", { name: /#01 Conflict target/ }));
		await waitFor(() => assert.ok(document.querySelector("[data-tasks-detail]") !== null));

		// The agent (or another person) changes the task while the drawer is open; the page sees the new snapshot.
		server.remote(session, { kind: "update", task: task.id, note: "changed elsewhere" });
		await waitFor(() => assert.ok(document.body.textContent?.includes("updated #01 Conflict target: notes")));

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
			await page.user.click(page.screen.getByRole("button", { name: /#01 Discuss me/ }));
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
	it("updates the planning mode and reminder interval from the panel", async () => {
		const tree = buildTree([{ kind: "create", tasks: [{ title: "Plan me" }] }]);
		const { page, server } = await openPanel({ tree });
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
			const title = language === "zh" ? "任务" : "Tasks";
			assert.ok(document.body.textContent?.includes(title));
			assert.ok(document.querySelector("[data-tasks-panel]") !== null);
			assert.deepEqual(opened.page.errors, []);
			await opened.page.close(context);
			page = undefined;
		}
	});
});

describe("the composer footer shortcut", () => {
	it("shows progress and pending reviews, opens this session's tasks pane and stays out of unrelated sessions", async () => {
		const sessionA = ids.session("sA");
		const sessionB = ids.session("sB");
		const treeA = buildTree([
			{
				kind: "create",
				tasks: [
					{ title: "Done task", stage: "done", evidence: ["ok"] },
					{ title: "Review task", requiresReview: true, stage: "review" },
				],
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
		const opened: string[] = [];
		const side = (label: string) =>
			({
				area: label,
				open: (token: SidePartToken<unknown>) => {
					opened.push(`${label}:${token.part}`);
				},
			}) as never;
		page.render(
			<>
				<SessionSideProvider value={side("a")}>
					<TaskFooter
						focus={() => {}}
						insert={() => {}}
						where={{ workspace: sessionA as unknown as WorkspaceId, session: sessionA, conversation }}
					/>
				</SessionSideProvider>
				<SessionSideProvider value={side("b")}>
					<TaskFooter
						focus={() => {}}
						insert={() => {}}
						where={{ workspace: sessionB as unknown as WorkspaceId, session: sessionB, conversation }}
					/>
				</SessionSideProvider>
				<SessionSideProvider value={side("new")}>
					<TaskFooter focus={() => {}} insert={() => {}} where={{ workspace: pi as unknown as WorkspaceId }} />
				</SessionSideProvider>
			</>,
		);
		const footer = await waitFor(() => {
			const found = document.querySelector<HTMLButtonElement>("[data-tasks-footer]");
			assert.ok(found !== null);
			return found;
		});
		assert.equal(document.querySelectorAll("[data-tasks-footer]").length, 1, "only the session with tasks shows it");
		assert.match(footer.textContent ?? "", /50%/);
		assert.match(footer.textContent ?? "", /1\/2/);
		assert.match(footer.textContent ?? "", /1 pending review/);
		assert.equal(footer.getAttribute("data-tasks-footer-reviews"), null, "reviews tag is on the inner span");
		await page.user.click(footer);
		assert.deepEqual(opened, ["a:myroam.tasks.pane"]);
		assert.deepEqual(page.errors, []);
	});
});
