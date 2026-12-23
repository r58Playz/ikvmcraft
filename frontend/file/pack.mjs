// node file/pack.mjs [DIST] [OUT] [--single]   (make file)
//
// Makes the coop build in DIST (frontend/dist) something to open without a server: OUT/index.html (dist-file/) with the app's files in
// OUT/files/*.js, or with --single all of it in the one HTML file. boot.js and store.js are what stands in for the server.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { parseAst } from "vite";

const HERE = dirname(fileURLToPath(import.meta.url)), PART = 12 << 20;
const single = process.argv.includes("--single");
const [dist = join(HERE, "../dist"), out = join(HERE, "../dist-file")] = process.argv.slice(2).filter((a) => !a.startsWith("--")).map((a) => resolve(a));
const text = (path) => readFileSync(join(dist, path), "utf8");

const dotnet = text("_framework/dotnet.js");
if (!/coopThreads/.test(dotnet)) throw new Error(`${dist} has no coopThreads in _framework/dotnet.js: make it with COOP=true, a page without a server has no SharedArrayBuffer`);

// ---- what goes in: not what an earlier build left in _framework, nor the pieces of what split-resources.py split
const split = existsSync(join(dist, "_framework/split-resources.json")) ? JSON.parse(text("_framework/split-resources.json")) : {};
const contents = new Map();
const wanted = (name) => dotnet.includes(name) || name === "dotnet.js" || name === "split-resources.js";
for (const entry of readdirSync(dist, { recursive: true, withFileTypes: true })) {
	if (!entry.isFile()) continue;
	const path = join(entry.parentPath, entry.name).slice(dist.length + 1).replaceAll("\\", "/");
	if (path === "index.html" || path === "_headers" || path.startsWith("_framework/") && !wanted(entry.name)) continue;
	contents.set(path, readFileSync(join(dist, path)));
}
for (const [name, { size, parts }] of Object.entries(split)) {
	if (!wanted(name)) continue;
	const whole = Buffer.concat(Array.from({ length: parts }, (_, i) => readFileSync(join(dist, "_framework", name + i))));
	if (whole.length !== size) throw new Error(`${name}: ${whole.length} bytes in its parts, not ${size}`);
	contents.set("_framework/" + name, whole);
}
contents.set("_framework/split-resources.json", Buffer.from("{}"));

// ---- modules: an import statement gets a placeholder for boot.js to fill in, import() and import.meta.url become boot.js's
const imports = new Map();
for (const [path, bytes] of contents) {
	if (!/\.m?js$/.test(path) || path.startsWith("image/")) continue;
	const code = bytes.toString(), edits = [], found = new Set();
	const visit = (node) => {
		if (!node || typeof node !== "object") return;
		if (Array.isArray(node)) return node.forEach(visit);
		if (/^(Import|ExportNamed|ExportAll)Declaration$/.test(node.type) && node.source) {
			const target = new URL(node.source.value, "file:///" + path).pathname.slice(1);
			if (!contents.has(target)) throw new Error(`${path} imports ${node.source.value}, which is not there`);
			found.add(target);
			edits.push([node.source.start, node.source.end, `"fileapp:${target}"`]);
		} else if (node.type === "ImportExpression") {
			edits.push([node.start, node.start + "import".length, "fileApp.import"], [node.source.end, node.source.end, `, ${JSON.stringify(path)}`]);
		} else if (node.type === "MemberExpression" && node.object.type === "MetaProperty" && node.object.meta.name === "import" && node.property.name === "url") {
			edits.push([node.start, node.end, `fileApp.url(${JSON.stringify(path)})`]);
		}
		for (const key in node) if (key !== "type") visit(node[key]);
	};
	visit(parseAst(code));
	let made = "", at = 0;
	for (const [start, end, by] of edits.sort((a, b) => a[0] - b[0])) { made += code.slice(at, start) + by; at = end; }
	contents.set(path, Buffer.from(made + code.slice(at)));
	if (found.size) imports.set(path, [...found]);
}
const circular = (path, above) => above.includes(path) ? [...above, path] : (imports.get(path) ?? []).map((p) => circular(p, [...above, path])).find(Boolean);
for (const path of imports.keys()) if (circular(path, [])) throw new Error(`modules that import each other cannot be blobs: ${circular(path, []).join(" -> ")}`);

// ---- one stream, in pieces
const files = {}, chunks = [];
let at = 0;
for (const [path, bytes] of contents) {
	const packed = gzipSync(bytes, { level: 9 }), use = packed.length < bytes.length * 0.95;
	files[path] = { at, size: bytes.length, ...(use && { packed: packed.length }), ...(imports.has(path) && { imports: imports.get(path) }) };
	chunks.push(use ? packed : bytes);
	at += chunks.at(-1).length;
}
const stream = Buffer.concat(chunks), parts = [];
for (let i = 0; i < stream.length; i += PART) parts.push(stream.subarray(i, i + PART).toString("base64"));

// ---- the page
const inline = (name) => readFileSync(join(HERE, name), "utf8").replaceAll("</script", "<\\/script");
let html = text("index.html");
const [tag, entry] = /<script type="module"[^>]*src="\/([^"]+)"[^>]*><\/script>/.exec(html) ?? [];
if (!entry) throw new Error("index.html has no module script");
html = html.replace(tag, "");
html = html.replace(/<link rel="stylesheet"[^>]*href="\/([^"]+)"[^>]*>/g, (_, path) => `<style>\n${contents.get(path)}</style>`);
html = html.replace(/href="\/([^"]+\.svg)"/g, (_, path) => `href="data:image/svg+xml;base64,${contents.get(path).toString("base64")}"`);
const start = `<script>\n${inline("store.js")}\n${inline("boot.js")}\nfileAppStart(${JSON.stringify({ part: PART, files })}, { worker: fileStoreWorker, client: fileStoreClient }, ${JSON.stringify(entry)});\n</script>\n`;
const data = single ? parts.map((p, i) => `<script type="text/plain" id="part${i}">${p}</script>\n`) : [];

// OUT may be anybody's directory: only what an earlier run made there goes
const partsDir = join(out, "files");
if (existsSync(partsDir)) for (const name of readdirSync(partsDir)) if (/^\d+\.js$/.test(name)) rmSync(join(partsDir, name));
mkdirSync(single ? out : partsDir, { recursive: true });
const [head, tail] = [html.slice(0, html.lastIndexOf("</body>")), html.slice(html.lastIndexOf("</body>"))];
writeFileSync(join(out, "index.html"), [head, ...data, start, tail].join(""));
if (!single) parts.forEach((p, i) => writeFileSync(join(partsDir, `${i}.js`), `fileAppPart(${i}, "${p}");\n`));
console.log(`${out}: ${contents.size} files, ${(stream.length / 1048576).toFixed(0)} MiB packed, ${parts.length} parts${single ? " in index.html" : ""}`);
