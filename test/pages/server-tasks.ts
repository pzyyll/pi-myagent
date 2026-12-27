import { TEST_MODEL_PROVIDER } from "@earendil-works/pi-roam/v1/testing";
import { mirroredRoamRepository } from "../roam-repository.ts";

export function server() {
	const repository = mirroredRoamRepository(["tasks"]);
	return {
		options: { plugins: [repository.root, TEST_MODEL_PROVIDER], leaveOut: ["ssh"] },
		close: () => repository.close(),
	};
}
