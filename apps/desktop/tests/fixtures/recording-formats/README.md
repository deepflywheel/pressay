# Recording fixtures outside the Pressay format policy

Each file contains one second of silence and was generated independently with FFmpeg's libopus encoder.
These fixtures verify that Pressay enforces its own format policy when reading stored recordings and before uploading, even when the shared Speech package accepts a wider range of parameters.

```sh
ffmpeg -f lavfi -i anullsrc=r=16000:cl=stereo -t 1 -c:a libopus -b:a 96k -vbr off stereo-16k.ogg
ffmpeg -f lavfi -i anullsrc=r=24000:cl=mono -t 1 -c:a libopus -b:a 48k -vbr on mono-24k.ogg
```
