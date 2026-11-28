// kmp.hpp - Knuth-Morris-Pratt pattern search over any forward iterator range,
// so the same code searches both the array and the linked-list sequence.
//   Preprocessing: O(m) time, O(m) space.   Search: O(n) time, never backtracks.
#pragma once

#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

namespace dna {

inline std::vector<std::size_t> kmpFailure(const std::string& p) {
    std::vector<std::size_t> f(p.size(), 0);
    for (std::size_t i = 1, k = 0; i < p.size(); ++i) {
        while (k > 0 && p[i] != p[k]) k = f[k - 1];
        if (p[i] == p[k]) ++k;
        f[i] = k;
    }
    return f;
}

// Returns start indices of every (possibly overlapping) occurrence, up to `limit`.
template <class It>
std::vector<std::size_t> kmpFindAll(It first, It last, const std::string& p,
                                    std::size_t limit = SIZE_MAX) {
    std::vector<std::size_t> out;
    if (p.empty() || limit == 0) return out;
    const auto f = kmpFailure(p);
    std::size_t k = 0, idx = 0;
    for (It it = first; it != last; ++it, ++idx) {
        const char c = *it;
        while (k > 0 && c != p[k]) k = f[k - 1];
        if (c == p[k]) ++k;
        if (k == p.size()) {
            out.push_back(idx + 1 - p.size());
            if (out.size() >= limit) break;
            k = f[k - 1];
        }
    }
    return out;
}

// Index of the first occurrence, or -1. An empty pattern matches nothing.
template <class It>
long long kmpFindFirst(It first, It last, const std::string& p) {
    auto v = kmpFindAll(first, last, p, 1);
    return v.empty() ? -1 : static_cast<long long>(v[0]);
}

}  // namespace dna
