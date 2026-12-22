using System;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;

/// <summary>
/// The interpreter prepares each method at its first call, ~25,000 of them as the game starts, most on the game's own thread. A start
/// saves which they were, and in the next a thread prepares those ahead of it (mono's interp-prepare.inc). The list is a hint: what
/// of it does not exist this time is skipped, and what it lacks is prepared when called. IKVM_PREPARE_METHODS=0 turns this off.
/// </summary>
internal static class PreparedMethods
{
	const string List = "/libsdl/ikvmcraft/methods";
	const int GiveUpAfterMs = 180_000; // on images that are not loaded: another version's

	[DllImport("Emscripten")]
	static extern int methods_prepare(string path, int ms);
	[DllImport("Emscripten")]
	static extern int methods_save(string path);
	[DllImport("Emscripten")]
	static extern int methods_taken();
	[DllImport("Emscripten")]
	static extern int methods_load_references(IntPtr assembly);
	[DllImport("Emscripten")]
	static extern double frames_drawn();

	static bool preparing;

	public static void Start()
	{
		var mode = Environment.GetEnvironmentVariable("IKVM_PREPARE_METHODS");
		if (mode == "0")
			return;

		if (preparing = File.Exists(List))
			new Thread(() => methods_prepare(List, GiveUpAfterMs), 4 << 20) { IsBackground = true, Name = "Prepared methods" }.Start();

		_ = Task.Run(async () =>
		{
			try
			{
				// as the page counts a start as good: the game drew in 30 different seconds
				for (var (drawing, last) = (0, 0.0); drawing < 30; await Task.Delay(1000))
				{
					var now = frames_drawn();
					if (now != last)
						drawing++;
					last = now;
				}

				var saved = methods_save(List + ".new");
				if (saved > 0)
					File.Move(List + ".new", List, true);
				Console.WriteLine($"[methods] {saved} saved, {methods_taken()} were prepared when called");
				if (mode == "print") // for a list to give other starts (wj abboot starts from a copy of a profile)
				{
					var all = Convert.ToBase64String(File.ReadAllBytes(List));
					for (var at = 0; at < all.Length; at += 3000)
						Console.WriteLine($"METHODS\t{at}\t{all.Length}\t{all.Substring(at, Math.Min(3000, all.Length - at))}\t.");
					Console.WriteLine("[methods] printed");
				}
			}
			catch (Exception e)
			{
				Console.WriteLine($"[methods] not saved: {e.Message}");
			}
		});
	}

	/// <summary>
	/// The preparing thread loads no assembly, since that can wait for locks of the thread that calls this. It leaves an assembly's methods until all
	/// that it refers to is loaded, which this does.
	/// </summary>
	public static void LoadReferences(Assembly assembly)
	{
		if (preparing && assembly != null)
			methods_load_references((IntPtr)assembly.GetType().GetMethod("GetUnderlyingNativeHandle", BindingFlags.Instance | BindingFlags.NonPublic).Invoke(assembly, []));
	}
}
