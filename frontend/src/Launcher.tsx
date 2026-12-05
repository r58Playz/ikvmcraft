import { css, type FC, type Stateful } from "dreamland/core";
import { createStore } from "dreamland/util";
import type { MinecraftAuthInfo } from "./dotnet";
import { getProfile, minecraftAuth, refreshToken, startDeviceCodeAuth, type Token } from "./auth";
import { fetchMinecraftVersions, fetchFabricLoaderVersions, listInstalledVersions } from "./minecraft";
import {
	FALLBACK_MINECRAFT_VERSIONS, FALLBACK_FABRIC_LOADERS, isLegacyMinecraftVersion,
	isFabricSupportedFor, launchVersionId, type MinecraftVersionInfo,
} from "./versions";
import { createOfflineProfile, offlineNameError, type LauncherSettings } from "./profile";
import { requireGraphicsBackend, type GraphicsBackend } from "./graphics";
import { OpfsExplorer } from "./fs";
import { Brand, MicrosoftMark } from "./ui/Brand";
import { Button, Icon } from "./ui/Button";
import { Badge } from "./ui/Card";
import { Select } from "./ui/Select";
import { Dialog } from "./ui/Dialog";
import iconPlay from "@ktibow/iconset-material-symbols/play-arrow";
import iconGrid from "@ktibow/iconset-material-symbols/grid-view";
import iconFolder from "@ktibow/iconset-material-symbols/folder-open";
import iconPerson from "@ktibow/iconset-material-symbols/person";
import iconInfo from "@ktibow/iconset-material-symbols/info";
import iconArrow from "@ktibow/iconset-material-symbols/arrow-forward";
import iconExternal from "@ktibow/iconset-material-symbols/open-in-new";
import iconCode from "@ktibow/iconset-material-symbols/code";
import iconCheck from "@ktibow/iconset-material-symbols/check";
import iconRefresh from "@ktibow/iconset-material-symbols/refresh";
import iconSearch from "@ktibow/iconset-material-symbols/search";
import iconDownload from "@ktibow/iconset-material-symbols/download";
import iconWarning from "@ktibow/iconset-material-symbols/warning";
import iconExtension from "@ktibow/iconset-material-symbols/extension";
import iconWifiOff from "@ktibow/iconset-material-symbols/wifi-off";

// Retain the existing storage key so a fork upgrade doesn't log users out.
const authStore = createStore<{ token: Token | undefined }>(
	{ token: undefined },
	{ ident: "ikvmcraft-auth-sisu-1", autosave: "auto", backing: "localstorage" },
);

type AuthState =
	| { type: "ready" }
	| { type: "loading" }
	| { type: "authing"; url: string; qr: string; code: string }
	| { type: "done"; name: string; uuid: string; token: string }
	| { type: "error"; error: string };
type Page = "play" | "versions";
type VersionFilter = "all" | "modern" | "legacy" | "installed";
type GraphicsState = { status: "checking" } | { status: "available"; backend: GraphicsBackend } | { status: "unavailable"; message: string };

export function Launcher(this: FC<
	{ settings: Stateful<LauncherSettings>; play: (info: MinecraftAuthInfo) => void },
	{
		page: Page; fsOpen: boolean; accountOpen: boolean; aboutOpen: boolean;
		authState: AuthState; versions: MinecraftVersionInfo[]; fabricVersions: string[];
		installed: string[]; query: string; filter: VersionFilter; refreshing: boolean;
		storageText: string; storageSupported: boolean; notice: string; online: boolean; graphics: GraphicsState;
	}
>) {
	const settings = this.settings;
	this.page = "play" as Page;
	this.fsOpen = false;
	this.accountOpen = false;
	this.aboutOpen = false;
	this.authState = { type: "ready" } as AuthState;
	this.versions = FALLBACK_MINECRAFT_VERSIONS.map(id => ({ id, type: "release" }));
	this.fabricVersions = [...FALLBACK_FABRIC_LOADERS];
	this.installed = [];
	this.query = "";
	this.filter = "all";
	this.refreshing = false;
	this.storageText = "Stored on this device";
	this.notice = "";
	this.online = navigator.onLine;
	// Pages isolates the game popup, not this lightweight launcher document.
	this.storageSupported = !!navigator.storage?.getDirectory;
	this.graphics = { status: "checking" } as GraphicsState;
	let authAttempt = 0;
	let refreshing = false;
	let graphicsCheck = 0;

	const describeError = (error: unknown) => error instanceof Error ? error.message : String(error);
	const checkGraphics = async () => {
		const attempt = ++graphicsCheck;
		this.graphics = { status: "checking" };
		try {
			const backend = await requireGraphicsBackend(settings.graphics);
			if (attempt === graphicsCheck) this.graphics = { status: "available", backend };
		} catch (error) {
			if (attempt === graphicsCheck) this.graphics = { status: "unavailable", message: describeError(error) };
		}
	};
	const readStorage = async () => {
		this.installed = await listInstalledVersions();
		try {
			const { usage = 0 } = await navigator.storage.estimate();
			this.storageText = usage > 1048576 ? `${(usage / 1073741824).toFixed(2)} GB used on this device` : "Stored on this device";
		} catch { /* Storage estimation is optional. */ }
	};
	const refreshVersions = async () => {
		if (refreshing || !navigator.onLine) return;
		refreshing = this.refreshing = true;
		try {
			const [versions, fabric] = await Promise.all([fetchMinecraftVersions(), fetchFabricLoaderVersions()]);
			if (versions.length) this.versions = versions;
			if (fabric.length) this.fabricVersions = fabric;
		} finally { refreshing = this.refreshing = false; }
	};
	const populateToken = async (token: Token, attempt: number) => {
		const mc = await minecraftAuth(token.access);
		const profile = await getProfile(mc);
		if (attempt !== authAttempt) return;
		this.authState = { type: "done", name: profile.name, uuid: profile.id, token: mc };
	};
	const resumeSession = async () => {
		let token = authStore.token;
		if (!token || settings.accountMode !== "microsoft") return;
		const attempt = ++authAttempt;
		this.authState = { type: "loading" };
		try {
			if (token.expires < Date.now()) token = await refreshToken(token.refresh);
			if (attempt !== authAttempt) return;
			authStore.token = token;
			await populateToken(token, attempt);
		} catch (error) {
			if (attempt === authAttempt) this.authState = { type: "error", error: describeError(error) };
		}
	};
	const signIn = async () => {
		const attempt = ++authAttempt;
		this.authState = { type: "loading" };
		try {
			const auth = await startDeviceCodeAuth();
			// Attach the rejection handler immediately, even if the dialog closes.
			const pending = auth.token;
			if (attempt === authAttempt) this.authState = { type: "authing", url: auth.link_url, qr: auth.qr_svg_uri, code: auth.code };
			const token = await pending;
			if (attempt !== authAttempt) return;
			authStore.token = token;
			await populateToken(token, attempt);
		} catch (error) {
			if (attempt === authAttempt) this.authState = { type: "error", error: describeError(error) };
		}
	};
	const signOut = () => { ++authAttempt; authStore.token = undefined; this.authState = { type: "ready" }; };
	const setMode = (mode: LauncherSettings["accountMode"]) => {
		settings.accountMode = mode;
		if (mode === "offline") {
			++authAttempt;
			if (this.authState.type !== "done") this.authState = { type: "ready" };
		} else if (this.authState.type === "ready") void resumeSession();
	};
	const selectVersion = (id: string) => {
		settings.version = id;
		if (!isFabricSupportedFor(id)) settings.loader = "vanilla";
	};
	const launch = () => {
		this.notice = "";
		if (this.graphics.status !== "available") return;
		// Remain synchronous: awaiting the GPU check in this click handler
		// would lose user activation and let browsers block the game popup.
		try {
			if (settings.accountMode === "offline") this.play(createOfflineProfile(settings.offlineName));
			else if (this.authState.type === "done") this.play({ playerName: this.authState.name, uuid: this.authState.uuid, accessToken: this.authState.token, userType: "msa" });
			else this.accountOpen = true;
		} catch (error) { this.notice = describeError(error); }
	};
	const installed = use(this.installed, settings.version, settings.loader, settings.fabric)
		.map(([versions, version, loader, fabric]) => versions.includes(launchVersionId(version, loader, fabric)));
	const legacy = use(settings.version).map(isLegacyMinecraftVersion);
	const playerName = use(settings.accountMode, settings.offlineName, this.authState)
		.map(([mode, name, auth]) => mode === "offline" ? name.trim() || "Local player" : auth.type === "done" ? auth.name : "Not signed in");
	const canPlay = use(settings.accountMode, settings.offlineName, this.authState, this.graphics)
		.map(([mode, name, auth, graphics]) => graphics.status === "available" && (mode === "offline" ? !offlineNameError(name) : auth.type === "done"));

	this.cx.mount = () => {
		void checkGraphics();
		use(settings.graphics).listen(() => void checkGraphics());
		void readStorage();
		void refreshVersions();
		void resumeSession();
		use(this.page).listen(() => queueMicrotask(() => this.root.querySelector(".main-content")?.scrollTo(0, 0)));
		use(settings.version).listen(version => {
			if (!isFabricSupportedFor(version)) settings.loader = "vanilla";
		});
		use(this.fsOpen).listen(open => { if (!open) void readStorage(); });
		window.addEventListener("online", () => { this.online = true; });
		window.addEventListener("offline", () => { this.online = false; });
	};

	const accountContent = () => <div class="account-content">
		<p class="dialog-intro">Your world. Your way to play.</p>
		<div class="account-tabs" role="group" aria-label="Account type">
			<button type="button" class:active={use(settings.accountMode).map(m => m === "offline")} aria-pressed={use(settings.accountMode).map(m => m === "offline")} on:click={() => setMode("offline")}><Icon icon={iconWifiOff} />Offline profile</button>
			<button type="button" class:active={use(settings.accountMode).map(m => m === "microsoft")} aria-pressed={use(settings.accountMode).map(m => m === "microsoft")} on:click={() => setMode("microsoft")}><MicrosoftMark />Microsoft</button>
		</div>
		{use(settings.accountMode).map(mode => mode === "offline" ? <div class="local-form">
			<label class="field-label" for="offline-name">Player name</label>
			<input id="offline-name" class="text-input" value={use(settings.offlineName)} maxlength={16} autocomplete="off" spellcheck="false" aria-describedby="offline-name-hint" />
			<p id="offline-name-hint" class="field-hint">{use(settings.offlineName).map(name => offlineNameError(name) || "This name is your local identity. Keep it the same to keep your inventory.")}</p>
			<div class="info-callout"><Icon icon={iconInfo} /><p>No account or sign-in needed. Play single-player and servers that allow offline players. Realms and authenticated servers require a Microsoft account. The first download still needs internet.</p></div>
			<Button type="primary" icon="left" disabled={use(settings.offlineName).map(name => !!offlineNameError(name))} on:click={() => { settings.offlineName = settings.offlineName.trim(); this.accountOpen = false; }}><Icon icon={iconCheck} />Use offline profile</Button>
		</div> : <div class="microsoft-form">
			{use(this.authState).map(auth => {
				if (auth.type === "loading") return <p class="muted" role="status">Connecting to Microsoft…</p>;
				if (auth.type === "authing") return <div class="device-auth">
					<img src={auth.qr} alt="Scan to sign in to Microsoft" class="qr" />
					<div><h3>One quick sign-in.</h3><p>Scan the code, or open Microsoft and enter:</p><strong class="device-code">{auth.code}</strong><a class="external-link" href={auth.url} target="_blank" rel="noopener noreferrer">Continue to Microsoft <Icon icon={iconExternal} /></a><p class="field-hint" role="status">Waiting for you to finish signing in…</p></div>
				</div>;
				if (auth.type === "done") return <div class="signed-in"><span class="avatar"><Icon icon={iconPerson} /></span><div><h3>{auth.name}</h3><p class="muted">Microsoft account connected</p></div><Button on:click={signOut}>Sign out</Button></div>;
				return <div class="sign-in-prompt">
					<span class="ms-logo"><MicrosoftMark /></span><h3>Bring your Minecraft account.</h3><p>Sign in with the Microsoft account that owns Minecraft: Java Edition for authenticated multiplayer.</p>
					{auth.type === "error" ? <p class="error-text" role="alert">{auth.error}</p> : null}
					<Button type="primary" icon="left" on:click={() => void signIn()}><MicrosoftMark />Sign in with Microsoft</Button>
					<p class="field-hint">Your password is entered only on Microsoft’s website.</p>
				</div>;
			})}
		</div>)}
	</div>;

	return <div class="launcher-layout">
		<aside class="sidebar">
			<a class="brand-link" href="#" aria-label="TCMCraft home" on:click={(event: MouseEvent) => { event.preventDefault(); this.page = "play"; }}><Brand /></a>
			<div class="nav-caption">YOUR LAUNCHER</div>
			<nav aria-label="Main navigation">
				<button type="button" aria-label="Let’s play" class:active={use(this.page).map(p => p === "play")} aria-current={use(this.page).map(p => p === "play" ? "page" : undefined)} on:click={() => { this.page = "play"; }}><Icon icon={iconPlay} /><span>Let’s play</span><span class="nav-dot" /></button>
				<button type="button" aria-label="Version library" class:active={use(this.page).map(p => p === "versions")} aria-current={use(this.page).map(p => p === "versions" ? "page" : undefined)} on:click={() => { this.page = "versions"; }}><Icon icon={iconGrid} /><span>Version library</span></button>
				<button type="button" aria-label="Files and mods" on:click={() => { this.fsOpen = true; }}><Icon icon={iconFolder} /><span>Files & mods</span><Icon class="nav-small" icon={iconExternal} /></button>
			</nav>
			<div class="sidebar-bottom">
				<div class="sidebar-note"><span class="tiny-cube">◇</span><strong>A whole world.<br />Just one tab.</strong><p>Powered by IKVM.<br />Built for your browser.</p></div>
				<a href="https://github.com/the-creative-master/tcmcraft" target="_blank" rel="noopener noreferrer" class="sidebar-link"><Icon icon={iconCode} />Source code<Icon class="nav-small" icon={iconExternal} /></a>
				<button type="button" class="sidebar-link" on:click={() => { this.aboutOpen = true; }}><Icon icon={iconInfo} />About TCMCraft</button>
				<button type="button" class="sidebar-profile" aria-label="Player profile" on:click={() => { this.accountOpen = true; }}><span class="avatar"><Icon icon={iconPerson} /></span><span><strong>{playerName}</strong><small>{use(settings.accountMode).map(mode => mode === "offline" ? "Offline profile" : "Microsoft account")}</small></span><Icon class="profile-arrow" icon={iconArrow} /></button>
			</div>
		</aside>
		<main class="main-content">
			<header class="topbar"><div class="breadcrumb">Launcher <span>/</span> <strong>{use(this.page).map(p => p === "play" ? "Let’s play" : "Version library")}</strong></div><div class="topbar-end"><span class="browser-label"><span class="status-dot" />Web edition</span><button type="button" class="account-chip" on:click={() => { this.accountOpen = true; }}><Icon icon={iconPerson} /><span>{playerName}</span><Icon class="chip-arrow" icon={iconArrow} /></button></div></header>
			<div class="content-wrap">
				{use(this.graphics).map(graphics => graphics.status === "available" ? graphics.backend === "webgl2" ? <div class="compat-notice graphics-notice" role="status"><Icon icon={iconInfo} /><span>WebGL2 selected · Native desktop-OpenGL compatibility is experimental. Rendering mods and Minecraft versions may need additional compatibility work.</span></div> : null
					: graphics.status === "checking"
						? <div class="compat-notice graphics-notice" role="status"><Icon icon={iconInfo} /><span>Checking graphics…</span></div>
						: <div class="compat-notice graphics-notice" role="alert"><Icon icon={iconWarning} /><div><p>{graphics.message}</p><Button on:click={() => void checkGraphics()}>Check graphics again</Button></div></div>)}
				{use(this.page).map(page => page === "play" ? <div class="play-page">
					<div class="page-heading"><div><p class="eyebrow">A LITTLE ESCAPE, A BIG ADVENTURE</p><h1>Make yourself at home.</h1><p>Pick a version. Find your people. Build something that’s yours.</p></div><span class="edition-label"><span class="status-dot" />JAVA EDITION</span></div>
					<section class="hero" aria-label="Minecraft Java Edition">
						<div class="hero-shade" /><div class="hero-copy"><span class="hero-kicker"><span class="status-dot" />YOUR NEXT ADVENTURE</span><h2>Infinite worlds.<br /><span>Zero boundaries.</span></h2><p>The Minecraft you know. A whole new way to play.<br class="desktop-break" /> Launch Java Edition right here in your browser.</p><button type="button" class="hero-link" on:click={() => { this.page = "versions"; }}>Find your version <Icon icon={iconArrow} /></button></div>
						<span class="hero-caption"><span />THE OVERWORLD IS CALLING.</span><span class="hero-index">01 <span>/</span> OVERWORLD</span>
					</section>
					<section class="launch-panel" aria-label="Launch configuration">
						<div class="launch-panel-top"><span class="game-icon"><Icon icon={iconPlay} /></span><div><h2>Minecraft: Java Edition</h2><p>Your next world is one click away.</p></div><div class="launch-badges">{legacy.map(isLegacy => <Badge tone={isLegacy ? "amber" : "green"}>{isLegacy ? "Legacy · experimental" : "Java Edition"}</Badge>)}</div></div>
						<div class="launch-controls">
							<Select label="Game version" value={use(settings.version)} options={use(this.versions, settings.version).map(([versions, selected]) => (versions.some(v => v.id === selected) ? versions : [{ id: selected, type: "release" }, ...versions]).map(v => ({ value: v.id, label: `${v.id}${isLegacyMinecraftVersion(v.id) ? "  ·  Legacy" : ""}` })))} />
							<Select label="Mod loader" value={use(settings.loader)} options={use(settings.version).map(version => [{ value: "vanilla", label: "Vanilla · the original" }, ...(isFabricSupportedFor(version) ? [{ value: "fabric", label: "Fabric · mod it your way" }] : [])])} />
							<div class="launch-action">
								<span class="field-label">{use(settings.accountMode).map(mode => mode === "offline" ? "NO SIGN-IN REQUIRED" : "YOUR ADVENTURE AWAITS")}</span>
								<Button type="primary" class="launch-button" icon="left" disabled={canPlay.not()} on:click={launch}><Icon icon={iconPlay} />{use(settings.accountMode).map(mode => mode === "offline" ? "Play offline" : "Let’s play")}</Button>
							</div>
						</div>
						<div class="graphics-setting"><Select label="Graphics renderer" value={use(settings.graphics)} options={[{ value: "auto", label: "Automatic · prefer WebGPU" }, { value: "webgpu", label: "WebGPU · fast" }, { value: "webgl2", label: "WebGL2 · experimental, no WebGPU" }]} /><span class="field-hint">WebGL2 keeps IKVM and Minecraft’s renderer. Advanced OpenGL features and rendering mods are not universally supported.</span></div>
						{use(settings.loader).map(loader => loader === "fabric" ? <div class="fabric-setting"><Icon icon={iconExtension} /><span>Fabric Loader</span><Select label="Fabric Loader version" value={use(settings.fabric)} options={use(this.fabricVersions, settings.fabric).map(([versions, selected]) => [...new Set([selected, ...versions])].map(v => ({ value: v, label: v })))} /><span class="field-hint">Add your mods in Files & mods.</span></div> : null)}
						<div class="launch-panel-bottom"><span>{installed.map(ready => <Icon icon={ready ? iconCheck : iconDownload} />)}{installed.map(ready => ready ? "Installed in this browser" : "Game files download on first launch")}</span><button type="button" on:click={() => { this.accountOpen = true; }}><Icon icon={iconPerson} />Playing as <strong>{playerName}</strong><Icon icon={iconArrow} /></button></div>
						{legacy.map(isLegacy => isLegacy ? <div class="legacy-note"><Icon icon={iconWarning} /><p>Legacy releases are experimental. The 1.0–1.12.2 download and runtime paths are implemented, but gameplay has not been validated. Back up your worlds before changing versions.</p></div> : null)}
					</section>
					<div class="section-heading"><h2>A little less setup. A lot more play.</h2><span>GOOD TO KNOW</span></div>
					<div class="feature-grid">
						<button type="button" class="feature-card" on:click={() => { this.page = "versions"; }}><span class="feature-icon mint"><Icon icon={iconGrid} /></span><h3>Find your era.<Icon icon={iconArrow} /></h3><p>Browse releases back to 1.0 or choose modern Minecraft. Legacy launching is experimental.</p><span class="feature-tag">1.0 → MODERN RELEASES</span></button>
						<button type="button" class="feature-card" on:click={() => { this.fsOpen = true; }}><span class="feature-icon lavender"><Icon icon={iconExtension} /></span><h3>Make it your own.<Icon icon={iconArrow} /></h3><p>Vanilla or a little extra? Drop in Fabric mods, resource packs, and your favorite saves.</p><span class="feature-tag">YOUR FILES. YOUR RULES.</span></button>
						<button type="button" class="feature-card" on:click={() => { this.accountOpen = true; }}><span class="feature-icon peach"><Icon icon={iconWifiOff} /></span><h3>Skip the sign-in.<Icon icon={iconArrow} /></h3><p>Pick a player name and jump into a local world. Microsoft sign-in is always optional.</p><span class="feature-tag">LOCAL OFFLINE PROFILES</span></button>
					</div>
				</div> : <section class="versions-page">
					<div class="page-heading"><div><p class="eyebrow">EVERY ADVENTURE HAS A BEGINNING</p><h1>Find your era.</h1><p>Modern worlds or old-school memories. Start somewhere good.</p></div><Button icon="left" disabled={use(this.refreshing)} on:click={() => { void refreshVersions(); void readStorage(); }}><Icon icon={iconRefresh} />Refresh</Button></div>
					<div class="library-toolbar"><label class="search-field"><Icon icon={iconSearch} /><input aria-label="Search versions" placeholder="Find a version, like 1.8.9…" value={use(this.query)} /></label><div class="filter-tabs" role="group" aria-label="Filter versions">{([['all', 'All releases'], ['modern', 'Modern'], ['legacy', 'Legacy'], ['installed', 'Installed']] as const).map(([filter, label]) => <button type="button" class:active={use(this.filter).map(f => f === filter)} aria-pressed={use(this.filter).map(f => f === filter)} on:click={() => { this.filter = filter; }}>{label}</button>)}</div></div>
					<div class="version-list">{use(this.versions, this.query, this.filter, this.installed, settings.version).map(([versions, query, filter, installedVersions, selected]) => {
						const filtered = versions.filter(v => v.id.includes(query.trim()) && (filter === "all" || (filter === "legacy" ? isLegacyMinecraftVersion(v.id) : filter === "modern" ? !isLegacyMinecraftVersion(v.id) : installedVersions.some(id => id === v.id || id.startsWith(`${v.id}-fabric-`)))));
						if (!filtered.length) return <div class="empty-state"><Icon icon={iconSearch} /><h3>No versions found.</h3><p>Try another search or launch a version to download it here.</p></div>;
						return filtered.map(v => <button type="button" class="version-row" class:selected={v.id === selected} aria-pressed={v.id === selected} on:click={() => { selectVersion(v.id); this.page = "play"; }}><span class={isLegacyMinecraftVersion(v.id) ? "version-tile classic" : "version-tile"}><Icon icon={isLegacyMinecraftVersion(v.id) ? iconGrid : iconPlay} /></span><span class="version-name"><strong>Minecraft {v.id}</strong><small>{isLegacyMinecraftVersion(v.id) ? "Legacy · experimental · Vanilla" : "Release · Vanilla / Fabric"}</small></span>{installedVersions.some(id => id === v.id || id.startsWith(`${v.id}-fabric-`)) ? <Badge tone="green">Installed</Badge> : null}{v.id === selected ? <span class="selected-text"><Icon icon={iconCheck} />Selected</span> : <Icon icon={iconArrow} />}</button>);
					})}</div>
				</section>)}
				{use(this.notice).map(notice => notice ? <div class="error-banner" role="alert">{notice}</div> : null)}
				{use(this.storageSupported).map(supported => !supported ? <div class="compat-notice"><Icon icon={iconInfo} /><span>This browser cannot provide persistent game storage. Allow site storage or try a supported browser.</span></div> : null)}
				{use(this.online).map(online => !online ? <div class="compat-notice"><Icon icon={iconWifiOff} /><span>You’re offline. Previously downloaded game files can be used; new downloads need internet.</span></div> : null)}
				<footer class="page-footer"><span><span class="status-dot" />{use(this.storageText)}</span><span>Made for the joy of building.<span class="footer-divider">/</span><button type="button" on:click={() => { this.aboutOpen = true; }}>TCMCraft · Open source</button></span></footer>
				<p class="legal-line">NOT AN OFFICIAL MINECRAFT PRODUCT. NOT APPROVED BY OR ASSOCIATED WITH MOJANG OR MICROSOFT.</p>
			</div>
		</main>
		<Dialog name="Your player profile" open={use(this.accountOpen)}>{accountContent()}</Dialog>
		<Dialog name="About TCMCraft" open={use(this.aboutOpen)}><div class="about-content"><Brand /><p>A fresh home for Minecraft in your browser. TCMCraft is a fork of <a href="https://github.com/r58Playz/ikvmcraft" target="_blank" rel="noopener noreferrer">r58Playz/ikvmcraft</a>, powered by a custom .NET WebAssembly runtime, IKVM, and native OpenGL compatibility over WebGPU or experimental WebGL2.</p><p>Modern releases support Vanilla and Fabric. The new 1.0–1.12.2 LWJGL2 bridge has not been gameplay-validated. Offline profiles are local, unauthenticated identities, not Microsoft accounts.</p><p>Game downloads need internet. Save files live in this browser’s storage; clearing site data deletes them. Export backups through Files & mods. Do not open a newer world in an older version.</p><h3>License & attribution</h3><p>r58Playz/ikvmcraft<br />Copyright (C) 2026 Toshit Chawda</p><p>This program is free software under the <a href="https://www.gnu.org/licenses/agpl-3.0.en.html" target="_blank" rel="noopener noreferrer">GNU Affero General Public License, version 3 or later</a>. It comes WITHOUT ANY WARRANTY, including merchantability or fitness for a particular purpose. See the <a href="https://github.com/the-creative-master/tcmcraft/blob/master/LICENSE" target="_blank" rel="noopener noreferrer">full license</a> and <a href="https://github.com/the-creative-master/tcmcraft" target="_blank" rel="noopener noreferrer">source code</a>. Minecraft belongs to Mojang/Microsoft. LWJGLX is used under the LWJGL BSD license. <a href="./third-party-notices.txt" target="_blank" rel="noopener noreferrer">Third-party notices</a>.</p></div></Dialog>
		<OpfsExplorer open={use(this.fsOpen)} />
	</div>;
}

Launcher.style = css`
	:scope { display: grid; grid-template-columns: 228px minmax(0, 1fr); height: 100%; color: var(--fg); }
	button, input { font: inherit; }
	button, a { -webkit-tap-highlight-color: transparent; }
	button { cursor: pointer; }
	.sidebar { background: #0c100f; border-right: 1px solid var(--border); display: flex; flex-direction: column; padding: 35px 19px 18px; }
	.brand-link { color: var(--fg); margin: 0 10px 52px; text-decoration: none; }
	.nav-caption { color: var(--fg6); font-size: 9px; font-weight: 700; letter-spacing: 0.16em; margin: 0 15px 15px; }
	nav { display: flex; flex-direction: column; gap: 6px; }
	nav button { display: flex; align-items: center; width: 100%; gap: 12px; border: 1px solid transparent; border-radius: 7px; padding: 13px 14px; color: var(--fg5); background: transparent; text-align: left; font-size: 12px; font-weight: 500; }
	nav button > :global(svg) { width: 19px; height: 19px; }
	nav button.active { background: #15281e; border-color: #23432e; color: #b2e8ba; }
	nav button:hover:not(.active) { background: var(--surface1); color: var(--fg2); }
	nav .nav-dot { margin-left: auto; width: 5px; height: 5px; border-radius: 50%; background: var(--accent); }
	:global(.nav-small) { margin-left: auto; width: 13px !important; height: 13px !important; color: var(--fg6); }
	.sidebar-bottom { margin-top: auto; padding-top: 50px; }
	.sidebar-note { margin: 0 10px 30px; padding: 18px 12px 6px; border-top: 1px solid var(--border); }
	.tiny-cube { display: block; color: var(--accent); font-size: 30px; margin-bottom: 10px; }
	.sidebar-note strong { font-family: var(--font-display); font-size: 15px; font-weight: 500; line-height: 1.5; }
	.sidebar-note p { color: var(--fg6); font-size: 11px; line-height: 1.7; margin-top: 9px; }
	.sidebar-link { width: 100%; display: flex; gap: 11px; align-items: center; background: none; border: 0; padding: 10px 14px; color: var(--fg5); font-size: 11px; text-decoration: none; text-align: left; }
	.sidebar-link:hover { color: var(--fg); }
	.sidebar-link > :global(svg) { width: 16px; height: 16px; }
	.sidebar-profile { width: 100%; display: flex; align-items: center; gap: 10px; color: var(--fg); background: var(--surface1); border: 1px solid var(--border); border-radius: 9px; margin-top: 22px; padding: 11px 10px; text-align: left; }
	.avatar { height: 34px; width: 34px; background: #283b2c; border: 1px solid #3a5440; border-radius: 8px; display: grid; place-items: center; color: #acccb0; flex: none; }
	.sidebar-profile > span:nth-child(2) { min-width: 0; }
	.sidebar-profile strong { display: block; font-size: 11px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; }
	.sidebar-profile small { display: block; margin-top: 3px; font-size: 9px; color: var(--fg5); }
	:global(.profile-arrow) { margin-left: auto; width: 14px; height: 14px; color: var(--fg5); flex: none; }
	.main-content { min-width: 0; overflow-y: auto; background: radial-gradient(ellipse at 85% 0%, #14201850, transparent 45%), var(--bg); }
	.topbar { height: 78px; border-bottom: 1px solid var(--border); display: flex; align-items: center; justify-content: space-between; padding: 0 42px; gap: 15px; }
	.breadcrumb { display: flex; gap: 13px; color: var(--fg6); font-size: 11px; }
	.breadcrumb strong { font-weight: 400; color: var(--fg3); }
	.topbar-end { display: flex; align-items: center; gap: 24px; }
	.browser-label { display: flex; align-items: center; gap: 7px; color: var(--fg5); font-size: 10px; }
	.status-dot { display: inline-block; width: 5px; height: 5px; border-radius: 50%; background: var(--accent); flex: none; }
	.account-chip { display: flex; align-items: center; gap: 8px; border: 1px solid var(--border); border-radius: 6px; padding: 8px 10px; background: var(--surface1); color: var(--fg3); font-size: 11px; }
	.account-chip :global(svg) { width: 15px; height: 15px; }
	.account-chip :global(.chip-arrow) { width: 12px; color: var(--fg6); margin-left: 8px; }
	.content-wrap { max-width: 1460px; margin: 0 auto; padding: 36px 42px 20px; }
	.page-heading { display: flex; justify-content: space-between; align-items: center; gap: 15px; margin-bottom: 27px; }
	.eyebrow { font-size: 8px !important; font-weight: 600; color: var(--fg5) !important; letter-spacing: 0.18em; margin: 0 0 11px !important; }
	h1 { font-size: clamp(24px, 2.2vw, 32px); letter-spacing: -0.055em; font-weight: 500; margin: 0 0 9px; line-height: 1.2; }
	.page-heading p { color: var(--fg5); font-size: 11px; margin: 0; line-height: 1.7; }
	.edition-label { font-size: 8px; color: var(--fg5); letter-spacing: 0.13em; display: flex; align-items: center; gap: 8px; align-self: flex-end; padding-bottom: 5px; white-space: nowrap; }
	.hero { border: 1px solid #47594755; position: relative; overflow: hidden; border-radius: 12px; height: clamp(280px, 25vw, 390px); background: url('./overworld.webp') center 52% / cover; }
	.hero-shade { position: absolute; inset: 0; background: linear-gradient(90deg, #071a13e8, #0b21167a 48%, transparent 78%), linear-gradient(0deg, #06160dd1, transparent 42%); }
	.hero-copy { position: relative; padding: clamp(26px, 3.2vw, 47px); }
	.hero-kicker { display: flex; align-items: center; gap: 8px; color: #b8d3be; font-size: 8px; letter-spacing: 0.16em; font-weight: 600; }
	.hero-kicker .status-dot { background: #b5f1c4; }
	.hero h2 { font-size: clamp(34px, 3.4vw, 50px); font-weight: 500; line-height: 1.1; letter-spacing: -0.055em; margin: 20px 0 14px; color: #fff; }
	.hero h2 > span { color: #cae8cf; }
	.hero-copy p { font-size: 11px; line-height: 1.8; color: #c8d5cb; margin: 0; }
	.hero-link { background: transparent; border: 0; border-bottom: 1px solid #a7d0b15e; padding: 0 0 6px; margin-top: 21px; display: flex; gap: 13px; align-items: center; color: #e8f4eb; font-size: 10px; }
	.hero-link :global(svg) { width: 15px; height: 15px; }
	.hero-caption { position: absolute; bottom: 22px; right: 26px; color: #ddeddf; font-size: 7px; letter-spacing: 0.16em; display: flex; align-items: center; gap: 9px; }
	.hero-caption > span { width: 19px; height: 1px; background: #b0cab8; }
	.hero-index { position: absolute; top: 23px; right: 25px; color: #274a32; font-size: 7px; font-weight: 700; letter-spacing: 0.12em; }
	.hero-index > span { margin: 0 5px; opacity: 0.4; }
	.launch-panel { position: relative; border: 1px solid var(--border-strong); background: #151b18; border-radius: 11px; margin: -1px 0 30px; padding: 21px 24px 0; }
	.launch-panel-top { display: flex; align-items: center; gap: 12px; margin-bottom: 22px; }
	.game-icon { width: 36px; height: 36px; border: 1px solid #496341; border-radius: 8px; background: linear-gradient(140deg, #537642, #283e25); display: grid; place-items: center; color: #d1edbd; }
	.game-icon :global(svg) { width: 24px; height: 24px; }
	.launch-panel-top h2 { font-family: var(--font-body); font-size: 13px; font-weight: 600; letter-spacing: -0.025em; margin: 0 0 5px; }
	.launch-panel-top p { font-size: 10px; color: var(--fg5); margin: 0; }
	.launch-badges { margin-left: auto; }
	.launch-badges :global(.component-badge) { font-size: 8px; font-weight: 500; padding: 4px 8px; letter-spacing: 0; }
	.launch-controls { display: grid; grid-template-columns: 1fr 1fr 0.95fr; align-items: end; gap: 18px; margin-bottom: 22px; }
	.launch-controls :global(.select-label) { font-size: 9px; }
	.launch-controls :global(select) { font-size: 11px; padding: 13px 30px 13px 13px; border-radius: 6px; background: #111713; }
	.launch-action { display: flex; flex-direction: column; gap: 10px; --button-radius: 6px; }
	.launch-action > span { font-size: 7px; letter-spacing: 0.14em; color: var(--fg6); text-align: center; }
	.launch-action :global(.launch-button) { width: 100%; border-radius: 6px; height: 42px; font-size: 12px; font-weight: 700; gap: 8px; }
	.launch-action :global(.launch-button svg) { width: 23px; height: 23px; }
	.launch-panel-bottom { display: flex; align-items: center; justify-content: space-between; border-top: 1px solid var(--border); padding: 13px 0; gap: 8px; }
	.launch-panel-bottom > span { display: flex; align-items: center; gap: 6px; font-size: 9px; color: var(--fg5); }
	.launch-panel-bottom :global(svg) { width: 13px; height: 13px; }
	.launch-panel-bottom > span :global(svg) { color: #77b68b; }
	.launch-panel-bottom button { display: flex; align-items: center; gap: 5px; background: transparent; border: none; color: var(--fg5); padding: 0; font-size: 9px; }
	.launch-panel-bottom strong { font-weight: 500; color: var(--fg3); }
	.graphics-setting { display: flex; align-items: center; gap: 18px; padding: 0 0 20px; }
	.graphics-setting :global(.component-select) { flex: 0 0 240px; }
	.graphics-setting :global(select) { font-size: 11px; border-radius: 6px; }
	.graphics-setting .field-hint { margin: 16px 0 0; line-height: 1.8; }
	.fabric-setting { display: flex; align-items: center; gap: 12px; padding: 0 0 18px; color: var(--fg4); font-size: 10px; }
	.fabric-setting :global(.component-select) { width: 140px; }
	.fabric-setting :global(.select-label) { position: absolute; clip-path: inset(50%); height: 1px; width: 1px; overflow: hidden; }
	.fabric-setting :global(select) { font-size: 10px; padding: 8px 22px 8px 10px; }
	.legacy-note { display: flex; gap: 9px; color: #cfb38b; border-top: 1px solid #52442d; font-size: 10px; padding: 11px 0; line-height: 1.6; }
	.legacy-note :global(svg) { flex: none; margin-top: 3px; }
	.legacy-note p { margin: 0; }
	.section-heading { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 17px; }
	.section-heading h2 { font-family: var(--font-body); font-size: 13px; font-weight: 500; letter-spacing: -0.025em; margin: 0; }
	.section-heading > span { color: var(--fg6); font-size: 7px; letter-spacing: 0.12em; }
	.feature-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 15px; }
	.feature-card { display: block; text-align: left; color: var(--fg); border: 1px solid var(--border); border-radius: 9px; background: linear-gradient(140deg, #181e1a, #121714); padding: 19px 19px 16px; transition: border-color 0.2s, transform 0.2s; }
	.feature-card:hover { border-color: #44614c; transform: translateY(-2px); }
	.feature-icon { display: grid; place-items: center; width: 30px; height: 30px; border-radius: 7px; margin-bottom: 17px; }
	.feature-icon :global(svg) { width: 18px; height: 18px; }
	.mint { background: #21352b; color: #9bc7a8; }
	.lavender { background: #2e293b; color: #b7a5d4; }
	.peach { background: #362d25; color: #d2b292; }
	.feature-card h3 { display: flex; align-items: center; justify-content: space-between; font-family: var(--font-body); font-size: 12px; font-weight: 500; letter-spacing: -0.025em; margin: 0 0 9px; }
	.feature-card h3 :global(svg) { width: 14px; height: 14px; color: var(--fg6); }
	.feature-card p { color: var(--fg5); font-size: 10px; line-height: 1.8; margin: 0 0 18px; }
	.feature-tag { font-size: 6.5px; letter-spacing: 0.12em; color: var(--fg5); font-weight: 500; }
	.page-footer { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 30px; padding-top: 20px; border-top: 1px solid var(--border); color: var(--fg6); font-size: 8px; }
	.page-footer > span { display: inline-flex; align-items: center; gap: 6px; }
	.page-footer .status-dot { width: 4px; height: 4px; }
	.page-footer button { background: none; padding: 0; color: var(--fg5); border: none; font-size: 8px; }
	.footer-divider { margin: 0 6px; color: #39483c; }
	.legal-line { margin: 20px 0 0; color: #637468; font-size: 6px; letter-spacing: 0.06em; text-align: center; line-height: 1.7; }
	.compat-notice, .error-banner { display: flex; align-items: center; gap: 9px; border: 1px solid var(--border); border-radius: 6px; padding: 12px 14px; font-size: 10px; line-height: 1.6; color: var(--fg5); margin-top: 20px; }
	.compat-notice :global(svg) { flex: none; width: 16px; height: 16px; }
	.graphics-notice { align-items: flex-start; margin: 0 0 24px; font-size: 12px; }
	.graphics-notice > div { min-width: 0; }
	.graphics-notice p { margin: 0 0 12px; overflow-wrap: anywhere; }
	.graphics-notice :global(svg) { margin-top: 2px; }
	.graphics-notice :global(button) { font-size: 11px; border-radius: 6px; }
	.error-banner { color: var(--error); }
	.library-toolbar { display: flex; align-items: center; gap: 18px; margin-bottom: 20px; flex-wrap: wrap; }
	.search-field { display: flex; align-items: center; gap: 10px; flex: 1; min-width: 200px; border: 1px solid var(--border-strong); border-radius: 7px; padding: 0 12px; color: var(--fg5); background: var(--surface1); }
	.search-field input { padding: 13px 0; background: transparent; border: none; outline: none; color: var(--fg); width: 100%; min-width: 0; font-size: 12px; }
	.search-field:focus-within { border-color: var(--accent); }
	.filter-tabs { display: flex; align-items: center; gap: 3px; }
	.filter-tabs button { padding: 9px 11px; border-radius: 6px; border: 1px solid transparent; background: transparent; color: var(--fg5); font-size: 10px; }
	.filter-tabs button.active { background: #21362a; color: #b8e4c3; border-color: #3b5641; }
	.version-list { display: flex; flex-direction: column; border: 1px solid var(--border); border-radius: 10px; overflow: hidden; }
	.version-row { display: flex; align-items: center; gap: 16px; padding: 15px 20px; background: var(--surface0); border: none; border-bottom: 1px solid var(--border); color: var(--fg); text-align: left; }
	.version-row:last-child { border-bottom: none; }
	.version-row:hover, .version-row.selected { background: #1c2b21; }
	.version-row > :global(svg) { margin-left: auto; color: var(--fg6); }
	.version-tile { display: grid; place-items: center; height: 39px; width: 39px; background: #24412c; border: 1px solid #3c5d43; border-radius: 8px; color: #a9d4aa; }
	.version-tile.classic { background: #3b3224; border-color: #5a4a32; color: #cfb48a; }
	.version-name { display: flex; flex: 1; flex-direction: column; gap: 6px; }
	.version-name strong { font-size: 12px; font-weight: 500; }
	.version-name small { font-size: 9px; color: var(--fg5); }
	.selected-text { display: flex; align-items: center; gap: 7px; font-size: 10px; color: #a9d4aa; }
	.empty-state { text-align: center; padding: 60px 20px; color: var(--fg5); font-size: 12px; }
	.empty-state > :global(svg) { height: 30px; width: 30px; color: var(--fg6); }
	.account-content, .about-content { display: flex; flex-direction: column; gap: 20px; }
	.dialog-intro { margin: 0; font-size: 14px; color: var(--fg4); }
	.account-tabs { display: flex; gap: 7px; padding: 5px; border: 1px solid var(--border); background: var(--surface0); border-radius: 10px; }
	.account-tabs button { flex: 1; display: flex; align-items: center; justify-content: center; gap: 9px; padding: 12px; border: 1px solid transparent; border-radius: 6px; color: var(--fg5); background: transparent; font-size: 12px; }
	.account-tabs button.active { border-color: #425e49; background: #253b2c; color: #bde3c5; }
	.local-form { display: flex; flex-direction: column; gap: 10px; }
	.field-label { font-size: 12px; font-weight: 500; color: var(--fg4); }
	.text-input { background: var(--surface0); border: 1px solid var(--border-strong); border-radius: 7px; padding: 13px 14px; color: var(--fg); }
	.field-hint { font-size: 11px; color: var(--fg5); line-height: 1.7; margin: 0; }
	.local-form > :global(button) { align-self: flex-start; margin-top: 8px; border-radius: 7px; font-size: 12px; padding: 12px 18px; }
	.info-callout { display: flex; align-items: flex-start; gap: 10px; color: var(--fg4); background: #16271d; border: 1px solid #304936; border-radius: 8px; padding: 14px; font-size: 11px; line-height: 1.7; margin-top: 8px; }
	.info-callout :global(svg) { margin-top: 2px; flex: none; color: var(--accent); }
	.info-callout p { margin: 0; }
	.device-auth { display: flex; align-items: center; gap: 25px; font-size: 13px; }
	.device-auth .qr { height: 150px; width: 150px; background: white; padding: 10px; border-radius: 10px; }
	.device-code { display: block; font-family: var(--font-mono); font-size: 22px; letter-spacing: 0.1em; margin: 20px 0; }
	.external-link { display: flex; align-items: center; gap: 8px; margin-bottom: 14px; }
	.signed-in { display: flex; align-items: center; gap: 15px; padding: 20px 0; }
	.signed-in h3 { margin: 0 0 5px; font-size: 17px; }
	.signed-in :global(button) { margin-left: auto; font-size: 12px; }
	.muted { color: var(--fg5); font-size: 12px; }
	.sign-in-prompt { display: flex; flex-direction: column; gap: 15px; text-align: center; align-items: center; padding: 18px; }
	.ms-logo { padding: 18px; border: 1px solid var(--border); border-radius: 15px; color: var(--accent); }
	.sign-in-prompt h3 { margin: 0; font-size: 20px; font-weight: 500; }
	.sign-in-prompt > p:not(.field-hint) { margin: 0; font-size: 13px; color: var(--fg4); line-height: 1.7; max-width: 350px; }
	.sign-in-prompt > :global(button) { font-size: 12px; padding: 14px 20px; border-radius: 7px; }
	.error-text { color: var(--error) !important; overflow-wrap: anywhere; }
	.about-content { font-size: 13px; color: var(--fg4); line-height: 1.8; }
	.about-content p { margin: 0; }
	.about-content h3 { margin: 0; color: var(--fg2); font-weight: 500; }
	button:focus-visible, a:focus-visible, input:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
	@media (min-width: 1500px) {
		:scope { grid-template-columns: 250px minmax(0, 1fr); }
		.content-wrap { padding-top: 44px; }
		.hero { height: 390px; }
		.launch-panel { padding: 26px 30px 0; }
		.feature-card { padding: 25px; }
		.feature-card p { font-size: 12px; }
		.feature-card h3 { font-size: 14px; }
		.hero-copy p { font-size: 13px; }
	}
	@media (max-width: 1100px) {
		:scope { grid-template-columns: 196px minmax(0, 1fr); }
		.sidebar { padding-left: 12px; padding-right: 12px; }
		.content-wrap { padding: 28px 27px 20px; }
		.topbar { padding-inline: 27px; }
		.launch-controls { gap: 12px; }
		.feature-card { padding: 16px 14px; }
	}
	@media (max-width: 850px) {
		:scope { grid-template-columns: 76px minmax(0, 1fr); }
		.sidebar { padding: 25px 10px 15px; align-items: center; }
		.brand-link { margin: 0 0 40px; width: 37px; overflow: hidden; }
		.sidebar :global(.wordmark), .nav-caption, nav button > span, nav :global(.nav-small), .sidebar-note, .sidebar-link, .sidebar-profile > span:nth-child(2), .sidebar-profile :global(.profile-arrow) { display: none; }
		nav { width: 100%; }
		nav button { justify-content: center; padding: 14px; }
		nav button > :global(svg) { width: 22px; height: 22px; }
		.sidebar-bottom { width: 100%; padding-top: 20px; }
		.sidebar-profile { border: none; padding: 6px; background: none; }
		.sidebar-profile .avatar { width: 39px; height: 39px; }
		.feature-grid { gap: 11px; }
		.hero { height: 300px; }
		.hero h2 { font-size: 38px; }
		.hero-caption { font-size: 6px; }
	}
	@media (max-width: 600px) {
		:scope { display: flex; flex-direction: column; }
		.sidebar { flex-direction: row; flex: none; padding: 10px 16px; border-right: none; border-bottom: 1px solid var(--border); gap: 12px; }
		.brand-link { margin: 0 auto 0 0; width: 34px; flex: none; }
		nav { flex-direction: row; width: auto; gap: 6px; }
		nav button { width: 40px; height: 40px; padding: 10px; }
		.sidebar-bottom { width: auto; padding: 0; margin: 0; }
		.sidebar-profile { margin: 0; padding: 0; }
		.main-content { flex: 1; min-height: 0; }
		.topbar { height: 55px; padding: 0 20px; }
		.topbar-end { gap: 5px; }
		.browser-label { display: none; }
		.account-chip { padding: 7px; font-size: 10px; }
		.content-wrap { padding: 27px 18px 20px; }
		.page-heading { margin-bottom: 23px; }
		h1 { font-size: 26px; }
		.eyebrow { font-size: 7px !important; }
		.page-heading p { font-size: 10px; max-width: 290px; }
		.edition-label { display: none; }
		.hero { height: 320px; background-position: 57% center; }
		.hero-copy { padding: 30px 24px; }
		.hero h2 { font-size: 39px; margin-top: 24px; }
		.hero-copy p { font-size: 10px; }
		.hero-index { display: none; }
		.hero-caption { right: 18px; bottom: 17px; }
		.launch-panel { padding: 20px 17px 0; }
		.launch-badges :global(.component-badge) { font-size: 6px; }
		.launch-panel-top { gap: 9px; }
		.launch-panel-top h2 { font-size: 12px; }
		.launch-panel-top p { font-size: 9px; }
		.launch-controls { grid-template-columns: 1fr 1fr; gap: 18px 12px; }
		.launch-action { grid-column: 1 / -1; flex-direction: column-reverse; gap: 8px; }
		.launch-action :global(.launch-button) { height: 47px; font-size: 13px; }
		.launch-panel-bottom { align-items: flex-start; flex-direction: column; gap: 12px; }
		.graphics-setting { flex-direction: column; align-items: stretch; gap: 0; }
		.graphics-setting :global(.component-select) { flex-basis: auto; }
		.fabric-setting { flex-wrap: wrap; }
		.feature-grid { grid-template-columns: 1fr; gap: 12px; }
		.feature-card { position: relative; padding: 20px 18px 19px 71px; }
		.feature-icon { position: absolute; top: 20px; left: 19px; }
		.feature-card p { margin-bottom: 10px; }
		.section-heading h2 { font-size: 12px; }
		.section-heading > span { display: none; }
		.page-footer { flex-wrap: wrap; gap: 13px; font-size: 8px; }
		.filter-tabs button { padding: 9px 10px; }
		.device-auth { flex-direction: column; }
		.version-row { padding: 14px; gap: 12px; }
		.version-name strong { font-size: 11px; }
		.selected-text { font-size: 0; }
		.version-row :global(.component-badge) { font-size: 8px; }
	}
`;
