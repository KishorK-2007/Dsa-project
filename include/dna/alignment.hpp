// alignment.hpp - global (Needleman-Wunsch) alignment of two DNA sequences.
//
// Full NW needs an (n+1) x (m+1) table: for n = m = 1e5 that is 1e10 cells
// (80 GB of scores), which is infeasible. Three tools are provided:
//
//  * globalScoreLinearSpace : exact score, O(nm) time, O(m) space (no alignment).
//  * bandedGlobalAlign      : exact alignment restricted to a diagonal band of
//                             half-width w: O(n*w) time and memory.
//  * adaptiveAlign          : bandedGlobalAlign with doubling w, stopping when a
//                             bound proves no path outside the band can score
//                             higher (i.e. the banded result is the true optimum).
#pragma once

#include <cstddef>
#include <cstdint>
#include <string>
#include <string_view>

namespace dna {

struct Scoring {
    int match = 1;
    int mismatch = -1;
    int gap = -2;  // linear gap penalty
};

struct AlignmentResult {
    long long score = 0;
    std::string alignedA, alignedB;  // equal length, '-' marks a gap
    std::size_t matches = 0, mismatches = 0, gaps = 0;
    std::size_t band = 0;            // half-width used for the final pass
    bool provablyOptimal = false;
    std::size_t dpCells = 0;         // cells computed in the final pass
    std::size_t tracebackBytes = 0;  // memory of the traceback matrix

    std::size_t length() const { return alignedA.size(); }
    // Fraction of alignment columns that are identical bases.
    double identity() const { return length() ? double(matches) / double(length()) : 1.0; }
};

long long globalScoreLinearSpace(std::string_view a, std::string_view b, const Scoring& sc = {});

AlignmentResult bandedGlobalAlign(std::string_view a, std::string_view b, const Scoring& sc,
                                  std::size_t band);

// Throws std::length_error if a band would need more than maxTracebackBytes.
AlignmentResult adaptiveAlign(std::string_view a, std::string_view b, const Scoring& sc = {},
                              std::size_t initialBand = 32, std::size_t maxBand = 1024,
                              std::size_t maxTracebackBytes = std::size_t{512} << 20);

// True if no alignment path leaving the band [lo, hi] can score more than `score`.
bool bandIsProvablyOptimal(std::size_t n, std::size_t m, const Scoring& sc, std::size_t band,
                           long long score);

// Human-readable alignment in blocks of `width` columns with a match line.
std::string formatAlignment(const AlignmentResult& r, std::size_t width = 60,
                            std::size_t maxColumns = SIZE_MAX);

}  // namespace dna
