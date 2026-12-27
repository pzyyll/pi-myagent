// Best-effort native desktop notifications at the process boundary: fixed programs, literal data and no shell. A
// missing program, failed spawn or non-zero exit returns false and never rejects.

import { spawn as nodeSpawn, type SpawnOptions } from "node:child_process";
import { isCodingSessionUrl } from "./navigation.ts";

export type NativeNotice = { readonly title: string; readonly body: string; readonly sessionUrl?: string };

export type NativeDeliveryOptions = {
	readonly platform?: NodeJS.Platform;
	readonly env?: NodeJS.ProcessEnv;
	readonly spawn?: typeof nodeSpawn;
};

const MAC_SCRIPT = "on run argv\n  display notification (item 2 of argv) with title (item 1 of argv)\nend run";

function escapeXml(text: string): string {
	return text
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&apos;");
}

/** The fixed Windows PowerShell script for one toast: escaped ToastText02 text and the installed Start app's ID. */
export function windowsToastScript(notice: NativeNotice): string {
	// Only a trusted local Pi Roam Coding-session URL becomes protocol activation; anything else stays a plain alert.
	const launch =
		notice.sessionUrl !== undefined && isCodingSessionUrl(notice.sessionUrl) ? notice.sessionUrl : undefined;
	const activation = launch === undefined ? "" : ` activationType="protocol" launch="${escapeXml(launch)}"`;
	const xml = `<toast${activation}><visual><binding template="ToastText02"><text id="1">${escapeXml(notice.title)}</text><text id="2">${escapeXml(notice.body)}</text></binding></visual></toast>`;
	return [
		"$ErrorActionPreference = 'Stop'",
		"[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null",
		"[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null",
		"$xml = New-Object Windows.Data.Xml.Dom.XmlDocument",
		`$xml.LoadXml('${xml}')`,
		"$toast = [Windows.UI.Notifications.ToastNotification]::new($xml)",
		"$app = Get-StartApps | Where-Object { $_.AppID -like '*WindowsPowerShell*' } | Select-Object -First 1",
		"if ($null -eq $app) { throw 'Windows PowerShell Start app not found' }",
		"[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($app.AppID).Show($toast)",
	].join("; ");
}

type NativeCommand = {
	readonly command: string;
	readonly args: readonly string[];
	readonly options: SpawnOptions;
};

/** The fixed program and literal arguments for `platform`; undefined where no native delivery is known. */
export function nativeCommand(
	notice: NativeNotice,
	platform: NodeJS.Platform = process.platform,
): NativeCommand | undefined {
	if (platform === "win32") {
		const encoded = Buffer.from(windowsToastScript(notice), "utf16le").toString("base64");
		return {
			command: "powershell.exe",
			args: ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", encoded],
			options: { windowsHide: true, stdio: "ignore" },
		};
	}
	if (platform === "darwin") {
		return {
			command: "osascript",
			args: ["-e", MAC_SCRIPT, "--", notice.title, notice.body],
			options: { stdio: "ignore" },
		};
	}
	if (platform === "linux") {
		return { command: "notify-send", args: ["--", notice.title, notice.body], options: { stdio: "ignore" } };
	}
	return undefined;
}

/** Starts the platform's notification program without a shell; resolves true only on exit code 0. */
export function deliverNative(notice: NativeNotice, options: NativeDeliveryOptions = {}): Promise<boolean> {
	const platform = options.platform ?? process.platform;
	const spec = nativeCommand(notice, platform);
	if (spec === undefined) return Promise.resolve(false);
	const spawn = options.spawn ?? nodeSpawn;
	return new Promise<boolean>((resolve) => {
		let child;
		try {
			child = spawn(spec.command, [...spec.args], { ...spec.options, env: options.env ?? process.env });
		} catch {
			resolve(false);
			return;
		}
		let settled = false;
		const settle = (delivered: boolean) => {
			if (settled) return;
			settled = true;
			resolve(delivered);
		};
		child.once("error", () => settle(false));
		child.once("close", (code) => settle(code === 0));
		(child as { unref?: () => void }).unref?.();
	});
}
