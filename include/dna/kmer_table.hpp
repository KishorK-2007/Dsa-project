// kmer_table.hpp - stores frequently occurring DNA subsequences (k-mers).
//
// Each k-mer (k <= 31) is packed into a 64-bit integer with 2 bits per base and
// counted in a hash table. A rolling update makes indexing a sequence O(n):
//     code = ((code << 2) | base) & mask
// so every window costs O(1) instead of O(k) re-hashing a substring.
// Top-K queries use a size-K min-heap: O(U log K) for U distinct k-mers.
#pragma once

#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <queue>
#include <stdexcept>
#include <string>
#include <unordered_map>
#include <utility>
#include <vector>

#include "dna_utils.hpp"

namespace dna {

class KmerTable {
public:
    explicit KmerTable(unsigned k) : k_(k) {
        if (k == 0 || k > 31) throw std::invalid_argument("k must be in [1, 31]");
        mask_ = (std::uint64_t{1} << (2 * k)) - 1;
    }

    template <class It>
    void addSequence(It first, It last) {
        std::uint64_t code = 0;
        unsigned valid = 0;  // length of the current run of A/C/G/T bases
        for (It it = first; it != last; ++it) {
            const int c = encode2bit(*it);
            if (c < 0) { valid = 0; code = 0; continue; }  // 'N' breaks the window
            code = ((code << 2) | static_cast<std::uint64_t>(c)) & mask_;
            if (valid < k_) ++valid;
            if (valid == k_) { ++counts_[code]; ++total_; }
        }
    }
    void addSequence(const std::string& s) { addSequence(s.begin(), s.end()); }

    std::uint32_t count(const std::string& kmer) const {
        if (kmer.size() != k_) return 0;
        std::uint64_t code = 0;
        for (char ch : kmer) {
            const int c = encode2bit(ch);
            if (c < 0) return 0;
            code = (code << 2) | static_cast<std::uint64_t>(c);
        }
        auto it = counts_.find(code);
        return it == counts_.end() ? 0 : it->second;
    }

    // The `top` most frequent k-mers, highest count first (ties: lexicographic).
    std::vector<std::pair<std::string, std::uint32_t>> mostFrequent(std::size_t top) const {
        using Entry = std::pair<std::uint32_t, std::uint64_t>;  // (count, code)
        auto better = [](const Entry& a, const Entry& b) {
            return a.first != b.first ? a.first > b.first : a.second < b.second;
        };
        std::priority_queue<Entry, std::vector<Entry>, decltype(better)> heap(better);
        if (top == 0) return {};
        for (const auto& kv : counts_) {
            Entry e{kv.second, kv.first};
            if (heap.size() < top) heap.push(e);
            else if (better(e, heap.top())) { heap.pop(); heap.push(e); }
        }
        std::vector<Entry> v;
        while (!heap.empty()) { v.push_back(heap.top()); heap.pop(); }
        std::sort(v.begin(), v.end(), better);
        std::vector<std::pair<std::string, std::uint32_t>> out;
        for (const auto& e : v) out.emplace_back(decode(e.second), e.first);
        return out;
    }

    // Keeps only k-mers seen at least `minCount` times; returns how many were dropped.
    std::size_t pruneBelow(std::uint32_t minCount) {
        std::size_t dropped = 0;
        for (auto it = counts_.begin(); it != counts_.end();) {
            if (it->second < minCount) { it = counts_.erase(it); ++dropped; }
            else ++it;
        }
        return dropped;
    }

    // Jaccard similarity of the two k-mer sets: |A ∩ B| / |A ∪ B|.
    double jaccard(const KmerTable& o) const {
        if (o.k_ != k_) throw std::invalid_argument("k mismatch");
        const KmerTable& small = counts_.size() <= o.counts_.size() ? *this : o;
        const KmerTable& big = &small == this ? o : *this;
        std::size_t inter = 0;
        for (const auto& kv : small.counts_) inter += big.counts_.count(kv.first);
        const std::size_t uni = counts_.size() + o.counts_.size() - inter;
        return uni ? static_cast<double>(inter) / static_cast<double>(uni) : 1.0;
    }

    unsigned k() const { return k_; }
    std::size_t distinct() const { return counts_.size(); }
    std::uint64_t total() const { return total_; }

    // libstdc++/libc++ unordered_map: one heap node per entry (next ptr + key + value,
    // padded; libc++ also caches the hash) plus one pointer per bucket.
    std::size_t memoryBytesEstimate() const {
        const std::size_t node = sizeof(void*) + sizeof(std::size_t) + sizeof(std::uint64_t) +
                                 sizeof(std::uint64_t);  // value padded to 8
        return sizeof(*this) + counts_.size() * node + counts_.bucket_count() * sizeof(void*);
    }

    std::string decode(std::uint64_t code) const {
        std::string s(k_, 'A');
        for (unsigned i = 0; i < k_; ++i) s[k_ - 1 - i] = decode2bit(static_cast<unsigned>(code >> (2 * i)));
        return s;
    }

private:
    unsigned k_;
    std::uint64_t mask_;
    std::unordered_map<std::uint64_t, std::uint32_t> counts_;
    std::uint64_t total_ = 0;
};

}  // namespace dna
