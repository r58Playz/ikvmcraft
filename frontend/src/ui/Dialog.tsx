import { css, type ComponentChild, type FC } from "dreamland/core";
import iconClose from "@ktibow/iconset-material-symbols/close";
import { Button, Icon } from "./Button";

export function Dialog(
	this: FC<{ name: string; open: boolean; children?: ComponentChild }>,
) {
	this.cx.mount = () => {
		const root = this.root as HTMLDialogElement;
		const update = () => {
			if (this.open && !root.open) {
				// Establish the closed styles even when the dialog is created open.
				root.getBoundingClientRect();
				root.showModal();
			} else if (!this.open && root.open) root.close();
		};
		// Dreamland runs this hook while constructing the tree, before it is attached.
		use(this.open).listen(() => queueMicrotask(update));
		queueMicrotask(update);
	};

	return (
		<dialog
			class="component-dialog"
			aria-label={use(this.name)}
			inert={use(this.open).not()}
			on:cancel={() => (this.open = false)}
			on:close={() => {
				if (!(this.root as HTMLDialogElement).open) this.open = false;
			}}
		>
			<div class="header">
				<h2>{use(this.name)}</h2>
				<div class="expand" />
				<Button on:click={() => (this.open = false)} icon="full" title="Close">
					<Icon icon={iconClose} />
				</Button>
			</div>
			<div class="children">{this.children}</div>
		</dialog>
	);
}
Dialog.style = css`
	:scope {
		display: flex;
		flex-direction: column;
		gap: 1rem;

		background: var(--surface1);
		color: var(--fg);
		border: 1px solid var(--border-strong);
		border-radius: var(--radius-lg);
		box-shadow: var(--shadow);

		width: min(44rem, calc(100vw - 2rem));
		max-height: min(52rem, calc(100dvh - 2rem));
		padding: 1.25rem;

		position: fixed;
		inset: 0;
		opacity: 0;
		scale: 0.96;
		translate: 0 0.5rem;
		pointer-events: none;
		transition:
			opacity 0.2s ease,
			scale 0.2s ease,
			translate 0.2s ease;
	}

	:scope:not([open]) { display: none; }

	:scope[open] {
		opacity: 1;
		scale: 1;
		translate: 0 0;
		pointer-events: auto;
	}

	:scope[open]::backdrop {
		background: rgba(4, 8, 5, 0.6);
		backdrop-filter: blur(4px);
	}

	:scope::backdrop {
		background: rgba(4, 8, 5, 0);
		transition: background 0.2s;
	}

	.header {
		display: flex;
		gap: 0.5rem;
		align-items: center;
		border-bottom: 1px solid var(--border);
		padding-bottom: 0.75rem;
		user-select: none;
		-webkit-user-select: none;
	}

	.header h2 {
		margin: 0;
		font-size: 1.1rem;
	}

	.children {
		overflow-y: auto;
		overflow-x: hidden;
		min-height: 0;
	}

	.expand {
		flex: 1;
	}
`;
