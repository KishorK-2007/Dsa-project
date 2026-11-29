# DNA Sequence Alignment System

A C++17 tool that measures similarity between two genomic sequences of up to 10^5 bases
(and beyond), with array and linked-list sequence storage, KMP pattern search, a k-mer
table for frequent subsequences, and a benchmark suite comparing the structures.

```
make            # builds build/dna_align and build/tests (tests use ASan + UBSan)
make test       # randomised correctness tests
make demo       # walk-through of every feature, incl. a 100,000 x 100,000 alignment
make bench      # performance + memory tables (results.md holds a saved run)
./start.sh      # web UI: builds if needed, opens http://localhost:8000 in your browser

./build/dna_align generate 100000 0.03 a.fa b.fa     # random sequence + 3%-mutated copy
./build/dna_align align a.fa b.fa                    # FASTA or raw text input
./build/dna_align kmers a.fa 12 10                   # 10 most frequent 12-mers
```

## Project layout

| File | Purpose |
|---|---|
| `include/dna/dna_array.hpp` | `DnaArray`: contiguous growable byte array; insert/erase/find/compare |
| `include/dna/dna_linked_list.hpp` | `DnaLinkedList`: doubly linked list with the same interface + forward iterator |
| `include/dna/packed_dna.hpp` | `PackedDna`: 2 bits per base, 32 bases per 64-bit word |
| `include/dna/kmp.hpp` | Knuth–Morris–Pratt search, generic over iterators (works on both structures) |
| `include/dna/kmer_table.hpp` | `KmerTable`: frequent-subsequence store (2-bit rolling k-mer hash + top-K heap) |
| `include/dna/alignment.hpp`, `src/alignment.cpp` | Needleman–Wunsch: linear-space score, banded alignment, adaptive band with optimality proof |
| `src/benchmark.cpp` | Array vs list benchmarks, memory report, alignment benchmarks |
| `src/main.cpp` | CLI |
| `src/json_api.cpp`, `src/json.hpp` | `dna_align json …`: machine-readable output used by the web UI |
| `start.sh`, `ui/server.py` | Launcher and local web server (auto-build, free-port selection, runs `build/dna_align json …`) |
| `ui/static/` | Web UI (HTML/CSS/JS, no external libraries); `engine-worker.js` runs the WebAssembly engine |
| `docs/` | Built website for GitHub Pages (`make web`) |
| `tests/tests.cpp` | Randomised tests against `std::string` and exact NW |

## Live website

**https://kishork-2007.github.io/Dsa-project/**: nothing to install, works on Windows,
macOS and Linux in any current browser.

The site is the same UI with the C++ engine compiled to WebAssembly, running in the
visitor's browser; no server is involved. `make web` (needs Emscripten:
`brew install emscripten`) rebuilds it into `docs/`, which GitHub Pages serves from the
`main` branch. Rebuild and commit `docs/` after changing the C++ code or the UI.

## Web UI

```
./start.sh        # or: make ui
```

That one command is all you need:
- It builds the C++ engine if it is missing or out of date.
- It starts a local server on port 8000, or the next free port if 8000 is taken.
- It opens the app in your browser.

Press Ctrl+C in the terminal to stop it. It needs Python 3 (standard library only) and a
C++ compiler, which on macOS come with `xcode-select --install`.

Opening `ui/static/index.html` directly does not work: the page needs the server to run the
C++ engine, and it shows these instructions if you try. Every result in the browser is
computed by the C++ binary. The server writes the input to a temporary file, runs
`build/dna_align json …` and returns its JSON. It listens on localhost only.

| Tab | What it does |
|---|---|
| **Alignment** | Paste, upload or drag in two FASTA/raw sequences, pick sample data, or generate a random pair with a chosen mutation rate. Input is validated as you type. Shows identity, score, optimality proof, column composition and run details. Includes a divergence chart (click to jump) and a paged, colour-coded viewer with previous/next difference. You can download the alignment (.txt) or a JSON report. |
| **Frequent k-mers** | Counts k-mers (k ≤ 31) and shows the top K as a chart and a table, exportable as CSV. "Example with repeats" plants two motifs to show detection. |
| **Sequence operations** | Runs a script (`insert`, `erase`, `find`, `findall`, `at`, `set`) on both the array and the linked list, and shows each step's result and time side by side. |
| **Performance** | Quick or full benchmark run. Shows key-finding cards (for example "linked list N× slower at insert"), log-log charts for every operation, and memory and alignment tables, exportable as CSV. |

Input limits: sequences up to 1,000,000 bases. An alignment fails cleanly if its band
would need more than 512 MB of traceback.

## Design

### 1. Sequence storage (requirement: arrays or linked structures)

**`DnaArray`** stores one base per byte in a single heap block and doubles its capacity
when full. Insertion and deletion shift the tail with one `memmove`.

**`DnaLinkedList`** is a doubly linked list with one node (`char` + `prev` + `next`) per
base. Finding position *i* walks from whichever end is closer. An insert first builds the
new chain and then splices it in, so a failed allocation leaves the list unchanged.

Both validate input (`A C G T N`, case-insensitive) and expose the same operations:
`insert(pos, fragment)`, `erase(pos, len)`, `at`, `set`, `find(pattern, from)`,
`findAll(pattern)`, `==`, `str()`, `memoryBytes()`.

**`PackedDna`** is the compact storage option. It uses 2 bits per base, so 10^5 bases fit
in 24 KB.

### 2. Searching and comparing patterns

`kmpFindAll` is written once, as a template over forward iterators. The array passes raw
pointers and the list passes its own iterator, so both structures run the same O(n + m)
search, which never backtracks and finds overlapping matches. Comparison uses `==`,
`hammingDistance` (for the array), alignment, and k-mer Jaccard similarity.

### 3. Storing frequent subsequences (`KmerTable`)

- Each k-mer (k ≤ 31) is stored as a **64-bit integer** with 2 bits per base, not as a
  string. That makes the key 8 bytes instead of k + 32 (`std::string`), and hashing is
  one integer operation.
- **Rolling encoding:** `code = ((code << 2) | base) & mask`, so indexing a whole sequence
  costs O(n) rather than O(n·k). An `N` resets the window.
- `unordered_map<uint64_t, uint32_t>` counts occurrences. Insert and lookup take O(1)
  on average.
- `mostFrequent(K)` keeps a K-sized min-heap, which costs O(U log K) for U distinct
  k-mers.
- `pruneBelow(c)` keeps only k-mers seen at least c times, so the table can hold just
  the frequent ones.
- `jaccard(other)` is an O(n + m) similarity estimate that needs no alignment.

In the demo, a motif planted 200 times in 50 kb of random DNA comes out on top
(`TATAAAAG ×196`; 4 of the planted copies were split by later insertions).

### 4. Alignment of long sequences

Global alignment uses Needleman–Wunsch with match = +1, mismatch = −1 and gap = −2.
The full table for 10^5 × 10^5 has **10^10 cells, about 75 GB** of scores, which is not
feasible. The system therefore uses the following:

1. **Banded alignment.** It only computes cells with `lo ≤ j − i ≤ hi`, where the band
   spans `|m − n| + 2w + 1` diagonals. Time and traceback memory are both O(n·w). It
   uses two rolling score rows plus a 1-byte-per-cell traceback matrix.
2. **Adaptive band with an optimality proof.** It starts at w = 32 and doubles w until
   the result is proven optimal (or w reaches 1024). The proof works like this:
   - Any path that leaves the band must touch diagonal `hi+1` or `lo−1`.
   - Such a path therefore has at least `g = |m−n| + 2(w+1)` gap columns, and at most
     `(n+m−g)/2` aligned pairs.
   - So its score is at most `(n+m−g)/2 · match + g · gap`.
   - If the banded score reaches that bound, no path outside the band can beat it.
3. **`globalScoreLinearSpace`.** This is the exact score in O(nm) time and O(m) space,
   used to check the banded results.

The bound is conservative, so for long, divergent pairs it may not prove a result that
is in fact optimal. For the 10^5 / 5%-mutation pair it reported "not proven". Running the
exact O(nm) score on that pair took 9.7 s and gave **89406, identical to the banded
score**, which the banded pass found in about 0.6 s together with the full alignment.
The tests check 300 random pairs against the exact score.

## Complexity analysis

n = sequence length, m = pattern/second-sequence length, k = fragment length,
w = band half-width, U = distinct k-mers.

| Operation | Array | Linked list | Packed 2-bit |
|---|---|---|---|
| Access / update index i | **O(1)** | O(min(i, n−i)) | O(1) |
| Append | O(1) amortised | O(1) | O(1) amortised |
| Insert k bases at i | O(n − i + k) shift | O(min(i, n−i)) walk + **O(k) splice** | O(n) |
| Erase k bases at i | O(n − i) shift | O(min(i, n−i)) walk + O(k) | O(n) |
| Insert/erase with node already in hand | O(n) | **O(k)** | O(n) |
| KMP search | O(n + m) | O(n + m) | O(n + m) |
| Space | n bytes (≤ 2n capacity) | n · 24 B (32 B real) | n / 4 bytes |

| Algorithm | Time | Space |
|---|---|---|
| KMP preprocessing / search | O(m) / O(n) | O(m) |
| k-mer indexing | O(n) | O(U), U ≤ min(n, 4^k) |
| Top-K frequent k-mers | O(U log K) | O(K) |
| k-mer Jaccard | O(U_a + U_b) | O(1) extra |
| Full Needleman–Wunsch with traceback | O(nm) | O(nm) |
| Linear-space NW score | O(nm) | O(m) |
| Banded NW with traceback | O(n·(w + \|m−n\|)) | O(n·(w + \|m−n\|)) |
| Adaptive banded (doubling) | ≤ 2 × final band cost (geometric series) | final band cost |

## Results (Apple Silicon, `-O2`, from `results.md`)

### Array vs linked list

Build, traverse and search are in ms (best of 3). Random access is in ns per lookup,
averaged over at least 2 ms of repeated lookups. Insert and erase are in µs per operation,
using 10-base fragments at random indices.

| n | structure | build ms | traverse ms | random access ns | insert µs | erase µs | search ms | memory |
|---:|---|---:|---:|---:|---:|---:|---:|---:|
| 1000 | array | 0.002 | 0.000 | 0.3 | 0.13 | 0.01 | 0.002 | 1.0 KB |
| 1000 | linked list | 0.013 | 0.001 | 128.3 | 0.36 | 0.19 | 0.002 | 23.5 KB |
| 10000 | array | 0.015 | 0.000 | 0.3 | 0.10 | 0.04 | 0.014 | 9.8 KB |
| 10000 | linked list | 0.112 | 0.009 | 2056.8 | 3.66 | 1.64 | 0.018 | 234.4 KB |
| 100000 | array | 0.126 | 0.004 | 0.2 | 0.55 | 0.43 | 0.226 | 97.7 KB |
| 100000 | linked list | 0.936 | 0.080 | 17769.4 | 22.69 | 17.27 | 0.295 | 2.3 MB |

**Interpretation**

- **Random access:** an array lookup takes under 1 ns, because independent loads overlap
  in the CPU pipeline. The list grows linearly to about 18 µs at n = 10^5, because it
  averages n/4 pointer hops that must happen one after another.
- **Insert and erase:** both structures are O(n), but the array is **about 40× faster**
  at 10^5. Its `memmove` is a sequential copy at memory bandwidth. The list's walk is a
  chain of dependent loads that the CPU cannot prefetch, and each new node also needs a
  `malloc`.
- **Build:** the list is 7× slower, because it makes one heap allocation per base.
- **Search:** times are about equal. KMP is limited by branching on each character, and
  2.3 MB of nodes still fits in cache. On larger or fragmented heaps the list falls
  behind.
- **When the list wins:** only for insert or erase **at a position you already hold**
  (for example, while scanning with an iterator). That splice is O(k), and the array's
  shift is O(n).
- **Conclusion:** arrays are the right choice for genomic sequences. Packed arrays are
  the right choice when memory dominates.

### Memory requirements

| n | char array | 2-bit packed | linked list (sizeof) | linked list (heap) | 12-mer table |
|---:|---:|---:|---:|---:|---:|
| 1,000 | 1.0 KB | 288 B | 23.4 KB | 31.2 KB | 43.4 KB |
| 10,000 | 9.8 KB | 2.5 KB | 234.4 KB | 312.5 KB | 412.5 KB |
| 100,000 | 97.7 KB | 24.4 KB | 2.3 MB | 3.1 MB | 3.8 MB |
| 1,000,000 | 976.6 KB | 244.2 KB | 22.9 MB | 30.5 MB | 42.2 MB |

- A list node is 24 B: 1 B of data, 7 B of padding and two 8 B pointers.
- The allocator rounds each node up to 32 B, so the list uses **32× the memory of the
  char array** and **128× the packed form**. Only 1 of every 32 bytes holds data.

| n = m | full NW scores | full NW traceback | linear-space score | banded w=64 | banded w=512 |
|---:|---:|---:|---:|---:|---:|
| 1,000 | 7.6 MB | 978.5 KB | 15.6 KB | 126.1 KB | 1002.0 KB |
| 10,000 | 763.1 MB | 95.4 MB | 156.3 KB | 1.2 MB | 9.8 MB |
| 100,000 | **74.5 GB** | 9.3 GB | 1.5 MB | 12.3 MB | 97.8 MB |
| 1,000,000 | 7.3 TB | 931.3 GB | 15.3 MB | 123.0 MB | 977.5 MB |

Full DP memory grows quadratically, and above about 2×10^4 bases it no longer fits in
RAM. Banded memory grows linearly in n, so 10^5-base alignment needs about 100–200 MB.

### Alignment of long sequences

| n | m | mutation | final w | proven optimal | time | identity | 12-mer Jaccard | exact NW check |
|---:|---:|---:|---:|---|---:|---:|---:|---|
| 1,000 | 1,000 | 1% | 32 | yes | 0.1 ms | 99.20% | 0.831 | matches |
| 10,000 | 10,007 | 1% | 64 | yes | 2.9 ms | 98.88% | 0.775 | matches |
| 100,000 | 100,003 | 1% | 512 | yes | 290 ms | 98.99% | 0.798 | — |
| 1,000 | 995 | 5% | 32 | yes | 0.1 ms | 95.92% | 0.446 | matches |
| 10,000 | 9,982 | 5% | 256 | yes | 14.8 ms | 95.26% | 0.394 | matches |
| 100,000 | 100,029 | 5% | 1024 | not proven | 614 ms | 95.09% | 0.381 | matches (verified separately, 9.7 s) |

Identity is the fraction of alignment columns that match. Here it recovers the true
mutation rate: about 1% and 5% of sites were changed.

k-mer Jaccard falls much faster than identity, because one mutation destroys up to k
k-mers. It is still a useful O(n) screen for whether two sequences are related at all
before running the alignment.

## Limitations

- The gap penalty is linear. An affine model (Gotoh) would be the next step for
  biological realism, and it fits into the banded framework with three matrices.
- The band is capped at w = 1024, about 200 MB of traceback at 10^5. Very divergent
  sequences, with mostly-random relationships or large indels, may then get a
  non-optimal band result, which is reported as "not proven".
- For larger inputs, Hirschberg's divide and conquer would give the alignment in O(n + w)
  memory at about twice the time.
