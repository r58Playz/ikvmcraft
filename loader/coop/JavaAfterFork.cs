using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;

// A forked child has one thread, and java.util.concurrent does not know: a pool counts workers that are gone, and a task goes
// to one of them. Each pool that had workers is put back to having none, in place, since everybody has a reference to it. What
// was queued stays queued; a task that a worker was blocked in is lost, as fork loses it. Netty's event loops are the same: the
// game keeps its groups from one world to the next.
//
// The fields are the JDK's (25) private ones, so this goes through .NET's reflection, which knows no modules; netty's go through
// Java's, by the game's class loader.
internal static class JavaAfterFork
{
	private const BindingFlags Any = BindingFlags.Instance | BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.DeclaredOnly;

	private static java.lang.Thread[] threads = [];

	private static FieldInfo Field(Type type, string name)
	{
		for (var t = type; t is not null; t = t.BaseType)
			if (t.GetField(name, Any) is { } f)
				return f;
		throw new MissingFieldException(type.FullName, name);
	}

	private static object Get(object o, string name) => Field(o.GetType(), name).GetValue(o);
	private static void Set(object o, string name, object value) => Field(o.GetType(), name).SetValue(o, value);

	// in the parent, before the fork
	public static void Prepare()
	{
		var group = java.lang.Thread.currentThread().getThreadGroup();
		while (group.getParent() is { } parent)
			group = parent;
		var all = new java.lang.Thread[group.activeCount() * 2 + 16];
		int n = group.enumerate(all, true);
		threads = all[..n];
	}

	// in the child, before any Java runs that may start a task
	public static void Child()
	{
		var self = java.lang.Thread.currentThread();
		var pools = new HashSet<object>(ReferenceEqualityComparer.Instance);
		var restarted = new List<string>();
		foreach (var t in threads)
		{
			if (t == self)
				continue;
			try
			{
				if (t is java.util.concurrent.ForkJoinWorkerThread w)
				{
					if (pools.Add(w.getPool()))
						Reset(w.getPool());
					continue;
				}
				if (Get(t, "holder") is not { } holder || Get(holder, "task") is not java.lang.Runnable task)
					continue;
				var type = task.GetType();
				if (type.FullName is "java.util.concurrent.ThreadPoolExecutor+Worker" or "java.util.concurrent.ThreadPoolExecutor$Worker")
				{
					if (Get(task, "this$0") is java.util.concurrent.ThreadPoolExecutor pool && pools.Add(pool))
						Reset(pool);
				}
				else if (type.FullName == "jdk.internal.ref.CleanerImpl")
				{
					var again = new java.lang.Thread(task, t.getName());
					again.setDaemon(true);
					again.start();
					restarted.Add(t.getName());
				}
				else if (EventLoop(task, 3) is { } loop && pools.Add(loop))
				{
					Reset(loop);
				}
			}
			catch (Exception e)
			{
				ExceptionLogging.WriteException(e, $"[fork] {t.getName()}'s pool is lost");
			}
		}
		if (java.util.concurrent.ForkJoinPool.commonPool() is { } common && pools.Add(common))
			Reset(common);
		Console.WriteLine($"[fork] {threads.Length} Java threads before; {pools.Count} pools emptied, started again: {string.Join(", ", restarted)}");
		threads = [];
	}

	private static void Reset(java.util.concurrent.ForkJoinPool pool)
	{
		// workers' queues have the odd indices; what was submitted from outside is in the even ones
		var queues = (Array)Get(pool, "queues");
		bool work = false;
		for (int i = 0; i < queues.Length; i++)
		{
			if ((i & 1) != 0)
				queues.SetValue(null, i);
			else if (queues.GetValue(i) is { } q && (int)Get(q, "top") != (int)Get(q, "base"))
				work = true;
		}
		Set(pool, "ctl", 0L);
		Set(pool, "delayScheduler", null);
		if (work)
			pool.execute(new Nothing());
	}

	private static void Reset(java.util.concurrent.ThreadPoolExecutor pool)
	{
		const int CAPACITY = (1 << 29) - 1;
		((java.util.HashSet)Get(pool, "workers")).clear();
		var ctl = (java.util.concurrent.atomic.AtomicInteger)Get(pool, "ctl");
		ctl.set(ctl.get() & ~CAPACITY);
		Forget(Get(pool, "termination"));
		var queue = pool.getQueue();
		ForgetTakers(queue);
		if (!queue.isEmpty())
			typeof(java.util.concurrent.ThreadPoolExecutor).GetMethod("ensurePrestart", Any).Invoke(pool, []);
	}

	private const string Executor = "io.netty.util.concurrent.SingleThreadEventExecutor", GlobalExecutor = "io.netty.util.concurrent.GlobalEventExecutor",
		IoLoop = "io.netty.channel.SingleThreadIoEventLoop", LocalHandler = "io.netty.channel.local.LocalIoHandler";

	// The event loop that a thread's Runnable runs: it is wrapped once or twice (ThreadExecutorMap.apply, FastThreadLocalRunnable).
	private static object EventLoop(object task, int depth)
	{
		if (!task.GetType().FullName.StartsWith("io.netty."))
			return null;
		foreach (var f in ikvm.runtime.Util.getClassFromObject(task).getDeclaredFields())
		{
			if (java.lang.reflect.Modifier.isStatic(f.getModifiers()) || f.getType().isPrimitive())
				continue;
			f.setAccessible(true);
			var v = f.get(task);
			if (v is null)
				continue;
			if (Mc.Class(Executor).isInstance(v) || Mc.Class(GlobalExecutor).isInstance(v))
				return v;
			if (depth > 1 && v is java.lang.Runnable inner && EventLoop(inner, depth - 1) is { } found)
				return found;
		}
		return null;
	}

	// Its next task starts a thread, as the first one did. The channels that it had are not heard of again.
	private static void Reset(object loop)
	{
		if (Mc.Class(GlobalExecutor).isInstance(loop))
		{
			Mc.Set(GlobalExecutor, "thread", loop, null);
			ForgetTakers(Mc.Get(GlobalExecutor, "taskQueue", loop));
			((java.util.concurrent.atomic.AtomicBoolean)Mc.Get(GlobalExecutor, "started", loop)).set(false);
			return;
		}
		const int NotStarted = 1, ShuttingDown = 5;
		Mc.Set(Executor, "thread", loop, null);
		// a thread has this one for as long as it runs
		Mc.Set(Executor, "processingLock", loop, new java.util.concurrent.locks.ReentrantLock());
		ForgetTakers(Mc.Get(Executor, "taskQueue", loop));
		if (Mc.Class(IoLoop).isInstance(loop) && Mc.Get(IoLoop, "ioHandler", loop) is { } handler && Mc.Class(LocalHandler).isInstance(handler))
			Mc.Set(LocalHandler, "executionThread", handler, null);
		var state = Mc.Field(Executor, "state");
		if (state.getInt(loop) < ShuttingDown)
			state.setInt(loop, NotStarted);
	}

	// A signal goes to the first who waits: somebody who is gone would keep it, and the lock with it.
	private static void Forget(object condition)
	{
		Set(condition, "firstWaiter", null);
		Set(condition, "lastWaiter", null);
	}

	private static void ForgetTakers(object queue)
	{
		if (queue is not java.util.concurrent.BlockingQueue)
			return; // nobody waits in it
		if (queue is java.util.concurrent.SynchronousQueue)
		{
			var transferer = Get(queue, "transferer");
			Set(transferer, "head", null);
			Set(transferer, "tail", null);
			return;
		}
		if (queue is java.util.concurrent.LinkedTransferQueue)
		{
			if (Get(queue, "head") is { } head && !(bool)Get(head, "isData"))
			{
				Set(queue, "head", null);
				Set(queue, "tail", null);
			}
			return;
		}
		for (var t = queue.GetType(); t is not null; t = t.BaseType)
			foreach (var f in t.GetFields(Any))
				if (!f.IsStatic && f.GetValue(queue) is { } v)
				{
					if (v is java.util.concurrent.locks.Condition && v.GetType().Name.EndsWith("ConditionObject"))
						Forget(v);
					else if (f.Name == "leader")
						f.SetValue(queue, null);
				}
	}

	private sealed class Nothing : java.lang.Runnable
	{
		public void run() { }
	}
}
