// The origin private file system for a page that has none: Chromium refuses navigator.storage.getDirectory() to a file:// page and gives
// it IndexedDB. One worker has the tree in memory and the files' bytes in 128 KiB blocks in the database; what the page sees are handles
// with as much of the File System API as the front end and emscripten's OPFS backend use. loader/coop/storage.lib.js talks to the worker
// itself (its open, read, write, ... on a port of its own, see port()), so the game reads and writes as it does with OPFS.
//
// Nothing here may name anything outside of its function: pack.mjs puts both into the page, and the page sends them to its workers.

// ---- the worker
function fileStoreWorker() {
	const BLOCK = 1 << 17, COMMIT_AFTER = 250, UNCOMMITTED = 64 << 20, ROOT = 1;
	const done = (request) => new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
	const fail = (name, message) => { throw new DOMException(message, name); };

	// id -> { id, parent, name, directory, data, size, mtime }. `data` names the blocks: replacing a file's content gives it another. A file
	// without a parent (0) is one that is being written, or was removed while it was open; what is left of them goes at the next start.
	const nodes = new Map();
	const children = new Map();     // directory id -> Map(name -> node)
	const opened = new Map();       // node id -> how many have it open
	let next = ROOT + 1, db;

	// ---- what the database does not have yet; it all gets there in one transaction, every COMMIT_AFTER ms
	const blocks = new Map();       // data -> Map(index -> { bytes, length }): bytes may be longer than what is in the file
	const changed = new Set(), gone = new Set(), dropped = new Map();   // nodes, ids of nodes, data -> the first block that goes
	let uncommitted = 0, timer = 0, committing = Promise.resolve(), broken = null;

	function commit() {
		clearTimeout(timer);
		timer = 0;
		if (!changed.size && !gone.size && !dropped.size && !blocks.size) return committing;
		const tx = db.transaction(["nodes", "blocks"], "readwrite", { durability: "relaxed" });
		const n = tx.objectStore("nodes"), b = tx.objectStore("blocks");
		for (const [data, from] of dropped) b.delete(IDBKeyRange.bound([data, from], [data, Infinity]));
		for (const id of gone) n.delete(id);
		for (const node of changed) if (nodes.has(node.id)) n.put(node);
		// put() copies the bytes. A read that is asked for after this waits for the transaction.
		for (const [data, map] of blocks) for (const [i, { bytes, length }] of map) b.put(bytes.subarray(0, length).slice(), [data, i]);
		for (const c of [dropped, gone, changed, blocks]) c.clear();
		uncommitted = 0;
		return committing = new Promise((resolve) => {
			tx.oncomplete = () => resolve();
			tx.onabort = () => { broken ??= tx.error ?? new DOMException("the browser took the transaction back", "AbortError"); resolve(); };
		});
	}
	const touch = (node) => { if (node) changed.add(node); timer ||= setTimeout(commit, COMMIT_AFTER); };

	// ---- the bytes of a file
	async function block(data, i) {
		const known = blocks.get(data)?.get(i);
		if (known) return known;
		if (i >= (dropped.get(data) ?? Infinity)) return null;
		const bytes = await done(db.transaction("blocks").objectStore("blocks").get([data, i]));
		return bytes ? { bytes, length: bytes.length } : null;
	}
	async function read(node, pos, len) {
		const n = Math.max(0, Math.min(len, node.size - pos)), out = new Uint8Array(n);
		if (!n) return out;
		const first = Math.floor(pos / BLOCK), last = Math.floor((pos + n - 1) / BLOCK), mine = blocks.get(node.data);
		const asked = [];
		for (let i = first; i <= last; i++) asked.push(mine?.get(i) ?? block(node.data, i));
		for (let i = first; i <= last; i++) {
			const b = await asked[i - first];
			if (!b) continue;       // a hole
			const at = i * BLOCK - pos, from = Math.max(0, -at), to = Math.min(b.length, n - at);
			if (to > from) out.set(b.bytes.subarray(from, to), at + from);
		}
		return out;
	}
	async function write(node, pos, data) {
		if (broken) throw broken;
		for (let done = 0; done < data.length;) {
			const i = Math.floor((pos + done) / BLOCK), at = pos + done - i * BLOCK, n = Math.min(BLOCK - at, data.length - done), end = at + n;
			// what the block has beside this
			const old = at === 0 && i * BLOCK + end >= node.size ? null : await block(node.data, i);
			let b = old && blocks.get(node.data)?.get(i) === old ? old : null;
			if (!b || b.bytes.length < end) {
				const bytes = new Uint8Array(Math.max(end, old ? Math.min(BLOCK, 2 * Math.max(old.length, end)) : 0));
				if (old) bytes.set(old.bytes.subarray(0, old.length));
				uncommitted += bytes.length - (b?.bytes.length ?? 0);
				b = { bytes, length: old?.length ?? 0 };
				if (!blocks.has(node.data)) blocks.set(node.data, new Map());
				blocks.get(node.data).set(i, b);
			}
			b.bytes.set(data.subarray(done, done + n), at);
			b.length = Math.max(b.length, end);
			done += n;
		}
		node.size = Math.max(node.size, pos + data.length);
		node.mtime = Date.now();
		touch(node);
		if (uncommitted > UNCOMMITTED) await commit();
	}
	async function truncate(node, size) {
		if (size < node.size) {
			const cut = Math.floor(size / BLOCK), rest = size - cut * BLOCK, kept = rest ? await block(node.data, cut) : null;
			drop(node.data, cut);
			if (kept) {
				const bytes = kept.bytes.slice(0, Math.min(rest, kept.length));
				if (!blocks.has(node.data)) blocks.set(node.data, new Map());
				blocks.get(node.data).set(cut, { bytes, length: bytes.length });
			}
		}
		node.size = size;
		node.mtime = Date.now();
		touch(node);
	}
	function drop(data, from = 0) {
		const map = blocks.get(data);
		if (map) for (const i of [...map.keys()]) if (i >= from) map.delete(i);
		if (map && !map.size) blocks.delete(data);
		dropped.set(data, Math.min(from, dropped.get(data) ?? Infinity));
	}

	// ---- the tree
	const add = (parent, name, directory) => {
		const node = { id: next++, parent, name, directory, data: 0, size: 0, mtime: Date.now() };
		if (!directory) node.data = next++;
		nodes.set(node.id, node);
		if (directory) children.set(node.id, new Map());
		if (parent) children.get(parent).set(name, node);
		touch(node);
		return node;
	};
	const get = (id) => nodes.get(id) ?? fail("NotFoundError", "The file is gone.");
	const inside = (id) => children.get(id) ?? fail("NotFoundError", "The directory is gone.");
	const forget = (node) => { nodes.delete(node.id); children.delete(node.id); changed.delete(node); gone.add(node.id); if (node.data) drop(node.data); touch(); };
	const close = (node) => {
		const n = opened.get(node.id) - 1;
		if (n) { opened.set(node.id, n); return; }
		opened.delete(node.id);
		if (!node.parent && nodes.get(node.id) === node) forget(node);
	};
	const unlink = (node) => {
		children.get(node.parent)?.delete(node.name);
		if (node.directory) for (const c of [...children.get(node.id).values()]) unlink(c);
		if (opened.has(node.id)) { node.parent = 0; touch(node); } else forget(node);
	};
	const info = (node) => ({ id: node.id, kind: node.directory ? "directory" : "file", name: node.name });

	// ---- one after the other, in the order asked, whoever asks: a write is finished before the read that follows it begins
	const jobs = [];
	let working = false;
	async function work() {
		if (working) return;
		working = true;
		while (jobs.length) await jobs.shift()();
		working = false;
	}

	// one process, or one of its users: `open` is its table of open files, by a key it chose
	function serve(port, open) {
		const forks = new Map();
		const ops = {
			// what storage.lib.js asks of a worker that has OPFS's access handles
			open(m) { const node = get(m.file.node); opened.set(node.id, (opened.get(node.id) ?? 0) + 1); open.set(m.key, node); return { unsafe: true, size: node.size }; },
			close(m) { const node = open.get(m.key); open.delete(m.key); close(node); },
			async read(m) { const b = await read(open.get(m.key), m.pos, m.len); return { data: b.buffer, n: b.length }; },
			write: (m) => write(open.get(m.key), m.pos, new Uint8Array(m.data)),
			size: (m) => open.get(m.key).size,
			truncate: (m) => truncate(open.get(m.key), m.size),
			async flush() { await commit(); if (broken) throw broken; },
			sync: () => commit(),
			fork(m) { for (const node of open.values()) opened.set(node.id, opened.get(node.id) + 1); serve(m.port, new Map(open)); forks.set(m.pid, m.port); },
			ended(m) { forks.get(m.pid)?.end(); forks.delete(m.pid); },
			// for handles
			connect(m) { serve(m.port, new Map()); },
			child(m) {
				const node = inside(m.node).get(m.name);
				if (node && node.directory !== m.directory) fail("TypeMismatchError", `${m.name} is of the other kind.`);
				if (!node && !m.create) fail("NotFoundError", `There is no ${m.name}.`);
				if (!node && (!m.name || m.name === "." || m.name === ".." || m.name.includes("/"))) throw new TypeError("Name is not allowed.");
				return info(node ?? add(m.node, m.name, m.directory));
			},
			list: (m) => [...inside(m.node).values()].map(info),
			remove(m) {
				const node = inside(m.node).get(m.name) ?? fail("NotFoundError", `There is no ${m.name}.`);
				if (node.directory && !m.recursive && children.get(node.id).size) fail("InvalidModificationError", `${m.name} is not empty.`);
				unlink(node);
			},
			// the names from a directory down to something in it, or null
			path(m) {
				const names = [];
				for (let node = get(m.of); node.id !== m.node; node = nodes.get(node.parent)) { if (!node.parent) return null; names.unshift(node.name); }
				return names;
			},
			move(m) {
				const node = get(m.node), to = inside(m.to), old = to.get(m.name);
				for (let d = m.to; d; d = nodes.get(d).parent) if (d === node.id) fail("InvalidModificationError", "A directory cannot be moved into itself.");
				if (old === node) return;
				if (old) unlink(old);
				children.get(node.parent)?.delete(node.name);
				Object.assign(node, { parent: m.to, name: m.name });
				to.set(m.name, node);
				touch(node);
			},
			stat(m) { const { size, mtime } = get(m.node); return { size, mtime }; },
			slice: (m) => read(get(m.node), m.pos, m.len),
			// a file's next content: `key` is open on it until it is given to the file or closed
			async draft(m) {
				const from = m.keep ? get(m.keep) : null, node = add(0, "", false);
				opened.set(node.id, 1);
				open.set(m.key, node);
				for (let at = 0; from && at < from.size; at += 1 << 23) await write(node, at, await read(from, at, 1 << 23));
			},
			adopt(m) {
				const node = open.get(m.key), file = get(m.node), old = file.data;
				Object.assign(file, { data: node.data, size: node.size, mtime: Date.now() });
				node.data = 0;
				open.delete(m.key);
				close(node);
				drop(old);
				touch(file);
			},
		};
		port.end = () => { port.onmessage = null; for (const node of open.values()) close(node); open.clear(); for (const p of forks.values()) p.end(); };
		port.onmessage = ({ data: m }) => {
			jobs.push(async () => {
				let r, error;
				try { r = await ops[m.op](m); } catch (e) { error = `${e.name}: ${e.message}`; }
				const bytes = r?.data ?? r?.buffer;
				port.postMessage({ id: m.id, r, error }, bytes ? [bytes] : []);
			});
			void work();
		};
	}

	async function start() {
		// the tree is in this worker's memory, so there can be one: another page, or this one's predecessor for another moment
		await new Promise((resolve, reject) => {
			const t = setTimeout(() => reject(new DOMException("The files are in use by another tab.", "NoModificationAllowedError")), 5000);
			navigator.locks.request("ikvmcraft-files", () => { clearTimeout(t); resolve(); return new Promise(() => { }); }).catch(reject);
		});
		const request = indexedDB.open("ikvmcraft-files", 1);
		request.onupgradeneeded = () => {
			request.result.createObjectStore("nodes", { keyPath: "id" });
			request.result.createObjectStore("blocks");
		};
		db = await done(request);
		const all = await done(db.transaction("nodes").objectStore("nodes").getAll());
		for (const node of all) {
			nodes.set(node.id, node);
			if (node.directory) children.set(node.id, new Map());
			next = Math.max(next, node.id + 1, node.data + 1);
		}
		if (!nodes.has(ROOT)) {
			const root = { id: ROOT, parent: 0, name: "", directory: true, data: 0, size: 0, mtime: Date.now() };
			nodes.set(ROOT, root);
			children.set(ROOT, new Map());
			touch(root);
		}
		for (const node of all) {
			if (node.id === ROOT) continue;
			if (children.has(node.parent)) children.get(node.parent).set(node.name, node); else forget(node);
		}
	}

	working = true;     // until it has the files
	serve(globalThis, new Map());
	start().then(() => { working = false; void work(); }, (e) => {
		globalThis.postMessage({ failed: `${e.name}: ${e.message}` });
		globalThis.close();
	});
}

// ---- the page's side, and a worker's: `connection` is the store's worker or a port to it
function fileStoreClient(connection) {
	const replies = new Map();
	let seq = 0, failed = null;
	const error = (text) => {
		const [, name, message] = /^(\w+): ([^]*)$/.exec(text);
		return name === "TypeError" ? new TypeError(message) : new DOMException(message, name);
	};
	const fail = (text) => { failed = text; for (const { reject } of replies.values()) reject(error(text)); replies.clear(); };
	connection.onmessage = ({ data: { id, r, error: e, failed: f } }) => {
		if (f) return fail(f);
		const { resolve, reject } = replies.get(id);
		replies.delete(id);
		if (e) reject(error(e)); else resolve(r);
	};
	connection.onerror = (e) => fail(`UnknownError: the file store: ${e.message}`);
	const ask = (op, m = {}, transfer = []) => new Promise((resolve, reject) => {
		if (failed) return reject(error(failed));
		replies.set(++seq, { resolve, reject });
		connection.postMessage({ ...m, op, id: seq }, transfer);
	});
	// A handle that was sent somewhere arrives as its fields: revive() makes it a handle again.
	const revive = (h) => h.kind === "directory" ? new StoredDirectory(h.node, h.name) : new StoredFile(h.node, h.name);

	class Handle {
		constructor(node, name, kind) { Object.assign(this, { node, name, kind }); }
		async isSameEntry(other) { return other?.node === this.node; }
		async move(to, name) {
			if (typeof to === "string") throw new DOMException("move() needs the directory.", "NotSupportedError");
			await ask("move", { node: this.node, to: to.node, name: name ?? this.name });
			this.name = name ?? this.name;
		}
		async queryPermission() { return "granted"; }
		async requestPermission() { return "granted"; }
	}

	class StoredDirectory extends Handle {
		constructor(id, name) { super(id, name, "directory"); }
		async getDirectoryHandle(name, { create = false } = {}) { return new StoredDirectory((await ask("child", { node: this.node, name, create, directory: true })).id, name); }
		async getFileHandle(name, { create = false } = {}) { return new StoredFile((await ask("child", { node: this.node, name, create, directory: false })).id, name); }
		async removeEntry(name, { recursive = false } = {}) { await ask("remove", { node: this.node, name, recursive }); }
		resolve(of) { return ask("path", { node: this.node, of: of.node }); }
		async *entries() { for (const { id, name, kind } of await ask("list", { node: this.node })) yield [name, kind === "directory" ? new StoredDirectory(id, name) : new StoredFile(id, name)]; }
		async *keys() { for await (const [name] of this.entries()) yield name; }
		async *values() { for await (const [, handle] of this.entries()) yield handle; }
		[Symbol.asyncIterator]() { return this.entries(); }
	}

	class StoredFile extends Handle {
		constructor(id, name) { super(id, name, "file"); }
		async getFile() { const { size, mtime } = await ask("stat", { node: this.node }); return new Content(this.node, 0, size, this.name, mtime); }
		async createWritable({ keepExistingData = false } = {}) {
			const key = `draft ${++seq}`, id = this.node;
			await ask("draft", { key, keep: keepExistingData ? id : 0 });
			let pos = 0;
			return new Writable({
				async write(chunk) {
					const m = chunk?.type && !(chunk instanceof Blob) ? chunk : { type: "write", data: chunk };
					if (m.type === "seek") { pos = m.position; return; }
					if (m.type === "truncate") { await ask("truncate", { key, size: m.size }); pos = Math.min(pos, m.size); return; }
					pos = m.position ?? pos;
					const d = m.data;
					// a copy: the caller has its buffer back when write() returns
					const bytes = typeof d === "string" ? new TextEncoder().encode(d) : d instanceof ArrayBuffer ? new Uint8Array(d.slice(0))
						: ArrayBuffer.isView(d) ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength).slice() : new Uint8Array(await d.arrayBuffer());
					const n = bytes.length;
					await ask("write", { key, pos, data: bytes.buffer }, [bytes.buffer]);
					pos += n;
				},
				close: () => ask("adopt", { key, node: id }),
				abort: () => ask("close", { key }),
			});
		}
	}

	class Writable extends WritableStream {
		async write(chunk) {
			const w = this.getWriter();
			try { await w.write(chunk); } finally { w.releaseLock(); }
		}
		seek(position) { return this.write({ type: "seek", position }); }
		truncate(size) { return this.write({ type: "truncate", size }); }
	}

	// What getFile() gives: a File that is read when somebody reads it. It is no Blob, so an object URL needs the bytes.
	class Content {
		constructor(id, start, end, name, lastModified) { Object.assign(this, { id, start, end, name, lastModified, type: "" }); }
		get size() { return this.end - this.start; }
		slice(from = 0, to = this.size) {
			const at = (n) => Math.max(0, Math.min(this.size, n < 0 ? this.size + n : n)), a = at(from);
			return new Content(this.id, this.start + a, this.start + Math.max(a, at(to)), this.name, this.lastModified);
		}
		bytes() { return ask("slice", { node: this.id, pos: this.start, len: this.size }); }
		async arrayBuffer() { return (await this.bytes()).buffer; }
		async text() { return new TextDecoder().decode(await this.bytes()); }
		stream() {
			let at = 0;
			return new ReadableStream({
				pull: async (c) => {
					if (at < this.size) c.enqueue(await this.slice(at, at += 1 << 20).bytes());
					if (at >= this.size) c.close();
				},
			});
		}
	}

	return {
		root: async () => { await ask("list", { node: 1 }); return new StoredDirectory(1, ""); },
		revive,
		// for somebody else who speaks to the worker
		port() { const { port1, port2 } = new MessageChannel(); void ask("connect", { port: port1 }, [port1]); return port2; },
	};
}
