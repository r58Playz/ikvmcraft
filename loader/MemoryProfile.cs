#if IKVMCRAFT_MEMORY_PROFILE
using System;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;

/// <summary>What the memory holds, printed at times of a run (MemoryProfile.c).</summary>
internal static class MemoryProfile
{
	[DllImport("MemoryProfile")]
	private static extern void memory_profile_start(int bytes);

	[DllImport("MemoryProfile")]
	private static extern void memory_profile_report(int classes);

	internal static void Start()
	{
		if (int.TryParse(Environment.GetEnvironmentVariable("IKVM_MEMORY_PROFILE"), out var bytes))
			memory_profile_start(bytes);

		var times = (Environment.GetEnvironmentVariable("IKVM_MEMORY_REPORT") ?? "").Split(',', StringSplitOptions.RemoveEmptyEntries).Select(int.Parse).ToArray();
		if (times.Length == 0)
			return;

		var since = Environment.TickCount64;
		new Thread(() =>
		{
			foreach (var time in times)
			{
				Thread.Sleep((int)Math.Max(0, since + time * 1000L - Environment.TickCount64));
				Console.WriteLine($"[mem] report at {time} s");
				memory_profile_report(1500);
				Console.WriteLine($"[mem] report at {time} s done");
			}
		}) { IsBackground = true, Name = "memory report" }.Start();
	}
}
#endif
