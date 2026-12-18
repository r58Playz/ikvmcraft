using System;
using System.Linq;
using org.objectweb.asm;
using org.objectweb.asm.tree;

// Force Minecraft onto its no-op JVM profiler. for stupid versions like MC 1.18 through 1.21.10 
internal class NoJfrTransform(string name, ClassWriter writer) : ClassNode(Opcodes.ASM9)
{
	private const string ModuleName = "jdk.jfr";
	private const string DisabledModuleName = "jdk.jfr.disabled-by-ikvmcraft";

	public static IkvmClassLoaderTransformer Transformer = () =>
	{
		var klass = Mappings.CurrentMappings.GetClass("net.minecraft.util.profiling.jfr.JvmProfiler");
		return (klass is not null ? new[] { klass.Name } : Array.Empty<string>(), typeof(NoJfrTransform));
	};

	public override void visitEnd()
	{
		var clinit = methods.toArray().Cast<MethodNode>().FirstOrDefault(x => x.name == "<clinit>");
		var patched = 0;
		if (clinit is not null)
		{
			foreach (var insn in clinit.instructions.toArray())
			{
				if (insn is LdcInsnNode ldc && ldc.cst is string s && s == ModuleName)
				{
					ldc.cst = DisabledModuleName;
					patched++;
				}
			}
		}

		if (patched == 0)
			Console.WriteLine($"[IKVM] NoJfr: no \"{ModuleName}\" constant in {name}.<clinit>, leaving unchanged");

		accept(writer);
	}
}
