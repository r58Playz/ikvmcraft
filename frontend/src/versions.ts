// Shared release catalogue and launch-profile helpers. Keep this module free
// of browser/runtime imports so validation is also usable in tests.

export const MIN_SUPPORTED_VERSION = "1.0";
export const FIRST_FABRIC_VERSION = "1.13";

export interface MinecraftVersionInfo {
	id: string;
	type: string;
	time?: string;
	url?: string;
}

export interface ParsedMinecraftVersion {
	major: number;
	minor: number;
	patch: number;
}

// Bundled fallback used when the metadata services are unreachable (offline,
// Wisp down, ...). Newest first, releases only, down to 1.0.0.
export const FALLBACK_MINECRAFT_VERSIONS: readonly string[] = [
	"26.3",
	"26.2",
	"26.1.2",
	"26.1.1",
	"26.1",
	"1.21.11",
	"1.21.10",
	"1.21.9",
	"1.21.8",
	"1.21.7",
	"1.21.6",
	"1.21.5",
	"1.21.4",
	"1.21.3",
	"1.21.2",
	"1.21.1",
	"1.21",
	"1.20.6",
	"1.20.5",
	"1.20.4",
	"1.20.3",
	"1.20.2",
	"1.20.1",
	"1.20",
	"1.19.4",
	"1.19.3",
	"1.19.2",
	"1.19.1",
	"1.19",
	"1.18.2",
	"1.18.1",
	"1.18",
	"1.17.1",
	"1.17",
	"1.16.5",
	"1.16.4",
	"1.16.3",
	"1.16.2",
	"1.16.1",
	"1.16",
	"1.15.2",
	"1.15.1",
	"1.15",
	"1.14.4",
	"1.14.3",
	"1.14.2",
	"1.14.1",
	"1.14",
	"1.13.2",
	"1.13.1",
	"1.13",
	"1.12.2",
	"1.12.1",
	"1.12",
	"1.11.2",
	"1.11.1",
	"1.11",
	"1.10.2",
	"1.10.1",
	"1.10",
	"1.9.4",
	"1.9.3",
	"1.9.2",
	"1.9.1",
	"1.9",
	"1.8.9",
	"1.8.8",
	"1.8.7",
	"1.8.6",
	"1.8.5",
	"1.8.4",
	"1.8.3",
	"1.8.2",
	"1.8.1",
	"1.8",
	"1.7.10",
	"1.7.9",
	"1.7.8",
	"1.7.7",
	"1.7.6",
	"1.7.5",
	"1.7.4",
	"1.7.3",
	"1.7.2",
	"1.6.4",
	"1.6.2",
	"1.6.1",
	"1.5.2",
	"1.5.1",
	"1.4.7",
	"1.4.6",
	"1.4.5",
	"1.4.4",
	"1.4.2",
	"1.3.2",
	"1.3.1",
	"1.2.5",
	"1.2.4",
	"1.2.3",
	"1.2.2",
	"1.2.1",
	"1.1",
	"1.0"
];

export const FALLBACK_FABRIC_LOADERS: readonly string[] = [
	"0.19.5", "0.18.4", "0.17.3", "0.16.14", "0.16.9", "0.15.11",
];

// Mojang calls the initial Java release "1.0", not "1.0.0". Accept the
// familiar alias at the boundary but always use the canonical metadata id.
export function normalizeMinecraftVersion(id: string): string {
	const normalized = id.trim();
	return normalized === "1.0.0" ? "1.0" : normalized;
}

export function parseMinecraftVersion(id: string): ParsedMinecraftVersion | null {
	const match = /^(\d+)\.(\d+)(?:\.(\d+))?$/.exec(normalizeMinecraftVersion(id));
	if (match === null) return null;
	return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3] ?? 0) };
}

export function isSupportedMinecraftRelease(id: string): boolean {
	const parsed = parseMinecraftVersion(id);
	return parsed !== null && (parsed.major > 1 || (parsed.major === 1 && parsed.minor >= 0));
}

export function isLegacyMinecraftVersion(id: string): boolean {
	const parsed = parseMinecraftVersion(id);
	return parsed !== null && parsed.major === 1 && parsed.minor < 13;
}

// Fabric availability is checked against metadata when installing; this only
// excludes the legacy releases for which the bundled Fabric integration cannot
// work. Legacy Fabric is a different project and is not included.
export function isFabricSupportedFor(id: string): boolean {
	return isSupportedMinecraftRelease(id) && !isLegacyMinecraftVersion(id);
}

export interface VersionTier {
	fabric: boolean;
	experimental: boolean;
	label: string;
	note: string;
}

export function versionTier(id: string): VersionTier {
	if (isLegacyMinecraftVersion(id)) {
		return {
			fabric: false,
			experimental: true,
			label: "Vanilla · legacy",
			note: "Uses the experimental LWJGL2 compatibility bridge. Vanilla only; legacy mods and some game features may not work.",
		};
	}
	return {
		fabric: true,
		experimental: false,
		label: "Fabric",
		note: "Play Vanilla or add Fabric mods. Loader availability depends on the selected release.",
	};
}

export function fabricVersionIdFor(mcVersion: string, loaderVersion: string): string {
	return `${mcVersion}-fabric-${loaderVersion}`;
}

export function parseFabricVersionId(id: string): { mcVersion: string; loaderVersion: string } | null {
	const at = id.indexOf("-fabric-");
	if (at <= 0) {
		return null;
	}
	return {
		mcVersion: id.slice(0, at),
		loaderVersion: id.slice(at + "-fabric-".length),
	};
}

export type LoaderKind = "vanilla" | "fabric";

export function launchVersionId(mcVersion: string, loader: LoaderKind, fabricVersion: string): string {
	const version = normalizeMinecraftVersion(mcVersion);
	return loader === "fabric" && isFabricSupportedFor(version)
		? fabricVersionIdFor(version, fabricVersion) : version;
}
