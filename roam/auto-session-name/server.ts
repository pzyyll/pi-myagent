// The auto-name plugin on the server: its seeded settings thing's stored value (the defaults from naming.ts),
// changed through `configure` and read by the session's worker through the held thing.

import { defineFacet } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { AutoNameSettingsChange, AutoNameSettingsKind, AutoNameSettingsSchema } from "./contract.ts";
import { type AutoNameSettings, defaultSettings } from "./naming.ts";
import { autoNamePlugin } from "./plugin.ts";

/** Each settings thing's values: written by `making` or `configure`, retired with its thing. */
export const AutoNameSettingsValue = autoNamePlugin.thingValue(AutoNameSettingsKind, "values", {
	version: 1,
	schema: AutoNameSettingsSchema,
	empty: defaultSettings(),
});

/** The settings `change` asks for, applied over `now`. */
export function applySettingsChange(now: AutoNameSettings, change: AutoNameSettingsChange): AutoNameSettings {
	return {
		enabled: change.enabled ?? now.enabled,
		maxLength: change.maxLength ?? now.maxLength,
		style: change.style ?? now.style,
		prompt: change.prompt ?? now.prompt,
		model: change.model ?? now.model,
		fallbackModels: change.fallbackModels === undefined ? [...now.fallbackModels] : [...change.fallbackModels],
	};
}

export default defineFacet((host) => {
	thingServer(host, AutoNameSettingsKind, {
		values: [AutoNameSettingsValue],
		implement: ({ thing, self }) => {
			const settings = AutoNameSettingsValue.at(self, thing);
			return {
				enabled: () => self.derive([settings.value], ([value]) => value.enabled),
				maxLength: () => self.derive([settings.value], ([value]) => value.maxLength),
				style: () => self.derive([settings.value], ([value]) => value.style),
				prompt: () => self.derive([settings.value], ([value]) => value.prompt),
				model: () => self.derive([settings.value], ([value]) => value.model),
				fallbackModels: () => self.derive([settings.value], ([value]) => value.fallbackModels),
				configure: async (change, ctx) => {
					let written: AutoNameSettings = defaultSettings();
					await settings.update((now) => {
						written = applySettingsChange(now, change);
						now.enabled = written.enabled;
						now.maxLength = written.maxLength;
						now.style = written.style;
						now.prompt = written.prompt;
						now.model = written.model;
						now.fallbackModels = [...written.fallbackModels];
						return now;
					}, ctx);
					return written;
				},
			};
		},
		making: async ({ thing, input }, ctx) => {
			await AutoNameSettingsValue.start(thing, applySettingsChange(defaultSettings(), input), ctx);
		},
	});
});
