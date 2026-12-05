import { css, type FC } from "dreamland/core";

export function TextField(
	this: FC<{
		"on:keydown"?: (event: KeyboardEvent) => void;
		value: string;
		placeholder?: string;
		class?: string;
		type?: string;
		disabled?: boolean;
	}>,
) {
	return (
		<input
			type={use(this.type).map((type) => type || "text")}
			class={use(this.class).map(
				(className) => `component-textfield ${className || ""}`,
			)}
			placeholder={use(this.placeholder)}
			value={use(this.value)}
			disabled={use(this.disabled)}
			on:keydown={this["on:keydown"] || (() => {})}
			spellcheck="false"
			autocomplete="off"
		/>
	);
}
TextField.style = css`
	:scope {
		min-width: 0;
		width: 100%;
		border: 1px solid var(--border);
		border-radius: 0.75rem;
		background: var(--surface0);
		color: var(--fg);
		padding: 0.6rem 0.85rem;
		font-family: var(--font-mono);
		font-size: 0.95rem;
		transition:
			border-color 0.15s,
			box-shadow 0.15s,
			background 0.15s;
	}
	:scope:hover:not(:disabled) {
		border-color: var(--border-strong);
	}
	:scope:focus {
		border-color: var(--accent);
		box-shadow: 0 0 0 3px var(--accent-soft);
		outline: none;
	}
	:scope:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}
	:scope::placeholder {
		color: var(--fg6);
	}
`;
