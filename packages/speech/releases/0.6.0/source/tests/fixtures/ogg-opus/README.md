# Ogg/Opus 合成夹具

这些文件只包含静音，不包含用户录音。
用于验证真实容器、百炼5分钟上限，以及ElevenLabs的100毫秒下限和超过20分钟仍可提交。
数字文件使用 FFmpeg 的 libopus 编码器独立生成，目标32 kbps、VBR开启、20 ms帧。

```sh
for seconds in 0.05 1 300 301 1200 1201; do
  ffmpeg -nostdin -v error -f lavfi -i anullsrc=r=16000:cl=mono -t "$seconds" \
    -c:a libopus -b:a 32k -vbr on -frame_duration 20 -y "$seconds.ogg"
done
```

一秒多参数文件验证录音策略不泄漏到共享包。
`stereo-48k-cbr-96k` 为双声道、48 kHz 输入、96 kbps、CBR。
`mono-24k-vbr-48k` 为单声道、24 kHz 输入、48 kbps、VBR。
`three-channel-48k-vbr-128k` 为三声道、48 kHz 输入、128 kbps、VBR，使用非零声道映射族。
通过上述命令替换输入 `r`、`cl`、`-b:a`、`-vbr` 并设置 `-t 1` 生成。
