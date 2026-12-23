using System;
using System.Linq;
using org.objectweb.asm;
using org.objectweb.asm.tree;

// The calls into IkvmServerSplit. The game's classes come here after the mods' mixins, whose handlers keep their places.
internal class ServerSplitTransform(string name, ClassWriter writer) : ClassNode(Opcodes.ASM9)
{
	private const string Split = "cli/IkvmServerSplit";
	private const string Server = "net.minecraft.server.MinecraftServer", Integrated = "net.minecraft.client.server.IntegratedServer",
		Listener = "net.minecraft.server.network.ServerConnectionListener", ChunkCache = "net.minecraft.server.level.ServerChunkCache",
		Level = "net.minecraft.server.level.ServerLevel", RegionStorage = "net.minecraft.world.level.chunk.storage.SimpleRegionStorage",
		ClientPackets = "net.minecraft.client.multiplayer.ClientPacketListener", Connection = "net.minecraft.network.Connection",
		ChunkMap = "net.minecraft.server.level.ChunkMap", SavedData = "net.minecraft.world.level.storage.SavedDataStorage",
		Entities = "net.minecraft.world.level.entity.PersistentEntitySectionManager";

	private static readonly string[] Targets = [Server, Integrated, Listener, ChunkCache, Level, RegionStorage, ClientPackets, ChunkMap, SavedData, Entities];

	private readonly string className = name;

	public static IkvmClassLoaderTransformer Transformer = () => ([.. Targets.Select(x => Mappings.CurrentMappings.GetClass(x)?.Name).Where(x => x is not null)], typeof(ServerSplitTransform));

	public override void visitEnd()
	{
		var target = Targets.First(x => Mappings.CurrentMappings.GetClass(x)?.Name == className);
		try
		{
			switch (target)
			{
				case Server:
					RunServer();
					Instead(target, "halt", "(Z)V", "HaltInstead", true);
					Instead(target, "saveEverything", "(ZZZ)Z", "SaveInstead", true);
					Instead(target, "saveAllChunks", "(ZZZ)Z", "SaveInstead", true);
					break;
				case Integrated:
					Tell("setWorldGameType", "(Lnet/minecraft/world/level/GameType;)V");
					Tell("setWorldAllowCommands", "(Z)V");
					Tell("setUUID", "(Ljava/util/UUID;)V");
					// nobody could join: the page has no port to listen on
					Instead(target, "publishServer", "(Lnet/minecraft/server/MinecraftServer$MultiplayerScope;I)Z", "IsFrozen", false);
					break;
				case Listener:
					InsteadOf(Find(target, "startMemoryChannel", "()Ljava/net/SocketAddress;"), c => c
						.EmitMethod(Opcodes.INVOKESTATIC, Split, "MemoryChannel", "(Ljava/lang/Object;)Ljava/net/SocketAddress;"));
					break;
				case ChunkCache:
					Instead(target, "save", "(Z)V", "SaveInstead", true);
					Instead(target, "tick", "(Ljava/util/function/BooleanSupplier;Z)V", "IsFrozenPart", true);
					Instead(target, "close", "()V", "StaysOpen", true);
					GetChunk(Find(target, "getChunk", "(IILnet/minecraft/world/level/chunk/status/ChunkStatus;Z)Lnet/minecraft/world/level/chunk/ChunkAccess;"));
					Holder(Find(target, "getVisibleChunkIfPresent", "(J)Lnet/minecraft/server/level/ChunkHolder;"));
					break;
				case Level:
					Instead(target, "save", "(Lnet/minecraft/util/ProgressListener;ZZ)V", "SaveInstead", true);
					break;
				case ChunkMap:
					Instead(target, "hasWork", "()Z", "IsFrozenPart", false);
					break;
				case SavedData:
					InsteadOf(Find(target, "scheduleSave", "()Ljava/util/concurrent/CompletableFuture;"), c => c
						.EmitMethod(Opcodes.INVOKESTATIC, Split, "SaveNothing", "(Ljava/lang/Object;)Ljava/util/concurrent/CompletableFuture;"));
					break;
				case Entities:
					Instead(target, "saveAll", "()V", "HasFrozenServer", true);
					Instead(target, "close", "()V", "StaysOpen", true);
					break;
				case RegionStorage:
					InsteadOf(Find(target, "read", "(Lnet/minecraft/world/level/ChunkPos;)Ljava/util/concurrent/CompletableFuture;"), c => c
						.EmitALoad(1)
						.EmitMethod(Opcodes.INVOKESTATIC, Split, "Read", "(Ljava/lang/Object;Ljava/lang/Object;)Ljava/util/concurrent/CompletableFuture;"));
					InsteadOf(Find(target, "write", "(Lnet/minecraft/world/level/ChunkPos;Ljava/util/function/Supplier;)Ljava/util/concurrent/CompletableFuture;"), c => c
						.EmitMethod(Opcodes.INVOKESTATIC, Split, "Write", "(Ljava/lang/Object;)Ljava/util/concurrent/CompletableFuture;"));
					break;
				case ClientPackets:
					UpdateTags();
					break;
			}
		}
		catch (Exception e)
		{
			IkvmServerSplit.Unsupported($"{target}: {e.Message}");
		}

		accept(writer);
	}

	private MethodNode Find(string owner, string method, string desc)
	{
		var mapped = Mappings.CurrentMappings.GetClass(owner).GetMethod(method, desc);
		return methods.toArray().Cast<MethodNode>().FirstOrDefault(x => mapped is not null && x.name == mapped && SameArguments(x.desc, desc) && (x.access & Opcodes.ACC_BRIDGE) == 0)
			?? throw new MissingMethodException(owner, method + desc);
	}

	// desc has Mojang's names for the game's types
	private static bool SameArguments(string have, string desc)
	{
		var a = org.objectweb.asm.Type.getArgumentTypes(have);
		var b = org.objectweb.asm.Type.getArgumentTypes(desc);
		return a.Length == b.Length && a.Zip(b).All(p => p.Second.getClassName().StartsWith("net.minecraft.") || p.First.getClassName() == p.Second.getClassName());
	}

	// Two ways through runServer. After initServer, Split says whether the server goes on here; the child, for which it has been
	// done, comes in at the same place without what is before it (mods are told once that a server starts).
	private void RunServer()
	{
		var run = Find(Server, "runServer", "()V");
		var init = Mappings.CurrentMappings.GetClass(Server).GetMethod("initServer", "()Z");
		var c = new JavaCursor(run);
		c.GotoNext(JavaMoveType.After, insn => insn is MethodInsnNode m && m.name == init && m.desc == "()Z");
		var on = new LabelNode();
		c.EmitALoad(0)
			.EmitMethod(Opcodes.INVOKESTATIC, Split, "Split", "(ZLjava/lang/Object;)I")
			.Emit(Opcodes.DUP).Emit(Opcodes.ICONST_2).EmitJump(Opcodes.IF_ICMPNE, on)
			.Emit(Opcodes.POP).EmitReturn()
			.EmitLabel(on);

		var normal = new LabelNode();
		var head = new InsnList();
		foreach (var insn in new AbstractInsnNode[]
		{
			new VarInsnNode(Opcodes.ALOAD, 0),
			new MethodInsnNode(Opcodes.INVOKESTATIC, Split, "Resuming", "(Ljava/lang/Object;)Z", false),
			new JumpInsnNode(Opcodes.IFEQ, normal),
			new InsnNode(Opcodes.ICONST_1),
			new JumpInsnNode(Opcodes.GOTO, on),
			normal,
		})
			head.add(insn);
		// inside the try block that the method begins with, if it does
		if (run.instructions.getFirst() is LabelNode first)
			run.instructions.insert(first, head);
		else
			run.instructions.insert(head);
	}

	// if (IkvmServerSplit.<test>(this)) return <result>;
	private void Instead(string owner, string method, string desc, string test, bool result)
	{
		var m = Find(owner, method, desc);
		var c = new JavaCursor(m);
		var normal = new LabelNode();
		c.EmitALoad(0)
			.EmitMethod(Opcodes.INVOKESTATIC, Split, test, "(Ljava/lang/Object;)Z")
			.EmitJump(Opcodes.IFEQ, normal);
		if (desc.EndsWith(")V"))
			c.EmitReturn();
		else
			c.Emit(result ? Opcodes.ICONST_1 : Opcodes.ICONST_0).Emit(Opcodes.IRETURN);
		c.EmitLabel(normal);
	}

	// var instead = <answer>(this, ...); if (instead != null) return instead;
	private static void InsteadOf(MethodNode m, Action<JavaCursor> answer)
	{
		var c = new JavaCursor(m);
		var normal = new LabelNode();
		c.EmitALoad(0);
		answer(c);
		c.Emit(Opcodes.DUP).EmitJump(Opcodes.IFNULL, normal).EmitAReturn().EmitLabel(normal).Emit(Opcodes.POP);
	}

	private void Tell(string method, string desc)
	{
		var m = Find(Integrated, method, desc);
		var c = new JavaCursor(m);
		c.EmitALoad(0).EmitLdc(method).EmitLdc(desc);
		if (desc.StartsWith("(Z"))
			c.EmitVar(Opcodes.ILOAD, 1).EmitMethod(Opcodes.INVOKESTATIC, "java/lang/Boolean", "valueOf", "(Z)Ljava/lang/Boolean;");
		else
			c.EmitALoad(1);
		c.EmitMethod(Opcodes.INVOKESTATIC, Split, "Tell", "(Ljava/lang/Object;Ljava/lang/String;Ljava/lang/String;Ljava/lang/Object;)V");
	}

	private static void GetChunk(MethodNode m)
	{
		var result = org.objectweb.asm.Type.getReturnType(m.desc).getInternalName();
		var c = new JavaCursor(m);
		var normal = new LabelNode();
		c.EmitALoad(0)
			.EmitMethod(Opcodes.INVOKESTATIC, Split, "IsFrozenPart", "(Ljava/lang/Object;)Z")
			.EmitJump(Opcodes.IFEQ, normal)
			.EmitALoad(0).EmitVar(Opcodes.ILOAD, 1).EmitVar(Opcodes.ILOAD, 2).EmitVar(Opcodes.ILOAD, 4)
			.EmitMethod(Opcodes.INVOKESTATIC, Split, "Chunk", "(Ljava/lang/Object;IIZ)Ljava/lang/Object;")
			.EmitType(Opcodes.CHECKCAST, result).EmitAReturn()
			.EmitLabel(normal);
	}

	// the frozen server has no chunks: getChunkNow, hasChunk and the ticking tests all look here
	private static void Holder(MethodNode m)
	{
		var c = new JavaCursor(m);
		var normal = new LabelNode();
		c.EmitALoad(0)
			.EmitMethod(Opcodes.INVOKESTATIC, Split, "IsFrozenPart", "(Ljava/lang/Object;)Z")
			.EmitJump(Opcodes.IFEQ, normal)
			.Emit(Opcodes.ACONST_NULL).EmitAReturn()
			.EmitLabel(normal);
	}

	// /reload changes the tags of the server's registries, which are the child's
	private void UpdateTags()
	{
		var m = Find(ClientPackets, "handleUpdateTags", "(Lnet/minecraft/network/protocol/common/ClientboundUpdateTagsPacket;)V");
		var memory = Mappings.CurrentMappings.GetClass(Connection).GetMethod("isMemoryConnection", "()Z");
		new JavaCursor(m)
			.GotoNext(JavaMoveType.After, insn => insn is MethodInsnNode call && call.name == memory && call.desc == "()Z")
			.EmitMethod(Opcodes.INVOKESTATIC, Split, "SharesHeap", "(Z)Z");
	}
}
