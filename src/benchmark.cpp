#include "benchmark.hpp"

#include <algorithm>
#include <chrono>
#include <cstdio>
#include <random>

#include "dna/alignment.hpp"
#include "dna/dna_array.hpp"
#include "dna/dna_linked_list.hpp"
#include "dna/dna_utils.hpp"
#include "dna/kmer_table.hpp"
#include "dna/packed_dna.hpp"
#include "json.hpp"

#ifdef __APPLE__
#include <malloc/malloc.h>
#endif

namespace dna {

namespace {

volatile std::size_t g_sink = 0;  // keeps the optimiser from deleting timed work

template <class F>
double timeMs(F&& f) {
    const auto t0 = std::chrono::steady_clock::now();
    f();
    const auto t1 = std::chrono::steady_clock::now();
    return std::chrono::duration<double, std::milli>(t1 - t0).count();
}

// Browsers coarsen their clocks (about 0.1 ms in Chrome, up to 1 ms elsewhere), so a
// single fast operation can read as 0. Every sample therefore covers at least
// kMinSampleMs: the work is repeated and the average per run is reported.
#if defined(__EMSCRIPTEN__)
constexpr double kMinSampleMs = 25.0;
#else
constexpr double kMinSampleMs = 5.0;
#endif

// Average time of f, for work that can be repeated as is. Runs batches of doubling
// size under a single timer until one batch lasts at least kMinSampleMs.
template <class F>
double sampleMs(F&& f) {
    for (std::size_t batch = 1;; batch *= 2) {
        const double t = timeMs([&] { for (std::size_t i = 0; i < batch; ++i) f(); });
        if (t >= kMinSampleMs || batch >= (std::size_t(1) << 24)) return t / double(batch);
    }
}

// Average time of f, for work that changes its input: setup() restores the input
// before each run and is not timed.
template <class Setup, class F>
double sampleMs(Setup&& setup, F&& f) {
    double total = 0;
    std::size_t runs = 0;
    do {
        setup();
        total += timeMs(f);
        ++runs;
    } while (total < kMinSampleMs && runs < (std::size_t(1) << 20));
    return total / double(runs);
}

// Best of `reps` samples reduces noise from the OS scheduler.
template <class F>
double bestMs(int reps, F&& f) {
    double best = 1e300;
    for (int r = 0; r < reps; ++r) best = std::min(best, sampleMs(f));
    return best;
}

std::string fmt(double v, const char* spec = "%.3f") {
    char buf[64];
    std::snprintf(buf, sizeof buf, spec, v);
    return buf;
}

std::size_t realNodeBytes() {
#if defined(__APPLE__)
    return malloc_good_size(DnaLinkedList::nodeBytes());
#elif defined(__EMSCRIPTEN__)
    // dlmalloc on wasm32: 4-byte header, 8-byte alignment, 16-byte minimum chunk.
    return std::max<std::size_t>(16, (DnaLinkedList::nodeBytes() + 4 + 7) / 8 * 8);
#else
    // glibc: 8-byte header, 16-byte alignment, 32-byte minimum chunk.
    return std::max<std::size_t>(32, (DnaLinkedList::nodeBytes() + 8 + 15) / 16 * 16);
#endif
}

struct Ops {
    std::vector<std::size_t> accessPos, insertPos, erasePos;
};

template <class Seq>
StructureRow benchOne(const char* name, const std::string& src, const Ops& ops,
                      const std::string& pattern) {
    StructureRow row;
    row.n = src.size();
    row.structure = name;
    row.buildMs = bestMs(3, [&] {
        Seq s;
        for (char c : src) s.push_back(c);
        g_sink = g_sink + s.size();
    });
    Seq base(src);

    row.traverseMs = bestMs(3, [&] {
        std::size_t acc = 0;
        for (char c : base) acc += static_cast<unsigned char>(c);
        g_sink = g_sink + acc;
    });

    const double access = sampleMs([&] {
        std::size_t acc = 0;
        for (auto p : ops.accessPos) acc += static_cast<unsigned char>(base.at(p));
        g_sink = g_sink + acc;
    });

    Seq ins;
    const double insert = sampleMs([&] { ins = base; }, [&] {
        for (auto p : ops.insertPos) ins.insert(std::min(p, ins.size()), "ACGTACGTAC");
    });

    Seq era;
    const double erase = sampleMs([&] { era = base; }, [&] {
        for (auto p : ops.erasePos) if (era.size()) era.erase(p % era.size(), 10);
    });

    std::size_t hits = 0;
    row.searchMs = bestMs(3, [&] { hits = base.findAll(pattern).size(); });
    g_sink = g_sink + hits;

    row.accessUs = access * 1000.0 / double(ops.accessPos.size());
    row.insertUs = insert * 1000.0 / double(ops.insertPos.size());
    row.eraseUs = erase * 1000.0 / double(ops.erasePos.size());
    row.memoryBytes = base.memoryBytes();
    return row;
}

}  // namespace

std::string humanBytes(double b) {
    const char* units[] = {"B", "KB", "MB", "GB", "TB", "PB"};
    int u = 0;
    while (b >= 1024.0 && u < 5) { b /= 1024.0; ++u; }
    return fmt(b, u == 0 ? "%.0f " : "%.1f ") + units[u];
}

std::vector<StructureRow> benchStructures(const std::vector<std::size_t>& sizes, std::uint64_t seed) {
    std::mt19937_64 rng(seed);
    std::vector<StructureRow> rows;
    for (std::size_t n : sizes) {
        const std::string src = randomSequence(n, rng);
        const std::size_t q = std::max<std::size_t>(1, std::min<std::size_t>(1000, n / 20));
        Ops ops;
        std::uniform_int_distribution<std::size_t> pos(0, n - 1);
        for (std::size_t i = 0; i < q; ++i) {
            ops.accessPos.push_back(pos(rng));
            ops.insertPos.push_back(pos(rng));
            ops.erasePos.push_back(pos(rng));
        }
        const std::string pattern = src.substr(n / 2, std::min<std::size_t>(12, n / 2));
        rows.push_back(benchOne<DnaArray>("array", src, ops, pattern));
        rows.push_back(benchOne<DnaLinkedList>("linked list", src, ops, pattern));
    }
    return rows;
}

std::vector<MemoryRow> measureMemory(const std::vector<std::size_t>& sizes, std::uint64_t seed) {
    std::mt19937_64 rng(seed);
    std::vector<MemoryRow> rows;
    const std::size_t node = DnaLinkedList::nodeBytes(), realNode = realNodeBytes();
    for (std::size_t n : sizes) {
        const std::string src = randomSequence(n, rng);
        DnaArray arr(src);
        PackedDna packed(src);
        KmerTable km(12);
        km.addSequence(src);
        rows.push_back({n, arr.memoryBytes(), packed.memoryBytes(), n * node, n * realNode,
                        km.memoryBytesEstimate()});
    }
    return rows;
}

std::vector<AlignmentMemoryRow> alignmentMemory(const std::vector<std::size_t>& sizes) {
    std::vector<AlignmentMemoryRow> rows;
    for (std::size_t n : sizes) {
        const double cells = double(n + 1) * double(n + 1);
        rows.push_back({n, cells * 8, cells, 2.0 * double(n + 1) * 8, double(n + 1) * 129,
                        double(n + 1) * 1025});
    }
    return rows;
}

std::vector<AlignmentBenchRow> benchAlignment(const std::vector<std::size_t>& sizes, double rate,
                                              std::uint64_t seed, std::size_t exactLimit) {
    std::mt19937_64 rng(seed);
    std::vector<AlignmentBenchRow> rows;
    for (std::size_t n : sizes) {
        const std::string a = randomSequence(n, rng);
        const std::string b = mutate(a, rate, rng);
        AlignmentResult r;
        const double t = sampleMs([&] { r = adaptiveAlign(a, b); });
        KmerTable ka(12), kb(12);
        ka.addSequence(a);
        kb.addSequence(b);
        AlignmentBenchRow row;
        row.n = a.size();
        row.m = b.size();
        row.band = r.band;
        row.cells = r.dpCells;
        row.tracebackBytes = r.tracebackBytes;
        row.proven = r.provablyOptimal;
        row.ms = t;
        row.identity = r.identity();
        row.jaccard = ka.jaccard(kb);
        row.score = r.score;
        if (n <= exactLimit) {
            row.exactChecked = true;
            row.exact = globalScoreLinearSpace(a, b);
        }
        rows.push_back(row);
    }
    return rows;
}

BenchmarkReport runFullBenchmark(bool quick) {
    const std::vector<std::size_t> sizes = quick ? std::vector<std::size_t>{1000, 10000}
                                                 : std::vector<std::size_t>{1000, 10000, 100000};
    const std::vector<std::size_t> memSizes = {1000, 10000, 100000, 1000000};
    BenchmarkReport r;
    r.nodeBytes = DnaLinkedList::nodeBytes();
    r.nodeHeapBytes = realNodeBytes();
    r.structures = benchStructures(sizes, 1);
    r.memory = measureMemory(memSizes, 2);
    r.alignmentMemory = alignmentMemory(memSizes);
    r.alignLow = benchAlignment(sizes, r.lowRate, 3);
    r.alignHigh = benchAlignment(sizes, r.highRate, 4);
    return r;
}

// ---------------------------------------------------------------- markdown

static void printAlignTable(std::ostream& os, double rate, const std::vector<AlignmentBenchRow>& rows) {
    os << "### Adaptive banded alignment (" << fmt(rate * 100, "%.1f") << "% mutation rate)\n\n"
          "| n | m | final band | provably optimal | time ms | DP cells | traceback memory | identity | k-mer Jaccard (k=12) | exact NW score (n <= 20000) |\n"
          "|---:|---:|---:|---|---:|---:|---:|---:|---:|---|\n";
    for (const auto& r : rows) {
        os << "| " << r.n << " | " << r.m << " | " << r.band << " | " << (r.proven ? "yes" : "no")
           << " | " << fmt(r.ms, "%.1f") << " | " << r.cells << " | " << humanBytes(double(r.tracebackBytes))
           << " | " << fmt(r.identity * 100, "%.2f") << "% | " << fmt(r.jaccard, "%.3f") << " | ";
        if (r.exactChecked) os << r.exact << (r.exact == r.score ? " (banded matches)" : " (banded differs)");
        else os << "skipped (O(nm))";
        os << " |\n";
    }
    os << '\n';
}

void printMarkdown(std::ostream& os, const BenchmarkReport& r) {
    os << "### Array vs linked list\n\n"
          "Build/traverse/search in ms (best of 3); access in ns per operation; insert/erase in microseconds per operation.\n"
          "Insert = 10-base fragment at a random index; erase = 10 bases at a random index;\n"
          "search = all occurrences of a 12-base pattern with KMP.\n\n"
          "| n | structure | build ms | traverse ms | random access ns/op | insert us/op | erase us/op | search ms | memory |\n"
          "|---:|---|---:|---:|---:|---:|---:|---:|---:|\n";
    for (const auto& s : r.structures)
        os << "| " << s.n << " | " << s.structure << " | " << fmt(s.buildMs) << " | " << fmt(s.traverseMs)
           << " | " << fmt(s.accessUs * 1000.0, "%.1f") << " | " << fmt(s.insertUs, "%.2f") << " | " << fmt(s.eraseUs, "%.2f")
           << " | " << fmt(s.searchMs) << " | " << humanBytes(double(s.memoryBytes)) << " |\n";

    os << "\n### Memory per structure (measured)\n\n"
       << "Linked-list node: sizeof = " << r.nodeBytes << " B, actual heap block = " << r.nodeHeapBytes
       << " B (allocator rounding).\n\n"
          "| n | char array | 2-bit packed | linked list (sizeof) | linked list (heap) | 12-mer table |\n"
          "|---:|---:|---:|---:|---:|---:|\n";
    for (const auto& m : r.memory)
        os << "| " << m.n << " | " << humanBytes(double(m.charArray)) << " | " << humanBytes(double(m.packed))
           << " | " << humanBytes(double(m.listSizeof)) << " | " << humanBytes(double(m.listHeap)) << " | "
           << humanBytes(double(m.kmerTable)) << " |\n";

    os << "\n### Alignment table memory (n = m, theoretical)\n\n"
          "| n | full NW scores (8 B/cell) | full NW traceback (1 B/cell) | linear-space score | banded traceback w=64 | banded traceback w=512 |\n"
          "|---:|---:|---:|---:|---:|---:|\n";
    for (const auto& a : r.alignmentMemory)
        os << "| " << a.n << " | " << humanBytes(a.fullScores) << " | " << humanBytes(a.fullTraceback) << " | "
           << humanBytes(a.linearScore) << " | " << humanBytes(a.band64) << " | " << humanBytes(a.band512) << " |\n";
    os << '\n';

    printAlignTable(os, r.lowRate, r.alignLow);
    printAlignTable(os, r.highRate, r.alignHigh);
}

// ---------------------------------------------------------------- json

static void printAlignJson(std::ostream& os, const std::vector<AlignmentBenchRow>& rows) {
    os << '[';
    for (std::size_t i = 0; i < rows.size(); ++i) {
        const auto& r = rows[i];
        os << (i ? "," : "") << "{\"n\":" << r.n << ",\"m\":" << r.m << ",\"band\":" << r.band
           << ",\"proven\":" << json::boolean(r.proven) << ",\"ms\":" << json::num(r.ms)
           << ",\"cells\":" << r.cells << ",\"tracebackBytes\":" << r.tracebackBytes
           << ",\"identity\":" << json::num(r.identity) << ",\"jaccard\":" << json::num(r.jaccard)
           << ",\"score\":" << r.score << ",\"exact\":";
        if (r.exactChecked) os << r.exact; else os << "null";
        os << '}';
    }
    os << ']';
}

void printJson(std::ostream& os, const BenchmarkReport& r) {
    os << "{\"nodeBytes\":" << r.nodeBytes << ",\"nodeHeapBytes\":" << r.nodeHeapBytes << ",\"structures\":[";
    for (std::size_t i = 0; i < r.structures.size(); ++i) {
        const auto& s = r.structures[i];
        os << (i ? "," : "") << "{\"n\":" << s.n << ",\"structure\":" << json::str(s.structure)
           << ",\"buildMs\":" << json::num(s.buildMs) << ",\"traverseMs\":" << json::num(s.traverseMs)
           << ",\"accessUs\":" << json::num(s.accessUs) << ",\"insertUs\":" << json::num(s.insertUs)
           << ",\"eraseUs\":" << json::num(s.eraseUs) << ",\"searchMs\":" << json::num(s.searchMs)
           << ",\"memoryBytes\":" << s.memoryBytes << '}';
    }
    os << "],\"memory\":[";
    for (std::size_t i = 0; i < r.memory.size(); ++i) {
        const auto& m = r.memory[i];
        os << (i ? "," : "") << "{\"n\":" << m.n << ",\"charArray\":" << m.charArray << ",\"packed\":" << m.packed
           << ",\"listSizeof\":" << m.listSizeof << ",\"listHeap\":" << m.listHeap
           << ",\"kmerTable\":" << m.kmerTable << '}';
    }
    os << "],\"alignmentMemory\":[";
    for (std::size_t i = 0; i < r.alignmentMemory.size(); ++i) {
        const auto& a = r.alignmentMemory[i];
        os << (i ? "," : "") << "{\"n\":" << a.n << ",\"fullScores\":" << json::num(a.fullScores)
           << ",\"fullTraceback\":" << json::num(a.fullTraceback) << ",\"linearScore\":" << json::num(a.linearScore)
           << ",\"band64\":" << json::num(a.band64) << ",\"band512\":" << json::num(a.band512) << '}';
    }
    os << "],\"lowRate\":" << json::num(r.lowRate) << ",\"highRate\":" << json::num(r.highRate) << ",\"alignLow\":";
    printAlignJson(os, r.alignLow);
    os << ",\"alignHigh\":";
    printAlignJson(os, r.alignHigh);
    os << "}\n";
}

}  // namespace dna
