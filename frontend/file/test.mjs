// node file/test.mjs   the page's half of boot.js with parts that load slowly and in any order, as from a disk that has not read them yet
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

const PART = 1000, FILES = 60, ROUNDS = 40;
let seed = 1;
const random = (n) => (seed = seed * 48271 % 2147483647) % n;
const boot = new Function(readFileSync(new URL("boot.js", import.meta.url), "utf8") + "\nreturn fileAppBoot;")();
globalThis.Worker = class { };
globalThis.location = { href: "file:///app/index.html" };
const nativeFetch = globalThis.fetch;

for (let round = 0; round < ROUNDS; round++) {
	const files = {}, contents = {}, chunks = [];
	let at = 0;
	for (let i = 0; i < FILES; i++) {
		const bytes = Buffer.from(Array.from({ length: 1 + random(600) }, () => 65 + random(4))), packed = i % 2 ? gzipSync(bytes) : null;
		files[`f${i}`] = { at, size: bytes.length, ...(packed && { packed: packed.length }) };
		contents[`f${i}`] = bytes;
		chunks.push(packed ?? bytes);
		at += chunks.at(-1).length;
	}
	const stream = Buffer.concat(chunks);
	let loads = 0;
	globalThis.fetch = nativeFetch;
	globalThis.document = {
		getElementById: () => null,
		createElement: () => ({ remove() { } }),
		head: { append(script) { loads++; const n = +/(\d+)\.js$/.exec(script.src)[1]; setTimeout(() => globalThis.fileAppPart(n, stream.subarray(n * PART, (n + 1) * PART).toString("base64")), random(30)); } },
	};
	boot({ files, part: PART }, {});
	const all = Promise.all(Object.keys(files).map(async (path) => {
		await new Promise((r) => setTimeout(r, random(40)));
		assert.deepEqual(Buffer.from(await (await fetch("/" + path)).arrayBuffer()), contents[path], path);
		return path;
	}));
	const got = await Promise.race([all, new Promise((r) => setTimeout(r, 2000))]);
	assert(got, `round ${round}: a file never came (${loads} loads of ${Math.ceil(stream.length / PART)} parts)`);
}
console.log(`ok: ${ROUNDS} rounds`);
process.exit(0);
