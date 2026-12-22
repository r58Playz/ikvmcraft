// Idle pthread worker trimming.
//
// emscripten returns an exited pthread's Web Worker to PThread.unusedWorkers and never terminates it, and .NET's
// replacement (ui-thread.ts returnWorkerToPool) keeps that. So the page holds as many workers as its PEAK thread count,
// for the rest of the session. Each one is a whole V8 isolate: an 8 MiB thread stack, its own copy of the function table
// (~450 k entries, ~7 MiB of V8 trusted + heap space), and every JIT module instance the exited pthread made. An idle
// worker never runs a V8 GC (it allocates nothing), so the modules those instances reference -- superseded ones included
// -- are never freed by V8 either (a NativeModule dies only after every isolate that made a WebAssembly.Module for it
// collects that object). 26.4.1 on 2026-12-20 held 12 such workers beside 36 live pthreads.
//
// This terminates a returned worker once it has been idle for `idleMs` while more than `maxIdle` workers sit in the pool,
// the way emscripten's terminateAllThreads does (worker.terminate(), dropped from unusedWorkers). An idle worker runs no
// pthread: cleanupThread has already returned it, so nothing in the runtime refers to it. A later pthread_create takes a
// kept or pre-allocated worker; .NET's getNewWorker tops the pool up when it runs low (pthreadPoolUnusedSize).
//
// Knobs (URL): wj.DOTNET_IDLE_WORKERS=<max idle kept, -1 = off>, wj.DOTNET_IDLE_WORKER_MS=<ms idle before termination>.

type PThreadWorker = Worker & { info?: any; __idleSince?: number };

export function installIdleWorkerTrim(PThread: any, maxIdle: number, idleMs: number): void {
	if (!PThread || !(maxIdle >= 0) || typeof PThread.returnWorkerToPool !== "function") return;
	const original = PThread.returnWorkerToPool;
	const stats = { returned: 0, terminated: 0 };
	(globalThis as any).__idleWorkerTrim = { maxIdle, idleMs, stats };
	let timer: any = 0;

	const trim = () => {
		timer = 0;
		const pool: PThreadWorker[] = PThread.unusedWorkers;
		const now = performance.now();
		let next = Infinity;
		// Oldest-returned first: .NET's getNewWorker hands out pool[0] first, so trimming from the front would race it for
		// the same workers. Walk returned workers only (fresh pre-allocated ones carry no JIT state).
		for (let i = 0; i < pool.length && pool.length > maxIdle; ) {
			const w = pool[i];
			if (w.__idleSince === undefined) { i++; continue; }
			const idle = now - w.__idleSince;
			if (idle < idleMs) { next = Math.min(next, idleMs - idle); i++; continue; }
			pool.splice(i, 1);
			try { w.terminate(); } catch { }
			w.onmessage = () => { };
			stats.terminated++;
			console.log(`[idle-workers] terminated dotnet-worker-${w.info?.workerNumber ?? "?"} (last: ${w.info?.threadName ?? "?"}), idle ${(idle / 1000).toFixed(1)} s; pool ${pool.length}, live ${Object.keys(PThread.pthreads || {}).length}, terminated ${stats.terminated}`);
		}
		if (next !== Infinity && pool.length > maxIdle) timer = setTimeout(trim, next + 50);
	};

	PThread.returnWorkerToPool = (worker: PThreadWorker) => {
		const r = original(worker);
		stats.returned++;
		worker.__idleSince = performance.now();
		if (!timer) timer = setTimeout(trim, idleMs + 50);
		return r;
	};
	// a worker handed out again is no longer idle
	const getNewWorker = PThread.getNewWorker;
	if (typeof getNewWorker === "function") {
		PThread.getNewWorker = (...a: any[]) => {
			const w = getNewWorker.apply(PThread, a);
			if (w) delete (w as PThreadWorker).__idleSince;
			return w;
		};
	}
	console.log(`[idle-workers] trimming idle pthread workers beyond ${maxIdle} after ${idleMs} ms idle`);
}
