# Synthetic Ogg/Opus fixtures

These files contain silence and no user recordings. They verify the actual container format, Bailian's five-minute limit, ElevenLabs' 100-millisecond minimum, and the ability to submit recordings longer than 20 minutes. FFmpeg's libopus encoder generated the duration fixtures independently at a target bitrate of 32 kbps, with VBR enabled and 20 ms frames.

```sh
for seconds in 0.05 1 300 301 1200 1201; do
  ffmpeg -nostdin -v error -f lavfi -i anullsrc=r=16000:cl=mono -t "$seconds" \
    -c:a libopus -b:a 32k -vbr on -frame_duration 20 -y "$seconds.ogg"
done
```

The one-second files use different parameters to verify that Pressay's recording policy does not leak into the shared package.

- `stereo-48k-cbr-96k` uses stereo input at 48 kHz and 96 kbps CBR.
- `mono-24k-vbr-48k` uses mono input at 24 kHz and 48 kbps VBR.
- `three-channel-48k-vbr-128k` uses three-channel input at 48 kHz and 128 kbps VBR, with a nonzero channel mapping family.

To generate them with the command above, change the input `r` and `cl` values and the `-b:a` and `-vbr` options, then set `-t 1`.
