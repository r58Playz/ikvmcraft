using System;
using System.Linq;
using org.objectweb.asm;
using org.objectweb.asm.tree;

// Mixin stamps a random session id into every method it merges and names the inner classes it generates by a random UUID, so
// the bytes of a mixed class differ from one launch to the next, and no class image could ever hold one. The session id
// becomes a constant, and an inner class is named by what it is generated from (its name and the class it is for; Mixin asks once
// for each pair). Fabric's newer Mixins (0.17.4 for one) name it by its own name already. An injector is named by a number of its
// mixin class and one of its own, both given out in the order mixins are applied, which is the order threads load classes in: the
// first becomes a hash of the mixin's name, and the second 0, as a class has one method of a name and descriptor. The number in the
// name of any other member a mixin adds, which a mixin of several classes gets of the first of them, becomes a hash of the member;
// that of the class @ModifyArgs passes a call's arguments in, a hash of their types.
internal class StableMixinIdsTransform(string name, ClassWriter writer) : ClassNode(Opcodes.ASM9)
{
	private const string Uuid = "java/util/UUID";

	public static IkvmClassLoaderTransformer Transformer = () => ([
		"org.spongepowered.asm.mixin.transformer.MixinProcessor",
		"org.spongepowered.asm.mixin.transformer.MethodMapper",
		"org.spongepowered.asm.mixin.injection.invoke.arg.ArgsClassGenerator",
		"org.spongepowered.asm.mixin.transformer.InnerClassGenerator"], typeof(StableMixinIdsTransform));

	public override void visitEnd()
	{
		if (base.name.EndsWith("MethodMapper", StringComparison.Ordinal))
			NameInjectors();
		if (base.name.EndsWith("ArgsClassGenerator", StringComparison.Ordinal))
			NameArgsClasses();

		var patched = 0;
		foreach (var method in methods.toArray().Cast<MethodNode>())
			foreach (var insn in method.instructions.toArray())
				if (insn is MethodInsnNode { owner: Uuid, name: "randomUUID" } call && Replacement(method) is { } stable)
				{
					method.instructions.insertBefore(call, stable);
					method.instructions.remove(call);
					method.maxStack += 6;
					patched++;
				}

		if (patched == 0 && base.name.EndsWith("MixinProcessor", StringComparison.Ordinal))
			Console.WriteLine($"[IKVM] StableMixinIds: no random id in {name}");

		accept(writer);
	}

	private const string MixinInfo = "org/spongepowered/asm/mixin/transformer/MixinInfo";

	private void NameMembers()
	{
		foreach (var type in new[] { "MethodNode", "FieldNode" })
		{
			var member = "org/objectweb/asm/tree/" + type;
			var method = methods.toArray().Cast<MethodNode>().FirstOrDefault(x => x.name == "getUniqueName" && x.desc == $"(L{MixinInfo};L{member};Ljava/lang/String;{(type == "MethodNode" ? "Z" : "")})Ljava/lang/String;");
			var number = method?.instructions.toArray().OfType<MethodInsnNode>().FirstOrDefault(x => x is { owner: "java/lang/Integer", name: "toHexString" });
			if (number == null)
			{
				Console.WriteLine($"[IKVM] StableMixinIds: a mixin's {type} is not named as expected in {base.name}");
				continue;
			}

			AbstractInsnNode Concat() => new MethodInsnNode(Opcodes.INVOKEVIRTUAL, "java/lang/String", "concat", "(Ljava/lang/String;)Ljava/lang/String;", false);
			Insert(method, number,
				new InsnNode(Opcodes.POP),
				new VarInsnNode(Opcodes.ALOAD, 1),
				new MethodInsnNode(Opcodes.INVOKEVIRTUAL, MixinInfo, "getClassRef", "()Ljava/lang/String;", false),
				new VarInsnNode(Opcodes.ALOAD, 2),
				new FieldInsnNode(Opcodes.GETFIELD, member, "name", "Ljava/lang/String;"),
				Concat(),
				new VarInsnNode(Opcodes.ALOAD, 2),
				new FieldInsnNode(Opcodes.GETFIELD, member, "desc", "Ljava/lang/String;"),
				Concat(),
				new MethodInsnNode(Opcodes.INVOKEVIRTUAL, "java/lang/String", "hashCode", "()I", false));
		}
	}

	private void NameArgsClasses()
	{
		var method = methods.toArray().Cast<MethodNode>().FirstOrDefault(x => x.name == "getArgsClass");
		var types = method?.instructions.toArray().OfType<MethodInsnNode>().FirstOrDefault(x => x.name == "changeDescriptorReturnType")?.getNext() as VarInsnNode;
		var number = method?.instructions.toArray().OfType<MethodInsnNode>().FirstOrDefault(x => x is { owner: "java/lang/Integer", name: "valueOf" });
		if (types == null || number == null)
		{
			Console.WriteLine($"[IKVM] StableMixinIds: classes for arguments are not named as expected in {base.name}");
			return;
		}

		Insert(method, number,
			new InsnNode(Opcodes.POP),
			new VarInsnNode(Opcodes.ALOAD, types.var),
			new MethodInsnNode(Opcodes.INVOKEVIRTUAL, "java/lang/String", "hashCode", "()I", false),
			new LdcInsnNode(java.lang.Integer.valueOf(int.MaxValue)),
			new InsnNode(Opcodes.IAND));
	}

	private static void Insert(MethodNode method, AbstractInsnNode before, params AbstractInsnNode[] insns)
	{
		foreach (var insn in insns)
			method.instructions.insertBefore(before, insn);
		method.maxStack += 3;
	}

	private void NameInjectors()
	{
		NameMembers();

		var all = methods.toArray().Cast<MethodNode>();
		var ofClass = all.FirstOrDefault(x => x is { name: "getClassUID", desc: "(Ljava/lang/String;)Ljava/lang/String;" });
		var ofMethod = all.FirstOrDefault(x => x is { name: "getMethodUID", desc: "(Ljava/lang/String;Ljava/lang/String;Z)Ljava/lang/String;" });
		if (ofClass == null || ofMethod == null || !all.Any(x => x is { name: "finagle", desc: "(I)Ljava/lang/String;" }))
		{
			Console.WriteLine($"[IKVM] StableMixinIds: injectors are not named as expected in {base.name}");
			return;
		}

		Body(ofClass, 1,
			new VarInsnNode(Opcodes.ALOAD, 0),
			new MethodInsnNode(Opcodes.INVOKEVIRTUAL, "java/lang/String", "hashCode", "()I", false),
			new MethodInsnNode(Opcodes.INVOKESTATIC, base.name, "finagle", "(I)Ljava/lang/String;", false),
			new InsnNode(Opcodes.ARETURN));
		Body(ofMethod, 1, new LdcInsnNode("000"), new InsnNode(Opcodes.ARETURN));

		static void Body(MethodNode method, int stack, params AbstractInsnNode[] body)
		{
			method.instructions.clear();
			method.tryCatchBlocks.clear();
			method.localVariables?.clear();
			foreach (var insn in body)
				method.instructions.add(insn);
			method.maxStack = stack;
		}
	}

	private static InsnList Replacement(MethodNode method)
	{
		var list = new InsnList();
		if (method.name == "<init>")
		{
			list.add(new TypeInsnNode(Opcodes.NEW, Uuid));
			list.add(new InsnNode(Opcodes.DUP));
			list.add(new InsnNode(Opcodes.LCONST_0));
			list.add(new InsnNode(Opcodes.LCONST_0));
			list.add(new MethodInsnNode(Opcodes.INVOKESPECIAL, Uuid, "<init>", "(JJ)V", false));
			return list;
		}

		// static String getUniqueReference(String originalName, ClassInfo target)
		var args = org.objectweb.asm.Type.getArgumentTypes(method.desc);
		if ((method.access & Opcodes.ACC_STATIC) == 0 || args.Length != 2 || args[0].getDescriptor() != "Ljava/lang/String;")
			return null;

		list.add(new VarInsnNode(Opcodes.ALOAD, 0));
		list.add(new VarInsnNode(Opcodes.ALOAD, 1));
		list.add(new MethodInsnNode(Opcodes.INVOKEVIRTUAL, "java/lang/Object", "toString", "()Ljava/lang/String;", false));
		list.add(new MethodInsnNode(Opcodes.INVOKEVIRTUAL, "java/lang/String", "concat", "(Ljava/lang/String;)Ljava/lang/String;", false));
		list.add(new MethodInsnNode(Opcodes.INVOKEVIRTUAL, "java/lang/String", "getBytes", "()[B", false));
		list.add(new MethodInsnNode(Opcodes.INVOKESTATIC, Uuid, "nameUUIDFromBytes", "([B)Ljava/util/UUID;", false));
		return list;
	}
}
