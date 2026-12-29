// Builds a temporary Roam repository root: the real root manifest by default, or only the selected plugins, plus shared/.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPOSITORY_ROOT = fileURLToPath(new URL("..", import.meta.url));

export type RoamRepositoryMirror = {
	readonly root: string;
	plugin(name: string): string;
	close(): void;
};

export function mirroredRoamRepository(
	plugins?: readonly string[],
	modules: readonly string[] = [],
): RoamRepositoryMirror {
	const root = mkdtempSync(join(tmpdir(), "pi-roam-repository-"));
	try {
		if (plugins === undefined) {
			cpSync(join(REPOSITORY_ROOT, "package.json"), join(root, "package.json"));
		} else {
			const manifest = JSON.parse(readFileSync(join(REPOSITORY_ROOT, "package.json"), "utf8")) as Record<
				string,
				unknown
			>;
			manifest.chord = { plugins: plugins.map((name) => `roam/${name}`) };
			writeFileSync(join(root, "package.json"), `${JSON.stringify(manifest, null, "\t")}\n`);
		}
		cpSync(join(REPOSITORY_ROOT, "roam"), join(root, "roam"), { recursive: true });
		cpSync(join(REPOSITORY_ROOT, "shared"), join(root, "shared"), { recursive: true });
		for (const name of modules) {
			const destination = join(root, "node_modules", name);
			mkdirSync(dirname(destination), { recursive: true });
			cpSync(join(REPOSITORY_ROOT, "node_modules", name), destination, { recursive: true });
		}
	} catch (error) {
		rmSync(root, { recursive: true, force: true });
		throw error;
	}
	return {
		root,
		plugin: (name) => join(root, "roam", name),
		close: () => rmSync(root, { recursive: true, force: true }),
	};
}
