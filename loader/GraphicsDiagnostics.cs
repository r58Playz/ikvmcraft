using System;
using System.Runtime.InteropServices.JavaScript;

static partial class IkvmWasm
{
    // Read-only integration-test/diagnostic observation of the actual client.
    // A frame counter alone can advance forever on Minecraft's loading screen.
    // No Minecraft classes, shaders, render calls, or screen state are replaced.
    [JSExport]
    internal static string GetMinecraftScreen()
    {
        var loader = MinecraftLauncher.ActiveClassLoader;
        if (loader is null) return "not-started";
        try
        {
            var type = java.lang.Class.forName("net.minecraft.client.Minecraft", false, loader);
            var instance = type.getMethod("getInstance", Array.Empty<java.lang.Class>()).invoke(null, Array.Empty<object>());
            if (instance is null) return "not-initialized";
            // Minecraft may assign TitleScreen while LoadingOverlay still owns
            // every frame. Do not mistake that splash/resource-loading state
            // for a rendered title screen.
            var overlayField = type.getDeclaredField("overlay");
            overlayField.setAccessible(true);
            var overlay = overlayField.get(instance);
            if (overlay is not null) return "overlay: " + (overlay.GetType().FullName ?? "unknown");
            var field = type.getDeclaredField("screen");
            field.setAccessible(true);
            var screen = field.get(instance);
            return screen is null ? "in-game" : screen.GetType().FullName ?? "unknown-screen";
        }
        catch (Exception error)
        {
            return "unavailable: " + error.GetType().Name;
        }
    }
}
