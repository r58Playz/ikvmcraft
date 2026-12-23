// node transform.mjs WWW OUT [CLASSES.json] -- what the app changes of the classes it loads: without CLASSES their names, one a line; with it those of
// the classes in it ({name: Base64}), changed, as it has them. The app does it, as for the game, run with no page (browser.mjs). WWW is what it is served from.
import { readFileSync, writeFileSync } from "node:fs";
const [, , , out, given] = process.argv;
const { APP, done, exit, start } = await import("./browser.mjs");

const { Prebuild } = await start();
if (!given) writeFileSync(out, await done(Prebuild.Transformed()));
else {
	const classes = Object.entries(JSON.parse(readFileSync(given, "utf8")));
	for (const at of classes) at[1] = await done(Prebuild.Transform(APP, at[0], new Uint8Array(Buffer.from(at[1], "base64"))));
	writeFileSync(out, JSON.stringify(Object.fromEntries(classes)));
}
exit(0);
