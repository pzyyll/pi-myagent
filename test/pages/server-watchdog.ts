import { mirroredRoamRepository } from "../roam-repository.ts";

export function server() {
	const repository = mirroredRoamRepository(["watchdog"]);
	return { options: { plugins: [repository.root], leaveOut: ["ssh"] }, close: () => repository.close() };
}
