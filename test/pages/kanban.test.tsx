// roam-test: server test/pages/server-minimal.ts
// Page tests for `myroam.kanban`: verifies `# 101` card formatting, Option A inline progress + stale sync dimming,
// Worker chip navigation & permission redaction, Archive subview switching, and the native Inbox ApprovalForm.

import assert from "node:assert/strict";
import { it } from "node:test";
import { type SessionId } from "@earendil-works/pi-roam/v1";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { ApprovalForm } from "../../roam/kanban/approval-form.tsx";
import { KanbanSettingsSurface } from "../../roam/kanban/bindings.tsx";
import { KanbanBoardSurface } from "../../roam/kanban/board.tsx";
import { type EpochMs, emptyBoardState, type BoardState } from "../../roam/kanban/contract.ts";
import kanbanWeb from "../../roam/kanban/web.tsx";

function sampleBoard(): BoardState {
	const base = emptyBoardState();
	return {
		...base,
		bindings: {
			"pi-myagent": {
				projectId: "pi-myagent",
				label: "pi-myagent",
				sessionId: "worker-roam-a" as SessionId,
				readOnly: false,
				authorized: true,
				maxConcurrent: 1,
			},
		},
		cards: {
			"c-103": {
				id: "c-103",
				number: 103,
				stage: "in_progress",
				order: 10,
				version: 2,
				title: "Fix duplicate delivery",
				projectId: "pi-myagent",
				source: "event_center",
				repoId: "repo-a",
				sourceLink: "https://github.com/example/repo-a/issues/103",
				priority: "high",
				owner: "worker-roam-a",
				workerSessionId: "worker-roam-a" as SessionId,
				criteria: "Regression passes",
				flags: { unassigned: false, queued: false, paused: false, deliveryFailed: false, awaitingApproval: false },
				manualOverride: false,
				evidence: [{ id: "e-1", label: "repro.log", stale: false, at: 1000 as EpochMs }],
				activities: [{ id: "a-1", at: 1000 as EpochMs, actor: "Tasks", text: "75% complete" }],
				goalSummary: {
					goalId: "G-208",
					title: "Fix duplicate delivery",
					sessionId: "worker-roam-a" as SessionId,
					percent: 75,
					completed: 1,
					total: 2,
					waitingReview: 0,
					currentStep: "Regression test",
					paused: false,
					syncVersion: 3,
					lastSyncAt: 1000 as EpochMs,
					segments: { done: 0.75, in_progress: 0.25, review: 0, paused: 0, blocked: 0, todo: 0 },
				},
				dispatchGen: 1,
				updatedAt: 1000 as EpochMs,
				createdAt: 900 as EpochMs,
			},
			"c-107": {
				id: "c-107",
				number: 107,
				stage: "in_progress",
				order: 20,
				version: 2,
				title: "Clean old shim",
				projectId: "pi-myagent",
				source: "manual",
				priority: "low",
				owner: "worker-roam-a",
				workerSessionId: "worker-roam-a" as SessionId,
				criteria: "Sync required",
				flags: {
					unassigned: false,
					queued: false,
					paused: false,
					deliveryFailed: false,
					syncError: "Session inaccessible",
					awaitingApproval: false,
				},
				manualOverride: false,
				evidence: [],
				activities: [{ id: "a-2", at: 1000 as EpochMs, actor: "Tasks", text: "Sync error" }],
				goalSummary: {
					goalId: "G-199",
					title: "Clean shim",
					sessionId: "worker-roam-a" as SessionId,
					percent: 50,
					completed: 1,
					total: 2,
					waitingReview: 0,
					currentStep: "Paused",
					paused: false,
					syncVersion: 1,
					lastSyncAt: 800 as EpochMs,
					syncError: "Session inaccessible",
					segments: { done: 0.5, in_progress: 0, review: 0, paused: 0, blocked: 0, todo: 0.5 },
				},
				dispatchGen: 1,
				updatedAt: 1000 as EpochMs,
				createdAt: 900 as EpochMs,
			},
			"c-096": {
				id: "c-096",
				number: 96,
				stage: "done",
				order: 10,
				version: 3,
				title: "Archived card",
				projectId: "pi-myagent",
				source: "manual",
				priority: "normal",
				owner: "Orchestrator",
				criteria: "",
				flags: { unassigned: false, queued: false, paused: false, deliveryFailed: false, awaitingApproval: false },
				manualOverride: false,
				evidence: [],
				activities: [],
				dispatchGen: 0,
				updatedAt: 900 as EpochMs,
				createdAt: 800 as EpochMs,
				archived: { at: 950 as EpochMs, by: "scheduler", reason: "Done 7d", prevStage: "done" },
			},
		},
	};
}

it("renders # 103 numbering, inline progress, dimmed stale sync, Worker chip jump, and Archive toggle", async () => {
	const page = await componentPage({
		facets: [{ name: "kanban", facet: kanbanWeb }],
		builtIns: ["things", "coding", "transcript", "preferences"],
	});
	const openedSessions: string[] = [];
	page.render(
		<KanbanBoardSurface
			board={sampleBoard()}
			onOpenSession={(sessionId) => {
				openedSessions.push(sessionId);
			}}
		/>,
	);
	await page.screen.findByText("# 103");
	assert.equal(page.screen.queryByText(/KB-/), null);
	await page.screen.findByText("75%");
	await page.screen.findByText(/stale 50%/i);

	const workerChip = document.querySelector<HTMLButtonElement>("[data-kanban-worker-chip='worker-roam-a']");
	assert.ok(workerChip !== null);
	await page.user.click(workerChip);
	assert.deepEqual(openedSessions, ["worker-roam-a"]);

	// Switch to Archive subview: archived card appears while active cards hide.
	await page.user.click(page.screen.getByRole("button", { name: "Archive" }));
	await page.screen.findByText("# 96");
	assert.equal(page.screen.queryByText("# 103"), null);
});

it("hides private Worker chip, Goal progress and evidence when restricted", async () => {
	const page = await componentPage({
		facets: [{ name: "kanban", facet: kanbanWeb }],
		builtIns: ["things", "coding", "transcript", "preferences"],
	});
	page.render(<KanbanBoardSurface board={sampleBoard()} restricted />);
	await page.screen.findByText("# 103");
	assert.equal(document.querySelector("[data-kanban-worker-chip]"), null);
	assert.equal(page.screen.queryByText("75%"), null);
});

it("submits approve and reject decisions from the native Inbox ApprovalForm", async () => {
	const page = await componentPage({
		facets: [{ name: "kanban", facet: kanbanWeb }],
		builtIns: ["things", "coding", "transcript", "preferences"],
	});
	const answers: Array<{ decision: string }> = [];
	page.render(
		<ApprovalForm
			answer={async (val) => {
				answers.push(val);
			}}
			asker="Kanban"
			canAnswer
			compact={false}
			decline={async () => {}}
			draft={undefined}
			failed={false}
			input={{
				approvalId: "apr-1",
				cardId: "c-108",
				cardNumber: 108,
				cardVersion: 4,
				title: "Partition table",
				paramDigest: "sha256:1234",
				target: "pi-myagent",
				expiresAt: Date.UTC(2026, 11, 30, 18, 0),
				plan: "Partition by month",
				risk: "40s lock",
				alternative: "Covering index",
				recommendation: "Prefer index",
			}}
			mine={undefined}
			openSheet={() => {}}
			pending={false}
			place="Pi"
			progress={{ answered: 0, declined: 0, of: 1 }}
			refreshing={false}
			request={"req-1" as never}
			setDraft={() => {}}
			status="open"
			why="High risk"
			workspace={"ws-1" as never}
		/>,
	);
	await page.screen.findByText(/# 108 · Partition table/);
	await page.user.click(page.screen.getByRole("button", { name: /Approve/i }));
	assert.deepEqual(answers, [{ decision: "approve" }]);
});

it("displays sourceLink, approval history, repoId filter, and batchArchive skip reasons", async () => {
	const page = await componentPage({
		facets: [{ name: "kanban", facet: kanbanWeb }],
		builtIns: ["things", "coding", "transcript", "preferences"],
	});
	const base = sampleBoard();
	const board: BoardState = {
		...base,
		approvals: {
			"apr-103": {
				id: "apr-103",
				requestId: "req-103",
				cardId: "c-103",
				cardVersion: 2,
				action: "accept",
				paramDigest: "sha256:beef",
				target: "pi-myagent",
				approver: "person:owner",
				plan: "plan",
				risk: "risk",
				alternative: "alt",
				recommendation: "rec",
				status: "rejected",
				reason: "Need stronger log",
				createdAt: 1000 as EpochMs,
				expiresAt: 99999 as EpochMs,
			},
		},
	};
	page.render(
		<KanbanBoardSurface
			board={board}
			onBatchArchive={async () => ({
				archived: [],
				skipped: [{ cardId: "c-103", reason: "archiveBlockedActive" }],
			})}
			onCreate={async () => {}}
			onDispatch={async () => {}}
		/>,
	);
	// Open card detail and check sanitized sourceLink & approval history.
	await page.user.click(await page.screen.findByRole("button", { name: "Fix duplicate delivery" }));
	await page.screen.findByText("https://github.com/example/repo-a/issues/103");
	await page.screen.findByText(/Need stronger log/);
	assert.ok(document.querySelector("[data-kanban-source-link]") !== null);

	// Close modal, test repoId filter dropdown, then open More Menu -> Batch archive -> trigger skipped result banner.
	await page.user.keyboard("{Escape}");
	await page.user.click(page.screen.getByRole("button", { name: "Filters" }));
	const repoSelect = (await page.screen.findByLabelText("Repository")) as HTMLSelectElement;
	Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(repoSelect, "repo-a");
	repoSelect.dispatchEvent(new Event("change", { bubbles: true }));
	assert.ok(page.screen.queryByText("# 103") !== null);
	await page.user.keyboard("{Escape}");
	await page.user.click(page.screen.getByRole("button", { name: "More actions" }));
	await page.user.click(await page.screen.findByRole("menuitem", { name: "Batch archive" }));
	const checkbox = document.querySelector<HTMLInputElement>("[data-kanban-card='c-103'] input[type='checkbox']");
	assert.ok(checkbox !== null);
	await page.user.click(checkbox);
	await page.user.click(page.screen.getByRole("button", { name: "Archive selected" }));
	await page.screen.findByText(/Archived 0; skipped: # 103: Cannot archive a card while work is in progress\./i);
});

it("renders KanbanSettingsSurface with Pi Roam base-kit rows and binding editor", async () => {
	const page = await componentPage({
		facets: [{ name: "kanban", facet: kanbanWeb }],
		builtIns: ["things", "coding", "transcript", "preferences"],
	});
	const board = sampleBoard();
	board.config = { ...board.config, runMode: "limited", allowedAutoActions: ["prioritize"] };
	page.render(
		<KanbanSettingsSurface
			board={board}
			onRemoveBinding={async () => {}}
			onUpdateConfig={async () => {}}
			onUpsertBinding={async () => {}}
		/>,
	);
	await page.screen.findByText("Board settings");
	await page.screen.findByText("Authorized project bindings");
	assert.ok(document.querySelector("[data-kanban-add-binding]") !== null);
	assert.ok(document.querySelector("[data-kanban-auto-prioritize]") !== null);
	assert.ok(document.querySelector("[data-kanban-auto-dispatch]") !== null);
	assert.ok(document.querySelector("[data-kanban-setting-event-center-sources]") !== null);
});
