using System;
using System.Linq;
using org.objectweb.asm;
using org.objectweb.asm.tree;

// Main asks for `DataFixers.optimize(types)` before it bootstraps the game and joins the future before it opens the window.
// The optimizing already runs elsewhere (or not at all: LazyDfu), but the call initializes DataFixers, which builds ~250
// schemas on the calling thread, about a second of the boot. Make the whole call on the common pool; the join still waits
// for it, and a thread that needs DataFixers sooner waits for its class initializer, as for any class.
//
// Matched by the call's descriptor, the only one of its shape in Main.main. Minecraft before 1.19.4 has no such call and is
// left alone (it builds the schemas where Minecraft's constructor first asks for them).
internal class BackgroundDataFixersTransform(string name, ClassWriter writer) : ClassNode(Opcodes.ASM9)
{
	private const string Future = "java/util/concurrent/CompletableFuture";
	private const string OptimizeDesc = "(Ljava/util/Set;)Ljava/util/concurrent/CompletableFuture;";
	private const string Helper = "ikvmcraft$buildDataFixers";

	public static bool Enabled => Environment.GetEnvironmentVariable("IKVM_BACKGROUND_DATAFIXERS") != "0";

	public static IkvmClassLoaderTransformer Transformer = () => (["net.minecraft.client.main.Main"], typeof(BackgroundDataFixersTransform));

	public override void visitEnd()
	{
		var calls = methods.toArray().Cast<MethodNode>().Where(x => x.name == "main")
			.SelectMany(x => x.instructions.toArray().Select(insn => (Method: x, Call: insn as MethodInsnNode)))
			.Where(x => x.Call is { desc: OptimizeDesc } && x.Call.getOpcode() == Opcodes.INVOKESTATIC)
			.ToArray();

		if (calls.Length == 1)
			Patch(calls[0].Method, calls[0].Call);
		else
			Console.WriteLine($"[IKVM] BackgroundDataFixers: {calls.Length} calls like DataFixers.optimize in {name}.main, leaving it unchanged");

		accept(writer);
	}

	private void Patch(MethodNode main, MethodInsnNode call)
	{
		var isInterface = (access & Opcodes.ACC_INTERFACE) != 0;

		// the lambda's body is a method of Main, so that linking the call site does not touch DataFixers on this thread
		var helper = new MethodNode(Opcodes.ASM9, Opcodes.ACC_PRIVATE | Opcodes.ACC_STATIC | Opcodes.ACC_SYNTHETIC, Helper, OptimizeDesc, null, null);
		helper.instructions.add(new VarInsnNode(Opcodes.ALOAD, 0));
		helper.instructions.add(new MethodInsnNode(Opcodes.INVOKESTATIC, call.owner, call.name, call.desc, call.itf));
		helper.instructions.add(new InsnNode(Opcodes.ARETURN));
		methods.add(helper);

		var metafactory = new Handle(Opcodes.H_INVOKESTATIC, "java/lang/invoke/LambdaMetafactory", "metafactory",
			"(Ljava/lang/invoke/MethodHandles$Lookup;Ljava/lang/String;Ljava/lang/invoke/MethodType;Ljava/lang/invoke/MethodType;Ljava/lang/invoke/MethodHandle;Ljava/lang/invoke/MethodType;)Ljava/lang/invoke/CallSite;", false);

		// thenCompose(identity()): the caller's join also waits for the future optimize() returns
		var background = new InsnList();
		background.add(new InvokeDynamicInsnNode("get", "(Ljava/util/Set;)Ljava/util/function/Supplier;", metafactory,
			[
				org.objectweb.asm.Type.getMethodType("()Ljava/lang/Object;"),
				new Handle(Opcodes.H_INVOKESTATIC, base.name, Helper, OptimizeDesc, isInterface),
				org.objectweb.asm.Type.getMethodType("()Ljava/util/concurrent/CompletableFuture;"),
			]));
		background.add(new MethodInsnNode(Opcodes.INVOKESTATIC, Future, "supplyAsync", "(Ljava/util/function/Supplier;)Ljava/util/concurrent/CompletableFuture;", false));
		background.add(new MethodInsnNode(Opcodes.INVOKESTATIC, "java/util/function/Function", "identity", "()Ljava/util/function/Function;", true));
		background.add(new MethodInsnNode(Opcodes.INVOKEVIRTUAL, Future, "thenCompose", "(Ljava/util/function/Function;)Ljava/util/concurrent/CompletableFuture;", false));

		main.instructions.insert(call, background);
		main.instructions.remove(call);
	}
}
