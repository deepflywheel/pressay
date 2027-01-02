using System.Text.Json;
using Pressay.WindowsHelper;

// Drive the production hook policy with a virtual clock and no system input.
var cases = JsonSerializer.Deserialize<Step[][]>(Console.ReadLine()!)!;
var results = new List<List<object>>();
foreach (var steps in cases)
{
    var snapshots = new List<object>();
    var monitor = new KeyboardMonitor(payload =>
    {
        var message = JsonSerializer.SerializeToElement(payload);
        snapshots.Add(new { keys = message.GetProperty("pressed"), at = message.GetProperty("at") });
    }, _ => true);
    monitor.Configure([["RightAlt"], ["RightAlt", "RightShift"], ["RightAlt", "Space"]]);
    long last = 0;
    foreach (var step in steps)
    {
        if (step.at - last >= KeyboardMonitor.AltGrPairMs) monitor.ResolveAlt();
        monitor.ProcessKey(new() { VkCode = step.key }, step.down, step.at);
        last = step.at;
    }
    monitor.ResolveAlt();
    results.Add(snapshots);
}
Console.WriteLine(JsonSerializer.Serialize(results));

record Step(uint key, bool down, long at);
