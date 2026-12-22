using System;
using System.Collections.Generic;
using System.Linq;
using org.objectweb.asm;
using org.objectweb.asm.tree;

// BlockState's cache answers "is this face sturdy" for 6 directions and 3 support types, and Blocks.<clinit> computes all 18
// for every one of the game's ~30,000 states, most of them never asked about. Fill the table when isFaceSturdy first reads it.
//
// The constructor's `this.faceSturdy = new boolean[...]` and the loop after it move into a method that returns the table; the
// readers call it when the field is still null. It fills a local array and stores the field last, so another thread sees a
// whole table or none (two threads may both compute it: the answer depends on the state alone).
//
// Matched by shape, not by name: the class has one boolean[] field, and its constructor ends that loop where the loop's first
// jump goes. Knot hands over the class after Mixin has run; one a mod has mixed into is left alone.
internal class LazyFaceSturdyTransform(string name, ClassWriter writer) : ClassNode(Opcodes.ASM9)
{
	private const string StateField = "ikvmcraft$state";
	private const string Filler = "ikvmcraft$faceSturdy";

	public static bool Enabled => Environment.GetEnvironmentVariable("IKVM_LAZY_FACE_STURDY") != "0";

	public static IkvmClassLoaderTransformer Transformer = () =>
	{
		var klass = Mappings.CurrentMappings.GetClass("net.minecraft.world.level.block.state.BlockBehaviour$BlockStateBase$Cache");
		return (klass is not null ? new[] { klass.Name } : Array.Empty<string>(), typeof(LazyFaceSturdyTransform));
	};

	public override void visitEnd()
	{
		var refusal = Patch();
		if (refusal is not null)
			Console.WriteLine($"[IKVM] LazyFaceSturdy: leaving {name} unchanged: {refusal}");

		accept(writer);
	}

	// Checks everything before it changes anything; returns why the class does not qualify, or null.
	private string Patch()
	{
		var allMethods = methods.toArray().Cast<MethodNode>().ToArray();
		if (allMethods.Any(IsMixedIn))
			return "a mixin targets it";

		var tables = fields.toArray().Cast<FieldNode>().Where(x => x.desc == "[Z" && (x.access & Opcodes.ACC_STATIC) == 0).ToArray();
		var ctors = allMethods.Where(x => x.name == "<init>").ToArray();
		if (tables.Length != 1 || ctors.Length != 1)
			return $"{tables.Length} boolean[] fields and {ctors.Length} constructors";

		var table = tables[0];
		var ctor = ctors[0];
		if ((table.access & Opcodes.ACC_PRIVATE) == 0)
			return "other classes may read the table"; // 1.16.1's do
		var args = org.objectweb.asm.Type.getArgumentTypes(ctor.desc);
		if (args.Length != 1 || ctor.tryCatchBlocks.size() != 0)
			return $"constructor {ctor.desc}";

		bool IsTable(AbstractInsnNode insn, int opcode) =>
			insn is FieldInsnNode f && f.getOpcode() == opcode && f.owner == base.name && f.name == table.name;
		static bool IsThis(AbstractInsnNode insn) => insn is VarInsnNode v && v.getOpcode() == Opcodes.ALOAD && v.@var == 0;

		// this.table = new boolean[...]
		var code = ctor.instructions.toArray();
		var stores = Enumerable.Range(0, code.Length).Where(i => IsTable(code[i], Opcodes.PUTFIELD)).ToArray();
		if (stores.Length != 1)
			return $"{stores.Length} stores of the table";
		var store = stores[0];
		var start = store;
		while (start > 0 && !IsThis(code[start]))
			start--;
		if (!IsThis(code[start]) || code[store - 1] is not IntInsnNode { operand: Opcodes.T_BOOLEAN })
			return "the table's allocation";

		// ... through the loop, which the first jump after the store leaves
		var exit = (code.Skip(store).FirstOrDefault(x => x is JumpInsnNode) as JumpInsnNode)?.label;
		var end = Array.IndexOf(code, exit);
		if (exit is null || end <= store)
			return "no loop after the allocation";

		var region = code[start..end];
		var inside = new HashSet<AbstractInsnNode>(region);
		var written = new HashSet<int>();
		for (var i = 0; i < region.Length; i++)
		{
			switch (region[i])
			{
				case JumpInsnNode j when j.label != exit && !inside.Contains(j.label):
				case TableSwitchInsnNode or LookupSwitchInsnNode:
				case InsnNode n when n.getOpcode() is >= Opcodes.IRETURN and <= Opcodes.RETURN:
					return "the loop leaves some other way";
				case FieldInsnNode f when f.getOpcode() == Opcodes.PUTFIELD && region[i] != code[store]:
					return "the loop stores another field";
				case FieldInsnNode when IsTable(region[i], Opcodes.GETFIELD) && !IsThis(region[i - 1]):
					return "a read of the table through another object";
				case VarInsnNode v when v.getOpcode() >= Opcodes.ISTORE:
					written.Add(v.@var);
					break;
				case VarInsnNode v when v.@var > 1 && !written.Contains(v.@var):
					return $"the loop reads local {v.@var} of the constructor";
			}
		}
		if (code.Where(x => !inside.Contains(x)).Any(x => x is JumpInsnNode j && (j.label == exit || inside.Contains(j.label))))
			return "a jump into the loop";

		var readers = new List<(MethodNode Method, FieldInsnNode Read)>();
		foreach (var method in allMethods.Where(x => x != ctor))
			foreach (var insn in method.instructions.toArray())
				if (IsTable(insn, Opcodes.GETFIELD))
				{
					if (!IsThis(insn.getPrevious()) || (method.access & Opcodes.ACC_STATIC) != 0)
						return $"a read of the table in {method.name}";
					readers.Add((method, (FieldInsnNode)insn));
				}
		if (readers.Count == 0)
			return "nothing reads the table";

		// Everything matched. The constructor keeps the state instead of filling the table.
		var stateDesc = args[0].getDescriptor();
		table.access &= ~Opcodes.ACC_FINAL;
		fields.add(new FieldNode(Opcodes.ACC_PRIVATE | Opcodes.ACC_FINAL | Opcodes.ACC_SYNTHETIC, StateField, stateDesc, null, null));

		var filler = new MethodNode(Opcodes.ASM9, Opcodes.ACC_PRIVATE | Opcodes.ACC_SYNTHETIC, Filler, "()[Z", null, null);
		var local = ctor.maxLocals;
		var done = new LabelNode();
		filler.instructions.add(new VarInsnNode(Opcodes.ALOAD, 0));
		filler.instructions.add(new FieldInsnNode(Opcodes.GETFIELD, base.name, StateField, stateDesc));
		filler.instructions.add(new VarInsnNode(Opcodes.ASTORE, 1));
		foreach (var insn in region)
		{
			ctor.instructions.remove(insn);
			if (insn is JumpInsnNode jump && jump.label == exit)
				jump.label = done;

			if (insn == region[0])
				continue; // the store's receiver
			if (IsTable(insn, Opcodes.PUTFIELD))
			{
				filler.instructions.add(new VarInsnNode(Opcodes.ASTORE, local));
			}
			else if (IsTable(insn, Opcodes.GETFIELD))
			{
				filler.instructions.remove(filler.instructions.getLast()); // its receiver
				filler.instructions.add(new VarInsnNode(Opcodes.ALOAD, local));
			}
			else
			{
				filler.instructions.add(insn);
			}
		}
		filler.instructions.add(done);
		filler.instructions.add(new MethodInsnNode(Opcodes.INVOKESTATIC, "java/lang/invoke/VarHandle", "releaseFence", "()V", false));
		filler.instructions.add(new VarInsnNode(Opcodes.ALOAD, 0));
		filler.instructions.add(new VarInsnNode(Opcodes.ALOAD, local));
		filler.instructions.add(new FieldInsnNode(Opcodes.PUTFIELD, base.name, table.name, "[Z"));
		filler.instructions.add(new VarInsnNode(Opcodes.ALOAD, local));
		filler.instructions.add(new InsnNode(Opcodes.ARETURN));
		methods.add(filler);

		var keep = new InsnList();
		keep.add(new VarInsnNode(Opcodes.ALOAD, 0));
		keep.add(new VarInsnNode(Opcodes.ALOAD, 1));
		keep.add(new FieldInsnNode(Opcodes.PUTFIELD, base.name, StateField, stateDesc));
		ctor.instructions.insertBefore(exit, keep);
		ctor.localVariables?.clear(); // their ranges name labels that moved

		foreach (var (method, read) in readers)
		{
			var have = new LabelNode();
			var fill = new InsnList();
			fill.add(new InsnNode(Opcodes.DUP));
			fill.add(new JumpInsnNode(Opcodes.IFNONNULL, have));
			fill.add(new InsnNode(Opcodes.POP));
			fill.add(new VarInsnNode(Opcodes.ALOAD, 0));
			fill.add(new MethodInsnNode(Opcodes.INVOKESPECIAL, base.name, Filler, "()[Z", false));
			fill.add(have);
			method.instructions.insert(read, fill);
		}

		return null;
	}

	// Mixin marks every method it merges or generates (org.spongepowered.asm.mixin.transformer.meta.*)
	private static bool IsMixedIn(MethodNode method) =>
		new[] { method.visibleAnnotations, method.invisibleAnnotations }.Where(x => x is not null)
			.SelectMany(x => x.toArray()).Cast<AnnotationNode>()
			.Any(x => x.desc.StartsWith("Lorg/spongepowered/asm/mixin/", StringComparison.Ordinal));
}
