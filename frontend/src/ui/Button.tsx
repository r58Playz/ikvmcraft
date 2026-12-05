import { css, type ComponentChild, type FC } from "dreamland/core";
import type { IconifyIcon } from "@iconify/types";

export function Button(
	this: FC<{
		"on:click"?: (event: MouseEvent) => void;
		children?: ComponentChild;
		class?: string;
		type?: "primary" | "normal" | "listitem" | "listaction";
		icon?: "full" | "left" | "none";
		disabled?: boolean;
		title?: string;
	}>,
) {
	return (
		<button
			type="button"
			on:click={this["on:click"] || (() => {})}
			class={use(this.icon, this.type, this.class).map(
				([icon, type, className]) =>
					`component-btn icon-${icon || "none"} type-${type || "normal"} ${className || ""}`,
			)}
			disabled={use(this.disabled)}
			title={use(this.title)}
			aria-label={use(this.title)}
		>
			{this.children}
		</button>
	);
}
Button.style = css`
	:scope {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		border: 1px solid transparent;
		border-radius: var(--button-radius, 999px);
		padding: 0.55rem 1.1rem;
		font-family: var(--font-body);
		font-size: 0.95rem;
		font-weight: 600;
		line-height: 1.2;
		cursor: pointer;
		user-select: none;
		-webkit-user-select: none;
		transition:
			background 0.15s,
			color 0.15s,
			transform 0.15s,
			border-color 0.15s,
			box-shadow 0.15s,
			filter 0.15s;
	}
	:scope:not(:disabled):hover {
		transform: translateY(-1px);
	}
	:scope:not(:disabled):active {
		transform: translateY(0);
	}
	:scope:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 2px;
	}
	:scope.icon-full :global(svg),
	:scope.icon-left :global(svg) {
		width: 1.25rem;
		height: 1.25rem;
	}
	:scope.icon-full {
		padding: 0.55rem;
		border-radius: 999px;
	}
	:scope.icon-left {
		gap: 0.45rem;
	}
	:scope.type-primary {
		background: linear-gradient(180deg, #b0e3a6, var(--accent-strong));
		color: #06130a;
		border-color: rgba(255, 255, 255, 0.18);
		box-shadow: 0 6px 20px var(--accent-glow), inset 0 1px 0 rgba(255, 255, 255, 0.25);
	}
	:scope.type-primary:not(:disabled):hover {
		filter: brightness(1.08);
		box-shadow: 0 8px 26px var(--accent-glow), inset 0 1px 0 rgba(255, 255, 255, 0.3);
	}
	:scope.type-primary:not(:disabled):active {
		filter: brightness(0.95);
	}
	:scope.type-normal,
	:scope.type-listaction {
		background: var(--surface2);
		color: var(--fg);
		border-color: var(--border);
	}
	:scope.type-normal:not(:disabled):hover,
	:scope.type-listaction:not(:disabled):hover {
		background: var(--surface3);
		border-color: var(--border-strong);
	}
	:scope.type-normal:not(:disabled):active,
	:scope.type-listaction:not(:disabled):active {
		background: var(--surface4);
	}
	:scope.type-listitem {
		background: transparent;
		color: var(--fg);
		border-radius: 0.75rem;
		padding-block: 0.6rem;
		padding-inline: 0.75rem;
		border-color: transparent;
	}
	:scope.type-listitem:not(:disabled):hover {
		background: var(--surface1);
	}
	:scope.type-listitem:not(:disabled):active {
		background: var(--surface2);
	}
	:scope:disabled {
		background: var(--surface1);
		color: var(--fg6);
		border-color: var(--border);
		cursor: not-allowed;
		box-shadow: none;
	}
	:scope.type-primary:disabled {
		background: var(--surface2);
		color: var(--fg6);
	}
`;

export function Icon(this: FC<{ icon: IconifyIcon; class?: string }>) {
	this.cx.mount = () => {
		const update = () => (this.root.innerHTML = this.icon.body);
		use(this.icon).listen(update);
		update();
	};
	return (
		<svg
			width="1em"
			height="1em"
			viewBox={use(this.icon).map(
				(icon) => `0 0 ${icon.width || 24} ${icon.height || 24}`,
			)}
			xmlns="http://www.w3.org/2000/svg"
			class={use(this.class).map(
				(className) => `component-icon ${className || ""}`,
			)}
			aria-hidden="true"
		/>
	);
}
Icon.style = css`
	:scope {
		display: inline-block;
		flex-shrink: 0;
	}
`;

export function Link(this: FC<{ href: string; children?: ComponentChild }>) {
	return (
		<a
			href={use(this.href)}
			class="component-link"
			target="_blank"
			rel="noopener noreferrer"
		>
			{this.children}
		</a>
	);
}
