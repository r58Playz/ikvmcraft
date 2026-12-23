// OPFS for coop threads. A sync access handle exists only in a dedicated worker, and with coop threads all wasm runs on the
// main thread, so the handles live in one plain worker (no wasm, no shared memory) and this file is what the rest of
// libwasmfs_opfs.js sees of them. Directory and file handles stay here: they work on the main thread, and a file handle is
// posted to the worker to be opened.
//
//   A READ is answered from a block cache where it can be, because a read that goes to the worker waits for the event loop,
//   which has its turn only between two slices of whatever else is running. The cache is coherent: every open of a file by
//   this process comes through here.
//   A WRITE is posted and not waited for. The worker takes messages in order, so whoever looks at the file afterwards sees
//   it; an error is reported by the file's next flush or close, as a kernel's page cache does.
#if JSPI && PTHREADS
addToLibrary({
  $CoopStorage__deps: ["$Coop", "$wasmfsOPFSFileHandles", "$wasmfsOPFSAccessHandles", "emscripten_proxy_finish"],
  $CoopStorage: {
    BLOCK: 1 << 17,
    CACHE: 96 << 20,
    UNWRITTEN: 32 << 20,      // posted and unanswered bytes past which a writer waits

    worker: null,
    seq: 0,
    replies: new Map(),       // by message id
    unsafe: undefined,        // whether handles can be shared ('readwrite-unsafe'); the first open finds out
    files: new Map(),         // open files, by "directory entry" (see same()): { handles, blocks }
    lru: new Map(),           // block key -> [file, index], oldest first
    unwritten: 0,
    waiters: [],              // writers waiting for `unwritten` to go down
    opening: null,            // the last open: see same()
    stats: { reads: 0, readBytes: 0, misses: 0, missBytes: 0, writes: 0, writeBytes: 0 },

    // ---- the worker's side: evaluated there, so it may name nothing outside itself
    main() {
      const open = new Map();
      let unsafe;
      const create = async (file) => {
        if (unsafe === undefined) {
          // a browser that knows `mode` reads it
          let read = false;
          try { (await file.createSyncAccessHandle({ get mode() { read = true; return "readwrite-unsafe"; } })).close(); } catch (e) { if (e.name === "TypeError") read = false; }
          unsafe = read;
        }
        return file.createSyncAccessHandle(unsafe ? { mode: "readwrite-unsafe" } : undefined);
      };
      const ops = {
        async open(m) { const h = await create(m.file); open.set(m.key, h); return { unsafe, size: h.getSize() }; },
        close(m) { const h = open.get(m.key); open.delete(m.key); h.close(); },
        // up to `len` bytes at `pos`, short at the end of the file
        read(m) { const b = new Uint8Array(m.len), n = open.get(m.key).read(b, { at: m.pos }); return { data: b.buffer, n }; },
        write(m) { const b = new Uint8Array(m.data), n = open.get(m.key).write(b, { at: m.pos }); if (n !== b.length) throw new Error("short write"); },
        size(m) { return open.get(m.key).getSize(); },
        truncate(m) { open.get(m.key).truncate(m.size); },
        flush(m) { open.get(m.key).flush(); },
      };
      onmessage = async ({ data: m }) => {
        let r, error;
        // no await between two messages unless the operation has one of its own: they take effect in the order sent
        try { r = ops[m.op](m); if (r instanceof Promise) r = await r; } catch (e) { error = e.name + ": " + e.message; }
        postMessage({ id: m.id, r, error }, r?.data ? [r.data] : []);
      };
    },

    send(m, transfer, then) {
      if (!CoopStorage.worker) {
        CoopStorage.worker = new Worker(URL.createObjectURL(new Blob([`(${CoopStorage.source ?? CoopStorage.main.toString().replace(/^main/, "function")})()`], { type: "text/javascript" })), { name: "storage" });
        CoopStorage.worker.onmessage = ({ data }) => {
          const f = CoopStorage.replies.get(data.id);
          CoopStorage.replies.delete(data.id);
          f(data.r, data.error);
        };
        CoopStorage.worker.onerror = (e) => err("[storage] " + e.message);
      }
      m.id = ++CoopStorage.seq;
      CoopStorage.replies.set(m.id, then);
      CoopStorage.worker.postMessage(m, transfer);
    },

    // ---- the block cache
    drop(file) {
      for (const i of file.blocks.keys()) CoopStorage.lru.delete(file.id + ":" + i);
      file.blocks.clear();
    },
    put(file, i, bytes) {
      const S = CoopStorage, k = file.id + ":" + i;
      file.blocks.set(i, bytes);
      S.lru.delete(k);
      S.lru.set(k, [file, i]);
      while (S.lru.size * S.BLOCK > S.CACHE) {
        const [old, [f, j]] = S.lru.entries().next().value;
        S.lru.delete(old);
        f.blocks.delete(j);
      }
    },
    // copies what is asked for out of cached blocks; -1 if one is missing. A block shorter than BLOCK ends the file.
    copy(file, buf, len, pos) {
      const S = CoopStorage;
      let n = 0;
      while (n < len) {
        const i = Math.floor((pos + n) / S.BLOCK), at = pos + n - i * S.BLOCK, b = file.blocks.get(i);
        if (!b) return -1;
        if (at >= b.length) break;
        const part = b.subarray(at, Math.min(b.length, at + len - n));
        HEAPU8.set(part, buf + n);
        n += part.length;
        const k = file.id + ":" + i, e = S.lru.get(k);
        S.lru.delete(k);
        S.lru.set(k, e);
        if (b.length < S.BLOCK) break;
      }
      return n;
    },

    // Two handles of one file share its cached blocks. isSameEntry is asynchronous, as opening is, so opens take turns.
    async same(handle) {
      for (const f of CoopStorage.files.values()) if (f.name === handle.name && await f.handle.isSameEntry(handle)) return f;
      return null;
    },

    open(fileID) {
      const S = CoopStorage, p = Promise.resolve(S.opening).then(() => S.openNext(wasmfsOPFSFileHandles.get(fileID)));
      S.opening = p.catch(() => {});
      return p;
    },
    async openNext(handle) {
      const S = CoopStorage, key = ++S.seq;
      const r = await new Promise((resolve, reject) => S.send({ op: "open", key, file: handle }, [], (r, e) => e ? reject(e) : resolve(r)));
      S.unsafe = r.unsafe;
      const f = await S.same(handle) ?? { id: key, name: handle.name, handle, blocks: new Map(), handles: 0, writes: 0 };
      f.handles++;
      S.files.set(f.id, f);
      return wasmfsOPFSAccessHandles.allocate({ key, file: f, error: null });
    },
    openError(e) {
      e = String(e);
      if (e.startsWith("InvalidStateError") || e.startsWith("NoModificationAllowedError")) return -{{{ cDefs.EACCES }}};
      err("[storage] open: " + e);
      return -{{{ cDefs.EIO }}};
    },
  },

  coop_storage_read__deps: ["$CoopStorage"],
  coop_storage_read__sig: "iipidp",
  coop_storage_read: (access, buf, len, pos, op) => {
    const S = CoopStorage, a = wasmfsOPFSAccessHandles.get(access), file = a.file;
    S.stats.reads++;
    S.stats.readBytes += len;
    len >>>= 0;
    let n = S.copy(file, buf, len, pos);
    if (n >= 0) {
      {{{ makeSetValue('op', 4, 'n', 'i32') }}};
      return 1;
    }
    const first = Math.floor(pos / S.BLOCK), last = Math.floor((pos + len - 1) / S.BLOCK), count = last - first + 1;
    S.stats.misses++;
    S.stats.missBytes += count * S.BLOCK;
    const writes = file.writes;
    S.send({ op: "read", key: a.key, len: count * S.BLOCK, pos: first * S.BLOCK }, [], (r, e) => {
      if (e) { err("[storage] read: " + e); Coop.finish(op, -{{{ cDefs.EIO }}}); return; }
      const data = new Uint8Array(r.data, 0, r.n), at = pos - first * S.BLOCK, part = data.subarray(at, at + len);
      HEAPU8.set(part, buf);
      // a write posted since then is not in these blocks
      if (file.handles && file.writes === writes)
        for (let i = 0; i < count && i * S.BLOCK <= r.n; i++) S.put(file, first + i, data.slice(i * S.BLOCK, (i + 1) * S.BLOCK));
      Coop.finish(op, part.length);
    });
    return 0;
  },

  coop_storage_write__deps: ["$CoopStorage"],
  coop_storage_write__sig: "iipidp",
  coop_storage_write: (access, buf, len, pos, op) => {
    const S = CoopStorage, a = wasmfsOPFSAccessHandles.get(access), file = a.file;
    len >>>= 0;
    S.stats.writes++;
    S.stats.writeBytes += len;
    file.writes++;
    // Cached blocks inside the file are written through. One that ends it is dropped: the file may grow past it.
    for (let i = Math.floor(pos / S.BLOCK); i * S.BLOCK < pos + len; i++) {
      const b = file.blocks.get(i), at = Math.max(0, pos - i * S.BLOCK), from = i * S.BLOCK + at - pos;
      if (b && b.length === S.BLOCK) b.set(HEAPU8.subarray(buf + from, buf + Math.min(len, from + S.BLOCK - at)), at);
    }
    for (const [i, b] of file.blocks) if (b.length < S.BLOCK) { file.blocks.delete(i); S.lru.delete(file.id + ":" + i); }
    const data = HEAPU8.slice(buf, buf + len).buffer;
    S.unwritten += len;
    S.send({ op: "write", key: a.key, data, pos }, [data], (r, e) => {
      S.unwritten -= len;
      if (e) { err("[storage] write: " + e); a.error = e; S.drop(file); }
      while (S.waiters.length && S.unwritten < S.UNWRITTEN) S.waiters.shift()();
    });
    {{{ makeSetValue('op', 4, 'len', 'i32') }}};
    if (S.unwritten < S.UNWRITTEN) return 1;
    S.waiters.push(() => Coop.finish(op, len));
    return 0;
  },

  // ---- libwasmfs_opfs.js's, for handles that are elsewhere
  _wasmfs_opfs_open_access__deps: ["$CoopStorage"],
  _wasmfs_opfs_open_access: async (ctx, fileID, accessIDPtr) => {
    let id;
    try { id = await CoopStorage.open(fileID); } catch (e) { id = CoopStorage.openError(e); }
    {{{ makeSetValue('accessIDPtr', 0, 'id', 'i32') }}};
    _emscripten_proxy_finish(ctx);
  },
  // for reading only: -1 (WasmFS then reads a Blob) where a handle would lock the file for everybody else
  _wasmfs_opfs_open_shared_access__deps: ["$CoopStorage"],
  _wasmfs_opfs_open_shared_access: async (ctx, fileID, accessIDPtr) => {
    let id = -1;
    if (CoopStorage.unsafe !== false) {
      try { id = await CoopStorage.open(fileID); } catch (e) { CoopStorage.openError(e); }
      if (id >= 0 && !CoopStorage.unsafe) {
        const a = wasmfsOPFSAccessHandles.get(id);
        await new Promise((resolve) => CoopStorage.send({ op: "close", key: a.key }, [], resolve));
        if (!--a.file.handles) { CoopStorage.drop(a.file); CoopStorage.files.delete(a.file.id); }
        wasmfsOPFSAccessHandles.free(id);
        id = -1;
      }
    }
    {{{ makeSetValue('accessIDPtr', 0, 'id', 'i32') }}};
    _emscripten_proxy_finish(ctx);
  },
  _wasmfs_opfs_close_access__deps: ["$CoopStorage"],
  _wasmfs_opfs_close_access: (ctx, accessID, errPtr) => {
    const S = CoopStorage, a = wasmfsOPFSAccessHandles.get(accessID);
    wasmfsOPFSAccessHandles.free(accessID);
    S.send({ op: "close", key: a.key }, [], (r, e) => {
      if (e || a.error) {{{ makeSetValue('errPtr', 0, '-' + cDefs.EIO, 'i32') }}};
      // the blocks of a file nobody has open could go stale: another handle on it may be anybody's
      if (!--a.file.handles) { S.drop(a.file); S.files.delete(a.file.id); }
      _emscripten_proxy_finish(ctx);
    });
  },
  _wasmfs_opfs_get_size_access__deps: ["$CoopStorage"],
  _wasmfs_opfs_get_size_access: (ctx, accessID, sizePtr) => {
    CoopStorage.send({ op: "size", key: wasmfsOPFSAccessHandles.get(accessID).key }, [], (r, e) => {
      const size = e ? -{{{ cDefs.EIO }}} : r;
      {{{ makeSetValue('sizePtr', 0, 'size', 'i64') }}};
      _emscripten_proxy_finish(ctx);
    });
  },
  _wasmfs_opfs_set_size_access__i53abi: true,
  _wasmfs_opfs_set_size_access__deps: ["$CoopStorage"],
  _wasmfs_opfs_set_size_access: (ctx, accessID, size, errPtr) => {
    const a = wasmfsOPFSAccessHandles.get(accessID);
    a.file.writes++;
    CoopStorage.drop(a.file);
    CoopStorage.send({ op: "truncate", key: a.key, size }, [], (r, e) => {
      if (e) {{{ makeSetValue('errPtr', 0, '-' + cDefs.EIO, 'i32') }}};
      _emscripten_proxy_finish(ctx);
    });
  },
  _wasmfs_opfs_flush_access__deps: ["$CoopStorage"],
  _wasmfs_opfs_flush_access: (ctx, accessID, errPtr) => {
    const a = wasmfsOPFSAccessHandles.get(accessID);
    CoopStorage.send({ op: "flush", key: a.key }, [], (r, e) => {
      if (e || a.error) {{{ makeSetValue('errPtr', 0, '-' + cDefs.EIO, 'i32') }}};
      a.error = null;
      _emscripten_proxy_finish(ctx);
    });
  },
});
#endif
