/* Test instrumentation only. Emscripten evaluates pre-js in each pthread as
 * well as the document. Playwright's addInitScript does not cover workers. */
if (typeof window === 'undefined' && typeof navigator !== 'undefined') {
    globalThis.__gpuAccesses = 0;
    globalThis.__workerGpuGuardInstalled = true;
    Object.defineProperty(navigator, 'gpu', {
        configurable: true,
        get: function () {
            globalThis.__gpuAccesses++;
            throw new Error('WebGPU access is forbidden in the native render worker');
        },
    });
}
