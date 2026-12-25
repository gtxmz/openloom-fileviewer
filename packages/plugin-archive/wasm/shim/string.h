/* Minimal freestanding string header for the trimmed LZMA SDK build. */
#ifndef SZ_SHIM_STRING_H
#define SZ_SHIM_STRING_H

#include <stddef.h>

void *memcpy(void *dst, const void *src, size_t n);
void *memset(void *dst, int c, size_t n);

#endif
