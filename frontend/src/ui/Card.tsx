import { css, type ComponentChild, type FC } from "dreamland/core";
import type { IconifyIcon } from "@iconify/types";
import { Icon } from "./Button";

export function Card(
	this: FC<{
		title?: string;
		icon?: IconifyIcon;
		class?: string;
		children?: ComponentChild;
	}>,
) {
	return (
		<section
			class={use(this.class).map((className) => `component-card ${className || ""}`)}
		>
			{use(this.title).map((title) =>
				title ? (
					<header class="card-header">
						{use(this.icon).map((icon) =>
							icon ? (
								<span class="card-icon">
									<Icon icon={icon} />
								</span>
							) : null,
						)}
						<h2>{title}</h2>
					</header>
				) : null,
			)}
			<div class="card-body">{this.children}</div>
		</section>
	);
}
Card.style = css`
	:scope {
		background: linear-gradient(180deg, rgba(255, 255, 255, 0.03), rgba(255, 255, 255, 0.01)), var(--surface1);
		border: 1px solid var(--border);
		border-radius: var(--radius-lg);
		box-shadow: var(--shadow-sm);
		padding: 1.25rem;
		display: flex;
		flex-direction: column;
		gap: 1rem;
		min-width: 0;
	}
	.card-header {
		display: flex;
		align-items: center;
		gap: 0.6rem;
	}
	.card-header h2 {
		margin: 0;
		font-size: 1.05rem;
		font-weight: 700;
	}
	.card-icon {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 2rem;
		height: 2rem;
		border-radius: 0.6rem;
		background: var(--accent-soft);
		color: var(--accent);
	}
	.card-icon :global(svg) {
		width: 1.2rem;
		height: 1.2rem;
	}
	.card-body {
		display: flex;
		flex-direction: column;
		gap: 0.85rem;
		min-width: 0;
	}
`;

export function Badge(
	this: FC<{
		tone?: "green" | "amber" | "red" | "blue" | "gray";
		children?: ComponentChild;
	}>,
) {
	return (
		<span
			class={use(this.tone).map((tone) => `component-badge tone-${tone || "gray"}`)}
		>
			{this.children}
		</span>
	);
}
Badge.style = css`
	:scope {
		display: inline-flex;
		align-items: center;
		gap: 0.3rem;
		padding: 0.2rem 0.6rem;
		border-radius: 999px;
		font-size: 0.75rem;
		font-weight: 700;
		letter-spacing: 0.02em;
		border: 1px solid var(--border);
		background: var(--surface2);
		color: var(--fg3);
		white-space: nowrap;
	}
	:scope :global(svg) {
		width: 0.95rem;
		height: 0.95rem;
	}
	:scope.tone-green {
		background: var(--accent-soft);
		border-color: rgba(47, 191, 79, 0.4);
		color: #7ee787;
	}
	:scope.tone-amber {
		background: rgba(250, 204, 21, 0.12);
		border-color: rgba(250, 204, 21, 0.35);
		color: #fde68a;
	}
	:scope.tone-red {
		background: rgba(255, 107, 107, 0.12);
		border-color: rgba(255, 107, 107, 0.35);
		color: #fca5a5;
	}
	:scope.tone-blue {
		background: rgba(147, 197, 253, 0.12);
		border-color: rgba(147, 197, 253, 0.35);
		color: #bfdbfe;
	}
`;
