using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text.Json;
using System.Threading;
using org.objectweb.asm;

/// <summary>
/// The libraries compiled ahead of time (IKVM class images, ikvm.lang.ClassImagePolicy): which image holds the classes of
/// which jar on the class path. The jars stay on the class path, and the game's class loader reads, transforms and defines
/// their classes as ever; IKVM takes the compiled class when the bytes are the ones it was compiled from. images/index.json,
/// beside the app, lists them (build-images.py). IKVM_CLASS_IMAGES=0 translates everything.
/// </summary>
public static class IkvmClassImages
{
	const string MountPoint = "/images/";

	/// <summary>
	/// One image. Jar "*" is the game's: the classes of the jars that have no image, as they were defined (transformed and mixed)
	/// in the session it was made from, and Owns, those a library's image does not have right for that reason. Changed are the classes a
	/// library's image has as the app's transforms leave them, with the SHA-256 of that.
	/// </summary>
	sealed record Image(string Jar, string File, string[] Refs, string[] Owns = null, Dictionary<string, string> Changed = null);

	const string Game = "*";

	static Dictionary<string, Image> images = new(StringComparer.Ordinal);
	static HashSet<string> owned = [];
	static bool game;

	/// <summary>
	/// Reads which images there are for the jars of a class path.
	/// </summary>
	internal static void Load(string root, IEnumerable<string> classPathJars)
	{
		if (Environment.GetEnvironmentVariable("IKVM_CLASS_IMAGES") == "0")
			return;

		try
		{
			Emscripten.MountFetch(2, root.TrimEnd('/') + "/images", MountPoint);
			Emscripten.MountFetchFile(2, MountPoint + "index.json");
			var index = JsonSerializer.Deserialize<Image[]>(File.ReadAllText(MountPoint + "index.json"), new JsonSerializerOptions { PropertyNameCaseInsensitive = true });

			var jars = classPathJars.Select(Path.GetFileName).ToHashSet(StringComparer.Ordinal);
			var wanted = Environment.GetEnvironmentVariable("IKVM_GAME_IMAGE");
			var usable = index.Where(x => jars.Contains(x.Jar)).ToDictionary(x => Path.GetFileNameWithoutExtension(x.Jar), StringComparer.Ordinal);
			if (index.FirstOrDefault(x => x.Jar == Game && x.File == wanted) is { } ofGame)
				usable.Add(Game, ofGame);

			// an image is only right with the versions of the libraries it was compiled against
			while (usable.FirstOrDefault(x => !x.Value.Refs.All(usable.ContainsKey)) is { Key: not null } image)
				usable.Remove(image.Key);

			images = usable;
			game = usable.TryGetValue(Game, out var of);
			owned = [.. of?.Owns ?? []];
			Console.WriteLine($"[ClassImages] {images.Count - (game ? 1 : 0)} of {jars.Count} jars have an image{(game ? $", the game {of.File}" : "")}");
			if (Environment.GetEnvironmentVariable("IKVM_CLASS_IMAGE_PRINT") == "1") // for build-game-image.py
				foreach (var name in images.Keys)
					Console.WriteLine($"[ClassImages] using {name}");
		}
		catch (Exception e)
		{
			Console.WriteLine($"[ClassImages] none: {e.Message}");
		}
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
		return game && owned.Contains(className) ? Game : ImageFor(className, codeSource) ?? (game ? Game : null);
	}

	public static string OpenImage(string name)
	{
		if (!images.TryGetValue(name, out var image))
			return null;

		Emscripten.MountFetchFile(2, MountPoint + image.File);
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
		if (!game && Environment.GetEnvironmentVariable("IKVM_CLASS_IMAGE_PRINT") == "1") // for build-game-image.py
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
		if (image == Game)
			return [];

		var loader = IkvmClassLoader.LatestInstance;
		var has = images.TryGetValue(image, out var of) ? of.Changed : null;
		return [.. loader.TransformedClasses.Where(x => has == null || !has.TryGetValue(x, out var hash) || !Matches(x, hash))];

		bool Matches(string name, string hash)
		{
			var matches = loader.ReadTransformed(name) is { } bytes && Convert.ToHexStringLower(SHA256.HashData(bytes)) == hash;
			if (!matches)
				Console.WriteLine($"[ClassImages] {name} is not as {image} has it");
			return matches;
		}
	}

	/// <summary>
	/// The same for Fabric's loader, whose classes mods change too. With the game's image those are known: they are in it.
	/// </summary>
	public static string[] ChangedClasses(string image) =>
		image == Game ? [] : [.. ChangedByApp(image), .. game ? [.. owned] : ChangedByMods(image)];

	/// <summary>
	/// The classes mods mix into, which Mixin knows once it has read their configurations (before the first class it could change is
	/// defined, but after those it loads to do so), and those whose access they widen.
	/// </summary>
	static string[] ChangedByMods(string image)
	{
		var processor = Get(Get(Get(KnotLoader(), "delegate"), "mixinTransformer"), "processor");
		var configs = (java.util.List)Get(processor, "configs");
		if (configs == null || configs.isEmpty())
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
			while (early && !MixinsKnown(of))
				Thread.Sleep(10);
			var read = java.lang.Object.instancehelper_getClass(of).getDeclaredMethod("getPostMixinClassByteArray", typeof(string), java.lang.Boolean.TYPE);
			read.setAccessible(true);

			// a mixin is no class to load, but for those that are only accessors: Mixin fills them in
			object[] mixins = [.. ((java.util.List)Get(Get(Get(of, "mixinTransformer"), "processor"), "configs")).toArray().SelectMany(x => ((java.util.List)Get(x, "mixins")).toArray())];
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

			// for build-images.py, those of the libraries as the app alone changes them, whether they came from an image or not
			var app = IkvmClassLoader.LatestInstance;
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

	static bool MixinsKnown(object of) =>
		Get(Get(of, "mixinTransformer"), "processor") is { } processor && Get(processor, "configs") is java.util.List configs && !configs.isEmpty();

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

		var field = java.lang.Object.instancehelper_getClass(of).getDeclaredField(name);
		field.setAccessible(true);
		return field.get(of);
	}

	static object Call(object of, string name)
	{
		var type = of as java.lang.Class ?? java.lang.Object.instancehelper_getClass(of);
		var method = type.getMethod(name);
		method.setAccessible(true);
		return method.invoke(of is java.lang.Class ? null : of);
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
		base.visitEnd();
	}

	void Forward(string method, string desc, string target, int args)
	{
		var mv = visitMethod(Opcodes.ACC_PUBLIC, method, desc, null, null);
		mv.visitCode();
		for (int i = 1; i <= args; i++)
			mv.visitVarInsn(Opcodes.ALOAD, i);
		mv.visitMethodInsn(Opcodes.INVOKESTATIC, "cli/IkvmClassImages", target, desc, false);
		mv.visitInsn(Opcodes.ARETURN);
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
