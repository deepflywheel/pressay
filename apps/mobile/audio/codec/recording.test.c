#include "recording.h"
#include "recording-limits.generated.h"
#undef NDEBUG
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <math.h>

static void encode_duration(const char *path, const int16_t *block, int sample_count) {
  void *encoder = pressay_recording_open(path);
  assert(encoder);
  while (sample_count > 0) {
    int count = sample_count > 320 ? 320 : sample_count;
    assert(pressay_recording_write(encoder, block, count) == 0);
    sample_count -= count;
  }
  assert(pressay_recording_close(encoder) == 0);
}

static int live_pages(void *encoder, FILE *file, int *bos, int *eos) {
  int total = 0, length = 0, result;
  unsigned char *page;
  while ((result = pressay_opus_page(encoder, &page, &length)) > 0) {
    assert(length >= 27 && page[0] == 'O' && page[1] == 'g');
    *bos += (page[5] & 2) != 0;
    *eos += (page[5] & 4) != 0;
    assert(fwrite(page, 1, length, file) == (size_t)length);
    total += length;
  }
  assert(result == 0);
  return total;
}

static void live_roundtrip(const char *path, int sample_count) {
  void *encoder = pressay_opus_open();
  assert(encoder);
  FILE *file = fopen(path, "wb");
  assert(file);
  int16_t block[320];
  for (int i = 0; i < 320; i++)
    block[i] = (int16_t)(10000 * sin(i * .17));
  int bos = 0, eos = 0, written = 0;
  for (int offset = 0; offset < sample_count; offset += 320) {
    int count = sample_count - offset < 320 ? sample_count - offset : 320;
    assert(pressay_opus_write(encoder, block, count) == 0);
    written += live_pages(encoder, file, &bos, &eos);
  }
  assert(written > 0 && bos == 1 && eos == 0);
  assert(pressay_opus_finish(encoder) == 0);
  live_pages(encoder, file, &bos, &eos);
  assert(bos == 1 && eos == 1);
  pressay_opus_free(encoder);
  assert(fclose(file) == 0);
  int count = 0;
  int16_t *pcm = pressay_recording_decode(path, &count);
  assert(pcm && count == sample_count * 3);
  pressay_recording_free(pcm);
}

static void memory_roundtrip(const char *path) {
  void *encoder = pressay_recording_open(NULL);
  assert(encoder);
  int16_t frame[320] = {0};
  for (int i = 0; i < 50; i++)
    assert(pressay_recording_write(encoder, frame, 320) == 0);
  assert(pressay_recording_write(encoder, frame, 3) == 0);
  size_t bytes = 0;
  unsigned char *audio = pressay_recording_finish_memory(encoder, &bytes);
  assert(audio && bytes >= 27 && bytes < PRESSAY_RECORDING_MAX_AUDIO_BYTES);
  FILE *file = fopen(path, "wb");
  assert(file && fwrite(audio, 1, bytes, file) == bytes);
  assert(fclose(file) == 0);
  pressay_recording_free(audio);
  assert(pressay_recording_sample_count(path) == 16003);
}
int main(int argc, char **argv) {
  assert(argc == 2);
  memory_roundtrip(argv[1]);
  live_roundtrip(argv[1], 3);
  live_roundtrip(argv[1], 320);
  live_roundtrip(argv[1], 16003);
  void *encoder = pressay_recording_open(argv[1]);
  assert(encoder);
  int16_t block[320];
  for (int i = 0; i < 320; i++)
    block[i] = (int16_t)(10000 * sin(i * 0.17));
  for (int i = 0; i < 50; i++)
    assert(pressay_recording_write(encoder, block, 320) == 0);
  assert(pressay_recording_write(encoder, block, 3) == 0);
  assert(pressay_recording_close(encoder) == 0);
  int samples = 0;
  int16_t *pcm = pressay_recording_decode(argv[1], &samples);
  assert(pcm && samples == 16003 * 3);
  long long energy = 0;
  for (int i = 0; i < samples; i++)
    energy += abs(pcm[i]);
  assert(energy > samples * 100);
  pressay_recording_free(pcm);
  char partial[4096];
  snprintf(partial, sizeof(partial), "%s.partial.ogg", argv[1]);
  encoder = pressay_recording_open(partial);
  assert(encoder);
  for (int i = 0; i < 500; i++)
    assert(pressay_recording_write(encoder, block, 320) == 0);
  /* Another process can recover the completed pages even before EOS is written. */
  assert(pressay_recording_sample_count(partial) > 0);
  assert(pressay_recording_close(encoder) == 0);
  /* The generated duration governs exact-limit decoding and one-sample overflow. */
  const int max_input_samples = PRESSAY_RECORDING_MAX_DECODED_SAMPLES / 3;
  const int16_t silence[320] = {0};
  encode_duration(argv[1], silence, max_input_samples);
  assert(pressay_recording_sample_count(argv[1]) == max_input_samples);
  pcm = pressay_recording_decode(argv[1], &samples);
  assert(pcm && samples == PRESSAY_RECORDING_MAX_DECODED_SAMPLES);
  pressay_recording_free(pcm);
  encode_duration(partial, silence, max_input_samples + 1);
  assert(pressay_recording_sample_count(partial) == 0);
  pcm = pressay_recording_decode(partial, &samples);
  assert(!pcm && samples == 0);
  puts("Ogg/Opus roundtrip and unsealed page recovery preserve audible PCM");
  return 0;
}
