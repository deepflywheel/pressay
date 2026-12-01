using System.Windows.Automation;
using System.Windows.Automation.Text;

namespace Pressay.WindowsHelper;

/// <summary>
/// Snapshot of the input box for directly writing the observation window (delivery「Observation Window», dictionary).
///
/// This is the second path to read the target text: the first path is Selection.cs, which reads the selection once at `T_press`.
/// This rule is only called upon in the `field-context` command. The main process only invokes it during window opening and window polling.
/// Separate the file deliberately from FocusContext: No control text is still read there, and the access control can prove this accordingly.
/// The delivery metadata path does not have the ability to read the main text.
///
/// UIA TextPattern reads the selected area and adjacent regions; unreliable positioning when only ValuePattern is used, sampling is abandoned.
/// </summary>
internal static class FieldReader
{
    /// <summary>Each segment can contain up to 5,000 UTF-16 code units.</summary>
    internal const int SegmentLimit = 5_000;

    internal static Dictionary<string, object> Snapshot(string expectedTargetId)
    {
        if (string.IsNullOrEmpty(expectedTargetId))
            return new Dictionary<string, object> { ["readable"] = false, ["reason"] = "target_unavailable" };
        var payload = FocusContext.ForegroundSnapshot();
        payload["readable"] = false;
        try
        {
            var element = AutomationElement.FocusedElement;
            if (element is null)
            {
                payload["reason"] = "no_focus";
                return payload;
            }
            // Both the identity and the text use the same UIA element; reject the focus that has been switched before the first read.
            if (FocusContext.TargetIdentity(element) != expectedTargetId)
            {
                payload["reason"] = "target_changed";
                return payload;
            }
            payload["focusTargetId"] = expectedTargetId;
            var evidence = FocusContext.EvidenceForElement(element);
            if (evidence == EditableFocusEvidence.Unknown)
                evidence = Win32.FocusedTextEvidence();
            FocusContext.ApplyEvidence(payload, evidence);
            if (evidence == EditableFocusEvidence.Secure)
            {
                payload["reason"] = "secure";
                payload["secure"] = true;
                return payload;
            }
            if (payload.TryGetValue("editable", out var editable) && editable is false)
            {
                payload["reason"] = "not_editable";
                return payload;
            }

            if (!element.TryGetCurrentPattern(TextPattern.Pattern, out var rawText))
            {
                payload["reason"] = "selection_unavailable";
                return payload;
            }
            var ranges = ((TextPattern)rawText).GetSelection();
            if (ranges.Length != 1)
            {
                payload["reason"] = "selection_unavailable";
                return payload;
            }
            var selection = ranges[0];
            var selected = selection.GetText(SegmentLimit + 1);
            if (selected.Length > SegmentLimit)
            {
                payload["reason"] = "selection_too_long";
                return payload;
            }
            var head = selection.Clone();
            head.MoveEndpointByRange(TextPatternRangeEndpoint.End, selection, TextPatternRangeEndpoint.Start);
            head.MoveEndpointByUnit(TextPatternRangeEndpoint.Start, TextUnit.Character, -SegmentLimit);
            var tail = selection.Clone();
            tail.MoveEndpointByRange(TextPatternRangeEndpoint.Start, selection, TextPatternRangeEndpoint.End);
            tail.MoveEndpointByUnit(TextPatternRangeEndpoint.End, TextUnit.Character, SegmentLimit);
            // UIA Characters do not guarantee a one-to-one correspondence with UTF-16 code points: read the adjacent range first, then select the end closer to the selection.
            var before = Clip(head.GetText(-1), true);
            var after = Clip(tail.GetText(-1), false);
            payload["fullFieldContent"] = before + selected + after;
            payload["cursorOffset"] = before.Length + selected.Length;
            payload["readable"] = true;
        }
        catch (Exception error)
        {
            HelperProtocol.Log($"uia_field_failed:{error.GetType().Name}");
            payload["reason"] = "uia_failed";
        }
        return payload;
    }
    private static string Clip(string text, bool suffix)
    {
        var start = suffix ? Math.Max(0, text.Length - SegmentLimit) : 0;
        var end = suffix ? text.Length : Math.Min(text.Length, SegmentLimit);
        if (start < end && char.IsLowSurrogate(text[start])) start++;
        if (end > start && char.IsHighSurrogate(text[end - 1])) end--;
        return text[start..end];
    }

}
