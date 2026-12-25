/* sevenzip_dec.c -- 7z raw decoder primitives exported as WebAssembly.
   Uses the trimmed public-domain LZMA SDK subset in ./vendor/lzma-sdk.
   Error codes: 0 ok, 1 arg/memory, 2 data, 3 output cap reached, 4 unsupported. */

#include "vendor/lzma-sdk/Precomp.h"
#include "vendor/lzma-sdk/7zTypes.h"
#include "vendor/lzma-sdk/CpuArch.h"
#include "vendor/lzma-sdk/LzmaDec.h"
#include "vendor/lzma-sdk/Lzma2Dec.h"
#include "vendor/lzma-sdk/Ppmd7.h"
#include "vendor/lzma-sdk/Bra.h"
#include "vendor/lzma-sdk/Bcj2.h"
#include "vendor/lzma-sdk/Delta.h"

typedef unsigned int u32;
typedef int i32;
typedef unsigned long long u64;

#define SZ_OK_CODE 0
#define SZ_ERR_ARG 1
#define SZ_ERR_DATA 2
#define SZ_ERR_OUT_LIMIT 3
#define SZ_ERR_UNSUPPORTED 4

#define SZ_PAGE_SIZE 65536u

extern Byte __heap_base;

static u32 g_arena_base;
static u32 g_arena_ptr;
static u32 g_arena_limit;
static int g_arena_inited;

static u32 sz_mem_bytes(void)
{
  return ((u32)__builtin_wasm_memory_size(0)) * SZ_PAGE_SIZE;
}

static void sz_arena_init(void)
{
  if (!g_arena_inited)
  {
    g_arena_base = ((u32)(SizeT)&__heap_base + 15u) & ~15u;
    g_arena_ptr = g_arena_base;
    g_arena_limit = sz_mem_bytes();
    g_arena_inited = 1;
  }
  g_arena_limit = sz_mem_bytes();
}

static int sz_arena_reserve(u32 needed)
{
  if (needed <= g_arena_limit)
    return 1;
  {
    u64 diff = (u64)needed - (u64)g_arena_limit;
    u32 pages = (u32)((diff + (SZ_PAGE_SIZE - 1u)) / SZ_PAGE_SIZE);
    if (__builtin_wasm_memory_grow(0, (long)pages) == (long)-1)
    {
      g_arena_limit = sz_mem_bytes();
      return 0;
    }
    g_arena_limit = sz_mem_bytes();
  }
  return needed <= g_arena_limit;
}

static void *sz_arena_alloc(size_t size)
{
  u32 n;
  u32 next;
  u32 old;
  if (size > 0x7FFFFFF0u)
    return (void *)0;
  sz_arena_init();
  n = ((u32)size + 15u) & ~15u;
  if (n < (u32)size)
    return (void *)0;
  {
    u64 next64 = (u64)g_arena_ptr + (u64)n;
    if (next64 > 0xFFFFFFFFu)
      return (void *)0;
    next = (u32)next64;
  }
  if (!sz_arena_reserve(next))
    return (void *)0;
  old = g_arena_ptr;
  g_arena_ptr = next;
  return (void *)(SizeT)old;
}

static void *sz_alloc_fn(ISzAllocPtr p, size_t size)
{
  (void)p;
  return sz_arena_alloc(size);
}

static void sz_free_fn(ISzAllocPtr p, void *address)
{
  (void)p;
  (void)address;
}

static const ISzAlloc g_alloc = { sz_alloc_fn, sz_free_fn };

static int sz_range_ok(u32 ptr, u32 len)
{
  if (len == 0)
    return ptr <= sz_mem_bytes();
  if (ptr == 0)
    return 0;
  return (u64)ptr + (u64)len <= (u64)sz_mem_bytes();
}

u32 sz_alloc(u32 size)
{
  return (u32)(SizeT)sz_arena_alloc((size_t)size);
}

void sz_reset(void)
{
  sz_arena_init();
  g_arena_ptr = g_arena_base;
}

i32 sz_lzma_decode(u32 props, u32 props_len, u32 in, u32 in_len,
    u32 out, u32 out_cap, u32 out_len_ptr)
{
  SizeT dest_len;
  SizeT src_len;
  ELzmaStatus status;
  SRes res;
  u32 mark;

  if (!sz_range_ok(out_len_ptr, 4))
    return SZ_ERR_ARG;
  *(u32 *)(SizeT)out_len_ptr = 0;
  if (!sz_range_ok(props, props_len) || !sz_range_ok(in, in_len) || !sz_range_ok(out, out_cap))
    return SZ_ERR_ARG;

  sz_arena_init();
  mark = g_arena_ptr;
  dest_len = (SizeT)out_cap;
  src_len = (SizeT)in_len;
  res = LzmaDecode((Byte *)(SizeT)out, &dest_len,
      (const Byte *)(SizeT)in, &src_len,
      (const Byte *)(SizeT)props, props_len,
      LZMA_FINISH_ANY, &status, &g_alloc);
  g_arena_ptr = mark;

  if (res == SZ_ERROR_MEM)
    return SZ_ERR_ARG;
  if (res == SZ_ERROR_UNSUPPORTED)
    return SZ_ERR_UNSUPPORTED;
  if (res != SZ_OK)
    return SZ_ERR_DATA;

  *(u32 *)(SizeT)out_len_ptr = (u32)dest_len;
  if (status == LZMA_STATUS_NEEDS_MORE_INPUT)
    return SZ_ERR_DATA;
  if (status == LZMA_STATUS_NOT_FINISHED)
    return SZ_ERR_OUT_LIMIT;
  return SZ_OK_CODE;
}

i32 sz_lzma2_decode(u32 props, u32 props_len, u32 in, u32 in_len,
    u32 out, u32 out_cap, u32 out_len_ptr)
{
  CLzma2Dec state;
  SizeT src_len;
  ELzmaStatus status;
  SRes res;
  u32 mark;
  u32 produced;

  if (!sz_range_ok(out_len_ptr, 4))
    return SZ_ERR_ARG;
  *(u32 *)(SizeT)out_len_ptr = 0;
  if (!sz_range_ok(props, props_len) || !sz_range_ok(in, in_len) || !sz_range_ok(out, out_cap))
    return SZ_ERR_ARG;
  if (props_len != 1)
    return SZ_ERR_DATA;

  sz_arena_init();
  mark = g_arena_ptr;
  Lzma2Dec_CONSTRUCT(&state);
  res = Lzma2Dec_AllocateProbs(&state, *(const Byte *)(SizeT)props, &g_alloc);
  if (res != SZ_OK)
  {
    g_arena_ptr = mark;
    if (res == SZ_ERROR_UNSUPPORTED)
      return SZ_ERR_UNSUPPORTED;
    if (res == SZ_ERROR_MEM)
      return SZ_ERR_ARG;
    return SZ_ERR_DATA;
  }

  state.decoder.dic = (Byte *)(SizeT)out;
  state.decoder.dicBufSize = (SizeT)out_cap;
  Lzma2Dec_Init(&state);

  src_len = (SizeT)in_len;
  res = Lzma2Dec_DecodeToDic(&state, (SizeT)out_cap,
      (const Byte *)(SizeT)in, &src_len, LZMA_FINISH_ANY, &status);
  produced = (u32)state.decoder.dicPos;
  Lzma2Dec_FreeProbs(&state, &g_alloc);
  g_arena_ptr = mark;

  if (res != SZ_OK)
  {
    if (res == SZ_ERROR_UNSUPPORTED)
      return SZ_ERR_UNSUPPORTED;
    if (res == SZ_ERROR_MEM)
      return SZ_ERR_ARG;
    return SZ_ERR_DATA;
  }

  *(u32 *)(SizeT)out_len_ptr = produced;
  if (status == LZMA_STATUS_NEEDS_MORE_INPUT)
    return SZ_ERR_DATA;
  if (status == LZMA_STATUS_NOT_FINISHED)
    return SZ_ERR_OUT_LIMIT;
  return SZ_OK_CODE;
}

typedef struct
{
  IByteIn vt;
  const Byte *cur;
  const Byte *end;
  int overflow;
} SzByteIn;

static Byte sz_read_byte(IByteInPtr p_vt)
{
  SzByteIn *p = Z7_CONTAINER_FROM_VTBL(p_vt, SzByteIn, vt);
  if (p->cur != p->end)
    return *p->cur++;
  p->overflow = 1;
  return 0;
}

i32 sz_ppmd_decode(u32 props, u32 props_len, u32 in, u32 in_len,
    u32 out, u32 out_cap, u32 out_len_ptr)
{
  CPpmd7 *ppmd;
  SzByteIn s;
  unsigned order;
  UInt32 mem_size;
  Byte *buf;
  Byte *lim;
  int sym = 0;
  u32 produced = 0;
  i32 ret = SZ_OK_CODE;
  u32 mark;

  if (!sz_range_ok(out_len_ptr, 4))
    return SZ_ERR_ARG;
  *(u32 *)(SizeT)out_len_ptr = 0;
  if (!sz_range_ok(props, props_len) || !sz_range_ok(in, in_len) || !sz_range_ok(out, out_cap))
    return SZ_ERR_ARG;
  if (props_len != 5)
    return SZ_ERR_UNSUPPORTED;

  order = ((const Byte *)(SizeT)props)[0];
  mem_size = GetUi32((const Byte *)(SizeT)props + 1);
  if (order < PPMD7_MIN_ORDER || order > PPMD7_MAX_ORDER
      || mem_size < PPMD7_MIN_MEM_SIZE || mem_size > PPMD7_MAX_MEM_SIZE)
    return SZ_ERR_UNSUPPORTED;

  sz_arena_init();
  mark = g_arena_ptr;
  ppmd = (CPpmd7 *)sz_arena_alloc(sizeof(CPpmd7));
  if (!ppmd)
  {
    g_arena_ptr = mark;
    return SZ_ERR_ARG;
  }
  Ppmd7_Construct(ppmd);
  if (!Ppmd7_Alloc(ppmd, mem_size, &g_alloc))
  {
    g_arena_ptr = mark;
    return SZ_ERR_ARG;
  }
  Ppmd7_Init(ppmd, order);

  s.vt.Read = sz_read_byte;
  s.cur = (const Byte *)(SizeT)in;
  s.end = s.cur + in_len;
  s.overflow = 0;
  ppmd->rc.dec.Stream = &s.vt;

  if (!Ppmd7z_RangeDec_Init(&ppmd->rc.dec) || s.overflow)
  {
    ret = SZ_ERR_DATA;
  }
  else
  {
    buf = (Byte *)(SizeT)out;
    lim = buf + out_cap;
    for (; buf != lim; buf++)
    {
      sym = Ppmd7z_DecodeSymbol(ppmd);
      if (sym < 0)
        break;
      *buf = (Byte)sym;
    }
    produced = (u32)(buf - (Byte *)(SizeT)out);
    if (s.overflow)
    {
      ret = SZ_ERR_DATA;
    }
    else if (buf == lim)
    {
      produced = out_cap;
      ret = Ppmd7z_RangeDec_IsFinishedOK(&ppmd->rc.dec) ? SZ_OK_CODE : SZ_ERR_OUT_LIMIT;
    }
    else if (sym == PPMD7_SYM_END)
    {
      ret = SZ_OK_CODE;
    }
    else
    {
      ret = SZ_ERR_DATA;
    }
  }

  Ppmd7_Free(ppmd, &g_alloc);
  g_arena_ptr = mark;

  *(u32 *)(SizeT)out_len_ptr = (ret == SZ_ERR_DATA) ? 0 : produced;
  return ret;
}

i32 sz_bcj2_merge(u32 main_p, u32 main_len, u32 call_p, u32 call_len,
    u32 jump_p, u32 jump_len, u32 rc_p, u32 rc_len,
    u32 out, u32 out_cap, u32 out_len_ptr)
{
  CBcj2Dec p;
  SRes res;
  u64 total;
  u32 produced;

  if (!sz_range_ok(out_len_ptr, 4))
    return SZ_ERR_ARG;
  *(u32 *)(SizeT)out_len_ptr = 0;
  if (!sz_range_ok(main_p, main_len) || !sz_range_ok(call_p, call_len)
      || !sz_range_ok(jump_p, jump_len) || !sz_range_ok(rc_p, rc_len)
      || !sz_range_ok(out, out_cap))
    return SZ_ERR_ARG;
  if ((call_len & 3u) != 0 || (jump_len & 3u) != 0)
    return SZ_ERR_DATA;
  total = (u64)main_len + (u64)call_len + (u64)jump_len;
  if (total > 0xFFFFFFFFu)
    return SZ_ERR_ARG;

  p.bufs[0] = (const Byte *)(SizeT)main_p;
  p.lims[0] = p.bufs[0] + main_len;
  p.bufs[1] = (const Byte *)(SizeT)call_p;
  p.lims[1] = p.bufs[1] + call_len;
  p.bufs[2] = (const Byte *)(SizeT)jump_p;
  p.lims[2] = p.bufs[2] + jump_len;
  p.bufs[3] = (const Byte *)(SizeT)rc_p;
  p.lims[3] = p.bufs[3] + rc_len;
  p.dest = (Byte *)(SizeT)out;
  p.destLim = p.dest + out_cap;

  Bcj2Dec_Init(&p);
  res = Bcj2Dec_Decode(&p);
  if (res != SZ_OK)
    return SZ_ERR_DATA;

  produced = (u32)(p.dest - (Byte *)(SizeT)out);
  if ((u64)produced == total)
  {
    unsigned i;
    for (i = 0; i < 4; i++)
    {
      if (p.bufs[i] != p.lims[i])
        return SZ_ERR_DATA;
    }
    if (!Bcj2Dec_IsMaybeFinished(&p))
      return SZ_ERR_DATA;
    *(u32 *)(SizeT)out_len_ptr = produced;
    return SZ_OK_CODE;
  }
  if (produced == out_cap)
  {
    *(u32 *)(SizeT)out_len_ptr = produced;
    return SZ_ERR_OUT_LIMIT;
  }
  return SZ_ERR_DATA;
}

/* kind: 1=x86, 2=PPC, 3=IA64, 4=ARM, 5=ARMT, 6=SPARC */
void sz_bcj_filter(u32 kind, u32 data_p, u32 len, u32 start_pos)
{
  Byte *data;
  if (len == 0)
    return;
  if (!sz_range_ok(data_p, len))
    return;
  data = (Byte *)(SizeT)data_p;
  switch (kind)
  {
    case 1:
    {
      UInt32 state = Z7_BRANCH_CONV_ST_X86_STATE_INIT_VAL;
      Z7_BRANCH_CONV_ST_DEC(X86)(data, (SizeT)len, start_pos, &state);
      break;
    }
    case 2:
      Z7_BRANCH_CONV_DEC_2(BranchConv_PPC)(data, (SizeT)len, start_pos);
      break;
    case 3:
      Z7_BRANCH_CONV_DEC_2(BranchConv_IA64)(data, (SizeT)len, start_pos);
      break;
    case 4:
      Z7_BRANCH_CONV_DEC_2(BranchConv_ARM)(data, (SizeT)len, start_pos);
      break;
    case 5:
      Z7_BRANCH_CONV_DEC_2(BranchConv_ARMT)(data, (SizeT)len, start_pos);
      break;
    case 6:
      Z7_BRANCH_CONV_DEC_2(BranchConv_SPARC)(data, (SizeT)len, start_pos);
      break;
    default:
      break;
  }
}

void sz_delta_decode(u32 dist, u32 data_p, u32 len)
{
  Byte state[DELTA_STATE_SIZE];
  if (len == 0)
    return;
  if (dist < 1 || dist > 256)
    return;
  if (!sz_range_ok(data_p, len))
    return;
  Delta_Init(state);
  Delta_Decode(state, dist, (Byte *)(SizeT)data_p, (SizeT)len);
}

/* Minimal freestanding libc symbols needed by the SDK sources. */
void *memcpy(void *dst, const void *src, size_t n)
{
  unsigned char *d = (unsigned char *)dst;
  const unsigned char *s = (const unsigned char *)src;
  while (n--)
    *d++ = *s++;
  return dst;
}

void *memset(void *dst, int c, size_t n)
{
  unsigned char *d = (unsigned char *)dst;
  while (n--)
    *d++ = (unsigned char)c;
  return dst;
}
