using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Threading;
using org.objectweb.asm;

/// <summary>
/// The libraries compiled ahead of time (IKVM class images, ikvm.lang.ClassImagePolicy): which image holds the classes of
/// which jar on the class path. The jars stay on the class path, and the game's class loader reads, transforms and defines
/// their classes as ever; IKVM takes the compiled class when the bytes are the ones it was compiled from. images/index.json,
/// beside the app, lists them (build-images.py). IKVM_CLASS_IMAGES=0 translates everything.
///
/// IKVM compares a class with the image's when the class is defined. Compiled code reaches others of its image without that, so an
/// image is used only where nothing it was made from has changed: IKVM itself, and for the game's also the game, Fabric, the mods'
/// files and the mixins that apply. If a class differs all the same, the page is told, which starts the game again without the image
/// (frontend/src/dotnet/classimages.ts).
///
/// Reading a class, transforming it and mixing into it only to compare it is most of what is left of a start with mods. So a start
/// that went well is remembered with all that went into it (Load), and the next with the same takes its classes from the images unread.
/// Fabric's loader does so with the game's image only, which has every class mods change: the others need no mixing either. Mixin itself is
/// left at having started the mods' plugins, since it cannot read their mixins once classes they are for are loaded.
/// </summary>
public static class IkvmClassImages
{
	const string MountPoint = "/images/";

	/// <summary>
	/// One image. Jar "*" is the game's: the classes of the jars that have no image, as they were defined (transformed and mixed)
	/// in the session it was made from, and Owns, those a library's image does not have right for that reason. Changed are the classes a
	/// image has as the app's transforms leave them, with the SHA-256 of that (in the game's, from what the jar has: Mixin comes first).
	/// Id and Size are the file's, Ikvm the build it was compiled against. Session and Mixins say what the game's was recorded with,
	/// Against which files Refs are, Lacks which classes mods change it does not have: Mixin failed to make them.
	///
	/// Jar "*" and a class loader's name is the same for a loader that has every class it defines in one image (LaunchWrapper's: build-loader-image.py),
	/// which goes by the name of its assembly, as those compiled against it refer to it.
	/// Module is the file the page gives the runtime with the app's assemblies, which reads it on demand: File itself is not served then.
	/// </summary>
	sealed record Image(string Jar, string File, string[] Refs, string[] Owns = null, Dictionary<string, string> Changed = null,
		string Id = null, long Size = 0, string Ikvm = null, string Session = null, string[] Mixins = null, string Against = null, string[] Lacks = null,
		string Module = null);

	const string Game = "*";

	static readonly bool recording = Environment.GetEnvironmentVariable("IKVM_CLASS_IMAGE_PRINT") == "1"; // for build-game-image.py
	static string session = "";
	static Image ofOtherMixins; // the game's, left out as other mixins applied when it was last used
	const string ByMixins = "@mixins";

	static bool trusted; // a start with these images and all else the same went well

	static Dictionary<string, Image> images = new(StringComparer.Ordinal);
	static HashSet<string> owned = [];
	static bool game;

	/// <summary>
	/// Reads which images there are for the jars of a class path.
	/// </summary>
	internal static void Load(string root, string[] classPathJars, string gameDirectory)
	{
		if (Environment.GetEnvironmentVariable("IKVM_CLASS_IMAGES") == "0")
			return;

		try
		{
			Emscripten.MountFetch(2, root.TrimEnd('/') + "/images", MountPoint);
			Emscripten.MountFetchFile(2, MountPoint + "index.json");
			var index = JsonSerializer.Deserialize<Image[]>(File.ReadAllText(MountPoint + "index.json"), new JsonSerializerOptions { PropertyNameCaseInsensitive = true });

			var jars = classPathJars.Select(Path.GetFileName).ToHashSet(StringComparer.Ordinal);
			var wanted = (Environment.GetEnvironmentVariable("IKVM_GAME_IMAGE") ?? "").Split(','); // one for each class loader
			var ikvm = $"{typeof(IKVM.Runtime.JVM).Module.ModuleVersionId:N}-{typeof(java.lang.Object).Module.ModuleVersionId:N}";
			session = SessionOf(classPathJars, gameDirectory);
			if (recording)
				Console.WriteLine($"[ClassImages] made with session={session}");

			var refused = (Environment.GetEnvironmentVariable("IKVM_CLASS_IMAGES_REFUSED") ?? "").Split(' ').ToHashSet(StringComparer.Ordinal);
			if (refused.Contains("*"))
			{
				Console.WriteLine("[ClassImages] none for this start");
				return;
			}

			bool Fits(Image x)
			{
				var why = x.Ikvm != ikvm ? "was compiled for another IKVM"
					: x.Jar.StartsWith(Game) && x.Session != session ? "was made with another game, Fabric or mods"
					: refused.Contains(Key(x)) ? "did not work here before"
					: refused.Contains(Key(x) + ByMixins) ? "is for other mixins than applied last"
					: null;
				if (x.Jar == Game && refused.Contains(Key(x) + ByMixins))
					ofOtherMixins = x;
				if (why != null)
					Console.WriteLine($"[ClassImages] {x.File} is not used: it {why}");
				return why == null;
			}

			var usable = index.Where(x => jars.Contains(x.Jar) && Fits(x)).ToDictionary(x => Path.GetFileNameWithoutExtension(x.Jar), StringComparer.Ordinal);
			if (index.FirstOrDefault(x => x.Jar == Game && wanted.Contains(x.File)) is { } ofGame && Fits(ofGame))
				usable.Add(Game, ofGame);

			// the game's image has those classes of libraries that refer to it, but only of the ones that had an image when it was made
			if (usable.TryGetValue(Game, out var made))
			{
				if (made.Refs.All(usable.ContainsKey) && made.Against == Hash(string.Join('\n', made.Refs.Select(x => usable[x].Id))))
					usable = usable.Where(x => x.Key == Game || made.Refs.Contains(x.Key)).ToDictionary(StringComparer.Ordinal);
				else
				{
					Console.WriteLine($"[ClassImages] {made.File} is not used: it was compiled against other images of the libraries");
					usable.Remove(Game);
				}
			}

			// an image is only right with the versions of the libraries it was compiled against
			while (usable.FirstOrDefault(x => !x.Value.Refs.All(usable.ContainsKey)) is { Key: not null } image)
				usable.Remove(image.Key);

			var ofLoaders = index.Where(x => x.Jar.StartsWith(Game) && x.Jar != Game && wanted.Contains(x.File) && Fits(x)).ToDictionary(x => Path.GetFileNameWithoutExtension(x.File), StringComparer.Ordinal);
			while (ofLoaders.FirstOrDefault(x => !x.Value.Refs.All(ofLoaders.ContainsKey) || x.Value.Against != Hash(string.Join('\n', x.Value.Refs.Select(y => ofLoaders[y].Id)))) is { Key: not null } image)
			{
				Console.WriteLine($"[ClassImages] {image.Value.File} is not used: it was compiled against other images");
				ofLoaders.Remove(image.Key);
			}

			foreach (var (name, image) in ofLoaders)
			{
				usable.Add(name, image);
				loaderImages.Add(image.Jar[1..], name);
			}

			images = usable;
			game = usable.TryGetValue(Game, out var of);
			owned = [.. of?.Owns ?? []];
			var ofGames = images.Values.Where(x => x.Jar.StartsWith(Game)).Select(x => x.File).ToArray();
			Console.WriteLine($"[ClassImages] {images.Count - ofGames.Length} of {jars.Count} jars have an image{(ofGames.Length > 0 ? $", the game {string.Join(", ", ofGames)}" : "")}");
			if (recording)
				foreach (var name in images.Keys)
					Console.WriteLine($"[ClassImages] using {name}");

			// the game's alone, where there is one: it is the likelier to be at fault if the game does not start
			Emscripten.ClassImagesInUse(string.Join(' ', images.Where(x => ofGames.Length == 0 || x.Value.Jar.StartsWith(Game)).Select(x => Key(x.Value))));

			if (images.Count > 0 && !recording && (game || ofGames.Length == 0) && of is not { Lacks.Length: > 0 } && Environment.GetEnvironmentVariable("IKVM_CLASS_IMAGES_TRUST") != "0")
			{
				var with = Hash(string.Join('\n', images.Values.Select(x => x.Id).Order(StringComparer.Ordinal).Append(ikvm).Append($"{typeof(IkvmClassImages).Module.ModuleVersionId:N}")
					.Append(session).Append(SettingsOf(gameDirectory)).Append(Switches())));
				trusted = (Environment.GetEnvironmentVariable("IKVM_CLASS_IMAGES_TRUSTED") ?? "").Split(' ').Contains(with);
				Console.WriteLine($"[ClassImages] {(trusted ? "as in a start that went well: classes are not read" : "each class is compared")} ({with})");
				if (!trusted)
					Emscripten.ClassImagesWith(with);
			}
		}
		catch (Exception e)
		{
			Console.WriteLine($"[ClassImages] none: {e.Message}");
		}
	}

	/// <summary>
	/// What the page remembers an image by that does not work: the image and what it was used with.
	/// </summary>
	static string Key(Image image) => $"{image.File}@{image.Id}@{session}";

	/// <summary>
	/// The game, Fabric's loader and the mods a class path and game directory have. A library's name has its version; the others go
	/// by what their directories list: each file's name, size and CRC-32.
	/// </summary>
	static string SessionOf(string[] classPathJars, string gameDirectory)
	{
		var mods = Path.Combine(gameDirectory, "mods");
		return Hash(string.Join('\n', classPathJars.Select(x => x.Contains("/libraries/", StringComparison.Ordinal) ? Path.GetFileName(x) : Listed(x))
			.Concat(Directory.Exists(mods) ? Directory.GetFiles(mods, "*.jar").Order(StringComparer.Ordinal).Select(Listed) : [])));

		// the central directory (APPNOTE 4.3.12), found from the record at the end (4.3.16)
		static string Listed(string file)
		{
			using var jar = File.OpenRead(file);
			var end = new byte[Math.Min(jar.Length, 22 + 65535)];
			jar.Seek(-end.Length, SeekOrigin.End);
			jar.ReadExactly(end);
			var at = end.AsSpan().LastIndexOf("PK\x05\x06"u8);
			if (at < 0)
				return $"{Path.GetFileName(file)} {jar.Length}";

			var directory = new byte[BitConverter.ToUInt32(end, at + 12)];
			jar.Seek(BitConverter.ToUInt32(end, at + 16), SeekOrigin.Begin);
			jar.ReadExactly(directory);
			return $"{Path.GetFileName(file)} {jar.Length} {Convert.ToHexStringLower(SHA256.HashData(directory))}";
		}
	}

	/// <summary>
	/// The app's own: some of its transforms can be turned off, and IKVM compiles a class by them where the image has none.
	/// </summary>
	static string Switches() => string.Join('\n', Environment.GetEnvironmentVariables().Cast<System.Collections.DictionaryEntry>().Select(x => $"{x.Key}={x.Value}")
		.Where(x => x.StartsWith("IKVM_", StringComparison.Ordinal) && !x.StartsWith("IKVM_CLASS_IMAGES_REFUSED=", StringComparison.Ordinal) && !x.StartsWith("IKVM_CLASS_IMAGES_TRUSTED=", StringComparison.Ordinal) && !x.StartsWith("IKVM_PREPARE_METHODS=", StringComparison.Ordinal))
		.Order(StringComparer.Ordinal));

	/// <summary>
	/// The settings of the mods, by which some decide what they mix. Java writes the date into a .properties file, as a comment.
	/// </summary>
	static string SettingsOf(string gameDirectory)
	{
		var config = Path.Combine(gameDirectory, "config");
		if (!Directory.Exists(config))
			return "";

		using var all = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
		foreach (var file in Directory.GetFiles(config, "*", SearchOption.AllDirectories).Order(StringComparer.Ordinal))
		{
			var bytes = file.EndsWith(".properties", StringComparison.Ordinal)
				? Encoding.Latin1.GetBytes(string.Join('\n', File.ReadLines(file, Encoding.Latin1).Where(x => !x.StartsWith('#'))))
				: File.ReadAllBytes(file);
			all.AppendData(Encoding.UTF8.GetBytes($"{file} {bytes.Length}\n"));
			all.AppendData(bytes);
		}

		return Convert.ToHexStringLower(all.GetHashAndReset());
	}

	static string Hash(string text) => Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(text)))[..16];

	/// <summary>
	/// A class of an image in use is not the one its loader has: the game may fail from here on, or go on with two versions of it.
	/// </summary>
	public static void Conflict(string image, string className) => Conflict(image, className, "");

	static void Conflict(string image, string what, string kind)
	{
		if (!images.TryGetValue(image, out var of))
			return;

		Console.WriteLine($"[ClassImages] {of.File} does not fit this session: {what}");
		Emscripten.ClassImageConflict(Key(of) + kind, what);
	}

	public static string ImageFor(string className, java.net.URL codeSource)
	{
		if (codeSource == null || images.Count == 0)
			return null;

		var path = codeSource.getPath();
		if (path.EndsWith(".jar", StringComparison.Ordinal) && path[(path.LastIndexOf('/') + 1)..^4] is var name && images.ContainsKey(name))
			return name;

		return null;
	}

	/// <summary>
	/// The same for a class Fabric's loader defines, which are the ones in the game's image.
	/// </summary>
	public static string KnotImageFor(string className, java.net.URL codeSource)
	{
		defined?.TryAdd(className, 0);
		if (vouched.TryGetValue(className, out var by))
			return by;
		return game && owned.Contains(className) ? Game : ImageFor(className, codeSource) ?? (game ? Game : null);
	}

	/// <summary>
	/// The same for a loader that has an image of its own, which is the first of its class to define one.
	/// </summary>
	public static string LoaderImageFor(java.lang.ClassLoader loader) =>
		loaderImages.Count > 0 && loader.GetType().FullName is var type && loaderImages.TryGetValue(type, out var name) && loaders.GetOrAdd(name, loader) == loader ? name : null;

	/// <summary>
	/// The loader another's image is of, which that one's was compiled against: it delegates to it.
	/// </summary>
	public static java.lang.ClassLoader LoaderOfImage(java.lang.ClassLoader loader, string image) => loaders.TryGetValue(image, out var of) && of != loader ? of : null;

	static readonly Dictionary<string, string> loaderImages = new(StringComparer.Ordinal); // by the loader's class
	static readonly ConcurrentDictionary<string, java.lang.ClassLoader> loaders = new(StringComparer.Ordinal); // by the image

	/// <summary>
	/// What to define a class with that the image has and that need not be read: no bytes (IKVM.Runtime.ClassImages). Null for any other.
	/// </summary>
	internal static byte[] Vouched(java.lang.ClassLoader loader, string image, string className) =>
		trusted && image != null && IKVM.Runtime.ClassImages.CanDefine(loader, image, className) ? [] : null;

	static readonly ConcurrentDictionary<string, string> vouched = new(StringComparer.Ordinal); // as that image's

	/// <summary>
	/// The same for Fabric's loader, before it reads a class.
	/// </summary>
	public static byte[] KnotVouched(string className)
	{
		if (!trusted || !game)
			return null;

		try
		{
			if (!StartPlugins())
				return null;
		}
		catch (Exception e)
		{
			trusted = false;
			Console.WriteLine($"[ClassImages] each class is compared after all: {e}");
			return null;
		}

		var image = Game;
		if (Vouched(knotLoader, image, className) is not { } none)
		{
			// the image was to have all its classes right
			if (IKVM.Runtime.ClassImages.Contains(knotLoader, Game, className))
				Conflict(Game, className);

			// a library's: the jar it is from says which image, and whether it is this loader's at all
			if (knotLoader.getResource(className.Replace('.', '/') + ".class")?.toString() is not { } url || !url.StartsWith("jar:", StringComparison.Ordinal))
				return null;
			image = Path.GetFileNameWithoutExtension(url.Split("!/")[0]);
			if (!images.ContainsKey(image) || knotParentJars.Contains(image + ".jar") || Vouched(knotLoader, image, className) is not { } nor)
				return null;
			none = nor;
		}

		if (Interlocked.Exchange(ref referencesLoaded, 1) == 0)
			PreparedMethods.LoadReferences(AppDomain.CurrentDomain.GetAssemblies().FirstOrDefault(x => x.GetName().Name == Path.GetFileNameWithoutExtension(images[Game].File)));

		if (vouched.TryAdd(className, image) && Interlocked.Increment(ref unread) is 1 or 100 or 1000 or 5000 or 10000)
			Console.WriteLine($"[ClassImages] {unread} classes taken unread");
		return none;
	}

	/// <summary>
	/// Whether a class KnotVouched has nothing for is to be loaded without Mixin.
	/// </summary>
	public static bool KnotKnowsAll() => trusted && game;

	static int unread, referencesLoaded;
	static java.lang.ClassLoader knotLoader;
	static volatile bool pluginsStarted;

	/// <summary>
	/// Mixin starts the mods' plugins when the first class passes through it. They may do more than choose mixins, so they are started
	/// where they would be, though no class passes.
	/// </summary>
	static bool StartPlugins()
	{
		if (pluginsStarted)
			return true;

		knotLoader ??= (java.lang.ClassLoader)KnotLoader();
		if (knotLoader == null)
			return false;
		var of = Get(knotLoader, "delegate");
		if (!((java.lang.Boolean)Get(of, "transformInitialized")).booleanValue())
			return true; // Mixin's own classes, and what it needs

		// as Mixin holds them when a class passes: another thread's waits, and one that a plugin loads is not the first
		var transformer = Get(of, "mixinTransformer");
		var mixin = Get(transformer, "processor");
		lock (transformer)
			lock (mixin)
			{
				if (pluginsStarted)
					return true;

				pluginsStarted = true;
				var passing = Get(mixin, "lock");
				Call(passing, "push");
				try
				{
					var environment = java.lang.Object.instancehelper_getClass(mixin).getClassLoader().loadClass("org.spongepowered.asm.mixin.MixinEnvironment");
					var start = java.lang.Object.instancehelper_getClass(mixin).getDeclaredMethod("selectConfigs", environment);
					start.setAccessible(true);
					start.invoke(mixin, Call(environment, "getCurrentEnvironment"));
				}
				finally
				{
					Call(passing, "pop");
				}
			}

		return true;
	}

	public static string OpenImage(string name)
	{
		if (!images.TryGetValue(name, out var image))
			return null;

		if (image.Module != null)
		{
			Emscripten.MountFetchFile(2, MountPoint + Path.ChangeExtension(image.File, ".classes"));
			return MountPoint + image.File; // the runtime has one of that name
		}

		Emscripten.MountFetchFile(2, MountPoint + image.File);
		if (new FileInfo(MountPoint + image.File).Length is var size && size != image.Size)
		{
			Console.WriteLine($"[ClassImages] {image.File} is not used: it has {size} bytes, not {image.Size}");
			return null;
		}

		Emscripten.MountFetchFile(2, MountPoint + Path.ChangeExtension(image.File, ".classes")); // what the image has, read first
		return MountPoint + image.File;
	}

	static HashSet<string> knotParentJars = [];

	/// <summary>
	/// The jars Fabric's loader takes classes of from its parent, which is the app's loader (it defines the classes of all the
	/// others itself). Fabric sets them before it defines its first class.
	/// </summary>
	public static void KnotParentClassPath(java.util.Collection paths)
	{
		knotParentJars = paths.toArray().Select(x => Path.GetFileName(x.ToString())).ToHashSet(StringComparer.Ordinal);
		if (!game && recording)
		{
			defined = new();
			var thread = new java.lang.Thread(ikvm.runtime.Delegates.toRunnable(new ikvm.runtime.Delegates.RunnableDelegate(PrintUndefined))); // reflection asks which class calls it
			thread.setDaemon(true);
			thread.start();
		}
	}

	public static java.lang.ClassLoader KnotImageLoader(string image) =>
		images.TryGetValue(image, out var of) && knotParentJars.Contains(of.Jar) ? IkvmClassLoader.LatestInstance : null;

	/// <summary>
	/// The classes the app's own transforms change, but for those the image has as they come out: a class an image does not have right
	/// takes every class that refers to it along, and most of the game refers to Fabric's loader and Mixin.
	/// </summary>
	public static string[] ChangedByApp(string image)
	{
		if (loaderImages.ContainsValue(image))
			return null; // it has what the loader defined

		var loader = IkvmClassLoader.LatestInstance;
		var has = images.TryGetValue(image, out var of) && of.Changed is { } changed ? changed : [];
		// also those it has as a transform leaves them that is not in use. The game's lists all it has: any other is a library's, whose image answers
		return [.. (image == Game ? [] : loader.TransformedClasses).Concat(has.Keys).Distinct().Where(x => !has.TryGetValue(x, out var hash) || !Matches(x, hash))];

		bool Matches(string name, string hash)
		{
			if (trusted)
				return true;

			// a mod's class this loader does not find: compared as Fabric's defines it
			var matches = (loader.ReadTransformed(name) is { } bytes ? Convert.ToHexStringLower(SHA256.HashData(bytes)) : "") == hash;
			if (!matches)
				Console.WriteLine($"[ClassImages] {name} is not as {image} has it");
			return matches;
		}
	}

	/// <summary>
	/// The same for Fabric's loader, whose classes mods change too. With the game's image those are known: they are in it.
	/// </summary>
	public static string[] ChangedClasses(string image) =>
		[.. ChangedByApp(image), .. image == Game ? [] : game ? [.. owned] : ChangedByMods(image)];

	// Mixin's, once it has read the mods' configurations
	static object processor;

	/// <summary>
	/// Mixin knows which mixins apply to which classes, and has changed none yet. Mods decide by their settings too, so the same
	/// mods may not make the game's image right.
	/// </summary>
	public static void MixinsKnown(object of)
	{
		processor = of;
		if (!game && !recording && ofOtherMixins == null)
			return;

		try
		{
			var text = new StringBuilder();
			foreach (var config in ((java.util.List)Get(of, "configs")).toArray())
			{
				text.Append(Call(config, "getName")).Append(' ').Append(Call(config, "getPriority")).Append('\n');
				foreach (var mixin in ((java.util.List)Get(config, "mixins")).toArray())
					text.Append(Call(mixin, "getClassName")).Append(' ').Append(Call(mixin, "getPriority")).Append(' ').Append(Call(mixin, "getTargetClasses")).Append('\n');
			}

			var mixins = Hash(text.ToString());
			if (recording)
				Console.WriteLine($"[ClassImages] made with mixins={mixins}");
			if (game && !images[Game].Mixins.Contains(mixins))
				Conflict(Game, "other mixins apply", ByMixins);
			if (ofOtherMixins?.Mixins.Contains(mixins) == true) // from the next start on
				Emscripten.ClassImageFits(Key(ofOtherMixins) + ByMixins);
		}
		catch (Exception e)
		{
			Console.WriteLine($"[ClassImages] the mixins that apply are not known: {e}");
			Conflict(Game, "the mixins that apply are not known", ByMixins);
		}
	}

	/// <summary>
	/// The classes mods mix into, which Mixin knows once it has read their configurations (before the first class it could change is
	/// defined, but after those it loads to do so), and those whose access they widen.
	/// </summary>
	static string[] ChangedByMods(string image)
	{
		if (processor == null || Get(processor, "configs") is not java.util.List configs || configs.isEmpty())
		{
			Console.WriteLine($"[ClassImages] {image} is in use before Mixin's targets are known");
			return [];
		}

		return changedByMods ??= [.. configs.toArray().SelectMany(x => ((java.util.Collection)Call(x, "getTargets")).toArray()).Concat(Tweaked()).Select(x => x.ToString().Replace('/', '.')).Distinct()];

		// Fabric's class tweakers, which older loaders call access wideners
		static object[] Tweaked()
		{
			var fabric = IkvmClassLoader.LatestInstance.loadClass("net.fabricmc.loader.impl.FabricLoaderImpl").getField("INSTANCE").get(null);
			var getter = java.lang.Object.instancehelper_getClass(fabric).getMethods().FirstOrDefault(x => x.getName() is "getClassTweaker" or "getAccessWidener");
			return getter == null ? [] : ((java.util.Collection)Call(getter.invoke(fabric), "getTargets")).toArray();
		}
	}

	static string[] changedByMods;
	static ConcurrentDictionary<string, byte> defined;

	/// <summary>
	/// For build-game-image.py: once a session has stopped defining classes, prints those that mods and the app change and it did not define, as it
	/// would have defined them. What an image does not have its code finds by name, and is slower for it.
	/// </summary>
	static void PrintUndefined()
	{
		try
		{
			// to compare with another session's: all of them as soon as they are known, last first, while the game starts. Mixin has
			// to make the same of a class whatever it has made before
			var early = Environment.GetEnvironmentVariable("IKVM_CLASS_IMAGE_REVERSE") == "1";
			for (int before = -1; !early && (defined.Count < 1000 || defined.Count != before);)
			{
				before = defined.Count;
				Thread.Sleep(15000);
			}

			while (early && defined.IsEmpty)
				Thread.Sleep(10);
			var knot = (java.lang.ClassLoader)KnotLoader();
			java.lang.Thread.currentThread().setContextClassLoader(knot);
			var of = Get(knot, "delegate");
			while (early && processor == null)
				Thread.Sleep(10);
			var read = java.lang.Object.instancehelper_getClass(of).getDeclaredMethod("getPostMixinClassByteArray", typeof(string), java.lang.Boolean.TYPE);
			read.setAccessible(true);

			// a mixin is no class to load, but for those that are only accessors: Mixin fills them in
			object[] mixins = [.. ((java.util.List)Get(processor, "configs")).toArray().SelectMany(x => ((java.util.List)Get(x, "mixins")).toArray())];
			var accessors = mixins.Where(x => ((java.lang.Boolean)Call(x, "isLoadable")).booleanValue()).Select(x => (string)Call(x, "getClassName"));
			// and those the app's own transforms change: of a class the game reaches in a world the jar has the original
			string[] changed = [.. ChangedByMods("a recording").Concat(accessors).Concat(IkvmClassLoader.LatestInstance.TransformedClasses).Distinct()];
			foreach (var some in changed.Concat(mixins.Select(x => (string)Call(x, "getClassName"))).Distinct().Chunk(200))
				Console.WriteLine($"[ClassImages] changed {string.Join(' ', some)}");

			int printed = 0, missing = 0, failed = 0;
			foreach (var name in early ? changed.Reverse() : changed.Where(x => !defined.ContainsKey(x)))
			{
				try
				{
					var location = knot.getResource(name.Replace('.', '/') + ".class")?.toString();
					if (location == null || read.invoke(of, name, java.lang.Boolean.FALSE) is not byte[] bytes)
						missing++;
					else
						Print(1_000_000 + printed++, name, IkvmClassLoader.LatestInstance.TransformClassBytecode(knot, name, bytes), java.lang.Object.instancehelper_getClass(knot).getName(), location.Split("!/")[0].Replace("jar:", ""));
				}
				catch (Exception e)
				{
					failed++;
					Console.WriteLine($"[ClassImages] {name} cannot be made: {(e is java.lang.reflect.InvocationTargetException { } x ? x.getCause() : e)?.Message}");
				}
			}

			// Mixin has made its own classes for those by now, and knows only then of what: a start that takes the others from the image needs all of them
			foreach (var name in ((java.util.Map)Get(Get(Get(of, "mixinTransformer"), "syntheticClassRegistry"), "classes")).keySet().toArray().Select(x => x.ToString().Replace('/', '.')))
				if (!defined.ContainsKey(name))
				{
					if (read.invoke(of, name, java.lang.Boolean.FALSE) is byte[] bytes)
						Print(1_000_000 + printed++, name, bytes, java.lang.Object.instancehelper_getClass(knot).getName(), "");
					else
						Console.WriteLine($"[ClassImages] {name} cannot be made: Mixin does not");
				}

			// those the app changes as it alone does, whether they came from an image or not
			var app = IkvmClassLoader.LatestInstance;
			Console.WriteLine($"[ClassImages] transformed {string.Join(' ', app.TransformedClasses)}");
			foreach (var name in app.TransformedClasses)
				if (app.getResource(name.Replace('.', '/') + ".class")?.toString() is { } location && app.ReadTransformed(name) is { } bytes)
					Print(2_000_000 + printed++, name, bytes, app.GetType().Name, location.Split("!/")[0].Replace("jar:", ""));

			Console.WriteLine($"[ClassImages] of {changed.Length} classes mods change the session did not define {printed + missing + failed}: {printed} printed, {missing} missing, {failed} failed");
		}
		catch (Exception e)
		{
			Console.WriteLine($"[ClassImages] the classes the session did not define are not known: {e}");
		}
	}

	// as IKVM prints those that are defined
	static void Print(int id, string name, byte[] bytes, string loader, string location)
	{
		const int Piece = 60000;
		var text = $"{name}\t{loader}\t{location}\t{Convert.ToBase64String(bytes)}";
		var pieces = (text.Length + Piece - 1) / Piece;
		using var output = Console.OpenStandardOutput();
		for (int i = 0; i < pieces; i++)
			output.Write(System.Text.Encoding.UTF8.GetBytes($"IKVM_CLASS\t{id}\t{i}\t{pieces}\t{text.Substring(i * Piece, Math.Min(Piece, text.Length - i * Piece))}\n"));
	}

	static object KnotLoader() =>
		Call(Call(IkvmClassLoader.LatestInstance.loadClass("net.fabricmc.loader.impl.launch.FabricLauncherBase"), "getLauncher"), "getTargetClassLoader");

	static object Get(object of, string name)
	{
		if (of == null)
			return null;

		return fields.GetOrAdd((java.lang.Object.instancehelper_getClass(of), name), x =>
		{
			var field = x.Of.getDeclaredField(x.Name);
			field.setAccessible(true);
			return field;
		}).get(of);
	}

	static readonly ConcurrentDictionary<(java.lang.Class Of, string Name), java.lang.reflect.Field> fields = new();
	static readonly ConcurrentDictionary<(java.lang.Class Of, string Name), java.lang.reflect.Method> methods = new();

	static object Call(object of, string name)
	{
		return methods.GetOrAdd((of as java.lang.Class ?? java.lang.Object.instancehelper_getClass(of), name), x =>
		{
			var method = x.Of.getMethod(x.Name);
			method.setAccessible(true);
			return method;
		}).invoke(of is java.lang.Class ? null : of);
	}
}

/// <summary>
/// Makes Fabric's class loader an ikvm.lang.ClassImagePolicy, since it defines the game's and its libraries' classes.
/// </summary>
internal class ClassImagesIntoKnotTransform(string name, ClassWriter writer) : ClassVisitor(Opcodes.ASM9, writer)
{
	public static IkvmClassLoaderTransformer Transformer = () => (["net.fabricmc.loader.impl.launch.knot.KnotClassLoader"], typeof(ClassImagesIntoKnotTransform));

	public override void visit(int version, int access, string name, string signature, string superName, string[] interfaces)
	{
		base.visit(version, access, name, signature, superName, [.. interfaces, "ikvm/lang/ClassImagePolicy"]);
	}

	public override void visitEnd()
	{
		Forward("imageFor", "(Ljava/lang/String;Ljava/net/URL;)Ljava/lang/String;", "KnotImageFor", 2);
		Forward("openImage", "(Ljava/lang/String;)Ljava/lang/String;", "OpenImage", 1);
		Forward("changedClasses", "(Ljava/lang/String;)[Ljava/lang/String;", "ChangedClasses", 1);
		Forward("imageLoader", "(Ljava/lang/String;)Ljava/lang/ClassLoader;", "KnotImageLoader", 1);
		Forward("imageConflict", "(Ljava/lang/String;Ljava/lang/String;)V", "Conflict", 2);
		base.visitEnd();
	}

	void Forward(string method, string desc, string target, int args) => Forward(this, method, desc, target, args);

	internal static void Forward(ClassVisitor to, string method, string desc, string target, int args)
	{
		var mv = to.visitMethod(Opcodes.ACC_PUBLIC, method, desc, null, null);
		mv.visitCode();
		for (int i = 1; i <= args; i++)
			mv.visitVarInsn(Opcodes.ALOAD, i);
		mv.visitMethodInsn(Opcodes.INVOKESTATIC, "cli/IkvmClassImages", target, desc, false);
		mv.visitInsn(desc.EndsWith('V') ? Opcodes.RETURN : Opcodes.ARETURN);
		mv.visitMaxs(0, 0);
		mv.visitEnd();
	}
}

/// <summary>
/// Tells IkvmClassImages which jars Fabric's class loader leaves to its parent.
/// </summary>
internal class KnotParentClassPathTransform(string name, ClassWriter writer) : ClassVisitor(Opcodes.ASM9, writer)
{
	public static IkvmClassLoaderTransformer Transformer = () => (["net.fabricmc.loader.impl.launch.knot.KnotClassDelegate"], typeof(KnotParentClassPathTransform));

	public override MethodVisitor visitMethod(int access, string name, string desc, string signature, string[] exceptions)
	{
		var mv = base.visitMethod(access, name, desc, signature, exceptions);
		return name == "setValidParentClassPath" && desc == "(Ljava/util/Collection;)V" ? new Tell(mv, desc) : mv;
	}

	// a visitor of its own: ASM copies a method whose visitor is the writer's as it was, without what is added to it
	class Tell(MethodVisitor mv, string desc) : MethodVisitor(Opcodes.ASM9, mv)
	{
		public override void visitCode()
		{
			base.visitCode();
			visitVarInsn(Opcodes.ALOAD, 1);
			visitMethodInsn(Opcodes.INVOKESTATIC, "cli/IkvmClassImages", "KnotParentClassPath", desc, false);
		}
	}
}

/// <summary>
/// Tells IkvmClassImages when Mixin has read its configurations.
/// </summary>
internal class MixinsKnownTransform(string name, ClassWriter writer) : ClassVisitor(Opcodes.ASM9, writer)
{
	public static IkvmClassLoaderTransformer Transformer = () => (["org.spongepowered.asm.mixin.transformer.MixinProcessor"], typeof(MixinsKnownTransform));

	private bool told;

	public override MethodVisitor visitMethod(int access, string name, string desc, string signature, string[] exceptions)
	{
		var mv = base.visitMethod(access, name, desc, signature, exceptions);
		return name == "prepareConfigs" && desc.EndsWith(")I", StringComparison.Ordinal) ? new Tell(mv, this) : mv;
	}

	public override void visitEnd()
	{
		if (!told)
			Console.WriteLine($"[ClassImages] {name} has no prepareConfigs");
		base.visitEnd();
	}

	class Tell(MethodVisitor mv, MixinsKnownTransform of) : MethodVisitor(Opcodes.ASM9, mv)
	{
		public override void visitInsn(int opcode)
		{
			if (opcode == Opcodes.IRETURN)
			{
				of.told = true;
				visitVarInsn(Opcodes.ALOAD, 0);
				visitMethodInsn(Opcodes.INVOKESTATIC, "cli/IkvmClassImages", "MixinsKnown", "(Ljava/lang/Object;)V", false);
			}

			base.visitInsn(opcode);
		}
	}
}
