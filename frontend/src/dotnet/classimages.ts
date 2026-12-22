// The way back from a class image that does not work here (loader/ClassImages.cs, which calls the events at the end).
//
// An image only makes the start faster, so with any doubt the game goes without it. The loader leaves an image alone that was
// made from something else. What it cannot know shows later, and is remembered by the image's build and the mods it was used with:
//
// - A class differs from the image's while code that uses it is running: the image is refused, and a game that is still
//   starting is started again.
// - The game crashes as it starts: it is started again without any image. If that crashes too, it is the game's own doing.
// - The page dies as the game starts: the next start goes without the image.
//
// One crash or death may have had another cause, so the start after a good one without the image tries it again, and the image is
// refused if that fails too.
//
// It also remembers what a start was made with that went well, for the loader not to compare each class in the next like it. Any
// failure ends that, so a start after one compares.

const STORE = "ikvmcraft-class-images"; // localStorage
const RESTART = "ikvmcraft-restart"; // sessionStorage: the start to repeat without the player

// a player who closes the page once nothing has happened for this long gave up on it
const HANG_MS = 60_000;

type Known = {
	/** Images not to use again; one for other mixins ("@mixins") until the loader finds that it fits. */
	refused: string[];
	/** Images whose start crashed, until one without any has shown whether they are to blame. */
	blamed: string[];
	/** Those that were not. */
	cleared: string[];
	/** Images whose start failed once, and whether one has been made without them. */
	suspect: { images: string[]; skipped: boolean };
	/** The images of a start that has not got as far as the game. */
	starting?: { images: string[] };
	/** What starts were made with that went well, the last one last. */
	trusted: string[];
};

export type Launch = { version: string; fabric: string };

function read(): Known {
	const none: Known = { refused: [], blamed: [], cleared: [], suspect: { images: [], skipped: false }, trusted: [] };
	try {
		return { ...none, ...JSON.parse(localStorage.getItem(STORE) ?? "{}") };
	} catch {
		return none;
	}
}

function write(change: (known: Known) => void) {
	const known = read();
	change(known);
	known.refused = [...new Set(known.refused)].slice(-200);
	known.cleared = [...new Set(known.cleared)].slice(-200);
	known.trusted = [...new Set(known.trusted)].slice(-20);
	try {
		localStorage.setItem(STORE, JSON.stringify(known));
	} catch (e) {
		console.warn("[classimages] cannot be remembered", e);
	}
}

let launch: Launch | undefined;
let images: string[] = []; // in use, or of them the likeliest to be at fault
let running = false; // the game has been on screen for a while
let over = false; // it has ended, or the page is about to start it again
let mismatched = false; // while it was running
let madeWith = ""; // of this start, unless it is trusted already
let alive = Date.now();
const blamed = read().blamed; // this start is without any image, to see
const repeat: { launch?: Launch; conflicts?: number } = JSON.parse(sessionStorage.getItem(RESTART) ?? "{}");
const conflictsBefore = repeat.conflicts ?? 0; // in a row

if (read().starting)
	write((known) => {
		const { images } = known.starting!;
		delete known.starting;
		const again = known.suspect.images.some((x) => images.includes(x));
		if (again) known.refused.push(...images);
		known.suspect = { images: again ? [] : images, skipped: false };
		known.trusted = [];
		console.warn(`[classimages] the last start died: ${again ? "from now on" : "this time"} without ${images.join(" ")}`);
	});

/** For IKVM_CLASS_IMAGES_REFUSED. */
export function refusedImages(): string {
	const { refused, suspect } = read();
	return blamed.length ? "*" : [...refused, ...(suspect.skipped ? [] : suspect.images)].join(" ");
}

/** For IKVM_CLASS_IMAGES_TRUSTED. */
export function trustedStarts(): string {
	return read().trusted.join(" ");
}

/** The game did something: it drew, or its memory changed. */
export function active() {
	alive = Date.now();
}

/** The player asked for this, or takeRestart did. */
export function launching(what: Launch) {
	launch = what;
}

/** The game has been drawing for long enough to call it started. */
export function started() {
	if (running) return;
	running = true;
	write((known) => {
		delete known.starting;
		if (blamed.length) {
			known.suspect = { images: blamed, skipped: true };
			known.blamed = [];
			console.warn(`[classimages] it starts without them: the next start tries ${blamed.join(" ")} once more`);
		} else if (images.some((x) => known.suspect.images.includes(x))) known.suspect = { images: [], skipped: false };
		else known.suspect.skipped = true;
		if (madeWith && !mismatched) known.trusted.push(madeWith);
	});
}

/** The game has ended: with 0, or it crashed. */
export function ended(status: number) {
	if (over) return;
	const crashed = !running && status !== 0;
	const { cleared, suspect } = read();
	const toBlame = crashed && images.some((x) => !cleared.includes(x));
	const again = toBlame && images.some((x) => suspect.images.includes(x));
	over = true;
	write((known) => {
		delete known.starting;
		if (status !== 0) known.trusted = [];
		if (again) {
			known.refused.push(...images);
			known.suspect = { images: [], skipped: false };
		} else if (toBlame) known.blamed = images;
		else if (crashed && blamed.length) {
			known.cleared.push(...blamed);
			known.blamed = [];
			console.warn("[classimages] it crashes without them too");
		}
	});
	if (again) restart(`the game crashed as it started, as before: never again with ${images.join(" ")}`);
	else if (toBlame) restart("the game crashed as it started; without any image, to see");
	else if (mismatched && status !== 0) restart("the game crashed after a class did not match");
}

/** What a restart is to start, once. */
export function takeRestart(): Launch | undefined {
	sessionStorage.removeItem(RESTART);
	return repeat.launch;
}

function restart(why: string, conflicts = 0) {
	over = true;
	console.warn(`[classimages] starting again: ${why}`);
	sessionStorage.setItem(RESTART, JSON.stringify({ conflicts, launch }));
	location.reload();
}

(globalThis as any).ikvmcraftClassImages = {
	inUse(names: string) {
		images = names.split(" ").filter(Boolean);
		active();
		if (images.length) write((known) => (known.starting = { images }));
	},
	with(what: string) {
		madeWith = what;
	},
	fits(image: string) {
		write((known) => (known.refused = known.refused.filter((x) => x !== image)));
	},
	conflict(image: string, what: string) {
		if (read().refused.includes(image)) return;
		write((known) => {
			known.refused.push(image, ...(conflictsBefore && !running ? images : [])); // not one image after the other
			known.trusted = [];
			delete known.starting;
		});
		mismatched = true;
		if (over) return;
		if (!running) return restart(what, conflictsBefore + 1);
		// in a world that would cost what is not saved: the game goes on, or saves as it crashes
		console.warn(`[classimages] ${image} is not used from the next start on: ${what}`);
	},
	ended: (status: string) => ended(+status),
};

addEventListener("pagehide", () => {
	if (read().starting && Date.now() - alive < HANG_MS) write((known) => delete known.starting);
});
