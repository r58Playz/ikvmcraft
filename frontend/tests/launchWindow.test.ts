import { afterEach, describe, expect, it, vi } from "vitest";
import { consumeGameAuth, gameWindowUrl, openGamePopup, popupWindowFeatures, readLaunchHandoff } from "../src/launchWindow";
import type { LauncherSettings } from "../src/profile";

const settings: LauncherSettings = {
	version: "1.8.9", graphics: "auto", loader: "vanilla", fabric: "0.19.5", accountMode: "offline", offlineName: "Alex_42",
};
const session = "58e3deaf-c8b2-4457-a02f-62c7d2fcff11";
const microsoft = { playerName: "OnlineMiner", uuid: "0123456789abcdef0123456789abcdef", accessToken: "PRIVATE-TOKEN", userType: "msa" };
afterEach(() => vi.unstubAllGlobals());

describe("game popup handoff", () => {
	it("keeps the Pages repository path, selected version, offline name and Wisp configuration", () => {
		const url = new URL(gameWindowUrl("https://example.github.io/tcmcraft/?wisp=wss%3A%2F%2Fproxy.example%2F", settings));
		expect(url.origin).toBe("https://example.github.io");
		expect(url.pathname).toBe("/tcmcraft/game.html");
		expect(url.searchParams.get("wisp")).toBe("wss://proxy.example/");
		expect(url.searchParams.has("name")).toBe(false);
		expect(readLaunchHandoff(url.hash)).toEqual({ settings });
	});
	it("never puts Microsoft credentials in a URL", () => {
		const url = gameWindowUrl("https://example.github.io/tcmcraft/", { ...settings, ...microsoft, accountMode: "microsoft" }, session);
		expect(url).not.toMatch(/PRIVATE|OnlineMiner|0123456789abcdef|Alex_42/);
		expect(readLaunchHandoff(new URL(url).hash)).toEqual({ settings: { ...settings, accountMode: "microsoft", offlineName: undefined }, session });
	});
	it("normalizes 1.0.0 and forces Vanilla on the receiving side", () => {
		const url = new URL(gameWindowUrl("https://example.github.io/tcmcraft/", { ...settings, version: "1.0.0", loader: "fabric" }));
		expect(readLaunchHandoff(url.hash)?.settings).toMatchObject({ version: "1.0", loader: "vanilla" });
	});
	it("rejects an invalid offline name before opening anything", () => {
		expect(() => gameWindowUrl("https://example.github.io/tcmcraft/", { ...settings, offlineName: "bad name" })).toThrow("3–16");
	});
	it.each([
		"#tcmcraft=launch&version=../1.0&loader=vanilla&mode=offline&name=Player",
		"#tcmcraft=launch&version=1.0&loader=forge&mode=offline&name=Player",
		"#tcmcraft=launch&version=1.0&loader=vanilla&mode=offline&name=bad%20name",
		"#tcmcraft=launch&version=1.0&loader=vanilla&fabric=../bad&mode=offline&name=Player",
		"#tcmcraft=launch&version=1.0&loader=vanilla&mode=unknown&name=Player",
		"#tcmcraft=launch&version=1.0&loader=vanilla&mode=microsoft&session=not-a-session",
		"#unrelated",
	])("rejects malformed handoff %s", hash => {
		expect(readLaunchHandoff(hash)).toBeNull();
	});
	it("creates a custom offline identity without reading any Microsoft storage", () => {
		const storage = { getItem: vi.fn(), removeItem: vi.fn() };
		expect(consumeGameAuth({ settings }, storage)).toEqual({ playerName: "Alex_42", uuid: "", accessToken: "0", userType: "legacy", offline: true });
		expect(storage.getItem).not.toHaveBeenCalled();
	});
	it("consumes a Microsoft session exactly once", () => {
		const items = new Map([[`tcmcraft-game-auth:${session}`, JSON.stringify({ auth: microsoft, createdAt: 1000 })]]);
		const storage = { getItem: (key: string) => items.get(key) ?? null, removeItem: (key: string) => { items.delete(key); } };
		const handoff = { settings: { ...settings, accountMode: "microsoft" as const }, session };
		expect(consumeGameAuth(handoff, storage, 2000)).toEqual(microsoft);
		expect(items.size).toBe(0);
		expect(() => consumeGameAuth(handoff, storage, 2000)).toThrow("session expired");
	});
	it.each(["invalid json", JSON.stringify({ auth: microsoft, createdAt: 0 }), JSON.stringify({ auth: { ...microsoft, uuid: "invalid" }, createdAt: 999000 })])("rejects expired or malformed Microsoft sessions", value => {
		const storage = { getItem: () => value, removeItem: vi.fn() };
		expect(() => consumeGameAuth({ settings: { ...settings, accountMode: "microsoft" }, session }, storage, 1000000)).toThrow("session expired");
		expect(storage.removeItem).toHaveBeenCalled();
	});
});

describe("screen-filling popup", () => {
	it("requests a popup sized and positioned to the available display", () => {
		expect(popupWindowFeatures({ availWidth: 1920, availHeight: 1040, availLeft: -1920, availTop: 0 })).toBe("popup=yes,fullscreen=yes,resizable=yes,scrollbars=no,width=1920,height=1040,left=-1920,top=0");
	});
	it("reports popup blocking instead of replacing or embedding the launcher", () => {
		const open = vi.fn(() => null);
		vi.stubGlobal("window", { open, screen: { availWidth: 1280, availHeight: 720 } });
		expect(() => openGamePopup("https://example.github.io/tcmcraft/", settings, { playerName: "Alex_42", uuid: "", accessToken: "0", userType: "legacy", offline: true })).toThrow("Allow pop-ups");
		expect(open).toHaveBeenCalledWith("about:blank", "_blank", expect.stringContaining("popup=yes"));
	});
	it("stores Microsoft credentials only in the popup, then severs its opener and navigates", () => {
		const game = { opener: {}, sessionStorage: { setItem: vi.fn() }, document: { title: "", documentElement: { style: { background: "" } } }, location: { replace: vi.fn() }, focus: vi.fn(), close: vi.fn() };
		vi.stubGlobal("crypto", { randomUUID: () => session });
		vi.stubGlobal("window", { open: vi.fn(() => game), screen: { availWidth: 1920, availHeight: 1080 } });
		openGamePopup("https://example.github.io/tcmcraft/", { ...settings, accountMode: "microsoft" }, microsoft);
		expect(game.opener).toBeNull();
		expect(game.sessionStorage.setItem).toHaveBeenCalledWith(`tcmcraft-game-auth:${session}`, expect.stringContaining("PRIVATE-TOKEN"));
		expect(game.location.replace).toHaveBeenCalledWith(expect.stringContaining("/tcmcraft/game.html#"));
		expect(game.location.replace.mock.calls[0]![0]).not.toMatch(/PRIVATE|OnlineMiner/);
	});
});
