#pragma once

#include <cstddef>
#include <cstdint>
#include <ostream>
#include <string>
#include <vector>

namespace dna {

std::string humanBytes(double bytes);

struct StructureRow {
    std::size_t n = 0;
    std::string structure;  // "array" or "linked list"
    double buildMs = 0, traverseMs = 0, searchMs = 0;
    double accessUs = 0, insertUs = 0, eraseUs = 0;  // per operation
    std::size_t memoryBytes = 0;
};

struct MemoryRow {
    std::size_t n = 0;
    std::size_t charArray = 0, packed = 0, listSizeof = 0, listHeap = 0, kmerTable = 0;
};

struct AlignmentMemoryRow {  // theoretical, n = m
    std::size_t n = 0;
    double fullScores = 0, fullTraceback = 0, linearScore = 0, band64 = 0, band512 = 0;
};

struct AlignmentBenchRow {
    std::size_t n = 0, m = 0, band = 0, cells = 0, tracebackBytes = 0;
    bool proven = false;
    double ms = 0, identity = 0, jaccard = 0;
    long long score = 0;
    bool exactChecked = false;
    long long exact = 0;
};

struct BenchmarkReport {
    std::size_t nodeBytes = 0, nodeHeapBytes = 0;
    std::vector<StructureRow> structures;
    std::vector<MemoryRow> memory;
    std::vector<AlignmentMemoryRow> alignmentMemory;
    double lowRate = 0.01, highRate = 0.05;
    std::vector<AlignmentBenchRow> alignLow, alignHigh;
};

// Array vs linked list: build, traverse, random access, insert, erase, search.
std::vector<StructureRow> benchStructures(const std::vector<std::size_t>& sizes, std::uint64_t seed);
// Measured memory of each structure.
std::vector<MemoryRow> measureMemory(const std::vector<std::size_t>& sizes, std::uint64_t seed);
// Theoretical memory of alignment tables.
std::vector<AlignmentMemoryRow> alignmentMemory(const std::vector<std::size_t>& sizes);
// Adaptive banded alignment on mutated pairs; exact NW is checked for n <= exactLimit.
std::vector<AlignmentBenchRow> benchAlignment(const std::vector<std::size_t>& sizes, double rate,
                                              std::uint64_t seed, std::size_t exactLimit = 20000);

BenchmarkReport runFullBenchmark(bool quick);
void printMarkdown(std::ostream& os, const BenchmarkReport& r);
void printJson(std::ostream& os, const BenchmarkReport& r);

}  // namespace dna
