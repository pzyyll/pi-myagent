// A labelled single-choice control over Elanor's Dropdown: the option list, the selected value and the trigger's
// accessible name. Used for every select in the tasks pane and its drawer instead of a native select.

import { Dropdown } from "@earendil-works/elanor-react";
import styles from "./tasks.module.css";

export type SelectOption<V extends string> = { readonly value: V; readonly label: string };

export function SelectMenu<V extends string>({
	label,
	value,
	options,
	onChange,
	disabled,
	className,
}: {
	readonly label: string;
	readonly value: V;
	readonly options: readonly SelectOption<V>[];
	readonly onChange: (value: V) => void;
	readonly disabled?: boolean;
	readonly className?: string;
}) {
	return (
		<Dropdown.Root<string>
			disabled={disabled}
			items={[...options]}
			onValueChange={(next) => {
				if (next !== null && next !== value) onChange(next as V);
			}}
			value={value}
		>
			<Dropdown.Trigger
				aria-label={label}
				className={className === undefined ? styles.select : `${styles.select} ${className}`}
				density="compact"
				disabled={disabled}
			>
				<Dropdown.Value />
				<Dropdown.Icon />
			</Dropdown.Trigger>
			<Dropdown.Portal>
				<Dropdown.Positioner>
					<Dropdown.Popup>
						<Dropdown.List>
							{options.map((option) => (
								<Dropdown.Item key={option.value} value={option.value}>
									<Dropdown.ItemText>{option.label}</Dropdown.ItemText>
									<Dropdown.ItemIndicator />
								</Dropdown.Item>
							))}
						</Dropdown.List>
					</Dropdown.Popup>
				</Dropdown.Positioner>
			</Dropdown.Portal>
		</Dropdown.Root>
	);
}
