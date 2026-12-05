import type { MinecraftAuthInfo } from "./dotnet";
import { createOfflineProfile, offlineNameError, type LauncherSettings } from "./profile";
import { isFabricSupportedFor, isSupportedMinecraftRelease, normalizeMinecraftVersion } from "./versions";
import { graphicsPreference } from "./graphics";

const sessionPrefix = "tcmcraft-game-auth:";
const sessionLifetime = 5 * 60 * 1000;
const uuidPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

export interface LaunchHandoff {
	settings: Pick<LauncherSettings, "version" | "loader" | "fabric" | "accountMode" | "graphics"> & { offlineName?: string };
	session?: string;
}

/** Only non-secret preferences and an opaque, one-use session id enter the URL. */
export function gameWindowUrl(href: string, settings: LauncherSettings, session?: string): string {
	const source = new URL(href);
	const url = new URL("./game.html", source);
	url.search = source.search; // Keep Wisp and runtime configuration overrides.
	const parameters = new URLSearchParams({
		tcmcraft: "launch", version: normalizeMinecraftVersion(settings.version), loader: settings.loader,
		fabric: settings.fabric, mode: settings.accountMode, graphics: graphicsPreference(settings.graphics),
	});
	if (settings.accountMode === "offline") {
		const error = offlineNameError(settings.offlineName);
		if (error) throw new Error(error);
		parameters.set("name", settings.offlineName.trim());
	} else {
		if (!session || !uuidPattern.test(session)) throw new Error("A game session is required.");
		parameters.set("session", session);
	}
	url.hash = parameters.toString();
	if (!readLaunchHandoff(url.hash)) throw new Error("Invalid game configuration. Select a version and try again.");
	return url.href;
}

export function readLaunchHandoff(hash: string): LaunchHandoff | null {
	const parameters = new URLSearchParams(hash.replace(/^#/, ""));
	if (parameters.get("tcmcraft") !== "launch") return null;
	const version = normalizeMinecraftVersion(parameters.get("version") ?? "");
	const loader = parameters.get("loader");
	const fabric = parameters.get("fabric") ?? "0.19.5";
	const accountMode = parameters.get("mode");
	if (!isSupportedMinecraftRelease(version) || (loader !== "vanilla" && loader !== "fabric")
		|| !/^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/.test(fabric)
		|| (accountMode !== "offline" && accountMode !== "microsoft")) return null;
	const settings: LaunchHandoff["settings"] = {
		version, loader: isFabricSupportedFor(version) ? loader : "vanilla", fabric, accountMode,
		graphics: graphicsPreference(parameters.get("graphics")),
	};
	if (accountMode === "offline") {
		const name = parameters.get("name") ?? "";
		if (offlineNameError(name)) return null;
		settings.offlineName = name.trim();
		return { settings };
	}
	const session = parameters.get("session");
	return session && uuidPattern.test(session) ? { settings, session } : null;
}

/** Request a screen-filling popup; browser policy controls actual fullscreen. */
export function popupWindowFeatures(screen: { availWidth: number; availHeight: number; availLeft?: number; availTop?: number }): string {
	return ["popup=yes", "fullscreen=yes", "resizable=yes", "scrollbars=no",
		`width=${Math.max(1, Math.trunc(screen.availWidth))}`, `height=${Math.max(1, Math.trunc(screen.availHeight))}`,
		`left=${Math.trunc(screen.availLeft ?? 0)}`, `top=${Math.trunc(screen.availTop ?? 0)}`].join(",");
}

/** Must run synchronously in the Play click handler, before any await. */
export function openGamePopup(href: string, settings: LauncherSettings, auth: MinecraftAuthInfo): Window {
	const session = settings.accountMode === "microsoft" ? crypto.randomUUID() : undefined;
	const url = gameWindowUrl(href, settings, session);
	const game = window.open("about:blank", "_blank", popupWindowFeatures(window.screen));
	if (!game) throw new Error("Allow pop-ups for this site, then press Play again.");
	try {
		// An initial same-origin document lets us transfer Microsoft credentials
		// into this popup's sessionStorage, never a URL or persistent handoff.
		// COOP can subsequently sever the opener without losing the handoff.
		game.opener = null;
		if (session) game.sessionStorage.setItem(sessionPrefix + session, JSON.stringify({ auth, createdAt: Date.now() }));
		game.document.title = "Minecraft · TCMCraft";
		game.document.documentElement.style.background = "#0d130f";
		game.location.replace(url);
		game.focus();
		return game;
	} catch (cause) {
		game.close();
		throw new Error("Couldn’t open Minecraft. Allow pop-ups and site storage, then try again.", { cause });
	}
}

export function consumeGameAuth(handoff: LaunchHandoff, storage?: Pick<Storage, "getItem" | "removeItem">, now = Date.now()): MinecraftAuthInfo {
	if (handoff.settings.accountMode === "offline") return createOfflineProfile(handoff.settings.offlineName ?? "");
	const source = storage ?? window.sessionStorage;
	const key = sessionPrefix + handoff.session;
	const value = source.getItem(key);
	source.removeItem(key); // One use, including malformed or expired sessions.
	try {
		const payload = JSON.parse(value ?? "null");
		const auth = payload?.auth;
		if (!Number.isFinite(payload?.createdAt) || now - payload.createdAt > sessionLifetime || payload.createdAt > now + 30000
			|| typeof auth?.playerName !== "string" || offlineNameError(auth.playerName)
			|| typeof auth.uuid !== "string" || !/^[a-f0-9]{32}$/i.test(auth.uuid.replaceAll("-", ""))
			|| typeof auth.accessToken !== "string" || !auth.accessToken || auth.userType !== "msa" || auth.offline) throw new Error();
		return { playerName: auth.playerName, uuid: auth.uuid, accessToken: auth.accessToken, userType: "msa" };
	} catch {
		throw new Error("Your Microsoft session expired or could not be transferred. Close this window and press Play again.");
	}
}

export function returnToLauncher(): void {
	window.close();
	// Directly visited game pages may not be script-closable.
	if (!window.closed) location.replace(new URL("./", location.href).href + location.search);
}
