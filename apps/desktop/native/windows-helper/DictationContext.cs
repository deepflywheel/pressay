using System.Diagnostics;
using System.Windows.Automation;
using System.Windows.Automation.Text;

namespace Pressay.WindowsHelper;

/// <summary>UIA text access for dictation. Runs without elevated permissions and stays within the target window.</summary>
internal static class DictationContextReader
{
    private static string Clip(string text, int limit, bool suffix = false)
    {
        var start = suffix ? Math.Max(0, text.Length - limit) : 0;
        var end = suffix ? text.Length : Math.Min(text.Length, limit);
        if (start < end && char.IsLowSurrogate(text[start])) start++;
        if (end > 0 && char.IsHighSurrogate(text[end - 1])) end--;
        return text[start..end];
    }

    /// <summary>
    /// Visible content of the text control. Some Win32 agents (multi-line edit boxes) will provide ranges that extend beyond the end of the text in the GetVisibleRanges function.
    /// GetText throws InvalidOperationException at this point; the entire document range is returned, still subject to the same upper limit of code elements.
    /// </summary>
    private static string ReadLeafText(TextPattern pattern, int limit)
    {
        var text = "";
        try
        {
            foreach (var range in pattern.GetVisibleRanges())
            {
                text += range.GetText(Math.Max(0, limit - text.Length));
                if (text.Length >= limit) break;
            }
            return text;
        }
        catch (InvalidOperationException)
        {
            return pattern.DocumentRange.GetText(limit);
        }
    }

    internal static Dictionary<string, object> Snapshot(string phase, string expected)
    {
        var result = new Dictionary<string, object>();
        try
        {
            var metadata = FocusContext.Snapshot();
            if (expected.Length == 0 || !metadata.TryGetValue("focusTargetId", out var id) || !Equals(id, expected)) return result;
            var focus = AutomationElement.FocusedElement;
            if (focus is null || FocusContext.EvidenceForElement(focus) == EditableFocusEvidence.Secure) return result;
            var context = new Dictionary<string, object>();
            if (phase == "input")
            {
                if (metadata.TryGetValue("appName", out var name)) context["appName"] = Clip(name.ToString() ?? "", 256);
                // PID is only for binding on this machine and cannot impersonate a stable host to access the network.
                if (focus.TryGetCurrentPattern(TextPattern.Pattern, out var pattern))
                {
                    var selections = ((TextPattern)pattern).GetSelection();
                    if (selections.Length > 0)
                    {
                        var selected = selections[0];
                        var before = selected.Clone();
                        before.MoveEndpointByRange(TextPatternRangeEndpoint.End, selected, TextPatternRangeEndpoint.Start);
                        before.MoveEndpointByUnit(TextPatternRangeEndpoint.Start, TextUnit.Character, -10000);
                        var after = selected.Clone();
                        after.MoveEndpointByRange(TextPatternRangeEndpoint.Start, selected, TextPatternRangeEndpoint.End);
                        after.MoveEndpointByUnit(TextPatternRangeEndpoint.End, TextUnit.Character, 10000);
                        context["input"] = new Dictionary<string, object>
                        {
                            ["before"] = Clip(before.GetText(10000), 10000, true),
                            ["selected"] = Clip(selected.GetText(30000), 30000),
                            ["after"] = Clip(after.GetText(10000), 10000),
                        };
                    }
                }
            }
            else
            {
                var window = AutomationElement.FromHandle(Win32.GetForegroundWindow());
                if (window is null || window.Current.ProcessId != focus.Current.ProcessId) return result;
                context["windowTitle"] = Clip(window.Current.Name ?? "", 1000);
                var walker = TreeWalker.ControlViewWalker;
                var root = phase == "related" && !Automation.Compare(focus, window) ? walker.GetParent(focus) ?? window : window;
                var stack = new Stack<AutomationElement>();
                stack.Push(root);
                var seen = new HashSet<string>();
                var clock = Stopwatch.StartNew();
                var before = "";
                var after = "";
                var passedFocus = false;
                var limit = phase == "related" ? 2000 : 10000;
                while (stack.Count > 0 && seen.Count < 1000 && clock.ElapsedMilliseconds < 500
                    && (phase == "related" ? !(passedFocus && after.Length >= 1000) : before.Length + after.Length < limit))
                {
                    var node = stack.Pop();
                    try
                    {
                        if (!seen.Add(string.Join(".", node.GetRuntimeId())) || node.Current.IsPassword || node.Current.IsOffscreen
                            || FocusContext.EvidenceForElement(node) == EditableFocusEvidence.Secure) continue;
                        if (node.Current.ControlType == ControlType.Window && !Automation.Compare(node, window)) continue;
                        var isFocus = Automation.Compare(node, focus);
                        if (isFocus) passedFocus = true;
                        var child = walker.GetFirstChild(node);
                        var text = "";
                        if (phase != "related" || !isFocus)
                        {
                            // Read the content only in the text control, to avoid security sub-controls being included within the container's scope.
                            if (node.Current.ControlType == ControlType.Text) text = node.Current.Name ?? "";
                            else if (child is null
                                && (node.Current.ControlType == ControlType.Edit || node.Current.ControlType == ControlType.Document)
                                && node.TryGetCurrentPattern(TextPattern.Pattern, out var raw))
                                text = ReadLeafText((TextPattern)raw, limit);
                            if (text.Length > 0)
                            {
                                if (passedFocus) after = Clip(after + text + "\n", phase == "related" ? 1000 : limit);
                                else before = Clip(before + text + "\n", phase == "related" ? 1000 : limit, phase == "related");
                            }
                        }
                        var children = new List<AutomationElement>();
                        while (child is not null && children.Count + seen.Count < 1000 && clock.ElapsedMilliseconds < 500)
                        {
                            children.Add(child);
                            child = walker.GetNextSibling(child);
                        }
                        for (var i = children.Count - 1; i >= 0; i--) stack.Push(children[i]);
                    }
                    catch (ElementNotAvailableException) { }
                    // If a single node's proxy exception occurs, only that node will be discarded: a faulty node cannot make the entire window visible. Text reset to zero.
                    catch (InvalidOperationException) { }
                }
                if (phase == "related")
                {
                    if (before.Length > 0) context["relatedBefore"] = Clip(before, 1000, true);
                    if (after.Length > 0) context["relatedAfter"] = Clip(after, 1000);
                }
                else if (before.Length + after.Length > 0) context["visibleText"] = Clip(before + after, 10000);
            }
            var current = FocusContext.Snapshot();
            if (!current.TryGetValue("focusTargetId", out var currentId) || !Equals(currentId, expected)
                || current.TryGetValue("secure", out var secure) && Equals(secure, true)) return result;
            result["focusTargetId"] = expected;
            result["context"] = context;
        }
        catch (Exception) { return new Dictionary<string, object>(); }
        return result;
    }
}
