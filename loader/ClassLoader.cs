global using IkvmClassLoaderDll = (string[] Prefixes, string Name);
global using IkvmClassLoaderTransformer = System.Func<(string[] Classes, System.Type Visitor)>;

using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using IKVM.Runtime;

internal class SafeClassWriter(org.objectweb.asm.ClassReader reader, int flags) : org.objectweb.asm.ClassWriter(reader, flags)
{
	protected override string getCommonSuperClass(string type1, string type2)
	{
		try { return base.getCommonSuperClass(type1, type2); }
		catch (Exception) { return "java/lang/Object"; }
	}
}

class AssemblyURLConnection : java.net.JarURLConnection
{
	private readonly java.net.URL JarUrl;
	private readonly string AssemblyName;
	private readonly string ResourceName;

	public AssemblyURLConnection(java.net.URL jarUrl, string assemblyName, string resourceName)
		: base(new java.net.URL("jar:" + jarUrl + "!/"))
	{
		JarUrl = jarUrl;
		AssemblyName = assemblyName;
		ResourceName = resourceName;
	}

	public override java.net.URL getJarFileURL() => JarUrl;
	public override java.util.jar.JarFile getJarFile() => null;
	public override java.util.jar.JarEntry getJarEntry() => null;
	public override void connect() { }

	public override java.io.InputStream getInputStream()
		=> IkvmClassLoader.LatestInstance.OpenAssemblyResource(AssemblyName, ResourceName);
}

class AssemblyURLStreamHandler : java.net.URLStreamHandler
{
	protected override java.net.URLConnection openConnection(java.net.URL url)
	{
		var assemblyName = url.getHost();
		var resourceName = url.getFile();
		if (resourceName.StartsWith("/")) resourceName = resourceName[1..];
		return new AssemblyURLConnection(new java.net.URL("file", "", $"/dlls/{assemblyName}.dll"), assemblyName, resourceName);
	}
}

class IkvmURLStreamHandlerFactory : java.net.URLStreamHandlerFactory
{
	public java.net.URLStreamHandler createURLStreamHandler(string protocol)
	{
		if (protocol == "assembly:")
			return new AssemblyURLStreamHandler();

		return null;
	}
}

internal sealed class IkvmClassLoader : java.net.URLClassLoader, ikvm.lang.LinkTrustPolicy, ikvm.lang.ClassImagePolicy
{
	static IkvmClassLoader()
	{
		java.net.URL.setURLStreamHandlerFactory(new IkvmURLStreamHandlerFactory());
	}

	[DllImport("Emscripten")]
	private static extern void classloader_debug([MarshalAs(UnmanagedType.LPUTF8Str)] string log);
	[DllImport("Emscripten")]
	private static extern void classloader_set_mono_assembly_filename(IntPtr assembly, [MarshalAs(UnmanagedType.LPUTF8Str)] string filename);

	private readonly java.lang.ClassLoader systemLoader;
	private readonly List<(string Name, string[] Prefixes, java.lang.ClassLoader Loader)> dllLoaders;
	private readonly List<(string[] Classes, Type Visitor)> classTransformers;

	public static IkvmClassLoader LatestInstance;

	private static java.lang.ClassLoader CreateAssemblyClassLoader(string name, Assembly assembly)
	{
		var ptr = (IntPtr)assembly.GetType().GetMethod("GetUnderlyingNativeHandle", BindingFlags.Instance | BindingFlags.NonPublic).Invoke(assembly, []);
		classloader_set_mono_assembly_filename(ptr, $"/dlls/{name}.dll");

		var context = typeof(JVM).GetProperty("Context", BindingFlags.Static | BindingFlags.NonPublic)?.GetValue(null)
			?? throw new InvalidOperationException("IKVM runtime context is unavailable.");

		var classLoaderFactory = context.GetType().GetProperty("AssemblyClassLoaderFactory", BindingFlags.Instance | BindingFlags.Public)?.GetValue(context)
			?? throw new InvalidOperationException("IKVM assembly class loader factory is unavailable.");

		var loader = classLoaderFactory.GetType().GetMethod("FromAssembly", BindingFlags.Instance | BindingFlags.Public)?.Invoke(classLoaderFactory, [assembly])
			?? throw new InvalidOperationException($"Failed creating IKVM class loader for assembly '{assembly.FullName}'.");

		var javaClassLoader = loader.GetType().GetMethod("GetJavaClassLoader", BindingFlags.Instance | BindingFlags.NonPublic)?.Invoke(loader, []);
		if (javaClassLoader is not java.lang.ClassLoader typedLoader)
		{
			throw new InvalidOperationException($"Failed obtaining Java class loader for assembly '{assembly.FullName}'.");
		}

		return typedLoader;
	}

	public IkvmClassLoader(string[] jars, IkvmClassLoaderDll[] dlls, IkvmClassLoaderTransformer[] transformers)
		: base([.. from jar in jars select new java.net.URL("file", "", jar)], null)
	{
		dllLoaders =
		[
			("IkvmWasm", new[] { "cli.Ikvm" }, CreateAssemblyClassLoader("IkvmWasm", typeof(IkvmClassLoader).Assembly)),
			.. from dll in dlls
			   select (dll.Name, dll.Prefixes, CreateAssemblyClassLoader(dll.Name, Assembly.Load(dll.Name))),
		];
		systemLoader = getSystemClassLoader();

		classTransformers = [];
		foreach (var transformerInit in transformers)
		{
			var transformer = transformerInit();
			Type baseType = transformer.Visitor;
			while (baseType != typeof(object))
			{
				baseType = baseType.BaseType;
				if (baseType == typeof(org.objectweb.asm.ClassVisitor))
					goto End;
			}
			throw new InvalidOperationException("transformer must inherit from ClassVisitor");
		End:
			classTransformers.Add(transformer);
		}

		LatestInstance = this;
	}

	private void MaybeDefinePackage(string name)
	{
		int lastDot = name.LastIndexOf(".");
		if (lastDot < 0)
			return;

		string packageName = name[..lastDot];

		if (getPackage(packageName) == null)
		{
			definePackage(
				packageName,
				null, // specTitle
				null, // specVersion
				null, // specVendor
				null, // implTitle
				null, // implVersion
				null, // implVendor
				null  // sealBase
			);
		}
	}

	/// <summary>
	/// The classes transformed before they were to be defined, to compare them with an image's: what went in, and what came out.
	/// </summary>
	private readonly ConcurrentDictionary<string, (byte[] From, byte[] To)> transformed = new();

	/// <summary>
	/// A class of the class path as the transforms leave it, or null if there is none.
	/// </summary>
	internal byte[] ReadTransformed(string name)
	{
		if (findResource(name.Replace('.', '/') + ".class") is not { } url)
			return null;

		var bytes = ReadAll(url);
		var to = TransformClassBytecode(this, name, bytes);
		transformed[name] = (bytes, to);
		return to;
	}

	public byte[] TransformClassBytecode(java.lang.ClassLoader forLoader, string name, byte[] bytes)
	{
		if (transformed.TryRemove(name, out var earlier) && bytes.AsSpan().SequenceEqual(earlier.From))
			return earlier.To;

		bytes = Transform(classTransformers, name, bytes);
		return name == testChange ? WithField(bytes) : bytes;
	}

	/// <summary>The class as the transformers for its name leave it.</summary>
	internal static byte[] Transform(IEnumerable<(string[] Classes, Type Visitor)> transformers, string name, byte[] bytes)
	{
		foreach (var (classes, visitorClass) in transformers)
		{
			if (!classes.Any(x => name == x))
				continue;

			classloader_debug($"[IkvmClassLoader] applying transformer {visitorClass} to '{name}'");

			try
			{
				org.objectweb.asm.ClassReader reader = new(bytes);
				org.objectweb.asm.ClassWriter writer = new SafeClassWriter(reader, org.objectweb.asm.ClassWriter.COMPUTE_FRAMES | org.objectweb.asm.ClassWriter.COMPUTE_MAXS);
				var visitor = (org.objectweb.asm.ClassVisitor)Activator.CreateInstance(visitorClass, [name, writer]);
				reader.accept(visitor, 0);

				bytes = writer.toByteArray();
			}
			catch (Exception e)
			{
				ExceptionLogging.WriteException(e, $"[IkvmClassLoader] transformer {visitorClass} failed on '{name}'");
				throw;
			}
		}

		return bytes;
	}

	// a test: defines the class of this name from other bytes than those a class image has, for a reason nothing knows of
	private static readonly string testChange = Environment.GetEnvironmentVariable("IKVM_CLASS_IMAGE_TEST_CHANGE");

	private static byte[] WithField(byte[] bytes)
	{
		org.objectweb.asm.ClassReader reader = new(bytes);
		org.objectweb.asm.ClassWriter writer = new(reader, 0);
		reader.accept(writer, 0);
		writer.visitField(org.objectweb.asm.Opcodes.ACC_PUBLIC | org.objectweb.asm.Opcodes.ACC_STATIC | org.objectweb.asm.Opcodes.ACC_FINAL | org.objectweb.asm.Opcodes.ACC_SYNTHETIC, "ikvmcraft$test", "I", null, null).visitEnd();
		return writer.toByteArray();
	}

	private static byte[] ReadAll(java.net.URL url)
	{
		var stream = url.openStream();
		try
		{
			var output = new java.io.ByteArrayOutputStream();
			var buffer = new byte[8192];
			int n;
			while ((n = stream.read(buffer)) > 0)
			{
				output.write(buffer, 0, n);
			}
			return output.toByteArray();
		}
		finally
		{
			stream.close();
		}
	}

	protected override java.lang.Class findClass(string name)
	{
		var resourcePath = name.Replace('.', '/') + ".class";
		var url = findResource(resourcePath)
			?? throw new java.lang.ClassNotFoundException(name);

		java.net.URL codeSourceUrl = url;
		var urlStr = url.toString();
		if (urlStr.StartsWith("jar:", StringComparison.OrdinalIgnoreCase))
		{
			var jarPath = urlStr["jar:".Length..];
			var bangSlash = jarPath.IndexOf("!/", StringComparison.Ordinal);
			if (bangSlash >= 0)
				jarPath = jarPath[..bangSlash];
			codeSourceUrl = new java.net.URL(jarPath);
		}
		java.security.CodeSource codeSource = new(codeSourceUrl, (java.security.cert.Certificate[])null);
		java.security.ProtectionDomain protectionDomain = new(codeSource, null, this, null);

		var bytes = IkvmClassImages.Vouched(this, IkvmClassImages.ImageFor(name, codeSourceUrl), name) ?? TransformClassBytecode(this, name, ReadAll(url));
		MaybeDefinePackage(name);
		var defined = defineClass(name, bytes, 0, bytes.Length, protectionDomain);
		return defined;
	}

	public override java.net.URL getResource(string name)
	{
		if (!name.EndsWith(".class", StringComparison.Ordinal))
			return base.getResource(name);

		var klass = name[0..^6].Replace("/", ".");

		foreach (var (assemblyName, prefixes, _) in dllLoaders)
		{
			if (!prefixes.Any(x => klass.StartsWith(x, StringComparison.Ordinal)))
				continue;

			classloader_debug($"[IkvmClassLoader] '{name}' resource loaded from asm {assemblyName}");
			return new java.net.URL("assembly:", assemblyName, name);
		}

		return base.getResource(name);
	}

	public override java.util.Enumeration getResources(string name)
	{
		if (name.EndsWith(".class", StringComparison.Ordinal))
		{
			var klass = name[0..^6].Replace("/", ".");

			foreach (var (assemblyName, prefixes, _) in dllLoaders)
			{
				if (!prefixes.Any(x => klass.StartsWith(x, StringComparison.Ordinal)))
					continue;

				classloader_debug($"[IkvmClassLoader] '{name}' resources resolved from asm {assemblyName}");
				var urls = new java.util.Vector();
				urls.add(new java.net.URL("assembly:", assemblyName, name));
				return urls.elements();
			}
		}

		return base.getResources(name);
	}

	internal java.io.InputStream OpenAssemblyResource(string assemblyName, string resourceName)
	{
		foreach (var (name, _, loader) in dllLoaders)
			if (name == assemblyName)
				return loader.getResourceAsStream(resourceName);

		return null;
	}

	public string imageFor(string className, java.net.URL codeSource) => IkvmClassImages.ImageFor(className, codeSource);
	public string openImage(string image) => IkvmClassImages.OpenImage(image);
	public string[] changedClasses(string image) => IkvmClassImages.ChangedByApp(image);
	public java.lang.ClassLoader imageLoader(string image) => null;
	public void imageConflict(string image, string className) => IkvmClassImages.Conflict(image, className);

	internal string[] TransformedClasses => [.. classTransformers.SelectMany(x => x.Classes)];

	public bool isEagerLinkSafe(string name)
	{
		if (name.StartsWith("java.", StringComparison.Ordinal) || name.StartsWith("javax.", StringComparison.Ordinal) || name.StartsWith("sun.", StringComparison.Ordinal))
			return true;

		foreach (var (_, prefixes, _) in dllLoaders)
			if (prefixes.Any(x => name.StartsWith(x, StringComparison.Ordinal)))
				return true;

		return false;
	}

	protected override java.lang.Class loadClass(string name, bool resolve)
	{
		lock (getClassLoadingLock(name))
		{
			string loadedFrom = "[already loaded]";
			java.lang.Class cls = findLoadedClass(name);
			bool fastpath = false;

			if (name.StartsWith("java.", StringComparison.Ordinal) || name.StartsWith("javax.", StringComparison.Ordinal) || name.StartsWith("sun.", StringComparison.Ordinal))
			{
				cls ??= systemLoader.loadClass(name);

				if (resolve)
				{
					resolveClass(cls);
				}

				return cls;
			}

			if (!fastpath && cls is null)
			{
				foreach (var (assemblyName, prefixes, loader) in dllLoaders)
				{
					if (!prefixes.Any(x => name.StartsWith(x, StringComparison.Ordinal)))
						continue;

					loadedFrom = $"assembly {assemblyName}";
					cls = loader.loadClass(name);
					fastpath = true;
					break;
				}
			}

			if (!fastpath && cls is null)
			{
				try
				{
					cls = base.loadClass(name, resolve);
					loadedFrom = "URLClassLoader";
					resolve = false;
				}
				catch (java.lang.ClassNotFoundException cnf)
				{
					Console.WriteLine($"[IkvmClassLoader] '{name}' miss in URLClassLoader: {cnf.getClass().getName()}: {cnf.getMessage()}");
				}
				catch (Exception ex)
				{
					Console.WriteLine($"[IkvmClassLoader] '{name}' EXCEPTION in URLClassLoader: {ex.GetType().Name}: {ex.Message}\n{ex.StackTrace}");
				}
			}

			if (cls is null)
			{
				cls = systemLoader.loadClass(name);
				loadedFrom = "system";
			}

			if (resolve)
			{
				resolveClass(cls);
			}

			classloader_debug($"[IkvmClassLoader] '{name}' loaded from {loadedFrom}");
			return cls;
		}
	}
}
