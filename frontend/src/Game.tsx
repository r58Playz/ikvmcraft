import { css, type FC } from "dreamland/core";
import "@fontsource-variable/dm-sans";
import "@fontsource-variable/space-grotesk";
import "./style.css";
import { Runner } from "./Runner";
import { consumeGameAuth, readLaunchHandoff, returnToLauncher } from "./launchWindow";
import { retryIsolation } from "./isolation";
import { Brand } from "./ui/Brand";
import { Button } from "./ui/Button";

function LaunchFailure(this: FC<{ message: string; retry?: () => void }>) {
	return <main class="game-failure"><div><Brand /><h1>Minecraft couldn’t start.</h1><p role="alert">{this.message}</p><div class="actions">{this.retry ? <Button type="primary" on:click={this.retry}>Try again</Button> : null}<Button on:click={returnToLauncher}>Back to launcher</Button></div></div></main>;
}
LaunchFailure.style = css`
	:scope { height: 100%; display: grid; place-items: center; padding: 28px; background: radial-gradient(ellipse at center, #1c3020, var(--bg) 70%); }
	:scope > div { width: min(100%, 480px); }
	h1 { margin-top: 35px; font-size: 27px; font-weight: 500; letter-spacing: -0.04em; }
	p { font-size: 13px; line-height: 1.8; color: var(--fg4); }
	.actions { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 24px; --button-radius: 6px; }
	.actions :global(button) { font-size: 12px; }
`;

export function mountGame(): void {
	const root = document.querySelector("#app")!;
	const handoff = readLaunchHandoff(location.hash);
	if (!handoff) {
		root.replaceWith(<LaunchFailure message="Choose a version and press Play in the launcher to start a game." />);
		return;
	}
	if (!globalThis.crossOriginIsolated || typeof SharedArrayBuffer === "undefined") {
		// Preserve the handoff while retrying setup, including the one-use auth
		// session. It must survive the service worker's first controlled reload.
		root.replaceWith(<LaunchFailure message="Your browser couldn’t enable shared memory. Use a current desktop Chrome or Edge and allow site storage and service workers, then try again." retry={retryIsolation} />);
		return;
	}
	try {
		const auth = consumeGameAuth(handoff);
		// Credentials stay out of history; reload never repeats a launch.
		history.replaceState(history.state, "", location.pathname + location.search);
		root.replaceWith(<Runner version={handoff.settings.version} loader={handoff.settings.loader} fabric={handoff.settings.fabric} graphics={handoff.settings.graphics} auth={auth} />);
	} catch (error) {
		history.replaceState(history.state, "", location.pathname + location.search);
		root.replaceWith(<LaunchFailure message={error instanceof Error ? error.message : "Close this window and launch again."} />);
	}
}
