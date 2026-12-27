// The start composer keeps its model choice in local state. Composer parts are not given it.
// The footer trigger is the choice people see: its model name, and the account name in parentheses.

/** The account named in the start composer's model trigger. */
export type ShownAccount = {
	readonly model: string;
	readonly account: string;
};

/** A provider row the trigger can name: the account name people see, and its models' names. */
export type NamedProvider = {
	readonly provider: string;
	readonly name: string;
	readonly models: readonly { readonly name: string }[];
};

/**
 * The account the trigger shows. `accountLabel` is the provider span, including the parentheses the picker draws.
 * Anything else is not a named account.
 */
export function shownAccount(
	modelName: string | null | undefined,
	accountLabel: string | null | undefined,
): ShownAccount | undefined {
	const model = modelName?.trim();
	const label = accountLabel?.trim();
	if (model === undefined || model === "") return undefined;
	if (label === undefined || label.length < 3 || !label.startsWith("(") || !label.endsWith(")")) return undefined;
	const account = label.slice(1, -1);
	if (account.trim() === "") return undefined;
	return { model, account };
}

/**
 * The one provider row the trigger names. None when the name matches no row, or more than one: the ring must not
 * switch to another account.
 */
export function providerShown(rows: readonly NamedProvider[], shown: ShownAccount): string | undefined {
	let found: string | undefined;
	for (const row of rows) {
		if (row.name !== shown.account) continue;
		if (!row.models.some((model) => model.name === shown.model)) continue;
		if (found !== undefined) return undefined;
		found = row.provider;
	}
	return found;
}
