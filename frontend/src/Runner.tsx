import { css, type FC } from "dreamland/core";
import { initDotnet, play, dotnetState, type MinecraftAuthInfo } from "./dotnet";
import { dumpWasmJit } from "./dotnet/jitbench";
import { GraphicsCompatibilityError, requireGraphicsBackend, type GraphicsPreference } from "./graphics";
import { downloadFabricMinecraftVersionToOpfs, isMinecraftVersionDownloaded, type MinecraftDownloadProgress } from "./minecraft";
import { launchVersionId, isLegacyMinecraftVersion, type LoaderKind } from "./versions";
import { returnToLauncher } from "./launchWindow";
import { OpfsExplorer } from "./fs";
import { Brand } from "./ui/Brand";
import { Button, Icon } from "./ui/Button";
import { Badge } from "./ui/Card";
import { LogView } from "./ui/LogView";
import iconFullscreen from "@ktibow/iconset-material-symbols/fullscreen";
import iconFolder from "@ktibow/iconset-material-symbols/folder-open";
import iconBack from "@ktibow/iconset-material-symbols/arrow-back";
import iconTerminal from "@ktibow/iconset-material-symbols/terminal";
import iconRefresh from "@ktibow/iconset-material-symbols/refresh";
import iconWarning from "@ktibow/iconset-material-symbols/warning";
import iconCode from "@ktibow/iconset-material-symbols/code";

const phaseLabels: Record<MinecraftDownloadProgress["phase"], string> = {
	metadata: "Finding your game files", libraries: "Downloading libraries", client: "Downloading Minecraft",
	mappings: "Preparing the Java bridge", assets: "Downloading game assets", fabric: "Installing Fabric", complete: "Almost there",
};

export function progressFraction(progress: MinecraftDownloadProgress | null): number | undefined {
	if (!progress || !progress.totalFiles) return undefined;
	if (progress.completedFiles === progress.totalFiles) return 1;
	return progress.totalBytes !== null && progress.totalBytes > 0
		? Math.min(0.99, progress.downloadedBytes / progress.totalBytes)
		: progress.completedFiles / progress.totalFiles;
}

export function Runner(this: FC<
	{ version: string; fabric: string; loader: LoaderKind; graphics: GraphicsPreference; auth: MinecraftAuthInfo },
	{
		canvas: HTMLCanvasElement; stage: string; error: string; notice: string;
		progress: MinecraftDownloadProgress | null; fsOpen: boolean; logsOpen: boolean;
		starting: boolean; running: boolean; isolationError: boolean;
	}
>) {
	this.stage = "Getting your world ready";
	this.error = "";
	this.notice = "";
	this.progress = null as MinecraftDownloadProgress | null;
	this.fsOpen = false;
	this.logsOpen = false;
	this.starting = false;
	this.running = false;
	this.isolationError = false;
	let runtimeReady = false;
	let launched = false;
	const requestedId = launchVersionId(this.version, this.loader, this.fabric);
	const start = async () => {
		if (this.starting || launched) return;
		this.starting = true;
		this.error = "";
		this.isolationError = false;
		try {
			if (!globalThis.crossOriginIsolated || typeof SharedArrayBuffer === "undefined") {
				this.isolationError = true;
				this.stage = "Browser setup incomplete.";
				this.error = "Shared memory is unavailable. Close this window, allow site storage and service workers, and press Play again.";
				return;
			}
			if (!navigator.storage?.getDirectory) throw new Error("Your browser doesn't provide the storage Minecraft needs. Try a recent desktop Chromium browser outside private browsing.");
			this.stage = "Checking graphics";
			// Recheck in the actual game document, then select the native backend
			// before importing WASM, spawning workers, or downloading game files.
			const graphics = await requireGraphicsBackend(this.graphics);
			if (!runtimeReady) {
				this.stage = "Starting the browser runtime";
				await initDotnet(this.canvas, graphics);
				runtimeReady = true;
			}
			let versionId = requestedId;
			if (!new URLSearchParams(location.search).has("bench")) {
				this.stage = "Checking downloaded files";
				// Entirely local: a custom/offline profile never refreshes a token
				// or fetches Mojang metadata just to verify an installed game.
				if (!(await isMinecraftVersionDownloaded(requestedId, { verification: "size", verifyClientMappings: false }))) {
					if (!navigator.onLine) throw new Error("This version isn't fully downloaded yet. Connect to the internet for its first launch; no Microsoft sign-in is needed for an offline profile.");
					const result = await downloadFabricMinecraftVersionToOpfs(this.version, {
						useFabric: this.loader === "fabric", loaderVersion: this.fabric,
						onProgress: progress => { this.progress = progress; this.stage = phaseLabels[progress.phase]; },
					});
					// Use the installer's real id, never a fabricated Fabric id.
					versionId = result.version;
				}
			}
			this.progress = null;
			this.stage = "";
			this.running = true;
			launched = true;
			await play(versionId, this.auth);
			this.running = false;
			this.stage = "See you in the next world.";
			this.notice = "Minecraft has closed. Return to the launcher to play again.";
		} catch (error) {
			console.error("Minecraft launch failed", error);
			this.running = false;
			this.stage = error instanceof GraphicsCompatibilityError ? "Graphics unavailable." : "A small bump in the road.";
			this.error = error instanceof Error ? error.message : String(error);
			this.progress = null;
		} finally { this.starting = false; }
	};
	this.cx.mount = () => { queueMicrotask(() => void start()); };
	const reload = returnToLauncher;
	const fullscreen = async () => {
		try { await this.root.querySelector(".canvas")!.requestFullscreen(); }
		catch { this.notice = "Your browser declined fullscreen. You can keep playing in this window."; }
	};
	return <div class="runner">
		<header class="runner-header"><Brand /><div class="game-title"><strong>Minecraft {this.version}</strong><span>{this.auth.playerName} · {this.auth.offline ? "Offline profile" : "Microsoft account"}</span></div><Badge tone={isLegacyMinecraftVersion(this.version) ? "amber" : "green"}>{isLegacyMinecraftVersion(this.version) ? "Legacy · experimental" : this.loader === "fabric" ? "Fabric" : "Vanilla"}</Badge><div class="header-space" /><Button icon="full" title="Files and mods" on:click={() => { this.fsOpen = true; }}><Icon icon={iconFolder} /></Button><Button icon="full" title="Fullscreen" on:click={() => void fullscreen()}><Icon icon={iconFullscreen} /></Button></header>
		<div class="game-workspace">
			<div class="game-toolbar"><span><span class="live-dot" />{use(this.running).map(running => running ? "Game session" : "Preparing your adventure")}</span><Button icon="left" on:click={reload}><Icon icon={iconBack} />Launcher</Button></div>
			<div class="canvas">
				<canvas id="canvas" aria-label="Minecraft game" tabindex={0} this={use(this.canvas)} on:contextmenu={(event: Event) => event.preventDefault()} />
				<div class="launch-overlay" class:gone={use(this.stage).map(stage => !stage)}>
					<div class="overlay-art" /><div class="overlay-content">
						{use(this.error).map(error => error ? <span class="error-icon"><Icon icon={iconWarning} /></span> : <span class="loading-cube" class:stopped={use(this.starting).not()}>◇</span>)}
						<p class="overlay-kicker">MINECRAFT {this.version}</p><h1 aria-live="polite">{use(this.stage)}</h1>
						{use(this.error).map(error => error ? <div class="launch-error" role="alert">{error}</div> : <p class="overlay-hint">{this.auth.offline ? "No sign-in. Just your next adventure." : "Good things take a little loading."}</p>)}
						{use(this.progress).map(progress => {
							if (!progress || !progress.totalFiles) return null;
							const fraction = progressFraction(progress) ?? 0;
							return <div class="progress"><progress aria-label="Game download progress" max={1} value={fraction} /><div><span>{progress.completedFiles.toLocaleString()} / {progress.totalFiles.toLocaleString()} files</span><strong>{Math.floor(fraction * 100)}%</strong></div></div>;
						})}
						{use(this.error, this.starting, this.isolationError).map(([error, starting, isolation]) => error && !starting ? <div class="error-actions">{!launched && !isolation ? <Button type="primary" icon="left" on:click={() => void start()}><Icon icon={iconRefresh} />Try again</Button> : null}<Button icon="left" on:click={reload}><Icon icon={iconBack} />Back to launcher</Button></div> : null)}
					</div>
				</div>
			</div>
			<div class="session-bar"><span><strong>{use(dotnetState.fps)}</strong> FPS<span class="separator">/</span><span class="memory">{use(dotnetState.wasmMemory).map(n => n.toFixed(0))} MB WASM</span></span><span class="session-hint">Click the game to capture your mouse · Esc to release</span><button type="button" on:click={() => { this.logsOpen = !this.logsOpen; }} aria-expanded={use(this.logsOpen)}><Icon icon={iconTerminal} />{use(this.logsOpen).map(open => open ? "Hide logs" : "Show logs")}</button></div>
			{use(this.notice).map(notice => notice ? <p class="session-notice" role="status">{notice} {!this.running ? <button type="button" on:click={reload}>Return to launcher →</button> : null}</p> : null)}
			<div class="log-panel" class:collapsed={use(this.logsOpen).not()}><div class="log-heading"><span>Runtime output</span><details><summary>Developer tools</summary><Button icon="left" on:click={() => dumpWasmJit()}><Icon icon={iconCode} />JIT dump</Button><Button disabled={use(this.running).not()} on:click={() => (globalThis as any).wasm?.Module?.ccall("perform_thread_dump")}>Thread dump</Button></details></div><LogView scrolling={true} /></div>
		</div>
		<OpfsExplorer open={use(this.fsOpen)} />
	</div>;
}
Runner.style = css`
	:scope { position: absolute; inset: 0; display: flex; flex-direction: column; background: var(--bg); height: 100%; }
	.runner-header { display: flex; align-items: center; gap: 14px; padding: 18px 30px; border-bottom: 1px solid var(--border); background: #0d130f; }
	.game-title { padding-left: 22px; border-left: 1px solid var(--border); display: flex; flex-direction: column; gap: 5px; }
	.game-title strong { font-size: 13px; font-weight: 500; }
	.game-title > span { font-size: 10px; color: var(--fg5); }
	.header-space { flex: 1; }
	.game-workspace { flex: 1; min-height: 0; overflow-y: auto; padding: 15px 30px 30px; display: flex; flex-direction: column; gap: 12px; }
	.game-toolbar { display: flex; align-items: center; justify-content: space-between; min-height: 30px; }
	.game-toolbar > span { display: flex; align-items: center; gap: 8px; font-size: 11px; color: var(--fg5); }
	.game-toolbar :global(button) { font-size: 10px; background: transparent; border: none; padding: 6px 0; }
	.live-dot { width: 5px; height: 5px; border-radius: 50%; background: var(--accent); }
	.canvas { align-self: center; width: min(100%, calc(70dvh * 854 / 480)); flex: none; aspect-ratio: 854 / 480; position: relative; overflow: hidden; border-radius: 10px; border: 1px solid var(--border-strong); background: #000; display: grid; contain: layout; }
	.canvas > canvas { width: 100%; height: 100%; min-width: 0; min-height: 0; object-fit: contain; }
	.canvas:fullscreen { width: 100%; height: 100%; border-radius: 0; aspect-ratio: auto; }
	.launch-overlay { position: absolute; inset: 0; display: grid; place-items: center; background: #0d1a11; }
	.launch-overlay.gone { display: none; }
	.overlay-art { position: absolute; inset: 0; background: linear-gradient(#0a160edb, #0a160ef5), url('./overworld.webp') center/cover; filter: blur(2px); }
	.overlay-content { position: relative; max-width: 550px; max-height: 100%; overflow-y: auto; text-align: center; padding: 20px; }
	.overlay-kicker { color: var(--accent); letter-spacing: 0.18em; font-size: 9px; margin: 0 0 15px; }
	.overlay-content h1 { font-size: clamp(18px, 3vw, 28px); letter-spacing: -0.04em; font-weight: 500; margin: 0; }
	.overlay-hint { color: var(--fg5); font-size: 12px; margin: 15px 0 0; }
	.loading-cube { display: block; color: var(--accent); font-size: 50px; margin-bottom: 12px; line-height: 1; animation: breathe 2s ease infinite; }
	.loading-cube.stopped { animation: none; }
	@keyframes breathe { 50% { opacity: 0.3; transform: translateY(-5px); } }
	.error-icon { display: inline-flex; color: #e1b98c; font-size: 36px; margin-bottom: 20px; }
	.launch-error { font-size: 11px; line-height: 1.8; color: #d9c8af; margin-top: 18px; max-height: 130px; overflow-y: auto; overflow-wrap: anywhere; }
	.error-actions { display: flex; flex-wrap: wrap; gap: 10px; justify-content: center; margin-top: 22px; }
	.error-actions :global(button) { font-size: 11px; border-radius: 6px; }
	.progress { max-width: 360px; margin: 25px auto 0; }
	progress { width: 100%; height: 5px; display: block; appearance: none; border: none; border-radius: 5px; background: #2c4130; overflow: hidden; }
	progress::-webkit-progress-bar { background: #2c4130; }
	progress::-webkit-progress-value { background: var(--accent); border-radius: 5px; }
	progress::-moz-progress-bar { background: var(--accent); }
	.progress > div { display: flex; justify-content: space-between; margin-top: 10px; font-size: 10px; color: var(--fg5); }
	.progress strong { font-weight: 500; color: var(--fg3); }
	.session-bar { display: flex; justify-content: space-between; align-items: center; gap: 15px; font-size: 9px; color: var(--fg5); padding-top: 5px; }
	.session-bar > span:first-child { display: flex; gap: 5px; align-items: center; }
	.session-bar strong { color: var(--fg2); font-weight: 500; }
	.separator { margin: 0 8px; opacity: 0.4; }
	.session-bar button { display: inline-flex; align-items: center; gap: 6px; color: var(--fg3); border: none; background: none; cursor: pointer; font: inherit; padding: 0; }
	.session-notice { color: #c4d8c7; padding: 12px 15px; border: 1px solid var(--border); border-radius: 8px; font-size: 11px; line-height: 1.8; margin: 0; }
	.session-notice button { background: none; border: none; color: var(--accent); font: inherit; cursor: pointer; }
	.log-panel { display: flex; flex-direction: column; gap: 10px; min-height: 220px; flex: 1; }
	.log-panel.collapsed { display: none; }
	.log-heading { display: flex; align-items: center; justify-content: space-between; color: var(--fg5); font-size: 10px; padding-top: 15px; }
	details { text-align: right; }
	details summary { cursor: pointer; }
	details :global(button) { font-size: 10px; margin: 8px 0 0 8px; }
	@media (max-width: 650px) {
		.runner-header { padding: 14px 18px; gap: 10px; flex-wrap: wrap; }
		.runner-header :global(.brand .wordmark), .runner-header :global(.component-badge) { display: none; }
		.game-title { padding-left: 8px; }
		.game-workspace { padding: 12px 15px 20px; }
		.session-hint { display: none; }
		.canvas { min-height: 270px; }
		.overlay-content { padding: 18px; }
		.loading-cube { font-size: 32px; }
		.launch-error { font-size: 10px; }
	}
`;
