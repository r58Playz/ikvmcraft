import java.lang.reflect.Modifier;
import java.util.*;
import jdk.internal.org.objectweb.asm.*;

/** Self-contained regression tests: no game files, third-party jars or natives. */
public final class MergeLwjglCompatTest {
    static int checks;
    static void check(boolean condition, String message) {
        checks++;
        if (!condition) throw new AssertionError(message);
    }
    static void constant(ClassWriter writer, int access, String name, int value) {
        MethodVisitor method = writer.visitMethod(access, name, "()I", null, null);
        method.visitCode(); method.visitLdcInsn(value); method.visitInsn(Opcodes.IRETURN);
        method.visitMaxs(1, 0); method.visitEnd();
    }
    static void delegate(ClassWriter writer, String name, String owner, String target) {
        MethodVisitor method = writer.visitMethod(Opcodes.ACC_PUBLIC | Opcodes.ACC_STATIC, name, "()I", null, null);
        method.visitCode(); method.visitMethodInsn(Opcodes.INVOKESTATIC, owner, target, "()I", false);
        method.visitInsn(Opcodes.IRETURN); method.visitMaxs(1, 0); method.visitEnd();
    }
    static byte[] fixture(boolean overlay) {
        ClassWriter writer = new ClassWriter(0);
        writer.visit(Opcodes.V1_8, Opcodes.ACC_PUBLIC, "compat/Fixture", null, "java/lang/Object", null);
        writer.visitField(Opcodes.ACC_PRIVATE | Opcodes.ACC_STATIC | Opcodes.ACC_FINAL, "value", "I", null, null).visitEnd();
        MethodVisitor init = writer.visitMethod(Opcodes.ACC_STATIC, "<clinit>", "()V", null, null);
        init.visitCode(); init.visitLdcInsn(overlay ? 22 : 11);
        init.visitFieldInsn(Opcodes.PUTSTATIC, "compat/Fixture", "value", "I");
        init.visitInsn(Opcodes.RETURN); init.visitMaxs(1, 0); init.visitEnd();
        MethodVisitor field = writer.visitMethod(Opcodes.ACC_PUBLIC | Opcodes.ACC_STATIC, overlay ? "legacyValue" : "modernValue", "()I", null, null);
        field.visitCode(); field.visitFieldInsn(Opcodes.GETSTATIC, "compat/Fixture", "value", "I");
        field.visitInsn(Opcodes.IRETURN); field.visitMaxs(1, 0); field.visitEnd();
        constant(writer, Opcodes.ACC_PRIVATE | Opcodes.ACC_STATIC, "hidden", overlay ? 22 : 11);
        delegate(writer, overlay ? "legacyHidden" : "modernHidden", "compat/Fixture", "hidden");
        delegate(writer, overlay ? "legacyChild" : "modernChild", "compat/Fixture$1", "value");
        constant(writer, (overlay ? Opcodes.ACC_PUBLIC : 0) | Opcodes.ACC_STATIC, "visible", overlay ? 22 : 11);
        if (overlay) constant(writer, Opcodes.ACC_PUBLIC | Opcodes.ACC_STATIC, "nativeAbi", 22);
        else writer.visitMethod(Opcodes.ACC_PUBLIC | Opcodes.ACC_STATIC | Opcodes.ACC_NATIVE, "nativeAbi", "()I", null, null).visitEnd();
        writer.visitEnd(); return writer.toByteArray();
    }
    static byte[] child(int value) {
        ClassWriter writer = new ClassWriter(0);
        writer.visit(Opcodes.V1_8, Opcodes.ACC_PUBLIC, "compat/Fixture$1", null, "java/lang/Object", null);
        constant(writer, Opcodes.ACC_PUBLIC | Opcodes.ACC_STATIC, "value", value);
        writer.visitEnd(); return writer.toByteArray();
    }
    static int call(Class<?> type, String method) throws Exception { return (Integer)type.getMethod(method).invoke(null); }

    public static void main(String[] args) throws Exception {
        Map<String, byte[]> wasm = new HashMap<>(Map.of("compat/Fixture.class", fixture(false), "compat/Fixture$1.class", child(11)));
        Map<String, byte[]> overlay = MergeLwjglCompat.isolateBridge(wasm, Map.of("compat/Fixture.class", fixture(true), "compat/Fixture$1.class", child(22)));
        for (var entry : overlay.entrySet()) {
            byte[] original = wasm.get(entry.getKey());
            wasm.put(entry.getKey(), original == null ? entry.getValue() : MergeLwjglCompat.merge(original, entry.getValue()));
        }
        ClassLoader loader = new ClassLoader(ClassLoader.getPlatformClassLoader()) {
            @Override protected Class<?> findClass(String name) throws ClassNotFoundException {
                byte[] data = wasm.get(name.replace('.', '/') + ".class");
                if (data == null) throw new ClassNotFoundException(name);
                return defineClass(name, data, 0, data.length);
            }
        };
        Class<?> type = Class.forName("compat.Fixture", true, loader);
        check(call(type, "modernValue") == 11, "WASM static final field was overwritten");
        check(call(type, "legacyValue") == 22, "Legacy static initializer wasn't preserved");
        check(call(type, "modernHidden") == 11, "WASM helper was overwritten");
        check(call(type, "legacyHidden") == 22, "Legacy helper wasn't isolated");
        check(call(type, "modernChild") == 11, "WASM anonymous class was overwritten");
        check(call(type, "legacyChild") == 22, "Legacy anonymous class wasn't relocated");
        check(call(type, "visible") == 11, "Method visibility must widen without replacing the WASM body");
        check(Modifier.isNative(type.getMethod("nativeAbi").getModifiers()), "Native ABI was replaced by a desktop implementation");
        check(wasm.containsKey("compat/Fixture$TCMCraftLegacy$1.class"), "Relocated helper is missing");
        System.out.println("LWJGL compatibility: " + checks + " regression checks passed with JVM bytecode verification.");
    }
}
