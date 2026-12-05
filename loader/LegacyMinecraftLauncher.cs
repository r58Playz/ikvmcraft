using System;
using System.IO;

/// <summary>
/// Pre-1.6 clients expose an applet-oriented Minecraft constructor, not the
/// modern net.minecraft.client.main.Main entry point. Start that Runnable
/// directly with a null AWT parent so the LWJGLX/GLFW canvas is used instead.
/// Session fields are located by their constructor signature, not obfuscated
/// names, which change between 1.0 and 1.5.2.
/// </summary>
internal static class LegacyMinecraftLauncher
{
    public static void Launch(MinecraftLaunchPlan plan, MinecraftLaunchOptions options)
    {
        Console.WriteLine("[LegacyMinecraftLauncher] experimental headless legacy entry point");
        var loader = java.lang.Thread.currentThread().getContextClassLoader();
        java.lang.System.setProperty("minecraft.applet.TargetDirectory", options.GameDirectoryPath);
        var minecraft = java.lang.Class.forName("net.minecraft.client.Minecraft", true, loader);

        // Vanilla's static singleton File determines mcDataDir inside the
        // constructor. Set it before construction so resources/saves/options
        // stay in the same OPFS game directory as modern releases.
        foreach (var field in minecraft.getDeclaredFields())
        {
            if (field.getType().getName() != "java.io.File" || !java.lang.reflect.Modifier.isStatic(field.getModifiers())) continue;
            if (java.lang.reflect.Modifier.isFinal(field.getModifiers())) continue;
            field.setAccessible(true);
            field.set(null, new java.io.File(options.GameDirectoryPath));
        }

        object game = null;
        foreach (var constructor in minecraft.getDeclaredConstructors())
        {
            var types = constructor.getParameterTypes();
            var arguments = new object[types.Length];
            var dimensions = 0;
            var supported = true;
            for (var index = 0; index < types.Length; index++)
            {
                var type = types[index].getName();
                if (type == "int") arguments[index] = java.lang.Integer.valueOf(dimensions++ == 0 ? options.Width : options.Height);
                else if (type == "boolean") arguments[index] = java.lang.Boolean.FALSE;
                else if (type == "java.awt.Component" || type == "java.awt.Canvas" || type == "net.minecraft.client.MinecraftApplet") arguments[index] = null;
                else supported = false;
            }
            if (!supported || dimensions != 2) continue;
            constructor.setAccessible(true);
            game = constructor.newInstance(arguments);
            break;
        }
        if (game is null) throw new NotSupportedException($"Minecraft {plan.VersionId} does not expose a recognized legacy constructor.");

        var stringClass = java.lang.Class.forName("java.lang.String");
        var sessionSet = false;
        var sessionId = options.AccessToken == "0" ? "0" : $"token:{options.AccessToken}:{options.Uuid.Replace("-", "")}";
        foreach (var field in minecraft.getDeclaredFields())
        {
            if (java.lang.reflect.Modifier.isStatic(field.getModifiers())) continue;
            var type = field.getType();
            if (type.isPrimitive() || type.isArray() || type.getName().StartsWith("java.", StringComparison.Ordinal)) continue;
            java.lang.reflect.Constructor constructor;
            try { constructor = type.getDeclaredConstructor(new[] { stringClass, stringClass }); }
            catch (java.lang.NoSuchMethodException) { continue; }
            constructor.setAccessible(true);
            field.setAccessible(true);
            field.set(game, constructor.newInstance(new object[] { options.PlayerName, sessionId }));
            sessionSet = true;
            break;
        }
        if (!sessionSet) throw new NotSupportedException($"Minecraft {plan.VersionId}'s legacy session layout is not recognized.");
        if (game is not java.lang.Runnable runnable) throw new NotSupportedException("The legacy client is not a Runnable.");
        Directory.CreateDirectory(Path.Combine(options.GameDirectoryPath, "resources"));
        runnable.run();
    }
}
