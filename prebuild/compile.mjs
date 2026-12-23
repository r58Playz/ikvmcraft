// node compile.mjs WWW NAMES [IMAGE...] > LOG -- the code of methods, made by the app's own JIT in the app itself, which this runs with no page (browser.mjs).
//
// WWW is what the app is served from. NAMES has a method a line (mono's interp-prebuild.inc), IMAGE is a class image they can be of, after those it
// refers to. LOG has their code, for codeimage.py. It fits the app it was made in, and the settings the page starts it with (settings.ts).
import { readFileSync } from "node:fs";
const [, , , names, ...images] = process.argv;
const { done, exit, start } = await import("./browser.mjs");

const say = (...what) => console.error("[prebuild]", ...what);
const { Prebuild, assemblies } = await start({ code_image: 12 });
for (const image of images) await done(Prebuild.Load(readFileSync(image)));
const file = readFileSync(names); // or what a start called (loader/PreparedMethods.cs), to see what of it the JIT refuses
const list = (file.toString("latin1", 0, 4) === "WJRP" ? await done(Prebuild.Names(file, assemblies)) : file.toString()).split("\n").filter(Boolean);
const compiling = performance.now();
const [counts, ...refused] = (await done(Prebuild.Compile(list))).split("\n").filter(Boolean);
const [made, absent] = counts.split(" ");
say(`${made} of ${list.length} compiled in ${Math.round(performance.now() - compiling)} ms, ${absent} are not in this build, ${refused.length} refused`);
const why = {};
for (const line of refused) (why[line.split("\t")[0]] ??= []).push(line.split("\t").slice(1).join(" "));
for (const [reason, of] of Object.entries(why).sort((a, b) => b[1].length - a[1].length)) say(`${String(of.length).padStart(5)} ${reason}, as ${of[0].slice(0, 160)}`);
await new Promise((done) => setTimeout(done, 500)); // what threads printed last
exit(0);
