import { type FC, css } from "dreamland/core";
import { createStore } from "dreamland/util";
import "@fontsource-variable/dm-sans";
import "@fontsource-variable/space-grotesk";
import "./style.css";
import { Launcher } from "./Launcher";
import { isSupportedMinecraftRelease } from "./versions";
import type { LauncherSettings } from "./profile";
import { openGamePopup } from "./launchWindow";
import { graphicsPreference } from "./graphics";

export const settings = createStore<LauncherSettings>(
	{ version: "26.2", graphics: "auto", fabric: "0.19.5", loader: "vanilla", accountMode: "offline", offlineName: "Player" },
	{ ident: "tcmcraft-launcher-1", autosave: "auto", backing: "localstorage" },
);
// An old or manually edited preference must not leave the picker unusable.
settings.graphics = graphicsPreference(settings.graphics);
if (!isSupportedMinecraftRelease(settings.version)) settings.version = "26.2";
if (settings.loader !== "fabric" && settings.loader !== "vanilla") settings.loader = "vanilla";

function App(this: FC) {
	return <div class="app-shell"><Launcher settings={settings} play={auth => { openGamePopup(location.href, settings, auth); }} /></div>;
}
App.style = css`:scope { width: 100%; height: 100%; }`;

document.querySelector("#app")!.replaceWith(<App />);
