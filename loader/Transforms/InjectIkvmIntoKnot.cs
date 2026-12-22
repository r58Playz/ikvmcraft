using System.Linq;
using org.objectweb.asm;
using org.objectweb.asm.tree;

public static class IkvmKnotBridge
{
	public static byte[] Transform(java.lang.ClassLoader loader, string name, byte[] array)
	{
		return IkvmClassLoader.LatestInstance.TransformClassBytecode(loader, name, array);
	}

	public static void OnClassDefined(java.lang.Class klass)
	{
		_ = klass;
	}
}

internal class InjectIkvmIntoKnotTransform(string name, ClassWriter writer) : ClassNode(Opcodes.ASM9)
{
	public static IkvmClassLoaderTransformer Transformer = () => {
		return (["net.fabricmc.loader.impl.launch.knot.KnotClassDelegate"], typeof(InjectIkvmIntoKnotTransform));
	};

	public override void visitEnd()
	{
		var tryLoadClass = methods.toArray().Cast<MethodNode>()
			.First(x => x.name == "tryLoadClass" && x.desc == "(Ljava/lang/String;Z)Ljava/lang/Class;");

		var skip = new LabelNode();
		var c = new JavaCursor(tryLoadClass);
		c.GotoNext(
			JavaMoveType.AfterLabels, // it is jumped to
			JavaMatch.ALoad(0),
			JavaMatch.ALoad(out var nameLocal),
			JavaMatch.ILoad(out var fromParentLocal),
			JavaMatch.InvokeSpecial(null, "getPostMixinClassByteArray", "(Ljava/lang/String;Z)[B"),
			JavaMatch.AStore(out var bytearrayLocal));

		// in a start whose classes are known (IkvmClassImages.Load) one that its image has is not read, and no other needs Mixin
		var read = new LabelNode();
		if (methods.toArray().Cast<MethodNode>().Any(x => x.name == "getPreMixinClassByteArray" && x.desc == "(Ljava/lang/String;Z)[B"))
		{
			var mix = new LabelNode();
			c.EmitALoad(nameLocal);
			c.EmitMethod(Opcodes.INVOKESTATIC, "cli/IkvmClassImages", "KnotVouched", "(Ljava/lang/String;)[B");
			c.EmitAStore(bytearrayLocal);
			c.EmitALoad(bytearrayLocal);
			c.EmitJump(Opcodes.IFNONNULL, skip);
			c.EmitMethod(Opcodes.INVOKESTATIC, "cli/IkvmClassImages", "KnotKnowsAll", "()Z");
			c.EmitJump(Opcodes.IFEQ, mix);
			c.EmitALoad(0);
			c.EmitALoad(nameLocal);
			c.EmitVar(Opcodes.ILOAD, fromParentLocal);
			c.EmitMethod(Opcodes.INVOKESPECIAL, "net/fabricmc/loader/impl/launch/knot/KnotClassDelegate", "getPreMixinClassByteArray", "(Ljava/lang/String;Z)[B");
			c.EmitAStore(bytearrayLocal);
			c.EmitJump(Opcodes.GOTO, read);
			c.EmitLabel(mix);
		}

		c.GotoNext(
			JavaMoveType.After,
			JavaMatch.InvokeSpecial(null, "getPostMixinClassByteArray", "(Ljava/lang/String;Z)[B"),
			JavaMatch.AStore());
		c.EmitLabel(read);

		c.EmitALoad(bytearrayLocal);
		c.EmitJump(Opcodes.IFNULL, skip);
		c.EmitALoad(0);
		c.EmitField(Opcodes.GETFIELD, "net/fabricmc/loader/impl/launch/knot/KnotClassDelegate", "classLoader", "Ljava/lang/ClassLoader;");
		c.EmitALoad(nameLocal);
		c.EmitALoad(bytearrayLocal);
		c.EmitMethod(Opcodes.INVOKESTATIC, "cli/IkvmKnotBridge", "Transform", "(Ljava/lang/ClassLoader;Ljava/lang/String;[B)[B");
		c.EmitAStore(bytearrayLocal);
		c.EmitLabel(skip);

		c.GotoNext(
			JavaMoveType.After,
			JavaMatch.Method(Opcodes.INVOKEINTERFACE,
				"net/fabricmc/loader/impl/launch/knot/KnotClassDelegate$ClassLoaderAccess",
				"defineClassFwd",
				"(Ljava/lang/String;[BIILjava/security/CodeSource;)Ljava/lang/Class;", true));
		c.Emit(Opcodes.DUP);
		c.EmitMethod(Opcodes.INVOKESTATIC, "cli/IkvmKnotBridge", "OnClassDefined", "(Ljava/lang/Class;)V");

		accept(writer);
	}
}
