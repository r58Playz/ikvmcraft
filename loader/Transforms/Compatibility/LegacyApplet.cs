using System.Linq;
using org.objectweb.asm;
using org.objectweb.asm.tree;

/// <summary>
/// Java 25 removed java.applet, but resolving the old Minecraft constructor
/// still resolves MinecraftApplet. Keep the shell's method signatures (some
/// are obfuscated) without inheriting Applet or constructing a desktop window.
/// The launcher always passes null for the applet/canvas constructor arguments.
/// </summary>
internal sealed class LegacyAppletTransform(string name, ClassWriter writer) : ClassNode(Opcodes.ASM9)
{
    public static IkvmClassLoaderTransformer Transformer = () =>
        (["net.minecraft.client.MinecraftApplet"], typeof(LegacyAppletTransform));

    public override void visitEnd()
    {
        superName = "java/lang/Object";
        access &= ~Opcodes.ACC_ABSTRACT;
        foreach (var original in methods.toArray().Cast<MethodNode>())
        {
            // Don't retain Applet bytecode, exception handlers or stack maps.
            var method = new MethodNode(original.access & ~(Opcodes.ACC_ABSTRACT | Opcodes.ACC_NATIVE), original.name, original.desc, null, null);
            method.visitCode();
            if (method.name == "<init>")
            {
                method.visitVarInsn(Opcodes.ALOAD, 0);
                method.visitMethodInsn(Opcodes.INVOKESPECIAL, "java/lang/Object", "<init>", "()V", false);
                method.visitInsn(Opcodes.RETURN);
            }
            else
            {
                var result = org.objectweb.asm.Type.getReturnType(method.desc);
                switch (result.getSort())
                {
                    case org.objectweb.asm.Type.VOID: method.visitInsn(Opcodes.RETURN); break;
                    case org.objectweb.asm.Type.LONG: method.visitInsn(Opcodes.LCONST_0); method.visitInsn(Opcodes.LRETURN); break;
                    case org.objectweb.asm.Type.FLOAT: method.visitInsn(Opcodes.FCONST_0); method.visitInsn(Opcodes.FRETURN); break;
                    case org.objectweb.asm.Type.DOUBLE: method.visitInsn(Opcodes.DCONST_0); method.visitInsn(Opcodes.DRETURN); break;
                    case org.objectweb.asm.Type.OBJECT:
                    case org.objectweb.asm.Type.ARRAY: method.visitInsn(Opcodes.ACONST_NULL); method.visitInsn(Opcodes.ARETURN); break;
                    default: method.visitInsn(Opcodes.ICONST_0); method.visitInsn(Opcodes.IRETURN); break;
                }
            }
            method.visitMaxs(0, 0);
            method.visitEnd();
            methods.set(methods.indexOf(original), method);
        }
        // These methods used to be inherited from Applet. Providing them also
        // makes eager Java bytecode linking safe in branches guarded by null.
        AddConstantMethod("getParameter", "(Ljava/lang/String;)Ljava/lang/String;", Opcodes.ACONST_NULL, Opcodes.ARETURN);
        AddConstantMethod("isActive", "()Z", Opcodes.ICONST_1, Opcodes.IRETURN);
        accept(writer);
    }

    private void AddConstantMethod(string methodName, string descriptor, int constant, int ret)
    {
        if (methods.toArray().Cast<MethodNode>().Any(x => x.name == methodName && x.desc == descriptor)) return;
        var method = new MethodNode(Opcodes.ACC_PUBLIC, methodName, descriptor, null, null);
        method.visitCode();
        method.visitInsn(constant);
        method.visitInsn(ret);
        method.visitMaxs(0, 0);
        method.visitEnd();
        methods.add(method);
    }
}
