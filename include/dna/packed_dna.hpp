// packed_dna.hpp - 2 bits per base (32 bases per 64-bit word): 4x smaller than a
// char array, 48x smaller than a linked list. Stores A/C/G/T only.
#pragma once

#include <cstddef>
#include <cstdint>
#include <stdexcept>
#include <string>
#include <vector>

#include "dna_utils.hpp"

namespace dna {

class PackedDna {
public:
    PackedDna() = default;
    explicit PackedDna(const std::string& s) {
        words_.reserve((s.size() + 31) / 32);
        for (char c : s) push_back(c);
    }

    void push_back(char b) {
        const int code = encode2bit(b);
        if (code < 0) throw std::invalid_argument("PackedDna stores A/C/G/T only");
        if (size_ % 32 == 0) words_.push_back(0);
        words_[size_ / 32] |= static_cast<std::uint64_t>(code) << (2 * (size_ % 32));
        ++size_;
    }

    char at(std::size_t i) const {
        if (i >= size_) throw std::out_of_range("PackedDna::at");
        return decode2bit(static_cast<unsigned>(words_[i / 32] >> (2 * (i % 32))));
    }

    void set(std::size_t i, char b) {
        if (i >= size_) throw std::out_of_range("PackedDna::set");
        const int code = encode2bit(b);
        if (code < 0) throw std::invalid_argument("PackedDna stores A/C/G/T only");
        const unsigned shift = 2 * (i % 32);
        auto& w = words_[i / 32];
        w = (w & ~(std::uint64_t{3} << shift)) | (static_cast<std::uint64_t>(code) << shift);
    }

    std::size_t size() const { return size_; }
    std::string str() const {
        std::string s(size_, 'A');
        for (std::size_t i = 0; i < size_; ++i) s[i] = at(i);
        return s;
    }
    std::size_t memoryBytes() const { return sizeof(*this) + words_.capacity() * sizeof(std::uint64_t); }

private:
    std::vector<std::uint64_t> words_;
    std::size_t size_ = 0;
};

}  // namespace dna
