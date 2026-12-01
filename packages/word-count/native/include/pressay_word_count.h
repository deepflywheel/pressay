#ifndef PRESSAY_WORD_COUNT_H
#define PRESSAY_WORD_COUNT_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Accept UTF-16 text. Return -1 in case of initialization or measurement failure. */
int32_t pressay_count_words(const uint16_t *text, int32_t length);

#ifdef __cplusplus
}
#endif

#endif
