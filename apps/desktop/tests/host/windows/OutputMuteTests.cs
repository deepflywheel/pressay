using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using Pressay.WindowsHelper;

if (args.FirstOrDefault() == "shared")
{
    var session = new DictationOutputMute();
    FakeOutput[] outputs = [new(), new()];
    foreach (var action in args.Skip(1))
    {
        var id = action[^1];
        var output = outputs[id - '0'];
        switch (action[..^1])
        {
            case "visit": session.Visit(id.ToString(), () => output); break;
            case "mute": output.Change(true); break;
            case "unmute": output.Change(false); break;
            case "fail": output.Result = -1; break;
            case "recover": output.Result = 0; break;
            default: throw new ArgumentException(action);
        }
    }
    Console.WriteLine(session.Restore() ? "ok" : "failed");
    foreach (var output in outputs)
    {
        Check(output.Callback is null);
        Console.WriteLine($"{(output.Muted ? 1 : 0)} {output.Writes}");
    }
    Console.WriteLine("shared");
    return;
}

static void Check(bool condition, [CallerArgumentExpression(nameof(condition))] string? expression = null)
{
    if (!condition) throw new InvalidOperationException(expression);
}

static void Test(string name, Action<DictationOutputMute, FakeOutput> run)
{
    Console.WriteLine(name);
    var session = new DictationOutputMute();
    var output = new FakeOutput();
    run(session, output);
    Check(output.Callback is null);
}

Test("录音中手动解除静音又立即静音，停止时保留用户静音", (session, output) =>
{
    session.Visit("a", () => output);
    Check(output.Muted);
    output.Change(false);
    output.Change(true);
    Check(session.Restore() && output.Muted && output.Writes == 1);
});

Test("手动解除静音后切到另一设备再切回，只恢复另一设备", (session, output) =>
{
    var other = new FakeOutput();
    session.Visit("a", () => output);
    session.Visit("b", () => other);
    Check(output.Muted && other.Muted);
    output.Change(false);
    session.Visit("a", () => output);
    Check(!output.Muted && output.Writes == 1);
    Check(session.Restore() && !other.Muted && other.Callback is null);
});

Test("切换后在旧设备解除静音又重新静音，停止时仅恢复新设备", (session, output) =>
{
    var other = new FakeOutput();
    session.Visit("a", () => output);
    session.Visit("b", () => other);
    output.Change(false);
    output.Change(true);
    Check(session.Restore() && output.Muted && !other.Muted);
});

Test("设备原本静音，用户解除后再切回，助手不改变该设备", (session, output) =>
{
    output.Muted = true;
    session.Visit("a", () => output);
    output.Change(false);
    session.Visit("a", () => output);
    Check(session.Restore() && !output.Muted && output.Writes == 0);
});

Test("首次写入失败后再次访问相同设备时重试，成功后只恢复一次", (session, output) =>
{
    output.Result = -1;
    session.Visit("a", () => output);
    Check(!output.Muted);
    output.Result = 0;
    session.Visit("a", () => output);
    session.Visit("a", () => output);
    Check(output.Muted && output.Writes == 2);
    Check(session.Restore() && !output.Muted && output.Writes == 3);
});

Test("静音失败后用户静音又取消，重试和结束都不覆盖用户操作", (session, output) =>
{
    output.Result = -1;
    session.Visit("a", () => output);
    output.Change(true);
    output.Change(false);
    output.Result = 0;
    session.Visit("a", () => output);
    Check(session.Restore() && !output.Muted && output.Writes == 1);
});

Test("助手写入前其他程序已静音，系统返回 S_FALSE 时不接管静音", (session, output) =>
{
    output.Result = 1;
    session.Visit("a", () => output);
    Check(session.Restore() && output.Muted && output.Writes == 1);
});

Test("自动静音期间只调音量且保持静音，停止后正常解除静音", (session, output) =>
{
    session.Visit("a", () => output);
    output.Change(true);
    Check(session.Restore() && !output.Muted && output.Writes == 2);
});

Test("未收到通知但结束前已解除静音，不再写入系统", (session, output) =>
{
    session.Visit("a", () => output);
    output.Muted = false;
    Check(session.Restore() && output.Writes == 1);
});

Test("首个设备恢复失败仍恢复其他设备并注销监听", (session, output) =>
{
    var other = new FakeOutput();
    session.Visit("a", () => output);
    session.Visit("b", () => other);
    output.Result = -1;
    Check(!session.Restore() && output.Muted && !other.Muted && other.Callback is null);
});

sealed class FakeOutput : IAudioEndpointVolume
{
    public bool Muted;
    public int Result;
    public int Writes;
    public IAudioEndpointVolumeCallback? Callback;

    public void RegisterControlChangeNotify(IAudioEndpointVolumeCallback callback)
    {
        if (Callback is not null) throw new InvalidOperationException("Duplicate registration");
        Callback = callback;
    }

    public void UnregisterControlChangeNotify(IAudioEndpointVolumeCallback callback)
    {
        if (Callback != callback) throw new InvalidOperationException("Mismatched registration");
        Callback = null;
    }

    public bool GetMute() => Muted;

    public int SetMute(bool mute, in Guid context)
    {
        Writes++;
        if (Result == 0) Change(mute, context);
        if (Result == 1) Muted = mute;
        return Result;
    }

    public void Change(bool muted, Guid context = default)
    {
        Muted = muted;
        Callback?.OnNotify(new VolumeNotification { Context = context, Muted = muted ? 1 : 0 });
    }

    public void GetChannelCount() => throw new NotSupportedException();
    public void SetMasterVolumeLevel() => throw new NotSupportedException();
    public void SetMasterVolumeLevelScalar() => throw new NotSupportedException();
    public void GetMasterVolumeLevel() => throw new NotSupportedException();
    public void GetMasterVolumeLevelScalar() => throw new NotSupportedException();
    public void SetChannelVolumeLevel() => throw new NotSupportedException();
    public void SetChannelVolumeLevelScalar() => throw new NotSupportedException();
    public void GetChannelVolumeLevel() => throw new NotSupportedException();
    public void GetChannelVolumeLevelScalar() => throw new NotSupportedException();
}
