import { ensureCrossOriginIsolation } from "./isolation";

// Keep the launch fragment and popup's one-use session untouched until the
// service worker has reloaded this document with isolation on static hosts.
const state = await ensureCrossOriginIsolation();
if (state !== "reloading") {
	try {
		const { mountGame } = await import("./Game");
		mountGame();
	} catch (error) {
		const root = document.querySelector("#app")!;
		root.textContent = "Minecraft couldn’t start. Close this window and launch again.";
		console.error("Game window failed to load", error);
	}
}
