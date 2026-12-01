#ifndef PRESSAY_RECORDING_H
#define PRESSAY_RECORDING_H
#include <stdint.h>
#include <stddef.h>
#ifdef __cplusplus
extern "C" {
#endif
void *pressay_recording_open(const char *path);
int pressay_recording_write(void *encoder, const int16_t *samples, int count);
int pressay_recording_close(void *encoder);
/* Passing NULL to open keeps the Ogg stream in memory. Finish consumes the handle. */
unsigned char *pressay_recording_finish_memory(void *encoder, size_t *length);
/* Decode through libopusfile, including pre-skip and final granule trimming. Caller frees PCM. */
int16_t *pressay_recording_decode(const char *path, int *sample_count);
int pressay_recording_sample_count(const char *path);
void pressay_recording_free(void *data);
/* Independent live stream: caller copies each returned page before the next call. */
void *pressay_opus_open(void);
int pressay_opus_write(void *encoder, const int16_t *samples, int count);
int pressay_opus_page(void *encoder, unsigned char **page, int *length);
int pressay_opus_finish(void *encoder);
void pressay_opus_free(void *encoder);
#ifdef __cplusplus
}
#endif
#endif
