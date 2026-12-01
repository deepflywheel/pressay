#include "recording.h"
#include "recording-limits.generated.h"
#include <opusenc.h>
#include <opusfile.h>
#include <stdlib.h>
#include <stdio.h>
#include <string.h>

typedef struct {
  OggOpusEnc *encoder;
  FILE *file;
  size_t bytes;
  unsigned char *memory;
  size_t capacity;
  int memory_only;
} RecordingHandle;
static int write_page(void *user, const unsigned char *data, opus_int32 length) {
  RecordingHandle *handle = user;
  if (length < 0 || handle->bytes + (size_t)length > PRESSAY_RECORDING_MAX_AUDIO_BYTES)
    return 1;
  if (handle->memory_only) {
    size_t needed = handle->bytes + (size_t)length;
    if (needed > handle->capacity) {
      size_t capacity = handle->capacity ? handle->capacity * 2 : 32768;
      if (capacity < needed)
        capacity = needed;
      if (capacity > PRESSAY_RECORDING_MAX_AUDIO_BYTES)
        capacity = PRESSAY_RECORDING_MAX_AUDIO_BYTES;
      void *memory = realloc(handle->memory, capacity);
      if (!memory)
        return 1;
      handle->memory = memory;
      handle->capacity = capacity;
    }
    if (length)
      memcpy(handle->memory + handle->bytes, data, (size_t)length);
  } else if (!handle->file || fwrite(data, 1, (size_t)length, handle->file) != (size_t)length)
    return 1;
  handle->bytes += (size_t)length;
  return 0;
}
static int close_file(void *user) {
  RecordingHandle *handle = user;
  int result = handle->file ? fclose(handle->file) : 0;
  handle->file = NULL;
  return result != 0;
}
void *pressay_recording_open(const char *path) {
  RecordingHandle *handle = calloc(1, sizeof(*handle));
  if (!handle)
    return NULL;
  handle->memory_only = path == NULL;
  if (path) {
    handle->file = fopen(path, "wb");
    if (!handle->file) {
      free(handle);
      return NULL;
    }
    /* Each complete Ogg page reaches the OS; a killed process does not lose a stdio buffer. */
    setvbuf(handle->file, NULL, _IONBF, 0);
  }
  OggOpusComments *comments = ope_comments_create();
  if (!comments) {
    close_file(handle);
    free(handle);
    return NULL;
  }
  int error = 0;
  const OpusEncCallbacks callbacks = {write_page, close_file};
  handle->encoder = ope_encoder_create_callbacks(&callbacks, handle, comments, 16000, 1, 0, &error);
  ope_comments_destroy(comments);
  OggOpusEnc *enc = handle->encoder;
  if (!enc) {
    close_file(handle);
    free(handle);
    return NULL;
  }
  if (ope_encoder_ctl(enc, OPUS_SET_BITRATE(32000)) || ope_encoder_ctl(enc, OPUS_SET_VBR(1)) ||
      ope_encoder_ctl(enc, OPUS_SET_SIGNAL(OPUS_AUTO)) ||
      ope_encoder_ctl(enc, OPUS_SET_EXPERT_FRAME_DURATION(OPUS_FRAMESIZE_20_MS)) ||
      ope_encoder_ctl(enc, OPE_SET_MUXING_DELAY(4800))) {
    ope_encoder_destroy(enc);
    close_file(handle);
    free(handle);
    return NULL;
  }
  return handle;
}
int pressay_recording_write(void *encoder, const int16_t *samples, int count) {
  RecordingHandle *handle = encoder;
  return handle ? ope_encoder_write(handle->encoder, samples, count) : -1;
}
int pressay_recording_close(void *encoder) {
  RecordingHandle *handle = encoder;
  if (!handle)
    return -1;
  int result = ope_encoder_drain(handle->encoder);
  ope_encoder_destroy(handle->encoder);
  if (close_file(handle))
    result = -1;
  free(handle->memory);
  free(handle);
  return result;
}
unsigned char *pressay_recording_finish_memory(void *encoder, size_t *length) {
  RecordingHandle *handle = encoder;
  *length = 0;
  if (!handle)
    return NULL;
  if (!handle->memory_only) {
    pressay_recording_close(handle);
    return NULL;
  }
  int result = ope_encoder_drain(handle->encoder);
  ope_encoder_destroy(handle->encoder);
  unsigned char *memory = NULL;
  if (result == 0) {
    memory = handle->memory;
    *length = handle->bytes;
  } else
    free(handle->memory);
  free(handle);
  return memory;
}
int16_t *pressay_recording_decode(const char *path, int *sample_count) {
  *sample_count = 0;
  int error = 0;
  OggOpusFile *file = op_open_file(path, &error);
  if (!file || op_link_count(file) != 1 || op_channel_count(file, -1) != 1) {
    if (file)
      op_free(file);
    return NULL;
  }
  const int max = PRESSAY_RECORDING_MAX_DECODED_SAMPLES;
  int capacity = 48000;
  int16_t *pcm = malloc((size_t)capacity * sizeof(int16_t));
  if (!pcm) {
    op_free(file);
    return NULL;
  }
  int count = 0;
  for (;;) {
    if (count == capacity) {
      if (capacity == max) {
        int16_t extra;
        int read = op_read(file, &extra, 1, NULL);
        if (read == OP_HOLE)
          continue;
        if (read != 0)
          error = -1;
        break;
      }
      capacity = capacity > max / 2 ? max : capacity * 2;
      void *next = realloc(pcm, (size_t)capacity * sizeof(int16_t));
      if (!next) {
        error = -1;
        break;
      }
      pcm = next;
    }
    int read = op_read(file, pcm + count, capacity - count, NULL);
    if (read == OP_HOLE)
      continue;
    if (read < 0) {
      error = read;
      break;
    }
    if (!read)
      break;
    count += read;
  }
  op_free(file);
  if (error || !count) {
    free(pcm);
    return NULL;
  }
  *sample_count = count;
  return pcm;
}
void pressay_recording_free(void *data) { free(data); }
int pressay_recording_sample_count(const char *path) {
  int error = 0;
  OggOpusFile *file = op_open_file(path, &error);
  if (!file)
    return 0;
  ogg_int64_t total = op_pcm_total(file, -1);
  op_free(file);
  return total > 0 && total <= PRESSAY_RECORDING_MAX_DECODED_SAMPLES ? (int)(total / 3) : 0;
}

void *pressay_opus_open(void) {
  OggOpusComments *comments = ope_comments_create();
  if (!comments)
    return NULL;
  int error = 0;
  OggOpusEnc *enc = ope_encoder_create_pull(comments, 16000, 1, 0, &error);
  ope_comments_destroy(comments);
  if (!enc)
    return NULL;
  if (ope_encoder_ctl(enc, OPUS_SET_BITRATE(32000)) || ope_encoder_ctl(enc, OPUS_SET_VBR(1)) ||
      ope_encoder_ctl(enc, OPUS_SET_SIGNAL(OPUS_AUTO)) ||
      ope_encoder_ctl(enc, OPUS_SET_EXPERT_FRAME_DURATION(OPUS_FRAMESIZE_20_MS)) ||
      ope_encoder_ctl(enc, OPE_SET_DECISION_DELAY(0)) ||
      ope_encoder_ctl(enc, OPE_SET_MUXING_DELAY(960)) ||
      ope_encoder_ctl(enc, OPE_SET_COMMENT_PADDING(0)) || ope_encoder_flush_header(enc)) {
    ope_encoder_destroy(enc);
    return NULL;
  }
  return enc;
}
int pressay_opus_write(void *encoder, const int16_t *samples, int count) {
  if (!encoder || !samples || count <= 0)
    return OPE_BAD_ARG;
  return ope_encoder_write(encoder, samples, count);
}
int pressay_opus_page(void *encoder, unsigned char **page, int *length) {
  if (!encoder || !page || !length)
    return OPE_BAD_ARG;
  return ope_encoder_get_page(encoder, page, length, 1);
}
int pressay_opus_finish(void *encoder) {
  return encoder ? ope_encoder_drain(encoder) : OPE_BAD_ARG;
}
void pressay_opus_free(void *encoder) {
  if (encoder)
    ope_encoder_destroy(encoder);
}
