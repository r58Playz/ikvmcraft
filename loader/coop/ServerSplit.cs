using System;
using System.Collections.Generic;
using System.IO;
using System.Threading;

// The integrated server in a process of its own. Once the server has loaded its world, its thread forks: the CHILD goes on with
// the server's loop, on a CPU of its own; in the PARENT, the page, the same server object stays behind as the FROZEN server. It
// has everything it had at that moment and never ticks again. Its thread runs what the client gives it to do, says what the
// child has to know, and ends when the child has saved the world.
//
//   PACKETS go between the two as bytes. The client connects to the frozen server's memory channel as ever; what answers there
//   is a bridge, and the child connects a bridge of its own to the real one.
//   CLIENT STATE that the server reads out of Minecraft's own objects (is it paused, how far does it see) is sent when it
//   changes, and written into the child's copy of those objects: neither side's code knows.
//   MODS that ask the server directly (a map, for the name of the world, for chunks that are not near) ask the frozen one.
//   What it cannot know it asks the child: see ServerSplitTransform for which methods.
//
// IKVM_SERVER_SPLIT=0 keeps the server in the page. So does a version whose packets are objects in a memory channel (before
// 1.20.5), and a fork for which no quiet moment comes.
//
// The class is public, and named as it is, for the game's code to call: ClassLoader.cs hands it cli.Ikvm*.
public static class IkvmServerSplit
{
	private const string Server = "net.minecraft.server.MinecraftServer";
	private const string Integrated = "net.minecraft.client.server.IntegratedServer";
	private const string Client = "net.minecraft.client.Minecraft";
	private const string EventLoop = "net.minecraft.util.thread.BlockableEventLoop";

	private const int Control = 1; // the ipc channel; the bridge has another

	private enum Message : byte { ClientState, Halt, Call, Ask, Up, Status, Halting, Stopped, Answer }

	// the one split there can be: Minecraft has one integrated server at a time
	private sealed class State
	{
		public object Server;
		public int Pid;                 // of the other side
		public bool Child;
		public bool Resuming;           // the child's way into runServer
		public object Minecraft;
		public object[] ChunkMaps;      // in the order of the levels, which both sides have
		public HashSet<object> Parts;   // the server, its levels, their chunk sources and those' chunk maps
		public bool Halted;             // in the child: the page has said so, or is gone
		public bool Closing;            // the child is gone: the files of the frozen server's levels can be closed
		public Bridge Bridge;
		public byte[] LastClientState = [];
		public volatile bool Up, Stopped;
		public string Crash;
		public readonly ManualResetEventSlim Ended = new();
	}

	private static volatile State state;

	public static bool Enabled => Environment.GetEnvironmentVariable("IKVM_SERVER_SPLIT") != "0";

	// ---- called by the game's code (ServerSplitTransform)

	public static bool Resuming(object server)
	{
		var s = state;
		if (s is not { Resuming: true } || s.Server != server)
			return false;
		s.Resuming = false;
		return true;
	}

	// In runServer, with what initServer returned: 0 it failed, 1 go on, 2 the server ran and is done.
	public static int Split(bool initialised, object server)
	{
		if (!initialised)
			return 0;
		try
		{
			if (!Enabled || broken || !Begin(server))
				return 1;
		}
		catch (Exception e)
		{
			ExceptionLogging.WriteException(e, "[split] the server stays in the page");
			state = null;
			return 1;
		}
		Frozen();
		return 2;
	}

	public static bool IsFrozen(object server) => state is { Child: false } s && s.Server == server;

	// ServerConnectionListener.startMemoryChannel: null for the real one
	public static java.net.SocketAddress MemoryChannel(object listener)
	{
		var s = state;
		if (s is not { Child: false } || Mc.Get("net.minecraft.server.network.ServerConnectionListener", "server", listener) != s.Server)
			return null;
		s.Bridge = new Bridge(s.Pid);
		return s.Bridge.Listen();
	}

	// A method that sets something, called on the frozen server: the child's does it too.
	public static void Tell(object server, string method, string desc, object arg)
	{
		if (state is not { Child: false } s || s.Server != server)
			return;
		Send(s, Message.Call, w =>
		{
			w.Write(method);
			w.Write(desc);
			w.Write(arg switch
			{
				java.lang.Enum e => e.ordinal().ToString(),
				_ => arg?.ToString() ?? "",
			});
		});
	}

	// The frozen server, a level or a chunk source is asked to save: the child does, and this returns when it has. False: it is
	// not frozen, go on.
	public static bool SaveInstead(object part)
	{
		if (state is not { Child: false } s || !s.Parts.Contains(part))
			return false;
		if (!stopping)
			Storage.SaveNow(s.Server);
		return true;
	}

	[ThreadStatic] private static bool stopping;       // in Stop: the child is about to save everything

	// MinecraftServer.halt. The child's server would stop by itself when its player leaves; when it does is the page's to say (Stop).
	public static bool HaltInstead(object server)
	{
		if (state is not { Child: true, Halted: false } s || s.Server != server)
			return false;
		Send(s, Message.Halting);
		return true;
	}

	public static bool IsFrozenPart(object part) => state is { Child: false } s && s.Parts.Contains(part);

	// The parts of a frozen level that have files. The level itself is closed in Stop: mods watch that.
	public static bool StaysOpen(object part) => state is { Child: false, Closing: false };

	// for what does not say whose it is: the page has no other server
	public static bool HasFrozenServer(object part) => state is { Child: false };

	// SavedDataStorage.scheduleSave: null for the real one
	public static java.util.concurrent.CompletableFuture SaveNothing(object storage) => HasFrozenServer(storage) ? java.util.concurrent.CompletableFuture.completedFuture(null) : null;

	// SimpleRegionStorage.read: null for the real one
	public static java.util.concurrent.CompletableFuture Read(object storage, object pos)
	{
		if (state is not { Child: false } s)
			return null;
		int map = Array.IndexOf(s.ChunkMaps, storage);
		return map < 0 ? null : Storage.Read(s.Server, map, pos);
	}

	// SimpleRegionStorage.write: the world's files are the child's, and whatever still has a chunk to write here has an old one.
	// It counts, since nothing should get this far.
	public static java.util.concurrent.CompletableFuture Write(object storage)
	{
		if (state is not { Child: false })
			return null;
		if (System.Threading.Interlocked.Increment(ref droppedWrites) == 1)
			Console.WriteLine($"[split] the frozen server wrote a chunk; dropped ({new System.Diagnostics.StackTrace()})");
		return java.util.concurrent.CompletableFuture.completedFuture(null);
	}

	private static int droppedWrites;

	// The frozen server's getChunk: what it had is out of date and nothing more is loaded, so there is no chunk; who insists on one
	// gets the empty one that the client has for a chunk it does not know.
	public static object Chunk(object source, int x, int z, bool insist)
	{
		if (!insist)
			return null;
		var level = Mc.Get("net.minecraft.server.level.ServerChunkCache", "level", source);
		var registries = Mc.Call(level, "registryAccess");
		var biomes = Mc.Call(registries, "lookupOrThrow", Mc.Get("net.minecraft.core.registries.Registries", "BIOME"));
		var plains = Mc.Call(biomes, "getOrThrow", Mc.Get("net.minecraft.world.level.biome.Biomes", "PLAINS"));
		return Mc.New("net.minecraft.world.level.chunk.EmptyLevelChunk", level, Mc.New("net.minecraft.world.level.ChunkPos", java.lang.Integer.valueOf(x), java.lang.Integer.valueOf(z)), plains);
	}

	// Connection.isMemoryConnection, for code that takes it to mean that the server's registries are the client's
	public static bool SharesHeap(bool memory) => memory && state is not { Child: false };

	private static bool broken;

	// a version in which something has another shape
	internal static void Unsupported(string what)
	{
		broken = true;
		Console.WriteLine($"[split] the server stays in the page: {what}");
	}

	// ---- the fork

	private static bool Begin(object server)
	{
		var klass = ikvm.runtime.Util.getClassFromObject(server);
		Mc.Init(klass.getClassLoader());
		if (!Mc.Class(Integrated).isInstance(server))
			return false;

		Bridge.Prepare();
		var minecraft = Mc.Get(Integrated, "minecraft", server);
		var s = new State { Server = server, Minecraft = minecraft, ChunkMaps = Storage.ChunkMaps(server), Parts = new(ReferenceEqualityComparer.Instance) { server } };
		s.Parts.UnionWith(s.ChunkMaps);
		foreach (var level in Storage.Levels(server))
		{
			s.Parts.Add(level);
			s.Parts.Add(Storage.ChunkSource(level));
		}
		ClientState.Prepare(minecraft);
		JavaAfterFork.Prepare();
		// the child finds it in its copy
		s.Child = s.Resuming = true;
		state = s;
		int pid = Fork.Run(ChildMain, 20000);
		if (pid < 0)
		{
			Console.WriteLine($"[split] no moment came to fork the server ({pid}); it stays in the page");
			state = null;
			return false;
		}
		s.Child = s.Resuming = false;
		s.Pid = pid;
		return true;
	}

	private static void Send(State s, Message kind, Action<BinaryWriter> write = null)
	{
		var stream = new MemoryStream();
		var w = new BinaryWriter(stream);
		w.Write((byte)kind);
		write?.Invoke(w);
		w.Flush();
		Fork.Send(s.Pid, Control, stream.GetBuffer().AsSpan(0, (int)stream.Length));
	}

	private static void Background(string name, Action run)
	{
		new Thread(() =>
		{
			try { run(); }
			catch (Exception e) { ExceptionLogging.WriteException(e, $"[split] {name} failed"); }
		}) { Name = name, IsBackground = true }.Start();
	}

	// ---- the parent

	private static void Frozen()
	{
		var s = state;
		Background("Server split control", () => ParentControl(s));

		var queue = (java.util.Queue)Mc.Get(EventLoop, "pendingRunnables", s.Server);
		var running = Mc.Field(Server, "running");
		bool halted = false;
		while (!s.Ended.IsSet)
		{
			RunTasks(queue);
			var now = ClientState.Read(s.Minecraft);
			if (!now.AsSpan().SequenceEqual(s.LastClientState))
			{
				s.LastClientState = now;
				Send(s, Message.ClientState, w => w.Write(now));
			}
			if (!halted && !running.getBoolean(s.Server))
			{
				halted = true;
				// from here on a task runs on the thread that has it, and nobody waits for this one
				Mc.Set(Server, "stopped", s.Server, java.lang.Boolean.TRUE);
				RunTasks(queue);
				Stop(s);
				Send(s, Message.Halt);
			}
			// the queue unparks this thread
			java.util.concurrent.locks.LockSupport.parkNanos(s.Server, 50_000_000);
		}

		int? code = Fork.Wait(s.Pid);
		s.Bridge?.Close();
		s.Closing = true;
		foreach (var level in Storage.Levels(s.Server))
		{
			Close(Storage.ChunkSource(level), "chunks");
			Close(Mc.Get("net.minecraft.server.level.ServerLevel", "entityManager", level), "entities");
		}
		if (!halted)
			foreach (var name in new[] { "resources", "storageSource" })
				Close(Mc.Get(Server, name, s.Server), name);
		Mc.Set(Server, "isSaving", s.Server, java.lang.Boolean.FALSE);
		Mc.Set(Server, "stopped", s.Server, java.lang.Boolean.TRUE);
		state = null;
		if (s.Stopped && s.Crash is null)
		{
			Console.WriteLine($"[split] the server has stopped (exit code {code}, {droppedWrites} chunk writes dropped here; {Storage.Stats})");
			return;
		}
		var what = new java.lang.IllegalStateException(s.Crash ?? $"The server's process ended (exit code {code})");
		var report = Mc.Method("net.minecraft.CrashReport", "forThrowable", "(Ljava/lang/Throwable;Ljava/lang/String;)Lnet/minecraft/CrashReport;")
			.invoke(null, [what, "Exception in the server's process"]);
		Mc.Method(Integrated, "onServerCrash", "(Lnet/minecraft/CrashReport;)V").invoke(s.Server, [report]);
	}

	private static void RunTasks(java.util.Queue queue)
	{
		while (queue.poll() is java.lang.Runnable task)
		{
			try { task.run(); }
			catch (Exception e) { ExceptionLogging.WriteException(e, "[split] a task of the frozen server failed"); }
		}
	}

	private static void Close(object part, string what)
	{
		try { Mc.Call(part, "close"); }
		catch (Exception e) { ExceptionLogging.WriteException(e, $"[split] closing the frozen server's {what}"); }
	}

	/* The end of the world, as the game itself goes about it: mods hear of it (they were told that the server starts, and that its
	 * levels load, before the fork) while the child still answers for its files, which a map mod may be reading. Nothing is saved
	 * here. The child stops afterwards, so that what mods write of a world in both is the child's in the end. */
	private static void Stop(State s)
	{
		stopping = true;
		try { Mc.Method(Server, "stopServer", "()V").invoke(s.Server); }
		catch (Exception e) { ExceptionLogging.WriteException(e, "[split] stopping the frozen server"); }
		stopping = false;
		Mc.Set(Server, "isSaving", s.Server, java.lang.Boolean.TRUE);
	}

	private static void ParentControl(State s)
	{
		var tickTime = Mc.Field(Server, "smoothedTickTimeMillis");
		var tickCount = Mc.Field(Server, "tickCount");
		var saving = Mc.Field(Server, "isSaving");
		while (Fork.Receive(s.Pid, Control, -1, out _) is { } message)
		{
			var r = new BinaryReader(new MemoryStream(message));
			switch ((Message)r.ReadByte())
			{
				case Message.Up:
					s.Up = true;
					Mc.Set(Server, "isReady", s.Server, java.lang.Boolean.TRUE);
					break;
				case Message.Status:
					tickTime.setFloat(s.Server, r.ReadSingle());
					tickCount.setInt(s.Server, r.ReadInt32());
					saving.setBoolean(s.Server, r.ReadBoolean());
					break;
				case Message.Answer:
					Storage.Answered(r);
					break;
				case Message.Halting:
					Mc.Set(Server, "running", s.Server, java.lang.Boolean.FALSE);
					java.util.concurrent.locks.LockSupport.unpark((java.lang.Thread)Mc.Get(Server, "serverThread", s.Server));
					break;
				case Message.Stopped:
					s.Crash = r.ReadBoolean() ? r.ReadString() : null;
					s.Stopped = true;
					break;
			}
		}
		// the child is gone, and everything it sent is here
		Storage.Gone();
		s.Ended.Set();
		java.util.concurrent.locks.LockSupport.unpark((java.lang.Thread)Mc.Get(Server, "serverThread", s.Server));
	}

	// ---- the child

	private static int ChildMain()
	{
		var s = state;
		JavaAfterFork.Child();
		s.Bridge = new Bridge(Fork.Parent);
		Background("Server split control", () => ChildControl(s));
		Background("Server split status", () => ChildStatus(s));
		s.Bridge.Connect(() => (java.net.SocketAddress)Mc.Method("net.minecraft.server.network.ServerConnectionListener", "startMemoryChannel", "()Ljava/net/SocketAddress;")
			.invoke(Mc.Get(Server, "connection", s.Server)));
		Send(s, Message.Up);

		string crash = null;
		try
		{
			Mc.Method(Server, "runServer", "()V").invoke(s.Server);
			if (Mc.Get(EventLoop, "delayedCrash") is java.util.function.Supplier delayed)
				crash = (string)Mc.Call(delayed.get(), "getExceptionMessage");
		}
		catch (java.lang.reflect.InvocationTargetException e)
		{
			ExceptionLogging.WriteException(e.getCause(), "[split] the server failed");
			crash = e.getCause().ToString();
		}
		Send(s, Message.Stopped, w =>
		{
			w.Write(crash is not null);
			w.Write(crash ?? "");
		});
		return crash is null ? 0 : 1;
	}

	private static void ChildControl(State s)
	{
		while (Fork.Receive(Fork.Parent, Control, -1, out _) is { } message)
		{
			var r = new BinaryReader(new MemoryStream(message));
			switch ((Message)r.ReadByte())
			{
				case Message.ClientState:
					ClientState.Write(s.Minecraft, r);
					break;
				case Message.Halt:
					ChildHalt(s);
					break;
				case Message.Call:
				{
					string name = r.ReadString(), desc = r.ReadString(), arg = r.ReadString();
					var method = Mc.Method(Integrated, name, desc);
					var type = method.getParameterTypes()[0];
					object value = type.isEnum() ? type.getEnumConstants()[int.Parse(arg)]
						: type == java.lang.Boolean.TYPE ? java.lang.Boolean.valueOf(arg)
						: type.getName() == "java.util.UUID" ? java.util.UUID.fromString(arg)
						: throw new NotSupportedException($"{name}{desc}");
					((java.util.concurrent.Executor)s.Server).execute(new Task(() => method.invoke(s.Server, [value])));
					break;
				}
				case Message.Ask:
				{
					int id = r.ReadInt32();
					Storage.Ask(s.Server, s.ChunkMaps, r, answer => Send(s, Message.Answer, w =>
					{
						w.Write(id);
						w.Write(answer.Length);
						w.Write(answer);
					}));
					break;
				}
			}
		}
		// The page's program is gone: it failed, or its page is about to go and this worker with it. The world is still to be saved,
		// and nobody will say so any more.
		if (!s.Halted)
			ChildHalt(s);
	}

	private static void ChildHalt(State s)
	{
		s.Halted = true;
		Mc.Method(Integrated, "halt", "(Z)V").invoke(s.Server, [java.lang.Boolean.FALSE]);
	}

	// what the client shows of the server without a packet: the tick time on F3, and whether it is saving
	private static void ChildStatus(State s)
	{
		var tickTime = Mc.Field(Server, "smoothedTickTimeMillis");
		var tickCount = Mc.Field(Server, "tickCount");
		var saving = Mc.Field(Server, "isSaving");
		for (;; Thread.Sleep(250))
			Send(s, Message.Status, w =>
			{
				w.Write(tickTime.getFloat(s.Server));
				w.Write(tickCount.getInt(s.Server));
				w.Write(saving.getBoolean(s.Server));
			});
	}

	internal sealed class Task(Action body) : java.lang.Runnable
	{
		public void run() => body();
	}

	// ---- for Storage

	internal static bool AskChild(object server, int id, Action<BinaryWriter> question)
	{
		if (state is not { Child: false } s || s.Server != server || s.Stopped)
			return false;
		Send(s, Message.Ask, w =>
		{
			w.Write(id);
			question(w);
		});
		return true;
	}
}
