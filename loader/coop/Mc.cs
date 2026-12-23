using System;
using System.Collections.Concurrent;
using System.Linq;

// Java's reflection on the running game, by Mojang's names (Mappings translates them for a version that has others).
internal static class Mc
{
	private static java.lang.ClassLoader loader;
	private static readonly ConcurrentDictionary<string, java.lang.Class> classes = new();
	private static readonly ConcurrentDictionary<(string, string), java.lang.reflect.Field> fields = new();
	private static readonly ConcurrentDictionary<(java.lang.Class, string, int), java.lang.reflect.Method[]> methods = new();

	public static void Init(java.lang.ClassLoader gameLoader) => loader = gameLoader;

	public static java.lang.Class Class(string name) => classes.GetOrAdd(name, static n =>
		java.lang.Class.forName(n.StartsWith("net.minecraft.") ? Mappings.CurrentMappings.GetClass(n).Name : n, false, loader));

	public static java.lang.reflect.Field Field(string owner, string name) => fields.GetOrAdd((owner, name), static k =>
	{
		var mapped = k.Item1.StartsWith("net.minecraft.") ? Mappings.CurrentMappings.GetClass(k.Item1).GetField(k.Item2) : k.Item2;
		var f = Class(k.Item1).getDeclaredField(mapped);
		f.setAccessible(true);
		return f;
	});

	public static object Get(string owner, string name, object target = null) => Field(owner, name).get(target);
	public static void Set(string owner, string name, object target, object value) => Field(owner, name).set(target, value);

	// The method a call with these arguments means; desc is Mojang's, for a version whose names are not.
	public static java.lang.reflect.Method Method(string owner, string name, string desc)
	{
		var klass = Class(owner);
		var mapped = owner.StartsWith("net.minecraft.") ? Mappings.CurrentMappings.GetClass(owner).GetMethod(name, desc) : name;
		int count = org.objectweb.asm.Type.getArgumentTypes(desc).Length;
		var m = klass.getDeclaredMethods().Single(x => x.getName() == mapped && !x.isBridge() && x.getParameterCount() == count && Matches(x, desc));
		m.setAccessible(true);
		return m;
	}

	private static bool Matches(java.lang.reflect.Method m, string desc)
	{
		var want = org.objectweb.asm.Type.getArgumentTypes(desc);
		var have = m.getParameterTypes();
		// only the JDK's types keep their names in every version
		for (int i = 0; i < want.Length; i++)
			if (!want[i].getClassName().StartsWith("net.minecraft.") && want[i].getClassName() != org.objectweb.asm.Type.getType(have[i]).getClassName())
				return false;
		return true;
	}

	// target.name(args), for names that no mapping changes (the libraries'): the first public method that takes the arguments
	public static object Call(object target, string name, params object[] args)
	{
		var klass = target as java.lang.Class ?? java.lang.Object.instancehelper_getClass(target);
		var candidates = methods.GetOrAdd((klass, name, args.Length), static k =>
		{
			var found = k.Item1.getMethods().Where(x => x.getName() == k.Item2 && x.getParameterCount() == k.Item3).ToArray();
			foreach (var x in found)
				x.setAccessible(true);
			return found;
		});
		foreach (var m in candidates)
		{
			var types = m.getParameterTypes();
			bool fits = true;
			for (int i = 0; i < args.Length && fits; i++)
				fits = types[i].isPrimitive() ? args[i] is java.lang.Number or java.lang.Boolean : args[i] is null || types[i].isInstance(args[i]);
			if (fits)
				return m.invoke(target is java.lang.Class ? null : target, args);
		}
		throw new java.lang.NoSuchMethodException($"{klass.getName()}.{name}/{args.Length}");
	}

	public static object New(string name, params object[] args)
	{
		foreach (var c in Class(name).getConstructors())
		{
			var types = c.getParameterTypes();
			if (types.Length != args.Length)
				continue;
			bool fits = true;
			for (int i = 0; i < args.Length && fits; i++)
				fits = types[i].isPrimitive() ? args[i] is java.lang.Number or java.lang.Boolean : args[i] is null || types[i].isInstance(args[i]);
			if (fits)
				return c.newInstance(args);
		}
		throw new java.lang.NoSuchMethodException($"new {name}/{args.Length}");
	}
}
