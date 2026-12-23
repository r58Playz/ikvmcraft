// wink's main-thread runner and waits for coop threads (wink.c). A queue's jobs run as an activity of the UI thread, on the
// runner's own stack as before; what waits is parked by the scheduler.
#if JSPI && PTHREADS
addToLibrary({
  wink_js_kick__deps: ["$WINK", "$Coop"],
  wink_js_kick: (queue) => {
    (WINK.pending ||= new Set()).add(queue);
    if (WINK.running) return;
    WINK.running = true;
    (async () => {
      if (!WINK.stack) {
        const size = Module["winkRunnerStackSize"] || 16 * 1024 * 1024;
        WINK.stack = { top: (_malloc(size) + size) & ~15, size };
        WINK.stack.top >>>= 0;
      }
      try {
        while (WINK.pending.size) {
          const [q] = WINK.pending;
          WINK.pending.delete(q);
          await Coop.callOn(WINK.stack, "wink_main_run_queue", q);
        }
      } catch (e) {
        err("wink: main-thread runner failed: " + (e?.stack || e));
      } finally {
        WINK.running = false;
      }
    })();
  },

  coop_wink_wait__deps: ["$WINK", "$Coop"],
  coop_wink_wait__sig: "idp",
  coop_wink_wait: (ms, op) => {
    if (WINK.lost) return 1;
    let timer;
    const done = () => { if (done.over) return; done.over = true; clearTimeout(timer); Coop.finish(op, 0); };
    WINK.waiting.push(done);
    if (ms >= 0) timer = setTimeout(done, ms);
    return 0;
  },

  coop_wink_acquire_device__deps: ["$WINK", "$Coop", "$WebGPU", "emwgpuCreateDevice", "emwgpuCreateQueue"],
  coop_wink_acquire_device__sig: "ip",
  coop_wink_acquire_device: (op) => {
    (async () => {
      const given = Module["winkDevice"] || Module["preinitializedWebGPUDevice"];
      if (given) return WINK.adopt(given);
      const adapter = await navigator.gpu?.requestAdapter(Module["winkAdapterOptions"] || { powerPreference: "high-performance" });
      if (!adapter) throw new Error(navigator.gpu ? "no WebGPU adapter" : "navigator.gpu is unavailable");
      let desc = WINK.descriptor(adapter);
      desc = Module["winkDeviceDescriptor"]?.(adapter, desc) || desc;
      return WINK.adopt(await adapter.requestDevice(desc));
    })().then((d) => Coop.finish(op, d), (e) => { err("wink: requesting a WebGPU device failed: " + e); Coop.finish(op, 0); });
    return 0;
  },

  coop_wink_yield_frame__deps: ["$Coop"],
  coop_wink_yield_frame__sig: "iip",
  coop_wink_yield_frame: (frames, op) => {
    let left = frames, timer;
    const done = () => { if (done.over) return; done.over = true; clearTimeout(timer); Coop.finish(op, 0); };
    const tick = () => { if (--left <= 0) done(); else requestAnimationFrame(tick); };
    if (left > 0) requestAnimationFrame(tick); else setTimeout(done, 0);
    // a hidden tab has no animation frames
    timer = setTimeout(done, 1000);
    return 0;
  },
});
#endif
