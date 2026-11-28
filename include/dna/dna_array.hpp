// dna_array.hpp - contiguous, growable array of bases (1 byte per base).
//   access O(1) | append O(1) amortised | insert/erase O(n) (one memmove)
//   search O(n + m) with KMP | memory: capacity bytes (<= 2n after doubling)
#pragma once

#include <algorithm>
#include <cstddef>
#include <cstring>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

#include "dna_utils.hpp"
#include "kmp.hpp"

namespace dna {

class DnaArray {
public:
    DnaArray() = default;
    explicit DnaArray(const std::string& s) {
        reserve(s.size());
        for (char c : s) push_back(c);
    }
    DnaArray(const DnaArray& o) {
        reserve(o.size_);
        if (o.size_) std::memcpy(data_, o.data_, o.size_);
        size_ = o.size_;
    }
    DnaArray(DnaArray&& o) noexcept { swap(o); }
    DnaArray& operator=(DnaArray o) noexcept { swap(o); return *this; }
    ~DnaArray() { delete[] data_; }

    void swap(DnaArray& o) noexcept {
        std::swap(data_, o.data_);
        std::swap(size_, o.size_);
        std::swap(cap_, o.cap_);
    }

    std::size_t size() const { return size_; }
    std::size_t capacity() const { return cap_; }
    bool empty() const { return size_ == 0; }

    char at(std::size_t i) const {
        if (i >= size_) throw std::out_of_range("DnaArray::at");
        return data_[i];
    }
    char operator[](std::size_t i) const { return data_[i]; }
    void set(std::size_t i, char b) {
        if (i >= size_) throw std::out_of_range("DnaArray::set");
        data_[i] = normalizeBase(b);
    }

    void push_back(char b) {
        const char nb = normalizeBase(b);
        if (size_ == cap_) reallocate(cap_ ? cap_ * 2 : 16);
        data_[size_++] = nb;
    }

    // Inserts `frag` so that its first base ends up at index `pos`.
    void insert(std::size_t pos, const std::string& frag) {
        if (pos > size_) throw std::out_of_range("DnaArray::insert");
        const std::string norm = normalizeSequence(frag);
        const std::size_t k = norm.size();
        if (k == 0) return;
        if (size_ + k > cap_) reallocate(std::max(size_ + k, cap_ * 2));
        std::memmove(data_ + pos + k, data_ + pos, size_ - pos);
        std::memcpy(data_ + pos, norm.data(), k);
        size_ += k;
    }

    // Removes up to `len` bases starting at `pos`.
    void erase(std::size_t pos, std::size_t len) {
        if (pos > size_) throw std::out_of_range("DnaArray::erase");
        len = std::min(len, size_ - pos);
        std::memmove(data_ + pos, data_ + pos + len, size_ - pos - len);
        size_ -= len;
    }

    long long find(const std::string& pattern, std::size_t from = 0) const {
        if (from >= size_) return -1;
        long long r = kmpFindFirst(data_ + from, data_ + size_, normalizeSequence(pattern));
        return r < 0 ? -1 : r + static_cast<long long>(from);
    }
    std::vector<std::size_t> findAll(const std::string& pattern) const {
        return kmpFindAll(data_, data_ + size_, normalizeSequence(pattern));
    }

    // Number of positions that differ over the common prefix length + length difference.
    std::size_t hammingDistance(const DnaArray& o) const {
        const std::size_t n = std::min(size_, o.size_);
        std::size_t d = (size_ > o.size_ ? size_ - o.size_ : o.size_ - size_);
        for (std::size_t i = 0; i < n; ++i) d += data_[i] != o.data_[i];
        return d;
    }
    bool operator==(const DnaArray& o) const {
        return size_ == o.size_ && (size_ == 0 || std::memcmp(data_, o.data_, size_) == 0);
    }

    void reserve(std::size_t n) { if (n > cap_) reallocate(n); }
    void shrinkToFit() { if (cap_ > size_) reallocate(size_); }

    const char* begin() const { return data_; }
    const char* end() const { return data_ + size_; }
    std::string str() const { return std::string(data_ ? data_ : "", size_); }

    std::size_t memoryBytes() const { return sizeof(*this) + cap_; }

private:
    void reallocate(std::size_t newCap) {
        char* nd = newCap ? new char[newCap] : nullptr;
        if (size_) std::memcpy(nd, data_, size_);
        delete[] data_;
        data_ = nd;
        cap_ = newCap;
    }

    char* data_ = nullptr;
    std::size_t size_ = 0;
    std::size_t cap_ = 0;
};

}  // namespace dna
