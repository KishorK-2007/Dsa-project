### Array vs linked list

Build/traverse/search in ms (best of 3); access in ns per operation; insert/erase in microseconds per operation.
Insert = 10-base fragment at a random index; erase = 10 bases at a random index;
search = all occurrences of a 12-base pattern with KMP.

| n | structure | build ms | traverse ms | random access ns/op | insert us/op | erase us/op | search ms | memory |
|---:|---|---:|---:|---:|---:|---:|---:|---:|
| 1000 | array | 0.002 | 0.000 | 0.3 | 0.13 | 0.01 | 0.002 | 1.0 KB |
| 1000 | linked list | 0.013 | 0.001 | 128.3 | 0.36 | 0.19 | 0.002 | 23.5 KB |
| 10000 | array | 0.015 | 0.000 | 0.3 | 0.10 | 0.04 | 0.014 | 9.8 KB |
| 10000 | linked list | 0.112 | 0.009 | 2056.8 | 3.66 | 1.64 | 0.018 | 234.4 KB |
| 100000 | array | 0.126 | 0.004 | 0.2 | 0.55 | 0.43 | 0.226 | 97.7 KB |
| 100000 | linked list | 0.936 | 0.080 | 17769.4 | 22.69 | 17.27 | 0.295 | 2.3 MB |

### Memory per structure (measured)

Linked-list node: sizeof = 24 B, actual heap block = 32 B (allocator rounding).

| n | char array | 2-bit packed | linked list (sizeof) | linked list (heap) | 12-mer table |
|---:|---:|---:|---:|---:|---:|
| 1000 | 1.0 KB | 288 B | 23.4 KB | 31.2 KB | 43.4 KB |
| 10000 | 9.8 KB | 2.5 KB | 234.4 KB | 312.5 KB | 412.5 KB |
| 100000 | 97.7 KB | 24.4 KB | 2.3 MB | 3.1 MB | 3.8 MB |
| 1000000 | 976.6 KB | 244.2 KB | 22.9 MB | 30.5 MB | 42.2 MB |

### Alignment table memory (n = m, theoretical)

| n | full NW scores (8 B/cell) | full NW traceback (1 B/cell) | linear-space score | banded traceback w=64 | banded traceback w=512 |
|---:|---:|---:|---:|---:|---:|
| 1000 | 7.6 MB | 978.5 KB | 15.6 KB | 126.1 KB | 1002.0 KB |
| 10000 | 763.1 MB | 95.4 MB | 156.3 KB | 1.2 MB | 9.8 MB |
| 100000 | 74.5 GB | 9.3 GB | 1.5 MB | 12.3 MB | 97.8 MB |
| 1000000 | 7.3 TB | 931.3 GB | 15.3 MB | 123.0 MB | 977.5 MB |

### Adaptive banded alignment (1.0% mutation rate)

| n | m | final band | provably optimal | time ms | DP cells | traceback memory | identity | k-mer Jaccard (k=12) | exact NW score (n <= 20000) |
|---:|---:|---:|---|---:|---:|---:|---:|---:|---|
| 1000 | 1000 | 32 | yes | 0.1 | 63976 | 63.5 KB | 99.20% | 0.831 | 984 (banded matches) |
| 10000 | 10007 | 64 | yes | 2.9 | 1355904 | 1.3 MB | 98.88% | 0.775 | 9763 (banded matches) |
| 100000 | 100003 | 512 | yes | 293.6 | 102537856 | 98.0 MB | 98.99% | 0.798 | skipped (O(nm)) |

### Adaptive banded alignment (5.0% mutation rate)

| n | m | final band | provably optimal | time ms | DP cells | traceback memory | identity | k-mer Jaccard (k=12) | exact NW score (n <= 20000) |
|---:|---:|---:|---|---:|---:|---:|---:|---:|---|
| 1000 | 995 | 32 | yes | 0.1 | 68631 | 68.4 KB | 95.92% | 0.446 | 908 (banded matches) |
| 10000 | 9982 | 256 | yes | 14.7 | 5234924 | 5.1 MB | 95.26% | 0.394 | 8971 (banded matches) |
| 100000 | 100029 | 1024 | no | 606.4 | 206751424 | 198.2 MB | 95.09% | 0.381 | skipped (O(nm)) |

