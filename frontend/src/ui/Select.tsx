import { css, type FC } from "dreamland/core";
import iconExpandMore from "@ktibow/iconset-material-symbols/expand-more";
import { Icon } from "./Button";

export interface SelectOption { value: string; label: string }

export function Select(this: FC<{
	value: string;
	options: SelectOption[];
	label: string;
	disabled?: boolean;
	hint?: string;
}>) {
	// Set the value AFTER the options are inserted. Setting select.value before
	// its children exist silently clears the selection in browsers.
	this.cx.mount = () => {
		const sync = () => queueMicrotask(() => {
			(this.root.querySelector("select") as HTMLSelectElement).value = this.value;
		});
		use(this.value, this.options).listen(sync);
		sync();
	};
	return (
		<label class="component-select">
			<span class="select-label">{use(this.label)}</span>
			<span class="select-wrap">
				<select
					disabled={use(this.disabled)}
					aria-label={use(this.label)}
					on:change={(event: Event) => { this.value = (event.target as HTMLSelectElement).value; }}
				>
					{use(this.options).map(options => options.map(option => (
						<option value={option.value}>{option.label}</option>
					)))}
				</select>
				<Icon class="select-chevron" icon={iconExpandMore} />
			</span>
			{use(this.hint).map(hint => hint ? <span class="select-hint">{hint}</span> : null)}
		</label>
	);
}
Select.style = css`
	:scope { display: flex; flex-direction: column; gap: 0.6rem; min-width: 0; }
	.select-label { font-size: 0.76rem; font-weight: 600; color: var(--fg4); }
	.select-wrap { position: relative; display: block; }
	select {
		width: 100%; appearance: none; -webkit-appearance: none;
		border: 1px solid var(--border-strong); border-radius: 0.65rem;
		background: var(--surface0); color: var(--fg);
		padding: 0.85rem 2.4rem 0.85rem 0.9rem;
		font-family: var(--font-body); font-size: 0.9rem; font-weight: 600;
		cursor: pointer; transition: border-color 0.15s, box-shadow 0.15s;
	}
	select:hover:not(:disabled) { border-color: var(--fg6); }
	select:focus { border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft); outline: none; }
	select:disabled { opacity: 0.5; cursor: not-allowed; }
	.select-wrap :global(.select-chevron) {
		position: absolute; right: 0.8rem; top: 50%; transform: translateY(-50%);
		pointer-events: none; color: var(--fg4); width: 1.1rem; height: 1.1rem;
	}
	.select-hint { font-size: 0.75rem; line-height: 1.5; color: var(--fg5); }
`;
