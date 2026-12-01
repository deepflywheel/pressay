using System.Collections.Concurrent;
using System.IO;
using System.Text.Json;

namespace Pressay.WindowsHelper;

/// <summary>
/// JSONL line protocol with the main Electron process. All stdout writes are serialized to avoid keyboard hooking.
/// When writing command responses and test cases, merge the two JSON objects onto one line.
/// </summary>
internal static class HelperProtocol
{
    private static readonly ConcurrentQueue<WriteItem> WriteQueue = new();
    private static readonly AutoResetEvent WriteSignal = new(false);
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
    };

    static HelperProtocol()
    {
        var writer = new Thread(WriteLoop)
        {
            IsBackground = true,
            Name = "pressay-protocol-writer",
        };
        writer.Start();
    }

    internal static void Emit(object payload)
    {
        // The callback for WH_KEYBOARD_LL reaches this point; only non-blocking enqueue, serialization, and pipe writing are possible.
        // Hand everything over to the writer to avoid stdout backpressure and allow Windows to silently remove lower-level hooks.
        WriteQueue.Enqueue(new WriteItem(payload, null));
        WriteSignal.Set();
    }

    internal static void EmitAndWait(object payload)
    {
        var completed = new ManualResetEventSlim(false);
        WriteQueue.Enqueue(new WriteItem(payload, completed));
        WriteSignal.Set();
        completed.Wait(TimeSpan.FromSeconds(5));
    }

    private static void WriteLoop()
    {
        while (true)
        {
            WriteSignal.WaitOne();
            while (WriteQueue.TryDequeue(out var item))
            {
                try
                {
                    Console.Out.WriteLine(JsonSerializer.Serialize(item.Payload, JsonOptions));
                    Console.Out.Flush();
                }
                catch (IOException)
                {
                    item.Completed?.Set();
                    return;
                }
                item.Completed?.Set();
            }
        }
    }

    internal static void Result(string id, object? data = null) =>
        Emit(new { type = "result", id, ok = true, data = data ?? new { } });

    internal static void Failure(string id, string message) =>
        Emit(new { type = "result", id, ok = false, error = message });

    internal static void Log(string message) => Emit(new { type = "log", message });

    private sealed record WriteItem(object Payload, ManualResetEventSlim? Completed);
}
