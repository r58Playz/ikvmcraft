import { afterEach, describe, expect, it, vi } from "vitest";
import { loglisteners, subscribeLogs, type Log } from "../src/dotnet/log";

const originalListeners = [...loglisteners];
afterEach(() => loglisteners.splice(0, loglisteners.length, ...originalListeners));

const entry: Log = { color: "error", log: "wink: no WebGPU adapter" };
const emit = () => { for (const listener of loglisteners) listener(entry); };

describe("launch-scoped log observers", () => {
	it("receives output only until unsubscribed", () => {
		const listener = vi.fn();
		const unsubscribe = subscribeLogs(listener);
		emit();
		expect(listener).toHaveBeenCalledExactlyOnceWith(entry);
		unsubscribe();
		emit();
		expect(listener).toHaveBeenCalledOnce();
	});

	it("can be removed twice without removing another observer", () => {
		const listener = vi.fn();
		const other = vi.fn();
		const unsubscribe = subscribeLogs(listener);
		subscribeLogs(other);
		unsubscribe();
		unsubscribe();
		emit();
		expect(listener).not.toHaveBeenCalled();
		expect(other).toHaveBeenCalledExactlyOnceWith(entry);
		expect(loglisteners).toHaveLength(originalListeners.length + 1);
	});
});
