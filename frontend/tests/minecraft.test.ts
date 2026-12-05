import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
vi.mock("../src/net", () => ({ client: { fetch: (...args: Parameters<typeof fetch>) => fetch(...args) } }));
vi.mock("../src/dotnet/log", () => ({ console_debug: () => {} }));
import { downloadFabricMinecraftVersionToOpfs, isMinecraftVersionDownloaded, listInstalledVersions } from "../src/minecraft";

// Minimal OPFS implementation, using actual Blob/File bytes and WebCrypto.
class MemoryFile {
	kind = "file";
	bytes = new Uint8Array();
	constructor(public name: string) {}
	async getFile() { return new File([this.bytes], this.name); }
	async createWritable() {
		return {
			write: async (data: Blob | string | ArrayBuffer) => { this.bytes = new Uint8Array(await new Blob([data]).arrayBuffer()); },
			close: async () => {}, abort: async () => {},
		};
	}
}
class MemoryDirectory {
	kind = "directory";
	children = new Map<string, MemoryDirectory | MemoryFile>();
	constructor(public name = "root") {}
	async getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<MemoryDirectory> {
		const found = this.children.get(name);
		if (found instanceof MemoryDirectory) return found;
		if (options?.create) { const dir = new MemoryDirectory(name); this.children.set(name, dir); return dir; }
		throw new DOMException("Missing directory", "NotFoundError");
	}
	async getFileHandle(name: string, options?: { create?: boolean }): Promise<MemoryFile> {
		const found = this.children.get(name);
		if (found instanceof MemoryFile) return found;
		if (options?.create) { const file = new MemoryFile(name); this.children.set(name, file); return file; }
		throw new DOMException("Missing file", "NotFoundError");
	}
	async removeEntry(name: string) {
		if (!this.children.delete(name)) throw new DOMException("Missing entry", "NotFoundError");
	}
	async *[Symbol.asyncIterator]() { yield* this.children; }
}
const emptyJar = new Uint8Array(22);
emptyJar.set([0x50, 0x4b, 0x05, 0x06]);
const hash = (bytes: Uint8Array) => createHash("sha1").update(bytes).digest("hex");
const sound = new TextEncoder().encode("test sound data");
const soundHash = hash(sound);
const base = "https://launcher.test/";
const options = {
	prismMetaBaseUrl: `${base}meta/`, mojangVersionManifestUrl: `${base}mojang/index.json`,
	resourceBaseUrl: `${base}resources/`, libraryBaseUrl: `${base}libraries/`,
};
let root: MemoryDirectory;
let requests: string[];
let responses: Map<string, string | Uint8Array>;
function json(path: string, object: unknown) { responses.set(path, JSON.stringify(object)); }
async function file(path: string) {
	const parts = path.split("/"); let directory = root;
	for (const name of parts.slice(0, -1)) directory = await directory.getDirectoryHandle(name);
	return directory.getFileHandle(parts.at(-1)!);
}
function fixture(version: string, virtual = false) {
	json("/meta/net.minecraft/index.json", { versions: [{ version, type: "release" }] });
	json(`/meta/net.minecraft/${version}.json`, {
		version, mainClass: version === "1.0" ? undefined : "net.minecraft.client.main.Main",
		minecraftArguments: "--username ${auth_player_name}",
		requires: [{ uid: virtual ? "org.lwjgl" : "org.lwjgl3", suggests: "test" }],
		mainJar: { downloads: { artifact: { url: `${base}client.jar`, size: emptyJar.length, sha1: hash(emptyJar) } } },
		assetIndex: { id: virtual ? "pre-1.6" : version, url: `${base}index.json` },
	});
	json(`/meta/${virtual ? "org.lwjgl" : "org.lwjgl3"}/test.json`, {
		libraries: [{ name: "net.java.jinput:jinput:2.0.5", downloads: { artifact: { path: "jinput.jar", url: `${base}jinput.jar`, size: emptyJar.length } } }],
	});
	json("/mojang/index.json", { versions: [] });
	json("/index.json", { virtual, objects: { "sound/click.ogg": { hash: soundHash, size: sound.length } } });
	responses.set("/client.jar", emptyJar); responses.set("/jinput.jar", emptyJar);
	responses.set(`/resources/${soundHash.slice(0, 2)}/${soundHash}`, sound);
}

beforeEach(() => {
	root = new MemoryDirectory(); requests = []; responses = new Map();
	vi.stubGlobal("navigator", { storage: { getDirectory: async () => root } });
	vi.stubGlobal("location", new URL(base));
	vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
		const path = new URL(input, base).pathname;
		requests.push(path);
		const response = responses.get(path);
		return response === undefined ? new Response("not found", { status: 404 }) : new Response(response);
	}));
	vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("install/verify pipeline", () => {
	it("installs 1.0.0 as canonical 1.0 with required LWJGL libraries and named legacy assets", async () => {
		fixture("1.0", true);
		const result = await downloadFabricMinecraftVersionToOpfs("1.0.0", { ...options, useFabric: true });
		expect(result.version).toBe("1.0"); expect(result.loaderVersion).toBe("vanilla");
		expect(result.libraryCount).toBe(1);
		expect(await (await file("minecraft/resources/sound/click.ogg")).getFile().then(f => f.text())).toBe("test sound data");
		expect(await file("ikvmcraft/assets/virtual/pre-1.6/sound/click.ogg")).toBeDefined();
		const manifest = JSON.parse(await (await file("ikvmcraft/versions/1.0/version.json")).getFile().then(f => f.text()));
		expect(manifest.mainClass).toBe("net.minecraft.client.Minecraft");
		expect(manifest.tcmcraftLegacyLaunch).toBe(true);
		expect(requests.some(path => path.includes("fabric"))).toBe(false);
		expect(requests.some(path => path.includes("mojang"))).toBe(false);
		expect(await listInstalledVersions()).toEqual(["1.0"]);
	});
	it("verifies an installed game without any network request", async () => {
		fixture("1.0", true);
		await downloadFabricMinecraftVersionToOpfs("1.0", { ...options, useFabric: false });
		requests.length = 0; responses.clear();
		expect(await isMinecraftVersionDownloaded("1.0", { verification: "sha1" })).toBe(true);
		expect(requests).toEqual([]);
	});
	it("doesn't call a missing named asset a complete install", async () => {
		fixture("1.0", true);
		await downloadFabricMinecraftVersionToOpfs("1.0", { ...options, useFabric: false });
		const resources = await (await root.getDirectoryHandle("minecraft")).getDirectoryHandle("resources");
		(await resources.getDirectoryHandle("sound")).children.delete("click.ogg");
		expect(await isMinecraftVersionDownloaded("1.0", { verification: "size" })).toBe(false);
	});
	it("uses the plain version id for modern Vanilla installs too", async () => {
		fixture("1.16.5");
		const result = await downloadFabricMinecraftVersionToOpfs("1.16.5", { ...options, useFabric: false });
		expect(result.version).toBe("1.16.5");
		expect(await isMinecraftVersionDownloaded(result.version, { verification: "size" })).toBe(true);
		expect(requests.some(path => path.includes("fabric"))).toBe(false);
	});
	it("returns a real Fabric id and verifies the merged install locally", async () => {
		fixture("1.16.5");
		json("/meta/net.fabricmc.fabric-loader/0.19.5.json", { mainClass: "net.fabricmc.loader.impl.launch.knot.KnotClient", libraries: [] });
		json("/meta/net.fabricmc.intermediary/1.16.5.json", { libraries: [] });
		const result = await downloadFabricMinecraftVersionToOpfs("1.16.5", { ...options, loaderVersion: "0.19.5" });
		expect(result.version).toBe("1.16.5-fabric-0.19.5");
		requests.length = 0;
		expect(await isMinecraftVersionDownloaded(result.version, { verification: "size" })).toBe(true);
		expect(requests).toEqual([]);
	});
	it("reports unavailable Fabric instead of silently discarding the mod loader", async () => {
		fixture("1.16.5");
		await expect(downloadFabricMinecraftVersionToOpfs("1.16.5", { ...options, loaderVersion: "0.19.5" })).rejects.toThrow("Choose Vanilla");
		expect(await listInstalledVersions()).toEqual(["1.16.5"]);
	});
	it("doesn't list partial installs", async () => {
		const versions = await (await root.getDirectoryHandle("ikvmcraft", { create: true })).getDirectoryHandle("versions", { create: true });
		await versions.getDirectoryHandle("1.0", { create: true });
		expect(await listInstalledVersions()).toEqual([]);
	});
	it("migrates complete pre-redesign installs using only local verification", async () => {
		fixture("1.16.5");
		await downloadFabricMinecraftVersionToOpfs("1.16.5", { ...options, useFabric: false });
		const directory = await (await (await root.getDirectoryHandle("ikvmcraft")).getDirectoryHandle("versions")).getDirectoryHandle("1.16.5");
		await directory.removeEntry("installed.json");
		requests.length = 0; responses.clear();
		expect(await listInstalledVersions()).toEqual(["1.16.5"]);
		expect(requests).toEqual([]);
	});
	it("rejects corrupted asset bytes and never publishes a partial install", async () => {
		fixture("1.0", true);
		responses.set(`/resources/${soundHash.slice(0, 2)}/${soundHash}`, new Uint8Array(sound.length));
		await expect(downloadFabricMinecraftVersionToOpfs("1.0", { ...options, useFabric: false })).rejects.toThrow("SHA-1 mismatch");
		expect(requests.filter(path => path.startsWith("/resources/"))).toHaveLength(4);
		expect(await listInstalledVersions()).toEqual([]);
	}, 10_000);
	it("rejects unsafe version paths before touching storage or the network", async () => {
		await expect(downloadFabricMinecraftVersionToOpfs("../1.0", { ...options, useFabric: false })).rejects.toThrow("Invalid minecraft version");
		expect(requests).toEqual([]); expect(root.children.size).toBe(0);
	});
	it("re-downloads corrupted files instead of trusting a directory marker", async () => {
		fixture("1.0", true);
		await downloadFabricMinecraftVersionToOpfs("1.0", { ...options, useFabric: false });
		(await file("ikvmcraft/versions/1.0/client.jar")).bytes = new Uint8Array([0]);
		expect(await isMinecraftVersionDownloaded("1.0", { verification: "size" })).toBe(false);
		await downloadFabricMinecraftVersionToOpfs("1.0", { ...options, useFabric: false });
		expect(await isMinecraftVersionDownloaded("1.0", { verification: "sha1" })).toBe(true);
	});
});
