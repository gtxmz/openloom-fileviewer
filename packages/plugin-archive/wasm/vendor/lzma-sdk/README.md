# 7-Zip (LZMA SDK) 裁剪子集

本目录来源：https://www.7-zip.org/sdk.html 发布的 **LZMA SDK 26.06**（`LZMA2606.7z` 内 `C/` 目录）。

许可：LZMA SDK 为 **Public Domain**（公有领域，由 Igor Pavlov 发布；PPMd 部分基于 Dmitry Shkarin 的公有领域 PPMd var.H）。保留原文件头部注释中的作者与公有领域声明。

## 保留文件

仅保留 7z 只读解压所需的原语解码器源码与头文件：

- 公共：`7zTypes.h`、`Precomp.h`、`Compiler.h`、`CpuArch.h`、`RotateDefs.h`
- LZMA：`LzmaDec.h`、`LzmaDec.c`
- LZMA2：`Lzma2Dec.h`、`Lzma2Dec.c`
- PPMd：`Ppmd.h`、`Ppmd7.h`、`Ppmd7.c`、`Ppmd7Dec.c`
- 分支转换（BCJ）：`Bra.h`、`Bra.c`、`Bra86.c`、`BraIA64.c`
- BCJ2：`Bcj2.h`、`Bcj2.c`
- Delta：`Delta.h`、`Delta.c`

## 裁剪说明

- 未改动上述任何文件内容，仅按需拷贝（因此禁止反向引用未包含的 `7zDec.c` / `7zArcIn.c` 等容器层源码）。
- 7z 容器层（签名头、Header 状态机、EncodedHeader、文件表）由 `src/sevenzip.ts` 用 TypeScript 自研实现。
- 编译时 `wasm/shim/` 提供 `errno.h` / `string.h` / `stdio.h` / `stdlib.h` 最小声明，`wasm/sevenzip_dec.c` 提供 `memcpy` / `memset` 实现与 bump 分配器（`ISzAlloc`）。
