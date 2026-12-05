/* TCMCraft's build-time LWJGL2 bridge. Uses the JDK's bundled ASM (JDK 17+). */
import java.io.*;
import java.nio.file.*;
import java.util.*;
import java.util.jar.*;
import jdk.internal.org.objectweb.asm.*;
import jdk.internal.org.objectweb.asm.commons.*;
import jdk.internal.org.objectweb.asm.tree.*;

/**
 * Add LWJGLX's LWJGL2 API to the patched WASM LWJGL3, without replacing the
 * latter's allocator, native entry points or upcall implementation. This jar
 * lives in a separate IKVM assembly, selected only for Minecraft 1.0–1.12.2.
 */
public final class MergeLwjglCompat {
    static final String AL = "org/lwjgl/openal/AL";
    static final String CLEANUP = "tcmcraft$destroyLegacy";

    static Map<String, byte[]> read(Path path) throws IOException {
        Map<String, byte[]> entries = new TreeMap<>();
        try (JarFile jar = new JarFile(path.toFile())) {
            Enumeration<JarEntry> it = jar.entries();
            while (it.hasMoreElements()) {
                JarEntry entry = it.nextElement();
                String name = entry.getName();
                // The merged jar isn't signed or multi-release. Keep notices
                // and other resources; never retain stale signatures/indexes.
                if (entry.isDirectory() || name.equals("META-INF/MANIFEST.MF") || name.equals("META-INF/INDEX.LIST")
                    || name.startsWith("META-INF/versions/") || name.matches("META-INF/[^/]+\\.(SF|RSA|DSA|EC)")) continue;
                try (InputStream in = jar.getInputStream(entry)) { entries.put(name, in.readAllBytes()); }
            }
        }
        return entries;
    }

    static ClassNode node(byte[] bytes) {
        ClassNode node = new ClassNode();
        // Full frames make concatenating two <clinit> bodies safe even when
        // their compressed frames use different preceding local-variable sets.
        new ClassReader(bytes).accept(node, ClassReader.EXPAND_FRAMES);
        return node;
    }

    static byte[] bytes(ClassNode node) {
        ClassWriter writer = new ClassWriter(ClassWriter.COMPUTE_MAXS);
        node.accept(writer);
        return writer.toByteArray();
    }

    static String member(String owner, String name, String descriptor) { return owner + "." + name + descriptor; }

    static Map<String, byte[]> isolateBridge(Map<String, byte[]> wasm, Map<String, byte[]> bridge) {
        Set<String> fields = new HashSet<>(), methods = new HashSet<>();
        Map<String, String> classes = new HashMap<>();
        for (Map.Entry<String, byte[]> entry : bridge.entrySet()) {
            if (!entry.getKey().endsWith(".class") || !wasm.containsKey(entry.getKey())) continue;
            ClassNode original = node(wasm.get(entry.getKey())), overlay = node(entry.getValue());
            Set<String> originalFields = new HashSet<>(), originalMethods = new HashSet<>();
            for (FieldNode f : original.fields) originalFields.add(f.name + f.desc);
            for (MethodNode m : original.methods) originalMethods.add(m.name + m.desc);
            for (FieldNode f : overlay.fields) {
                if ((f.access & Opcodes.ACC_PRIVATE) != 0 && originalFields.contains(f.name + f.desc)) fields.add(member(overlay.name, f.name, f.desc));
            }
            for (MethodNode m : overlay.methods) {
                if (!m.name.startsWith("<") && (m.access & (Opcodes.ACC_PRIVATE | Opcodes.ACC_SYNTHETIC)) != 0
                    && (m.access & Opcodes.ACC_NATIVE) == 0 && originalMethods.contains(m.name + m.desc)) methods.add(member(overlay.name, m.name, m.desc));
            }
            // Anonymous helpers and internal nested classes differ between
            // LWJGL 3.3.6 and 3.4.2. Never splice two unrelated AL$1 classes or
            // compiler-numbered access$ methods together just because they
            // happen to share a name/descriptor.
            if (overlay.name.contains("$")) {
                if (overlay.methods.stream().anyMatch(m -> (m.access & Opcodes.ACC_NATIVE) != 0)) throw new IllegalStateException("Cannot relocate native class " + overlay.name);
                int dollar = overlay.name.indexOf('$');
                classes.put(overlay.name, overlay.name.substring(0, dollar) + "$TCMCraftLegacy" + overlay.name.substring(dollar));
            }
        }
        Remapper remapper = new Remapper() {
            @Override public String map(String name) { return classes.getOrDefault(name, name); }
            @Override public String mapFieldName(String owner, String name, String desc) { return fields.contains(member(owner, name, desc)) ? "tcmcraft$legacy$" + name : name; }
            @Override public String mapMethodName(String owner, String name, String desc) { return methods.contains(member(owner, name, desc)) ? "tcmcraft$legacy$" + name : name; }
        };
        Map<String, byte[]> result = new TreeMap<>();
        for (Map.Entry<String, byte[]> entry : bridge.entrySet()) {
            if (!entry.getKey().endsWith(".class")) { result.put(entry.getKey(), entry.getValue()); continue; }
            ClassNode source = node(entry.getValue());
            if (source.name.equals(AL)) fixLegacyOpenAL(source);
            ClassNode target = new ClassNode();
            source.accept(new ClassRemapper(target, remapper));
            result.put(target.name + ".class", bytes(target));
        }
        return result;
    }

    // LWJGLX 0.29 accidentally creates a second context using the first
    // *context* as a *device*, then probes capabilities against that context.
    // Use the original device/context pair instead. No new native API needed.
    static void fixLegacyOpenAL(ClassNode al) {
        int fixed = 0;
        for (MethodNode method : al.methods) {
            if (!method.name.equals("create")) continue;
            int deviceSlot = -1;
            for (AbstractInsnNode instruction : method.instructions.toArray()) {
                if (!(instruction instanceof MethodInsnNode call)) continue;
                if (call.owner.equals("org/lwjgl/openal/ALC10") && call.name.equals("alcOpenDevice")) {
                    if (call.getNext() instanceof VarInsnNode store && store.getOpcode() == Opcodes.LSTORE) deviceSlot = store.var;
                }
                if (call.owner.equals("org/lwjgl/openal/ALC10") && call.name.equals("alcCreateContext")
                    && call.getNext() instanceof FieldInsnNode field && field.owner.equals(AL) && field.name.equals("alContext")) {
                    // Stack: [contextHandle, null]. Discard the null, leaving
                    // the original handle for PUTSTATIC alContext.
                    method.instructions.set(call, new InsnNode(Opcodes.POP));
                    fixed++;
                }
                if (call.owner.equals("org/lwjgl/openal/ALC") && call.name.equals("createCapabilities")) {
                    if (deviceSlot < 0) throw new IllegalStateException("Unrecognized LWJGLX OpenAL device layout");
                    method.instructions.set(call.getPrevious(), new VarInsnNode(Opcodes.LLOAD, deviceSlot));
                }
            }
        }
        if (fixed != 2) throw new IllegalStateException("LWJGLX 0.29 OpenAL layout changed; expected two context fixes, got " + fixed);
        MethodNode cleanup = new MethodNode(Opcodes.ACC_PRIVATE | Opcodes.ACC_STATIC, CLEANUP, "()V", null, null);
        Label done = new Label();
        cleanup.visitCode();
        cleanup.visitFieldInsn(Opcodes.GETSTATIC, AL, "created_lwjgl2", "Z");
        cleanup.visitJumpInsn(Opcodes.IFEQ, done);
        cleanup.visitInsn(Opcodes.LCONST_0);
        cleanup.visitMethodInsn(Opcodes.INVOKESTATIC, "org/lwjgl/openal/ALC10", "alcMakeContextCurrent", "(J)Z", false);
        cleanup.visitInsn(Opcodes.POP);
        cleanup.visitFieldInsn(Opcodes.GETSTATIC, AL, "alContext", "J");
        cleanup.visitMethodInsn(Opcodes.INVOKESTATIC, "org/lwjgl/openal/ALC10", "alcDestroyContext", "(J)V", false);
        cleanup.visitFieldInsn(Opcodes.GETSTATIC, AL, "alcDevice", "Lorg/lwjgl/openal/ALCdevice;");
        cleanup.visitFieldInsn(Opcodes.GETFIELD, "org/lwjgl/openal/ALCdevice", "device", "J");
        cleanup.visitMethodInsn(Opcodes.INVOKESTATIC, "org/lwjgl/openal/ALC10", "alcCloseDevice", "(J)Z", false);
        cleanup.visitInsn(Opcodes.POP);
        cleanup.visitInsn(Opcodes.LCONST_0);
        cleanup.visitFieldInsn(Opcodes.PUTSTATIC, AL, "alContext", "J");
        cleanup.visitInsn(Opcodes.ACONST_NULL);
        cleanup.visitFieldInsn(Opcodes.PUTSTATIC, AL, "alcDevice", "Lorg/lwjgl/openal/ALCdevice;");
        cleanup.visitInsn(Opcodes.ICONST_0);
        cleanup.visitFieldInsn(Opcodes.PUTSTATIC, AL, "created_lwjgl2", "Z");
        cleanup.visitLabel(done);
        cleanup.visitFrame(Opcodes.F_SAME, 0, null, 0, null);
        cleanup.visitInsn(Opcodes.RETURN);
        cleanup.visitMaxs(2, 0);
        cleanup.visitEnd();
        al.methods.add(cleanup);
    }

    static int visibility(int original, int added) {
        int mask = Opcodes.ACC_PUBLIC | Opcodes.ACC_PROTECTED | Opcodes.ACC_PRIVATE;
        if ((added & Opcodes.ACC_PUBLIC) != 0) return (original & ~mask) | Opcodes.ACC_PUBLIC;
        if ((original & Opcodes.ACC_PRIVATE) != 0 && (added & Opcodes.ACC_PRIVATE) == 0) return (original & ~mask) | (added & mask);
        return original;
    }

    static byte[] merge(byte[] wasmBytes, byte[] bridgeBytes) {
        ClassNode wasm = node(wasmBytes), bridge = node(bridgeBytes);
        if (!Objects.equals(wasm.superName, bridge.superName)) throw new IllegalStateException("Incompatible superclass for " + wasm.name);
        wasm.access = visibility(wasm.access, bridge.access);
        Map<String, FieldNode> fields = new HashMap<>();
        Map<String, MethodNode> methods = new HashMap<>();
        for (FieldNode field : wasm.fields) fields.put(field.name + field.desc, field);
        for (FieldNode field : bridge.fields) {
            FieldNode existing = fields.get(field.name + field.desc);
            if (existing == null) wasm.fields.add(field);
            else existing.access = visibility(existing.access, field.access);
        }
        for (MethodNode method : wasm.methods) methods.put(method.name + method.desc, method);
        MethodNode wasmInit = methods.get("<clinit>()V"), bridgeInit = null;
        for (MethodNode method : bridge.methods) {
            if (method.name.equals("<clinit>")) { bridgeInit = method; continue; }
            MethodNode existing = methods.get(method.name + method.desc);
            if (existing == null) {
                if ((method.access & Opcodes.ACC_NATIVE) != 0) throw new IllegalStateException("LWJGLX requires an unprovided native method: " + wasm.name + "." + method.name + method.desc);
                wasm.methods.add(method);
            } else {
                if (((existing.access ^ method.access) & Opcodes.ACC_STATIC) != 0) throw new IllegalStateException("Static/instance mismatch in " + wasm.name + "." + method.name);
                existing.access = visibility(existing.access, method.access);
            }
        }
        // Final-field writes must stay inside <clinit>, not a helper method.
        if (bridgeInit != null) {
            if (wasmInit == null) wasm.methods.add(bridgeInit);
            else {
                List<AbstractInsnNode> returns = new ArrayList<>();
                for (AbstractInsnNode instruction : wasmInit.instructions) if (instruction.getOpcode() == Opcodes.RETURN) returns.add(instruction);
                if (returns.size() != 1) throw new IllegalStateException("Non-linear initializer in " + wasm.name);
                wasmInit.instructions.insertBefore(returns.get(0), bridgeInit.instructions);
                wasmInit.instructions.remove(returns.get(0));
                wasmInit.tryCatchBlocks.addAll(bridgeInit.tryCatchBlocks);
                wasmInit.maxLocals = Math.max(wasmInit.maxLocals, bridgeInit.maxLocals);
            }
        }
        if (wasm.name.equals(AL)) {
            MethodNode destroy = methods.get("destroy()V");
            if (destroy == null) throw new IllegalStateException("WASM AL.destroy() missing");
            destroy.instructions.insert(new MethodInsnNode(Opcodes.INVOKESTATIC, AL, CLEANUP, "()V", false));
        }
        for (String iface : bridge.interfaces) if (!wasm.interfaces.contains(iface)) wasm.interfaces.add(iface);
        return bytes(wasm);
    }

    public static void main(String[] args) throws Exception {
        if (args.length != 3) throw new IllegalArgumentException("wasm.jar lwjglx.jar output.jar");
        Map<String, byte[]> entries = read(Path.of(args[0]));
        for (Map.Entry<String, byte[]> entry : isolateBridge(entries, read(Path.of(args[1]))).entrySet()) {
            String name = entry.getKey();
            byte[] original = entries.get(name);
            entries.put(name, original != null && name.endsWith(".class") ? merge(original, entry.getValue()) : entry.getValue());
        }
        try (JarOutputStream out = new JarOutputStream(Files.newOutputStream(Path.of(args[2])))) {
            for (Map.Entry<String, byte[]> entry : entries.entrySet()) {
                JarEntry next = new JarEntry(entry.getKey());
                next.setTime(0);
                out.putNextEntry(next); out.write(entry.getValue()); out.closeEntry();
            }
        }
        System.out.println("[lwjgl2] merged " + entries.size() + " entries into " + args[2]);
    }
}
