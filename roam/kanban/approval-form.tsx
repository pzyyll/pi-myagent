// Native Pi Roam Inbox approval form registered via `requestForm(self, KanbanApprovalRequest, ...)`.

import { Button } from "@earendil-works/elanor-react";
import { type RequestFormProps, useMessages } from "@earendil-works/pi-roam/v1/web";
import { formatCardNumber } from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./board.module.css";

export type ApprovalInput = {
	readonly approvalId: string;
	readonly cardId: string;
	readonly cardNumber: number;
	readonly cardVersion: number;
	readonly title: string;
	readonly paramDigest: string;
	readonly target: string;
	readonly expiresAt: number;
	readonly plan: string;
	readonly risk: string;
	readonly alternative: string;
	readonly recommendation: string;
};

export type ApprovalAnswer = {
	readonly decision: "approve" | "reject";
	readonly reason?: string;
};

export function ApprovalForm({ input, canAnswer, pending, answer }: RequestFormProps<ApprovalInput, ApprovalAnswer>) {
	const { t } = useMessages(messages);
	const expires = new Date(input.expiresAt).toISOString().slice(0, 16).replace("T", " ");
	return (
		<div className={styles.approvalCard} data-kanban-approval-form={input.approvalId}>
			<div>
				<strong>{`${formatCardNumber(input.cardNumber)} · ${input.title}`}</strong>
				<div className={styles.muted}>
					{t("approvalVersion", formatCardNumber(input.cardNumber), input.cardVersion)} ·{" "}
					{t("approvalExpires", expires)} · {t("approvalDigest", input.paramDigest)}
				</div>
			</div>
			<div className={styles.approvalDetails}>
				<div>
					<strong>{`${t("approvalPlan")}: `}</strong>
					{input.plan}
				</div>
				<div>
					<strong>{`${t("approvalRisk")}: `}</strong>
					{input.risk}
				</div>
				<div>
					<strong>{`${t("approvalAlternative")}: `}</strong>
					{input.alternative}
				</div>
				<div>
					<strong>{`${t("approvalRecommendation")}: `}</strong>
					{input.recommendation}
				</div>
			</div>
			{canAnswer ? (
				<div className={styles.approvalActions}>
					<Button
						density="compact"
						disabled={pending}
						hierarchy="secondary"
						onClick={() => void answer({ decision: "reject", reason: "Rejected in Inbox" })}
						type="button"
					>
						{t("approvalReject")}
					</Button>
					<Button
						density="compact"
						disabled={pending}
						hierarchy="primary"
						onClick={() => void answer({ decision: "approve" })}
						type="button"
					>
						{t("approvalApprove")}
					</Button>
				</div>
			) : null}
		</div>
	);
}
