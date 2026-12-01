using System.Windows.Automation;

namespace Pressay.WindowsHelper;

/// <summary>
/// Selection reading: The only content read before writing is the selected text at the moment of `T_press`;
/// The second read path after writing is the direct observation window of FieldReader.cs, which is also delivered in separate files along with the delivery metadata.
///
/// Separate the file deliberately from FocusContext: The promise there is "not to read any control text", and the access control can prove this accordingly.
/// The delivery metadata path does not have the ability to read the main content; the ability to read the selection area only exists here, only in `selection`.
/// Called on command, the main process is executed only once at `T_press`.
///
/// The selection of the read-only UIA TextPattern itself: does not read the text near the cursor, does not read the entire control value, and does not use synthesis or copy-and-paste methods.
/// Some editors copy an entire line when nothing is selected. Guessing the selection could insert the instruction itself into the target.
/// </summary>
internal static class SelectionReader
{
    /// <summary>Return an empty object when the selection is unreadable or empty, or focus is in a password field. The main process treats this as no selection.</summary>
    internal static Dictionary<string, object> Snapshot()
    {
        var payload = new Dictionary<string, object>();
        try
        {
            var element = AutomationElement.FocusedElement;
            if (element is null) { payload["reason"] = "no_focus"; return payload; }
            if (FocusContext.EvidenceForElement(element) == EditableFocusEvidence.Secure) { payload["reason"] = "secure_field"; return payload; }
            // In Chromium-based applications, when dragging and selecting text, the focus falls on non-text interfaces that are focusable containers. The selection is only exposed within the document in which it is located.
            // When Focus itself uses TextPattern, it does not look upwards: its empty selection is the answer.
            var source = element.TryGetCurrentPattern(TextPattern.Pattern, out var raw)
                ? raw
                : NearestTextPatternAncestor(element);
            if (source is null) { payload["reason"] = "attribute_unavailable"; return payload; }
            var selection = ((TextPattern)source).GetSelection();
            if (selection is null || selection.Length == 0) { payload["reason"] = "empty"; return payload; }
            var text = string.Concat(selection.Select(range => range.GetText(-1)));
            if (text.Length > 0) payload["selectedText"] = text;
            else payload["reason"] = "empty";
        }
        catch (Exception error)
        {
            HelperProtocol.Log($"uia_selection_failed:{error.GetType().Name}");
            payload["reason"] = "uia_failed";
        }
        return payload;
    }

    /// <summary>Return the nearest ancestor TextPattern in the same process. Stop at the process boundary before reaching the desktop root and return null if no match exists.</summary>
    private static object? NearestTextPatternAncestor(AutomationElement element)
    {
        var processId = element.Current.ProcessId;
        var walker = TreeWalker.RawViewWalker;
        for (var current = walker.GetParent(element); current is not null; current = walker.GetParent(current))
        {
            if (current.Current.ProcessId != processId) return null;
            if (current.TryGetCurrentPattern(TextPattern.Pattern, out var pattern)) return pattern;
        }
        return null;
    }
}
