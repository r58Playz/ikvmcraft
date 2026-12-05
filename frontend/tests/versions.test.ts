import { describe, expect, it } from "vitest";
import {
	FALLBACK_MINECRAFT_VERSIONS, normalizeMinecraftVersion, parseMinecraftVersion,
	isSupportedMinecraftRelease, isLegacyMinecraftVersion, isFabricSupportedFor,
	launchVersionId, parseFabricVersionId,
} from "../src/versions";
import { createOfflineProfile, offlineNameError } from "../src/profile";
import { legacyAssetCopies, legacyCompatibility, usesLegacyEntryPoint } from "../src/compatibility";

describe("release catalogue", () => {
	it("includes canonical release 1.0 and accepts its familiar alias", () => {
		expect(FALLBACK_MINECRAFT_VERSIONS).toContain("1.0");
		expect(normalizeMinecraftVersion(" 1.0.0 ")).toBe("1.0");
		expect(parseMinecraftVersion("1.0.0")).toEqual({ major: 1, minor: 0, patch: 0 });
	});
	it.each(["1.0", "1.5.2", "1.8.9", "1.12.2"])("selects the legacy Vanilla path for %s", id => {
		expect(isLegacyMinecraftVersion(id)).toBe(true);
		expect(isFabricSupportedFor(id)).toBe(false);
		expect(launchVersionId(id, "fabric", "0.19.5")).toBe(id);
	});
	it.each(["1.13", "1.16.5", "1.21.11", "26.2"])("keeps the modern launch paths for %s", id => {
		expect(isLegacyMinecraftVersion(id)).toBe(false);
		expect(isFabricSupportedFor(id)).toBe(true);
		expect(launchVersionId(id, "vanilla", "0.19.5")).toBe(id);
		expect(launchVersionId(id, "fabric", "0.19.5")).toBe(`${id}-fabric-0.19.5`);
	});
	it.each(["b1.7.3", "rd-132211", "25w31a", "../1.0", "1.12.2-forge", "0.9"])("doesn't advertise unsupported id %s", id => {
		expect(isSupportedMinecraftRelease(id)).toBe(false);
	});
	it("round-trips a Fabric install id without confusing patch versions", () => {
		expect(parseFabricVersionId("1.20.1-fabric-0.19.5")).toEqual({ mcVersion: "1.20.1", loaderVersion: "0.19.5" });
		expect(parseFabricVersionId("1.0")).toBeNull();
	});
	it("uses the applet-free entry point only before 1.6", () => {
		expect(usesLegacyEntryPoint("1.0")).toBe(true);
		expect(usesLegacyEntryPoint("1.5.2")).toBe(true);
		expect(usesLegacyEntryPoint("1.6.4")).toBe(false);
		expect(legacyCompatibility("1.12.2")).toEqual({ tcmcraftLegacy: true, tcmcraftLegacyLaunch: false });
	});
});

describe("unauthenticated local profiles", () => {
	it("needs only a name and never carries a Microsoft token or UUID", () => {
		expect(createOfflineProfile(" Alex_42 ")).toEqual({
			playerName: "Alex_42", uuid: "", accessToken: "0", userType: "legacy", offline: true,
		});
	});
	it.each(["", "ab", "a name", "<script>", "averylongplayername", "خطأ"])("rejects invalid player name %s", name => {
		expect(offlineNameError(name)).not.toBe("");
		expect(() => createOfflineProfile(name)).toThrow();
	});
	it.each(["Player", "a_b", "0123456789abcdef"])("accepts valid player name %s", name => {
		expect(offlineNameError(name)).toBe("");
	});
});

describe("legacy named assets", () => {
	const hash = "a".repeat(40);
	it("materializes both the virtual tree and resources/ for pre-1.6 sounds", () => {
		expect(legacyAssetCopies({ objects: { "sound/click.ogg": { hash, size: 12 } } }, "pre-1.6", "ikvmcraft").map(x => x.destination)).toEqual([
			"ikvmcraft/assets/virtual/pre-1.6/sound/click.ogg", "minecraft/resources/sound/click.ogg",
		]);
	});
	it("respects the virtual flag in 1.6's index", () => {
		expect(legacyAssetCopies({ virtual: true, objects: { "icons/icon_16x16.png": { hash } } }, "legacy", "ikvmcraft")[0].destination)
			.toBe("ikvmcraft/assets/virtual/legacy/icons/icon_16x16.png");
	});
	it("doesn't duplicate modern content-addressed assets", () => {
		expect(legacyAssetCopies({ objects: { "minecraft/sounds/a.ogg": { hash } } }, "1.21", "ikvmcraft")).toEqual([]);
	});
	it.each(["../secret", "/absolute", "a/../../b", "a\\b", "a//b"])("rejects unsafe named path %s", name => {
		expect(() => legacyAssetCopies({ virtual: true, objects: { [name]: { hash } } }, "legacy", "ikvmcraft")).toThrow("Unsafe asset path");
	});
});
