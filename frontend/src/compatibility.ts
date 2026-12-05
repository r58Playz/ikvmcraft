import { isLegacyMinecraftVersion, parseMinecraftVersion } from "./versions";

export interface LegacyAssetIndex {
	objects: Record<string, { hash: string; size?: number }>;
	virtual?: boolean;
	map_to_resources?: boolean;
}

// Prism/Mojang's archived, content-addressed index, also used by Prism for 1.0.
export const PRE_16_ASSET_INDEX = {
	id: "pre-1.6",
	sha1: "3d8e55480977e32acd9844e545177e69a52f594b",
	size: 74091,
	url: "https://piston-meta.mojang.com/v1/packages/3d8e55480977e32acd9844e545177e69a52f594b/pre-1.6.json",
};

export function usesLegacyEntryPoint(version: string): boolean {
	const parsed = parseMinecraftVersion(version);
	return parsed !== null && parsed.major === 1 && parsed.minor < 6;
}

export function legacyCompatibility(version: string) {
	return {
		tcmcraftLegacy: isLegacyMinecraftVersion(version),
		tcmcraftLegacyLaunch: usesLegacyEntryPoint(version),
	};
}

export interface AssetCopy { source: string; destination: string; size?: number; hash: string }

// Older games read *named* files, not the content-addressed object store. Both
// download and verification must use the exact same layout. Never trust paths
// from an asset index to escape the game/asset directories.
export function legacyAssetCopies(index: LegacyAssetIndex, indexId: string, root: string): AssetCopy[] {
	const pre16 = indexId === "pre-1.6";
	const copies: AssetCopy[] = [];
	for (const [name, object] of Object.entries(index.objects)) {
		if (!name || name.includes("\\") || name.startsWith("/") || name.split("/").some(part => !part || part === "." || part === "..")) {
			throw new Error(`Unsafe asset path: '${name}'.`);
		}
		if (!/^[a-f0-9]{40}$/i.test(object.hash)) throw new Error(`Invalid asset hash '${object.hash}'.`);
		const hash = object.hash.toLowerCase();
		const source = `${root}/assets/objects/${hash.slice(0, 2)}/${hash}`;
		const add = (destination: string) => copies.push({ source, destination, hash, size: object.size });
		if (index.virtual || pre16) add(`${root}/assets/virtual/${indexId}/${name}`);
		if (index.map_to_resources || pre16) add(`minecraft/resources/${name}`);
	}
	return copies;
}
