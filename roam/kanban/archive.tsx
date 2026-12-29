// Independent Archive subview inside the global Kanban main page (separate from Pi Roam's workspace Archive).

import { Button, EmptyState } from "@earendil-works/elanor-react";
import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { type KanbanCard, type KanbanStage, formatCardNumber } from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./board.module.css";

type Translate = (key: "stageBacklog" | "stageInProgress" | "stageReview" | "stageDone") => string;

function stageLabel(stage: KanbanStage, t: Translate): string {
	if (stage === "backlog") return t("stageBacklog");
	if (stage === "in_progress") return t("stageInProgress");
	if (stage === "review") return t("stageReview");
	return t("stageDone");
}

export function ArchiveView({
	cards,
	readOnly,
	onOpen,
	onRestore,
	onRequestDelete,
}: {
	readonly cards: readonly KanbanCard[];
	readonly readOnly: boolean;
	readonly onOpen: (cardId: string) => void;
	readonly onRestore: (cardId: string) => void;
	readonly onRequestDelete: (cardId: string) => void;
}) {
	const { t } = useMessages(messages);
	if (cards.length === 0) {
		return (
			<EmptyState.Root>
				<EmptyState.Body>
					<EmptyState.Copy>
						<EmptyState.Title level={3}>{t("archiveEmpty")}</EmptyState.Title>
					</EmptyState.Copy>
				</EmptyState.Body>
			</EmptyState.Root>
		);
	}
	return (
		<div className={styles.archiveList} data-kanban-archive-list="">
			{cards.map((card) => {
				const archived = card.archived!;
				const date = new Date(archived.at).toISOString().slice(0, 10);
				return (
					<article className={styles.archiveRow} data-kanban-archived-card={card.id} key={card.id}>
						<div>
							<div className={styles.cardTop}>
								<span>{formatCardNumber(card.number)}</span>
								<button className={styles.cardTitle} onClick={() => onOpen(card.id)} type="button">
									{card.title}
								</button>
							</div>
							<div className={styles.archiveMeta}>
								{t("archiveMeta", stageLabel(archived.prevStage, t), date, archived.by, archived.reason)}
							</div>
						</div>
						<div className={styles.goalLinks}>
							<Button
								density="compact"
								disabled={readOnly}
								hierarchy="secondary"
								onClick={() => onRestore(card.id)}
								type="button"
							>
								{t("restoreCard")}
							</Button>
							<Button
								density="compact"
								disabled={readOnly}
								hierarchy="tertiary"
								onClick={() => onRequestDelete(card.id)}
								type="button"
							>
								{t("deleteCard")}
							</Button>
						</div>
					</article>
				);
			})}
		</div>
	);
}
