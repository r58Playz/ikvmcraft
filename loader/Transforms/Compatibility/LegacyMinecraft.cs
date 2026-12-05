using System.Linq;
using org.objectweb.asm;
using org.objectweb.asm.tree;

/// <summary>
/// The pre-1.6 Minecraft Runnable is abstract: its desktop/applet subclasses
/// supply an AWT crash dialog. Make only this old entry point concrete and
/// surface a crash to the launcher's error/log view instead of opening AWT.
/// Installed only for legacyLaunch, never for the modern Minecraft class.
/// </summary>
internal sealed class LegacyMinecraftTransform(string name, ClassWriter writer) : ClassNode(Opcodes.ASM9)
{
    public static IkvmClassLoaderTransformer Transformer = () =>
        (["net.minecraft.client.Minecraft"], typeof(LegacyMinecraftTransform));

    public override void visitEnd()
    {
        access &= ~Opcodes.ACC_ABSTRACT;
        foreach (var method in methods.toArray().Cast<MethodNode>())
        {
            if ((method.access & Opcodes.ACC_ABSTRACT) == 0) continue;
            method.access &= ~Opcodes.ACC_ABSTRACT;
            method.visitCode();
            method.visitTypeInsn(Opcodes.NEW, "java/lang/IllegalStateException");
            method.visitInsn(Opcodes.DUP);
            method.visitLdcInsn("Legacy Minecraft reported a crash. Open Runtime output for the original exception and crash report.");
            method.visitMethodInsn(Opcodes.INVOKESPECIAL, "java/lang/IllegalStateException", "<init>", "(Ljava/lang/String;)V", false);
            method.visitInsn(Opcodes.ATHROW);
            method.visitMaxs(0, 0); // ClassWriter computes frames/maxima.
            method.visitEnd();
        }
        accept(writer);
    }
}
