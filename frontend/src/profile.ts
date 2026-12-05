import type { MinecraftAuthInfo } from "./dotnet";
import type { LoaderKind } from "./versions";
import type { GraphicsPreference } from "./graphics";

export interface LauncherSettings {
	version: string;
	graphics: GraphicsPreference;
	fabric: string;
	loader: LoaderKind;
	accountMode: "offline" | "microsoft";
	offlineName: string;
}

export function offlineNameError(name: string): string {
	if (!name.trim()) return "Enter a player name to get started.";
	if (!/^[A-Za-z0-9_]{3,16}$/.test(name.trim())) {
		return "Use 3–16 letters, numbers, or underscores.";
	}
	return "";
}

/**
 * A local, unauthenticated session. Never borrow a Microsoft profile's UUID or
 * token: the loader generates Java's standard OfflinePlayer:<name> UUID when
 * uuid is empty, so the same name keeps its single-player inventory.
 */
export function createOfflineProfile(name: string): MinecraftAuthInfo {
	const error = offlineNameError(name);
	if (error) throw new Error(error);
	return {
		playerName: name.trim(),
		uuid: "",
		accessToken: "0",
		userType: "legacy",
		offline: true,
	};
}
