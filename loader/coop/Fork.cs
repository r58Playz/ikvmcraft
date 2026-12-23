using System;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Threading;

// The coop runtime's fork (dotnet-runtime src/mono/mono/utils/mono-wasm-coop.h): a child is a copy of this program in a worker,
// with the one thread that forked.
internal static unsafe class Fork
{
	[DllImport("Emscripten")]
	private static extern int mono_wasm_fork(delegate* unmanaged[Cdecl]<IntPtr, int> child, IntPtr arg, int timeoutMs);
	[DllImport("Emscripten")]
	private static extern int mono_wasm_fork_wait(int pid, int* code, int timeoutMs);
	[DllImport("Emscripten")]
	private static extern int mono_wasm_ipc_send(int pid, int channel, byte* data, int length);
	[DllImport("Emscripten")]
	private static extern int mono_wasm_ipc_receive(int pid, int channel, byte** data, int timeoutMs);
	[DllImport("Emscripten")]
	private static extern void coop_storage_sync();

	// The calling thread goes before the others that compute, which keep one turn in `share` of the page's one CPU
	[DllImport("Emscripten", EntryPoint = "mono_wasm_coop_foreground")]
	public static extern void Foreground(int share);

	private const int ETIMEDOUT = 73; // emscripten's

	public const int Parent = 0;

	private static Func<int> childMain;

	[UnmanagedCallersOnly(CallConvs = [typeof(CallConvCdecl)])]
	private static int Child(IntPtr arg)
	{
		int code;
		try
		{
			code = childMain();
		}
		catch (Exception e)
		{
			ExceptionLogging.WriteException(e, "[fork] the child failed");
			code = 1;
		}
		coop_storage_sync();
		return code;
	}

	// The child's id, or a negative number if no moment came in which the program could be copied. `child` runs in the child on
	// the calling thread; what it returns is the exit code.
	public static int Run(Func<int> child, int timeoutMs)
	{
		childMain = child;
		return mono_wasm_fork(&Child, 0, timeoutMs);
	}

	// null after timeoutMs
	public static int? Wait(int pid, int timeoutMs = -1)
	{
		int code;
		return mono_wasm_fork_wait(pid, &code, timeoutMs) == 0 ? code : null;
	}

	// false if the other side is gone
	public static bool Send(int pid, int channel, ReadOnlySpan<byte> data)
	{
		fixed (byte* p = data)
			return mono_wasm_ipc_send(pid, channel, p, data.Length) == 0;
	}

	// null after timeoutMs, or when the other side is gone (`gone`) and everything it sent has been received
	public static byte[] Receive(int pid, int channel, int timeoutMs, out bool gone)
	{
		byte* data;
		int n = mono_wasm_ipc_receive(pid, channel, &data, timeoutMs);
		gone = n < 0 && n != -ETIMEDOUT;
		if (n < 0)
			return null;
		var message = new Span<byte>(data, n).ToArray();
		NativeMemory.Free(data);
		return message;
	}
}
