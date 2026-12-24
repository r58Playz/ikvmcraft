using System;
using System.Collections.Generic;
using System.Linq;
using org.objectweb.asm;
using org.objectweb.asm.tree;

/// <summary>
/// Forge up to 1.12 loads the game through LaunchWrapper's class loader, and RetroFuturaBootstrap's LaunchWrapper is loaded by a system class loader
/// of its own. Both read, transform and define classes themselves, so the app's transforms are applied where they define one, and each may have
/// its classes in an image (IkvmClassImages). What this relies on is the call of defineClass, and in LaunchClassLoader.getClassBytes the field
/// resourceCache, which mods have by that name too.
/// </summary>
internal class LaunchWrapperTransform(string name, ClassWriter writer) : ClassNode(Opcodes.ASM9)
{
	public static IkvmClassLoaderTransformer Transformer = () => ([
		"net.minecraft.launchwrapper.LaunchClassLoader",
		"com.gtnewhorizons.retrofuturabootstrap.RfbSystemClassLoader"], typeof(LaunchWrapperTransform));

	public override void visitEnd()
	{
		int defines = 0, puts = 0;
		foreach (var method in methods.toArray().Cast<MethodNode>())
			foreach (var insn in method.instructions.toArray())
			{
				if (insn is MethodInsnNode { name: "defineClass", desc: "(Ljava/lang/String;[BIILjava/security/CodeSource;)Ljava/lang/Class;" })
				{
					Transform(method, insn);
					defines++;
				}
				else if (insn is MethodInsnNode { owner: "java/util/Map", name: "put" } put && method.name == "getClassBytes" && Receiver(put) is FieldInsnNode { name: "resourceCache", desc: "Ljava/util/Map;" })
				{
					method.instructions.set(put, new MethodInsnNode(Opcodes.INVOKESTATIC, "cli/IkvmClassBytes", "Keep", "(Ljava/util/Map;Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;", false));
					puts++;
				}
			}

		interfaces.add("ikvm/lang/ClassImagePolicy");
		Forward("imageFor", "(Ljava/lang/String;Ljava/net/URL;)Ljava/lang/String;", "LoaderImageFor", "(Ljava/lang/ClassLoader;)Ljava/lang/String;");
		Forward("imageLoader", "(Ljava/lang/String;)Ljava/lang/ClassLoader;", "LoaderOfImage", "(Ljava/lang/ClassLoader;Ljava/lang/String;)Ljava/lang/ClassLoader;");
		ClassImagesIntoKnotTransform.Forward(this, "openImage", "(Ljava/lang/String;)Ljava/lang/String;", "OpenImage", 1);
		ClassImagesIntoKnotTransform.Forward(this, "imageConflict", "(Ljava/lang/String;Ljava/lang/String;)V", "Conflict", 2);

		// to a method that takes the loader and then what this one takes, or none of it
		void Forward(string method, string desc, string target, string to)
		{
			var mv = visitMethod(Opcodes.ACC_PUBLIC, method, desc, null, null);
			mv.visitCode();
			mv.visitVarInsn(Opcodes.ALOAD, 0);
			if (to.Contains(";L"))
				mv.visitVarInsn(Opcodes.ALOAD, 1);
			mv.visitMethodInsn(Opcodes.INVOKESTATIC, "cli/IkvmClassImages", target, to, false);
			mv.visitInsn(Opcodes.ARETURN);
			mv.visitMaxs(0, 0);
			mv.visitEnd();
		}

		Console.WriteLine($"[IKVM] {name}: the app's transforms apply to what it defines ({defines}){(puts > 0 ? $", and it forgets the class files it has read ({puts})" : "")}");
		accept(writer);
	}

	// defineClass (name, bytes, 0, bytes.length, source): the same with IkvmKnotBridge.Transform (this, name, bytes)
	private static void Transform(MethodNode method, AbstractInsnNode call)
	{
		int source = method.maxLocals++, bytes = method.maxLocals++;
		var code = new InsnList();
		code.add(new VarInsnNode(Opcodes.ASTORE, source));
		code.add(new InsnNode(Opcodes.POP2));
		code.add(new VarInsnNode(Opcodes.ASTORE, bytes));
		code.add(new InsnNode(Opcodes.DUP2));
		code.add(new VarInsnNode(Opcodes.ALOAD, bytes));
		code.add(new MethodInsnNode(Opcodes.INVOKESTATIC, "cli/IkvmKnotBridge", "Transform", "(Ljava/lang/ClassLoader;Ljava/lang/String;[B)[B", false));
		code.add(new InsnNode(Opcodes.DUP));
		code.add(new InsnNode(Opcodes.ARRAYLENGTH));
		code.add(new InsnNode(Opcodes.ICONST_0));
		code.add(new InsnNode(Opcodes.SWAP));
		code.add(new VarInsnNode(Opcodes.ALOAD, source));
		method.instructions.insertBefore(call, code);
	}

	// what is on the stack below two values that are locals
	private static AbstractInsnNode Receiver(AbstractInsnNode call)
	{
		var at = call.getPrevious();
		for (int values = 0; at != null && (at.getOpcode() < 0 || at is VarInsnNode && values++ < 2); at = at.getPrevious())
			;
		return at;
	}
}

/// <summary>
/// LaunchClassLoader keeps every class file it has read, for as long as it lives: hundreds of MB with many mods, most of them of classes that are
/// defined already. It can read one again, so only the last ones are kept. What mods put there themselves is no file, and stays.
/// </summary>
public static class IkvmClassBytes
{
	private const long Most = 4 << 20;
	private const int Entry = 64;   // what one costs besides its bytes: a loader can ask for any number of empty ones
	private static readonly Queue<(java.util.Map Cache, object Name, byte[] Bytes)> kept = new();
	private static long size;

	public static object Keep(java.util.Map cache, object name, object bytes)
	{
		var before = cache.put(name, bytes);
		if (bytes is byte[] file)
			lock (kept)
			{
				kept.Enqueue((cache, name, file));
				for (size += file.Length + Entry; size > Most;)
				{
					var (of, oldest, was) = kept.Dequeue();
					size -= was.Length + Entry;
					if (of.get(oldest) == was)
						of.remove(oldest);
				}
			}

		return before;
	}
}
