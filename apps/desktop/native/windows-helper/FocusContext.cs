using System.Diagnostics;
using System.Windows.Automation;

namespace Pressay.WindowsHelper;

internal enum EditableFocusEvidence
{
    Editable,
    Secure,
    NonEditable,
    Unknown,
}

/// <summary>
/// Collect Windows delivery metadata: Front-end applications and window identifiers, focus control existence, editability.
/// Password box validation. All fields are allowed to be missing: when certain high-privilege windows or custom editors reject UIA,
/// Voice run can continue.
///
/// "Write Only, Do Not Read": This file shall not contain any control text—no window titles, no body text, no selections.
/// The target text reading is handled by Selection, DictationContext, and FieldReader, which are responsible for selection, dictation corroboration, and post-writing observation, respectively.
/// Each calls its own command; the delivery metadata path does not read the body.
/// </summary>
internal static class FocusContext
{
    private const int MsaaRoleSystemText = 0x2A;
    private const int MsaaStateSystemReadOnly = 0x00000040;
    private const int MsaaStateSystemProtected = 0x20000000;
    private const int UiaTextEditPatternId = 10032;
    private const int UiaLegacyIAccessibleRolePropertyId = 30095;
    private const int UiaLegacyIAccessibleStatePropertyId = 30096;
    private const string ChromiumFrameworkId = "Chrome";

    internal static Dictionary<string, object> Snapshot(bool settleChromium = false)
    {
        var payload = ForegroundSnapshot();
        AddFocusedElement(payload, settleChromium);
        return payload;
    }

    internal static Dictionary<string, object> ForegroundSnapshot()
    {
        var payload = new Dictionary<string, object>
        {
            ["accessibility"] = true,
        };

        try
        {
            var foreground = Win32.GetForegroundWindow();
            if (foreground != IntPtr.Zero)
            {
                payload["windowId"] = foreground.ToInt64().ToString();

                Win32.GetWindowThreadProcessId(foreground, out var processId);
                if (processId > 0)
                {
                    using var process = Process.GetProcessById((int)processId);
                    payload["appPid"] = processId;
                    payload["appBundleId"] = processId.ToString();
                    payload["appName"] = AppName(process);
                }
            }
        }
        catch (Exception error)
        {
            HelperProtocol.Log($"foreground_context_failed:{error.GetType().Name}");
        }

        return payload;
    }

    internal static EditableFocusEvidence EvidenceForElement(AutomationElement element)
    {
        var current = element.Current;
        if (current.IsPassword) return EditableFocusEvidence.Secure;
        if (!current.IsEnabled) return EditableFocusEvidence.NonEditable;

        var legacyRole = CurrentIntProperty(
            element,
            UiaLegacyIAccessibleRolePropertyId);
        var legacyState = CurrentIntProperty(
            element,
            UiaLegacyIAccessibleStatePropertyId);
        if ((legacyState.GetValueOrDefault() & MsaaStateSystemProtected) != 0)
            return EditableFocusEvidence.Secure;

        if (element.TryGetCurrentPattern(ValuePattern.Pattern, out var valueRaw))
        {
            if (!((ValuePattern)valueRaw).Current.IsReadOnly)
                return EditableFocusEvidence.Editable;
            return EditableFocusEvidence.NonEditable;
        }

        if (element.GetSupportedPatterns().Any(pattern => pattern.Id == UiaTextEditPatternId))
            return EditableFocusEvidence.Editable;

        if (legacyRole == MsaaRoleSystemText)
        {
            if ((legacyState.GetValueOrDefault() & MsaaStateSystemReadOnly) != 0)
                return EditableFocusEvidence.NonEditable;
            if (current.IsKeyboardFocusable)
                return EditableFocusEvidence.Editable;
        }

        // Chromium exposes a bare contenteditable as a Group with TextPattern
        // but no ValuePattern. Inspect only the caret attribute, never range text.
        // A selectable document or mixed read-only range is not editable evidence.
        if (current.FrameworkId == ChromiumFrameworkId && current.IsKeyboardFocusable &&
            current.ControlType == ControlType.Group &&
            element.TryGetCurrentPattern(TextPattern.Pattern, out var textRaw))
        {
            var ranges = ((TextPattern)textRaw).GetSelection();
            return ranges.Length == 1 && Equals(ranges[0].GetAttributeValue(TextPattern.IsReadOnlyAttribute), false)
                ? EditableFocusEvidence.Editable : EditableFocusEvidence.NonEditable;
        }

        // Other Chromium targets must expose positive editable evidence.
        // The focus here is on read-only text or focusable containers, which are treated as read-only (see delivery "Write Position").
        if (current.FrameworkId == ChromiumFrameworkId) return EditableFocusEvidence.NonEditable;

        if (!current.IsKeyboardFocusable) return EditableFocusEvidence.NonEditable;
        return IsUnambiguouslyNonEditable(current.ControlType)
            ? EditableFocusEvidence.NonEditable
            : EditableFocusEvidence.Unknown;
    }

    private static int? CurrentIntProperty(
        AutomationElement element,
        int propertyId)
    {
        var property = AutomationProperty.LookupById(propertyId);
        // The managed UIA client for WindowsDesktop has not registered all LegacyIAccessible.
        // Attribute Identifier; LookupById will return null at this time. Legacy is just a supplementary security evidence.
        // The subsequent Value/TextEdit standard capability determination shall not be interrupted in the event of a missing provider or provider refusal.
        if (property is null) return null;
        try
        {
            var value = element.GetCurrentPropertyValue(property, true);
            return value is int intValue ? intValue : null;
        }
        catch (ElementNotAvailableException)
        {
            return null;
        }
        catch (InvalidOperationException)
        {
            return null;
        }
    }

    private static bool IsUnambiguouslyNonEditable(ControlType controlType) =>
        controlType == ControlType.Button ||
        controlType == ControlType.CheckBox ||
        controlType == ControlType.Hyperlink ||
        controlType == ControlType.Image ||
        controlType == ControlType.ListItem ||
        controlType == ControlType.MenuItem ||
        controlType == ControlType.ProgressBar ||
        controlType == ControlType.RadioButton ||
        controlType == ControlType.Slider ||
        controlType == ControlType.TabItem ||
        controlType == ControlType.Text ||
        controlType == ControlType.TreeItem;

    private static void AddFocusedElement(Dictionary<string, object> payload, bool settleChromium)
    {
        EditableFocusEvidence evidence = EditableFocusEvidence.Unknown;
        try
        {
            var target = settleChromium ? Win32.CurrentPasteTarget() : null;
            var element = AutomationElement.FocusedElement;
            if (element is not null)
            {
                if (TargetIdentity(element) is { } targetId)
                    payload["focusTargetId"] = targetId;
                evidence = EvidenceForElement(element);
                // On first UIA contact Chromium can expose the host before its
                // editable descendant. Only resolve this during preflight, never
                // retarget an insertion or relax an explicit read-only field.
                if (target is { } original && evidence == EditableFocusEvidence.NonEditable &&
                    element.Current.FrameworkId == ChromiumFrameworkId && element.Current.IsEnabled &&
                    element.Current.ControlType != ControlType.Edit &&
                    !element.TryGetCurrentPattern(ValuePattern.Pattern, out _) &&
                    !element.TryGetCurrentPattern(TextPattern.Pattern, out _) &&
                    Equals(payload.GetValueOrDefault("windowId"), original.Foreground.ToInt64().ToString()) &&
                    Win32.LastInputTick() is uint tick)
                {
                    Thread.Sleep(80);
                    var refreshed = AutomationElement.FocusedElement;
                    if (refreshed is not null && refreshed.Current.ProcessId == element.Current.ProcessId &&
                        refreshed.Current.FrameworkId == ChromiumFrameworkId &&
                        TargetIdentity(refreshed) is { } identity &&
                        EvidenceForElement(refreshed) == EditableFocusEvidence.Editable &&
                        Win32.CurrentPasteTarget() == original && Win32.LastInputTick() == tick)
                    {
                        payload["focusTargetId"] = identity;
                        evidence = EditableFocusEvidence.Editable;
                    }
                }
            }
        }
        catch (Exception error)
        {
            HelperProtocol.Log($"uia_context_failed:{error.GetType().Name}");
        }

        if (evidence == EditableFocusEvidence.Unknown)
            evidence = Win32.FocusedTextEvidence();
        ApplyEvidence(payload, evidence);
    }

    internal static void ApplyEvidence(
        Dictionary<string, object> payload,
        EditableFocusEvidence evidence)
    {
        switch (evidence)
        {
            case EditableFocusEvidence.Editable:
                payload["secure"] = false;
                payload["editable"] = true;
                break;
            case EditableFocusEvidence.Secure:
                payload["secure"] = true;
                payload["editable"] = false;
                break;
            case EditableFocusEvidence.NonEditable:
                payload["secure"] = false;
                payload["editable"] = false;
                break;
        }
    }

    private static string AppName(Process process)
    {
        try
        {
            var info = process.MainModule?.FileVersionInfo;
            return info?.FileDescription ?? info?.ProductName ?? process.ProcessName;
        }
        catch
        {
            return process.ProcessName;
        }
    }

    internal static string? TargetIdentity(AutomationElement element)
    {
        var runtimeId = element.GetRuntimeId();
        return runtimeId is { Length: > 0 } ? $"{element.Current.ProcessId}:{string.Join(".", runtimeId)}" : null;
    }

    internal static string? FocusedTargetIdentity()
    {
        try
        {
            var element = AutomationElement.FocusedElement;
            if (element is null) return null;
            return TargetIdentity(element);
        }
        catch
        {
            return null;
        }
    }
}
