using System;
using System.Collections.Generic;
using java.lang;

internal static class ExceptionLogging
{
    [ThreadStatic] private static bool logging;

    // IKVM_LOG_THROWS=1: every exception as it is thrown, caught or not; =2 also the class loaders' own misses
    internal static void LogThrows()
    {
        var mode = Environment.GetEnvironmentVariable("IKVM_LOG_THROWS");
        if (mode is null or "" or "0")
            return;
        AppDomain.CurrentDomain.FirstChanceException += (_, e) =>
        {
            if (logging || (mode != "2" && e.Exception is ClassNotFoundException))
                return;
            logging = true;
            try
            {
                var ex = e.Exception;
                Console.Error.WriteLine($"[throw] {System.Threading.Thread.CurrentThread.Name} {ex.GetType().FullName}: {ex.Message}\n{new System.Diagnostics.StackTrace(1, false)}");
            }
            catch (System.Exception x)
            {
                Console.Error.WriteLine($"[throw] {e.Exception.GetType().FullName} (not described: {x.GetType().Name})");
            }
            finally
            {
                logging = false;
            }
        };
    }

    internal static void WriteException(System.Exception ex, string header)
    {
        if (!string.IsNullOrEmpty(header))
        {
            Console.Error.WriteLine(header);
        }
        Console.Error.WriteLine(ex);
        var javaThrowable = FindJavaThrowable(ex);
        if (javaThrowable != null)
        {
			javaThrowable.printStackTrace();
            PrintJavaThrowableChain(javaThrowable);
        }
    }

    private static void PrintJavaThrowableChain(Throwable t)
    {
        var seen = new HashSet<Throwable>(ReferenceEqualityComparer.Instance);
        var current = t;
        var prefix = "";
        while (current != null && seen.Add(current))
        {
            var msg = current.getMessage();
            var className = current.getClass().getName();
            Console.Error.WriteLine($"{prefix}{className}{(msg != null ? ": " + msg : "")}");

            var stackTrace = current.getStackTrace();
            foreach (var frame in stackTrace)
            {
                Console.Error.WriteLine($"\tat {frame}");
            }

            current = current.getCause() as Throwable;
            prefix = "Caused by: ";
        }
    }

    private static Throwable FindJavaThrowable(System.Exception ex)
    {
        for (var current = ex; current != null; current = current.InnerException)
        {
            if (current is Throwable throwable)
                return throwable;
        }
        return null;
    }
}
