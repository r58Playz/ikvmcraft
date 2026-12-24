/* What the 4 GiB hold, for a build with -p:IkvmWasmMemoryProfile=true (malloc and its family but posix_memalign, which the SDK
 * exports, are --wrap'ed: not for a build that ships).
 *
 *   IKVM_MEMORY_PROFILE=<bytes>    sample the native heap once per so many bytes allocated, with the allocating stack
 *   IKVM_MEMORY_REPORT=<s>,<s>,..  seconds from the start at which to print (MemoryProfile.cs):
 *     [mem-native] <KB> <n> <innermost function;its caller;...>   samples still allocated, by stack
 *     [mem-gc] <KB> <n> <class>                                   objects alive after a major collection, by class
 *     [mem-ref] <KB> <n> <class> -> <array or string class>       the same of arrays and strings, by what refers to them
 *     [mem-same] <KB> <n> <text>                                  strings there is more than one of: what the others take
 *     [mem-same-ref] <KB> <n> <class>                             the same by what refers to them (each reference counts)
 *
 * lab/tools/memreport.py reads them. */
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <stdio.h>
#include <stdatomic.h>
#include <emscripten.h>
#include <emscripten/console.h>

void *__real_malloc (size_t); void *__real_calloc (size_t, size_t); void *__real_realloc (void *, size_t);
void *__real_memalign (size_t, size_t); void *__real_aligned_alloc (size_t, size_t); void __real_free (void *);

static size_t rate;
static _Thread_local size_t left; /* bytes until this thread's next sample */
static _Thread_local int inside;

typedef struct { _Atomic(uintptr_t) ptr; uint32_t weight, stack; } Sample;
#define SAMPLES (1u << 17)
#define STACKS (1u << 16) /* slot 0: the samples whose stack found no room */
#define FRAMES 16 /* kept of a stack: whole ones are nearly all distinct, and fill the table */
#define GONE 1 /* a removed entry: probing goes on past it */
static Sample samples [SAMPLES];
static char *stacks [STACKS];
static uint32_t lost, unnamed;
static atomic_flag guard = ATOMIC_FLAG_INIT;
static void enter (void) { while (atomic_flag_test_and_set (&guard)) ; }
static void leave (void) { atomic_flag_clear (&guard); }
static uint32_t slot_of (uintptr_t p) { return (uint32_t)(p >> 3) * 2654435761u >> 15; }

EM_JS (int, memory_profile_stack, (char *to, int length, int frames), {
	var limit = Error.stackTraceLimit; Error.stackTraceLimit = 60;
	var lines = new Error().stack.split("\n"); Error.stackTraceLimit = limit;
	var names = [], frame = new RegExp("^ *at (.*?) [(]?(?:wasm:|https?:)"); /* a string: the preprocessor counts parentheses */
	for (var line of lines) {
		if (names.length == frames) break;
		var m = frame.exec(line);
		if (!m) continue;
		var name = m[1].replace(/^dotnet\.native\.wasm\./, "").replace(/;/g, ",");
		if (/^(memory_profile_|note$|__wrap_|wj_vslow|jit_call_cb|mono_llvm_catch|mono_llvm_cpp_catch|do_jit_call|wasm_jit_ethunk|mono_wasm_jit_invoke_caught)/.test(name)) continue;
		names.push(name.slice(0, 80));
	}
	return stringToUTF8(names.join(";"), to, length);
});

static uint32_t intern (const char *text) {
	uint32_t h = 2166136261u;
	for (const char *c = text; *c; c++) h = (h ^ (uint8_t)*c) * 16777619u;
	for (uint32_t i = h % STACKS, n = 0; n < 1024; n++, i = (i + 1) % STACKS) {
		if (!i) continue;
		if (!stacks [i]) { size_t length = strlen (text) + 1; stacks [i] = memcpy (__real_malloc (length), text, length); return i; }
		if (!strcmp (stacks [i], text)) return i;
	}
	unnamed++;
	return 0;
}

static __attribute__((noinline)) void note (void *p, size_t size) {
	static _Thread_local char text [6000];
	if (inside || !p) return;
	inside = 1;
	left = rate;
	memory_profile_stack (text, sizeof (text), FRAMES);
	enter ();
	uint32_t i = slot_of ((uintptr_t)p), n = 0;
	for (; n < 256 && samples [i].ptr > GONE; n++) i = (i + 1) % SAMPLES;
	if (n == 256) lost++;
	else { samples [i].weight = (uint32_t)(size > rate ? size : rate); samples [i].stack = intern (text); samples [i].ptr = (uintptr_t)p; }
	leave ();
	inside = 0;
}

static inline void *took (void *p, size_t size) {
	if (__builtin_expect (rate != 0, 0)) { if (size >= left) note (p, size); else left -= size; }
	return p;
}

static inline void gone (void *p) {
	if (__builtin_expect (rate != 0, 0) && p)
		for (uint32_t i = slot_of ((uintptr_t)p), n = 0; n < 256; n++, i = (i + 1) % SAMPLES) {
			uintptr_t at = samples [i].ptr;
			if (!at) return;
			if (at == (uintptr_t)p) { samples [i].ptr = GONE; return; }
		}
}

void *__wrap_malloc (size_t n) { return took (__real_malloc (n), n); }
void *__wrap_calloc (size_t n, size_t m) { return took (__real_calloc (n, m), n * m); }
void *__wrap_realloc (void *p, size_t n) { gone (p); return took (__real_realloc (p, n), n); }
void *__wrap_memalign (size_t a, size_t n) { return took (__real_memalign (a, n), n); }
void *__wrap_aligned_alloc (size_t a, size_t n) { return took (__real_aligned_alloc (a, n), n); }
void __wrap_free (void *p) { gone (p); __real_free (p); }

/* the managed heap: mono/metadata/{profiler,mono-gc,class,object}.h */
typedef struct _MonoObject MonoObject; typedef struct _MonoClass MonoClass; typedef struct _MonoType MonoType;
typedef int (*MonoGCReferences) (MonoObject *, MonoClass *, uintptr_t, uintptr_t, MonoObject **, uintptr_t *, void *);
extern int mono_gc_walk_heap (int, MonoGCReferences, void *); extern void mono_gc_collect (int); extern int mono_gc_max_generation (void);
extern void *mono_profiler_create (void *); extern void mono_profiler_set_gc_event_callback (void *, void (*) (void *, int, uint32_t, int32_t));
extern MonoClass *mono_object_get_class (MonoObject *); extern unsigned mono_object_get_size (MonoObject *); extern MonoClass *mono_get_string_class (void); extern MonoClass *mono_get_object_class (void);
extern int mono_class_get_rank (MonoClass *); extern MonoType *mono_class_get_type (MonoClass *); extern char *mono_type_get_name (MonoType *); extern void mono_free (void *);

typedef struct { MonoClass *of, *to; uint64_t bytes; uint32_t count; } Group;
#define GROUPS (1u << 18)
static Group *groups;
static volatile int wanted;

static void add (MonoClass *of, MonoClass *to, uint64_t bytes) {
	uint32_t i = (((uint32_t)(uintptr_t)of >> 3) * 2654435761u ^ ((uint32_t)(uintptr_t)to >> 3) * 2246822519u) >> 14;
	for (uint32_t n = 0; n < GROUPS; n++, i = (i + 1) % GROUPS)
		if (!groups [i].of || (groups [i].of == of && groups [i].to == to)) {
			groups [i].of = of; groups [i].to = to; groups [i].bytes += bytes; groups [i].count++;
			return;
		}
}

/* strings by their text */
extern unsigned short *mono_string_chars (void *); extern int mono_string_length (void *);
typedef struct { void *first; uint32_t count, hash; } Text;
#define TEXTS (1u << 22)
static Text *texts;

static Text *text_of (void *string) {
	const unsigned short *c = mono_string_chars (string); int n = mono_string_length (string);
	uint32_t h = 2166136261u;
	for (int i = 0; i < n; i++) h = (h ^ c [i]) * 16777619u;
	h ^= h >> 15;
	for (uint32_t i = h % TEXTS, k = 0; k < 64; k++, i = (i + 1) % TEXTS) {
		Text *t = &texts [i];
		if (!t->first) { t->first = string; t->hash = h; return t; }
		if (t->hash == h && mono_string_length (t->first) == n && !memcmp (mono_string_chars (t->first), c, (size_t)n * 2)) return t;
	}
	return NULL;
}

static int walked_text (MonoObject *o, MonoClass *of, uintptr_t size, uintptr_t n, MonoObject **refs, uintptr_t *offsets, void *data) {
	if (size && of == mono_get_string_class ()) { Text *t = text_of (o); if (t) t->count++; }
	return 0;
}

static int by_waste (const void *a, const void *b) {
	uint64_t x = ((const Text *)a)->count > 1 ? (uint64_t)(((const Text *)a)->count - 1) * mono_object_get_size (((const Text *)a)->first) : 0, y = ((const Text *)b)->count > 1 ? (uint64_t)(((const Text *)b)->count - 1) * mono_object_get_size (((const Text *)b)->first) : 0;
	return x < y ? 1 : x > y ? -1 : 0;
}

typedef struct { uint32_t kb, count; char text [100]; } Same;
static Same same [60];
static uint64_t same_bytes; static uint32_t same_count;
static MonoClass *referrer_of; /* marks a [mem-same-ref] group: its "to" */

static int walked (MonoObject *o, MonoClass *of, uintptr_t size, uintptr_t n, MonoObject **refs, uintptr_t *offsets, void *data) {
	if (size) add (of, NULL, size);
	for (uintptr_t i = 0; i < n; i++)
		if (refs [i]) {
			MonoClass *to = mono_object_get_class (refs [i]);
			if (to == mono_get_string_class () || mono_class_get_rank (to)) add (of, to, mono_object_get_size (refs [i]));
			if (to == mono_get_string_class () && texts) { Text *t = text_of (refs [i]); if (t && t->count > 1 && t->first != (void *)refs [i]) add (of, referrer_of, mono_object_get_size (refs [i])); }
		}
	return 0;
}

static void collected (void *profiler, int event, uint32_t generation, int32_t serial) {
	if (event == 8 /* MONO_GC_EVENT_PRE_START_WORLD */ && wanted && generation) { wanted = 0;
		if (texts) mono_gc_walk_heap (0, walked_text, NULL);
		mono_gc_walk_heap (0, walked, NULL);
		if (texts) { /* the objects may move once the world runs: their text is copied here */
			same_bytes = same_count = 0;
			for (uint32_t i = 0; i < TEXTS; i++) if (texts [i].count > 1) { same_bytes += (uint64_t)(texts [i].count - 1) * mono_object_get_size (texts [i].first); same_count += texts [i].count - 1; }
			qsort (texts, TEXTS, sizeof (Text), by_waste);
			for (uint32_t i = 0; i < 60; i++) {
				Text *t = &texts [i]; same [i].count = t->count;
				if (t->count < 2) continue;
				same [i].kb = (uint32_t)((uint64_t)(t->count - 1) * mono_object_get_size (t->first) >> 10);
				int n = mono_string_length (t->first), k = 0; const unsigned short *c = mono_string_chars (t->first);
				for (; k < n && k < 99; k++) same [i].text [k] = c [k] >= 32 && c [k] < 127 ? (char)c [k] : '?';
				same [i].text [k] = 0;
			}
		}
	}
}

static int by_size (const void *a, const void *b) { uint64_t x = ((const Group *)a)->bytes, y = ((const Group *)b)->bytes; return x < y ? 1 : x > y ? -1 : 0; }

void memory_profile_start (int bytes) { rate = bytes > 0 ? bytes : 0; }

void memory_profile_report (int classes) {
	static char line [7000];
	static uint32_t weights [STACKS], counts [STACKS];
	memset (weights, 0, sizeof (weights)); memset (counts, 0, sizeof (counts));
	inside = 1;
	for (uint32_t i = 0; i < SAMPLES; i++)
		if (samples [i].ptr > GONE) { weights [samples [i].stack] += samples [i].weight >> 10; counts [samples [i].stack]++; }
	for (uint32_t i = 0; i < STACKS; i++)
		if (counts [i]) { snprintf (line, sizeof (line), "[mem-native] %u %u %s", weights [i], counts [i], i ? stacks [i] : "(no room for the stack)"); emscripten_console_log (line); }
	/* posix_memalign's largest user, by its own count: the copies the GL driver keeps of buffers */
	extern uint64_t gex_wgpu_shadow_live, gex_wgpu_shadow_unread; extern unsigned gex_wgpu_buffers_live;
	snprintf (line, sizeof (line), "[mem-gl] buffer copies %u KB in %u buffers, %u KB of them never read", (unsigned)(gex_wgpu_shadow_live >> 10), gex_wgpu_buffers_live, (unsigned)(gex_wgpu_shadow_unread >> 10)); emscripten_console_log (line);
	snprintf (line, sizeof (line), "[mem-native] end, %u samples lost, %u without a stack", lost, unnamed); emscripten_console_log (line);

	static void *profiler;
	static int none [4];
	if (!profiler) mono_profiler_set_gc_event_callback (profiler = mono_profiler_create (none), collected);
	groups = __real_calloc (GROUPS, sizeof (Group));
	texts = __real_calloc (TEXTS, sizeof (Text));
	referrer_of = mono_get_object_class ();
	wanted = 1;
	mono_gc_collect (mono_gc_max_generation ());
	qsort (groups, GROUPS, sizeof (Group), by_size);
	for (int i = 0; i < classes && groups [i].of; i++) {
		char *of = mono_type_get_name (mono_class_get_type (groups [i].of)), *to = groups [i].to ? mono_type_get_name (mono_class_get_type (groups [i].to)) : NULL;
		snprintf (line, sizeof (line), "[%s] %u %u %.400s%s%.400s", groups [i].to == referrer_of ? "mem-same-ref" : to ? "mem-ref" : "mem-gc", (unsigned)(groups [i].bytes >> 10), groups [i].count, of, to ? " -> " : "", to ? to : "");
		emscripten_console_log (line);
		mono_free (of); if (to) mono_free (to);
	}
	uint64_t all = 0; uint32_t n = 0;
	for (uint32_t i = 0; i < GROUPS; i++) if (groups [i].of && !groups [i].to) { all += groups [i].bytes; n += groups [i].count; }
	snprintf (line, sizeof (line), "[mem-gc] end, %u KB in %u objects", (unsigned)(all >> 10), n); emscripten_console_log (line);
	for (int i = 0; i < 60 && texts; i++) if (same [i].count > 1) { snprintf (line, sizeof (line), "[mem-same] %u %u %s", same [i].kb, same [i].count, same [i].text); emscripten_console_log (line); }
	snprintf (line, sizeof (line), "[mem-same] end, %u KB in %u strings", (unsigned)(same_bytes >> 10), same_count); emscripten_console_log (line);
	__real_free (texts); texts = NULL;
	__real_free (groups); groups = NULL;
	inside = 0;
}
