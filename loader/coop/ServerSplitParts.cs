using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Runtime.CompilerServices;
using System.Threading;

// The local connection, across two processes. Netty's in-memory transport hands the peer the same ByteBuf; here one ends in a
// handler that sends its bytes to the other process, whose handler writes them into a channel of its own. An empty message
// says the channel was closed.
internal sealed class Bridge(int peer)
{
	private const string HiddenByteBuf = "net.minecraft.network.HiddenByteBuf";
	private const int Channel = 2;

	private static java.lang.reflect.Method pack, unpack, readableBytes, readBytes, release, wrap, write, flush, close;

	private object channel, listening;
	private int closed;

	// Throws where packets do not travel as bytes. In the parent, before the fork.
	public static void Prepare()
	{
		pack = Mc.Method(HiddenByteBuf, "pack", "(Ljava/lang/Object;)Ljava/lang/Object;");
		unpack = Mc.Method(HiddenByteBuf, "unpack", "(Ljava/lang/Object;)Ljava/lang/Object;");
		readableBytes = Mc.Method("io.netty.buffer.ByteBuf", "readableBytes", "()I");
		readBytes = Mc.Method("io.netty.buffer.ByteBuf", "readBytes", "([B)Lio/netty/buffer/ByteBuf;");
		release = Mc.Method("io.netty.util.ReferenceCountUtil", "release", "(Ljava/lang/Object;)Z");
		wrap = Mc.Method("io.netty.buffer.Unpooled", "wrappedBuffer", "([B)Lio/netty/buffer/ByteBuf;");
		write = Mc.Method("io.netty.channel.ChannelOutboundInvoker", "write", "(Ljava/lang/Object;)Lio/netty/channel/ChannelFuture;");
		flush = Mc.Method("io.netty.channel.Channel", "flush", "()Lio/netty/channel/Channel;");
		close = Mc.Method("io.netty.channel.ChannelOutboundInvoker", "close", "()Lio/netty/channel/ChannelFuture;");
	}

	private object Handler()
	{
		var type = Mc.Class("io.netty.channel.ChannelInboundHandler");
		return java.lang.reflect.Proxy.newProxyInstance(type.getClassLoader(), [type], new Invoked(this));
	}

	private static object Group(string name)
		=> Mc.New("io.netty.channel.DefaultEventLoopGroup", java.lang.Integer.valueOf(1), Mc.New("io.netty.util.concurrent.DefaultThreadFactory", name, java.lang.Boolean.TRUE));

	// the parent's: what the client connects to
	public java.net.SocketAddress Listen()
	{
		var b = Mc.New("io.netty.bootstrap.ServerBootstrap");
		Mc.Call(b, "group", Group("Server split"));
		Mc.Call(b, "channel", Mc.Class("io.netty.channel.local.LocalServerChannel"));
		Mc.Call(b, "childHandler", Handler());
		Mc.Call(b, "localAddress", Mc.Get("io.netty.channel.local.LocalAddress", "ANY"));
		var bound = Mc.Call(Mc.Call(b, "bind"), "syncUninterruptibly");
		listening = Mc.Call(bound, "channel");
		return (java.net.SocketAddress)Mc.Call(listening, "localAddress");
	}

	// the child's: connects to the real server's channel once the client says something
	public void Connect(Func<java.net.SocketAddress> server)
	{
		new Thread(() =>
		{
			try
			{
				var first = Fork.Receive(peer, Channel, -1, out _);
				if (first is not { Length: > 0 })
					return;
				var b = Mc.New("io.netty.bootstrap.Bootstrap");
				Mc.Call(b, "group", Group("Server split"));
				Mc.Call(b, "channel", Mc.Class("io.netty.channel.local.LocalChannel"));
				Mc.Call(b, "handler", Handler());
				var connected = Mc.Call(Mc.Call(b, "connect", server()), "syncUninterruptibly");
				channel = Mc.Call(connected, "channel");
				Deliver(first);
			}
			catch (Exception e)
			{
				ExceptionLogging.WriteException(e, "[split] no connection to the server");
				Fork.Send(peer, Channel, []);
			}
		}) { Name = "Server split packets", IsBackground = true }.Start();
	}

	private void Deliver(byte[] first)
	{
		for (var m = first ?? Fork.Receive(peer, Channel, -1, out _); ; m = Fork.Receive(peer, Channel, -1, out _))
		{
			for (; m is { Length: > 0 }; m = Fork.Receive(peer, Channel, 0, out _))
				write.invoke(channel, [pack.invoke(null, [wrap.invoke(null, [m])])]);
			flush.invoke(channel);
			if (m is null && !Gone())
				continue;
			// closed there, or everything there has ended
			Interlocked.Exchange(ref closed, 1);
			close.invoke(channel);
			return;
		}
	}

	private bool Gone()
	{
		// an empty channel says whether anybody is left to fill it
		Fork.Receive(peer, Channel + 1, 0, out bool gone);
		return gone;
	}

	public void Close()
	{
		if (listening is { } l)
			close.invoke(l);
		if (channel is { } c)
			close.invoke(c);
	}

	private void Active(object context)
	{
		if (peer == Fork.Parent)
			return;
		channel = Mc.Call(context, "channel");
		new Thread(() =>
		{
			try { Deliver(null); }
			catch (Exception e) { ExceptionLogging.WriteException(e, "[split] packets to the client"); }
		}) { Name = "Server split packets", IsBackground = true }.Start();
	}

	private void Read(object message)
	{
		var buffer = unpack.invoke(null, [message]);
		var bytes = new byte[((java.lang.Integer)readableBytes.invoke(buffer)).intValue()];
		readBytes.invoke(buffer, [bytes]);
		release.invoke(null, [buffer]);
		if (bytes.Length > 0)
			Fork.Send(peer, Channel, bytes);
	}

	private void Inactive()
	{
		if (Interlocked.Exchange(ref closed, 1) == 0)
			Fork.Send(peer, Channel, []);
	}

	private sealed class Invoked(Bridge bridge) : java.lang.reflect.InvocationHandler
	{
		public object invoke(object proxy, java.lang.reflect.Method method, object[] args)
		{
			switch (method.getName())
			{
				case "channelActive": bridge.Active(args[0]); break;
				case "channelRead": bridge.Read(args[1]); break;
				case "channelInactive": bridge.Inactive(); break;
				case "exceptionCaught":
					ExceptionLogging.WriteException((Exception)args[1], "[split] the bridge's channel failed");
					Mc.Call(args[0], "close");
					break;
				case "hashCode": return java.lang.Integer.valueOf(RuntimeHelpers.GetHashCode(this));
				case "equals": return java.lang.Boolean.valueOf(proxy == args[0]);
				case "toString": return "server split bridge";
			}
			return null;
		}
	}
}

// What the server reads of the client's objects while it runs (IntegratedServer.tickServer and its neighbours): sent as text,
// in this order.
internal static class ClientState
{
	private const string Client = "net.minecraft.client.Minecraft", Options = "net.minecraft.client.Options", Option = "net.minecraft.client.OptionInstance";

	private static java.lang.reflect.Field pause, value, syncWrites;
	private static object options;
	private static object[] instances;

	public static void Prepare(object minecraft)
	{
		pause = Mc.Field(Client, "pause");
		value = Mc.Field(Option, "value");
		syncWrites = Mc.Field(Options, "syncWrites");
		options = Mc.Get(Client, "options", minecraft);
		instances = [Mc.Get(Options, "renderDistance", options), Mc.Get(Options, "simulationDistance", options), Mc.Get(Options, "entityDistanceScaling", options)];
	}

	public static byte[] Read(object minecraft)
	{
		var stream = new MemoryStream();
		var w = new BinaryWriter(stream);
		w.Write(pause.getBoolean(minecraft));
		w.Write(syncWrites.getBoolean(options));
		foreach (var o in instances)
			w.Write(value.get(o).ToString());
		w.Flush();
		return stream.ToArray();
	}

	public static void Write(object minecraft, BinaryReader r)
	{
		pause.setBoolean(minecraft, r.ReadBoolean());
		syncWrites.setBoolean(options, r.ReadBoolean());
		foreach (var o in instances)
		{
			var text = r.ReadString();
			value.set(o, value.get(o) is java.lang.Integer ? java.lang.Integer.valueOf(text) : java.lang.Double.valueOf(text));
		}
	}
}

// Questions about the world that the frozen server passes on: its own chunks are as old as the fork, and the region files are
// the child's.
internal static class Storage
{
	private const string Server = "net.minecraft.server.MinecraftServer", Level = "net.minecraft.server.level.ServerLevel",
		ChunkCache = "net.minecraft.server.level.ServerChunkCache", RegionStorage = "net.minecraft.world.level.chunk.storage.SimpleRegionStorage",
		ChunkPos = "net.minecraft.world.level.ChunkPos", NbtIo = "net.minecraft.nbt.NbtIo";

	private const byte Save = 0, ReadChunk = 1;

	private static readonly ConcurrentDictionary<int, Action<byte[]>> waiting = new();
	private static int lastId, saves, reads, found, unanswered;
	private static volatile bool gone;

	public static string Stats => $"{saves} saves and {reads} chunks asked for here, {found} of them there, {unanswered} questions without an answer";

	public static List<object> Levels(object server)
	{
		var levels = new List<object>();
		for (var i = ((java.lang.Iterable)Mc.Method(Server, "getAllLevels", "()Ljava/lang/Iterable;").invoke(server)).iterator(); i.hasNext();)
			levels.Add(i.next());
		return levels;
	}

	public static object ChunkSource(object level) => Mc.Get(Level, "chunkSource", level);

	public static object[] ChunkMaps(object server)
	{
		gone = false;
		saves = reads = found = unanswered = 0;
		return [.. Levels(server).ConvertAll(l => Mc.Get(ChunkCache, "chunkMap", ChunkSource(l)))];
	}

	// ---- the parent: the answer, or null if there is nobody to give one

	private static void Question(object server, Action<BinaryWriter> question, Action<byte[]> answer)
	{
		int id = Interlocked.Increment(ref lastId);
		waiting[id] = answer;
		if ((!IkvmServerSplit.AskChild(server, id, question) || gone) && waiting.TryRemove(id, out var mine))
		{
			Interlocked.Increment(ref unanswered);
			mine(null);
		}
	}

	public static void Answered(BinaryReader r)
	{
		if (waiting.TryRemove(r.ReadInt32(), out var answer))
			answer(r.ReadBytes(r.ReadInt32()));
	}

	public static void Gone()
	{
		gone = true;
		foreach (var id in waiting.Keys)
			if (waiting.TryRemove(id, out var answer))
			{
				Interlocked.Increment(ref unanswered);
				answer(null);
			}
	}

	// everything the child's server has goes into its files; returns when it is there
	public static void SaveNow(object server)
	{
		Interlocked.Increment(ref saves);
		using var done = new ManualResetEventSlim();
		Question(server, w => w.Write(Save), _ => done.Set());
		done.Wait();
	}

	public static java.util.concurrent.CompletableFuture Read(object server, int map, object pos)
	{
		Interlocked.Increment(ref reads);
		var future = new java.util.concurrent.CompletableFuture();
		var io = (java.util.concurrent.Executor)Mc.Method("net.minecraft.util.Util", "ioPool", "()Lnet/minecraft/TracingExecutor;").invoke(null);
		int x = Mc.Field(ChunkPos, "x").getInt(pos), z = Mc.Field(ChunkPos, "z").getInt(pos);
		Question(server, w =>
		{
			w.Write(ReadChunk);
			w.Write(map);
			w.Write(x);
			w.Write(z);
		}, answer => io.execute(new IkvmServerSplit.Task(() =>
		{
			// what waits for the future runs here, as it does for a chunk that is read in this process
			try
			{
				if (answer is null)
					future.completeExceptionally(new java.io.IOException("the server has stopped"));
				else if (answer.Length == 0)
					future.complete(java.util.Optional.empty());
				else
				{
					Interlocked.Increment(ref found);
					future.complete(java.util.Optional.of(Mc.Method(NbtIo, "read", "(Ljava/io/DataInput;)Lnet/minecraft/nbt/CompoundTag;")
						.invoke(null, [new java.io.DataInputStream(new java.io.ByteArrayInputStream(answer))])));
				}
			}
			catch (Exception e)
			{
				future.completeExceptionally(ikvm.runtime.Util.mapException(e));
			}
		})));
		return future;
	}

	// ---- the child

	public static void Ask(object server, object[] chunkMaps, BinaryReader r, Action<byte[]> answer)
	{
		switch (r.ReadByte())
		{
			case Save:
				((java.util.concurrent.Executor)server).execute(new IkvmServerSplit.Task(() =>
				{
					try
					{
						Mc.Method(Server, "saveEverything", "(ZZZ)Z").invoke(server, [java.lang.Boolean.TRUE, java.lang.Boolean.TRUE, java.lang.Boolean.FALSE]);
					}
					finally
					{
						answer([]);
					}
				}));
				break;
			case ReadChunk:
			{
				var map = chunkMaps[r.ReadInt32()];
				var pos = Mc.New(ChunkPos, java.lang.Integer.valueOf(r.ReadInt32()), java.lang.Integer.valueOf(r.ReadInt32()));
				var read = (java.util.concurrent.CompletableFuture)Mc.Method(RegionStorage, "read", "(Lnet/minecraft/world/level/ChunkPos;)Ljava/util/concurrent/CompletableFuture;").invoke(map, [pos]);
				read.whenComplete(new Then((found, error) =>
				{
					var bytes = Array.Empty<byte>();
					if (found is java.util.Optional { } o && o.isPresent())
					{
						var stream = new java.io.ByteArrayOutputStream();
						Mc.Method(NbtIo, "write", "(Lnet/minecraft/nbt/CompoundTag;Ljava/io/DataOutput;)V").invoke(null, [o.get(), new java.io.DataOutputStream(stream)]);
						bytes = stream.toByteArray();
					}
					answer(bytes);
				}));
				break;
			}
		}
	}

	private sealed class Then(Action<object, object> run) : java.util.function.BiConsumer
	{
		public void accept(object found, object error)
		{
			try { run(found, error); }
			catch (Exception e) { ExceptionLogging.WriteException(e, "[split] a chunk for the client"); }
		}

		public java.util.function.BiConsumer andThen(java.util.function.BiConsumer after) => throw new java.lang.UnsupportedOperationException();
	}
}
