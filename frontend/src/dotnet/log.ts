export type Log = {
	color: "error" | "warning" | "default" | "info" | "debug";
	log: string;
};
export let loglisteners: ((log: Log) => void)[] = [];

/** A launch-scoped observer must not retain finished sessions. */
export function subscribeLogs(listener: (log: Log) => void): () => void {
	loglisteners.push(listener);
	let active = true;
	return () => {
		if (!active) return;
		active = false;
		const index = loglisteners.indexOf(listener);
		if (index >= 0) loglisteners.splice(index, 1);
	};
}

let logs: string[] = [];
(globalThis as any).logs = logs;

function proxyConsole(name: string, color: Log["color"]) {
	// @ts-expect-error ts sucks
	const old = console[name].bind(console);
	// @ts-expect-error ts sucks
	console[name] = (...args) => {
		let str;
		try {
			str = args.join(" ");
		} catch {
			str = "<failed to render>";
		}
		old(...args);
		for (const logger of loglisteners) {
			logger({ color, log: str });
		}
		//logs.push(str);
	};
	return old;
}
export const console_error = proxyConsole("error", "error");
export const console_warn = proxyConsole("warn", "warning");
export const console_log = proxyConsole("log", "default");
export const console_info = proxyConsole("info", "info");
export const console_debug = proxyConsole("debug", "debug");
