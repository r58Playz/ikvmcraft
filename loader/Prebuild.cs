using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.JavaScript;
using System.Runtime.Loader;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

/// <summary>
/// What a build asks of the app it just made, which it runs in Node (prebuild/): the code of methods that starts are known to call, made by the
/// JIT that would make it on the page. The page never calls this.
/// </summary>
internal static partial class Prebuild
{
	[DllImport("Emscripten")]
	static extern int prebuild_method(string name, out IntPtr why);
	[DllImport("Emscripten")]
	static extern IntPtr prebuild_name(IntPtr method);

	/// <summary>On a thread of its own, with a stack as large as the game's. What it throws arrives, even where it cannot be compiled.</summary>
	static Task<T> OnThread<T>(Func<T> what)
	{
		var done = new TaskCompletionSource<T>();
		new Thread(() =>
		{
			try
			{
				done.SetResult(what());
			}
			catch (Exception e)
			{
				done.SetException(new Exception(e.ToString()));
			}
		}, 16 << 20) { Name = "Prebuild" }.Start();
		return done.Task;
	}

	/// <summary>No version of Minecraft: a transformer of one of its classes, whose name depends on that, finds none to change.</summary>
	sealed class NoMappings : IMappings
	{
		public IClassMapping GetClass(string klass) => null;
	}

	static IEnumerable<(string[] Classes, Type Visitor)> Transformers()
	{
		Mappings.SetMappings(new NoMappings());
		return IkvmWasm.AsmTransformers().Select(x => x());
	}

	/// <summary>The classes the app changes as it loads them, by transformers of its own.</summary>
	[JSExport]
	internal static Task<string> Transformed() => OnThread(() => string.Join('\n', Transformers().SelectMany(x => x.Classes).Distinct()));

	/// <summary>One of those from a library, as the game gets it: what a class image has to be compiled from. As Base64. ROOT is what the app is served from.</summary>
	[JSExport]
	internal static Task<string> Transform(string root, string name, byte[] bytes) => OnThread(() =>
	{
		if (!File.Exists("/ikvm.properties"))
			IkvmWasm.MountIkvm(root);
		return Convert.ToBase64String(IkvmClassLoader.Transform(Transformers(), name, bytes));
	});

	/// <summary>A class image, for the names in the lists to be found. One that refers to others comes after them.</summary>
	[JSExport]
	internal static Task Load(byte[] assembly)
	{
		AssemblyLoadContext.Default.LoadFromStream(new MemoryStream(assembly));
		return Task.CompletedTask;
	}

	/// <summary>
	/// The names of the methods of an earlier start's list (PreparedMethods.cs): all it called, not only those it compiled. What is not in ASSEMBLIES, the app's, or loaded is left out.
	/// </summary>
	[JSExport]
	internal static Task<string> Names(byte[] list, string[] assemblies)
	{
		foreach (var name in assemblies)
			Assembly.Load(name);

		var (images, methods) = (BitConverter.ToInt32(list, 8), BitConverter.ToInt32(list, 12)); // WjPrepHeader, WjPrepImage, WjPrepMethod
		var modules = AppDomain.CurrentDomain.GetAssemblies().Where(x => !x.IsDynamic).Select(x => x.ManifestModule).DistinctBy(x => x.ModuleVersionId).ToDictionary(x => x.ModuleVersionId);
		var names = new StringBuilder();
		for (var i = 0; i < methods; i++)
		{
			var at = 16 + 20 * images + 8 * i;
			if (!modules.TryGetValue(new Guid(list.AsSpan(16 + 20 * BitConverter.ToInt32(list, at), 16)), out var module))
				continue;
			try
			{
				var name = prebuild_name(module.ResolveMethod(BitConverter.ToInt32(list, at + 4)).MethodHandle.Value);
				names.Append(Marshal.PtrToStringUTF8(name)).Append('\n');
				Marshal.FreeHGlobal(name);
			}
			catch (Exception e) when (e is TypeLoadException or FileNotFoundException or FileLoadException or ArgumentException or BadImageFormatException)
			{
			}
		}
		return Task.FromResult(names.ToString());
	}

	/// <summary>Compiles the methods of these names (mono's interp-prebuild.inc), and says which it could not. Their code goes to the console, for codeimage.py.</summary>
	[JSExport]
	internal static Task<string> Compile(string[] names) => OnThread(() =>
	{
		var (made, absent, log) = (0, 0, new StringWriter());
		foreach (var name in names)
		{
			int result;
			var why = IntPtr.Zero;
			try
			{
				result = prebuild_method(name, out why);
			}
			catch (Exception e)
			{
				log.Write($"threw {e.GetType().Name}\t{name}\n");
				continue;
			}
			if (result > 0)
				made++;
			else if (result == 0)
				absent++;
			else
				log.Write($"{Marshal.PtrToStringUTF8(why) ?? "?"}\t{name}\n");
		}
		return $"{made} {absent}\n{log}";
	});
}
