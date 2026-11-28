// dna_linked_list.hpp - doubly linked list of bases (one heap node per base).
//   access O(n) (walks from the nearer end) | append O(1)
//   insert/erase O(n) to locate + O(k) to splice | search O(n + m) with KMP
//   memory: n * sizeof(Node) (24 B on 64-bit) + allocator overhead per node
#pragma once

#include <algorithm>
#include <cstddef>
#include <iterator>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

#include "dna_utils.hpp"
#include "kmp.hpp"

namespace dna {

class DnaLinkedList {
    struct Node {
        char base;
        Node* prev;
        Node* next;
    };

public:
    class const_iterator {
    public:
        using iterator_category = std::forward_iterator_tag;
        using value_type = char;
        using difference_type = std::ptrdiff_t;
        using pointer = const char*;
        using reference = const char&;

        explicit const_iterator(const Node* n = nullptr) : n_(n) {}
        reference operator*() const { return n_->base; }
        const_iterator& operator++() { n_ = n_->next; return *this; }
        const_iterator operator++(int) { auto t = *this; n_ = n_->next; return t; }
        bool operator==(const const_iterator& o) const { return n_ == o.n_; }
        bool operator!=(const const_iterator& o) const { return n_ != o.n_; }

    private:
        const Node* n_;
    };

    DnaLinkedList() = default;
    explicit DnaLinkedList(const std::string& s) { for (char c : s) push_back(c); }
    DnaLinkedList(const DnaLinkedList& o) { for (char c : o) push_back(c); }
    DnaLinkedList(DnaLinkedList&& o) noexcept { swap(o); }
    DnaLinkedList& operator=(DnaLinkedList o) noexcept { swap(o); return *this; }
    ~DnaLinkedList() { clear(); }

    void swap(DnaLinkedList& o) noexcept {
        std::swap(head_, o.head_);
        std::swap(tail_, o.tail_);
        std::swap(size_, o.size_);
    }

    std::size_t size() const { return size_; }
    bool empty() const { return size_ == 0; }

    char at(std::size_t i) const { return nodeAt(i)->base; }
    void set(std::size_t i, char b) { nodeAt(i)->base = normalizeBase(b); }

    void push_back(char b) {
        Node* n = new Node{normalizeBase(b), tail_, nullptr};
        if (tail_) tail_->next = n; else head_ = n;
        tail_ = n;
        ++size_;
    }

    void insert(std::size_t pos, const std::string& frag) {
        if (pos > size_) throw std::out_of_range("DnaLinkedList::insert");
        const std::string norm = normalizeSequence(frag);
        if (norm.empty()) return;

        // Build the new chain first so a failed allocation leaves the list untouched.
        Node* first = nullptr;
        Node* last = nullptr;
        try {
            for (char c : norm) {
                Node* n = new Node{c, last, nullptr};
                if (last) last->next = n; else first = n;
                last = n;
            }
        } catch (...) {
            while (first) { Node* nx = first->next; delete first; first = nx; }
            throw;
        }

        Node* after = (pos == size_) ? nullptr : nodeAt(pos);
        Node* before = after ? after->prev : tail_;
        first->prev = before;
        last->next = after;
        if (before) before->next = first; else head_ = first;
        if (after) after->prev = last; else tail_ = last;
        size_ += norm.size();
    }

    void erase(std::size_t pos, std::size_t len) {
        if (pos > size_) throw std::out_of_range("DnaLinkedList::erase");
        len = std::min(len, size_ - pos);
        if (len == 0) return;
        Node* cur = nodeAt(pos);
        Node* before = cur->prev;
        for (std::size_t i = 0; i < len; ++i) {
            Node* nx = cur->next;
            delete cur;
            cur = nx;
        }
        if (before) before->next = cur; else head_ = cur;
        if (cur) cur->prev = before; else tail_ = before;
        size_ -= len;
    }

    long long find(const std::string& pattern, std::size_t from = 0) const {
        if (from >= size_) return -1;
        long long r = kmpFindFirst(const_iterator(nodeAt(from)), end(), normalizeSequence(pattern));
        return r < 0 ? -1 : r + static_cast<long long>(from);
    }
    std::vector<std::size_t> findAll(const std::string& pattern) const {
        return kmpFindAll(begin(), end(), normalizeSequence(pattern));
    }

    bool operator==(const DnaLinkedList& o) const {
        return size_ == o.size_ && std::equal(begin(), end(), o.begin());
    }

    void clear() {
        while (head_) { Node* nx = head_->next; delete head_; head_ = nx; }
        tail_ = nullptr;
        size_ = 0;
    }

    const_iterator begin() const { return const_iterator(head_); }
    const_iterator end() const { return const_iterator(nullptr); }
    std::string str() const { return std::string(begin(), end()); }

    static constexpr std::size_t nodeBytes() { return sizeof(Node); }
    std::size_t memoryBytes() const { return sizeof(*this) + size_ * sizeof(Node); }

private:
    Node* nodeAt(std::size_t i) const {
        if (i >= size_) throw std::out_of_range("DnaLinkedList::nodeAt");
        Node* n;
        if (i < size_ / 2) {
            n = head_;
            while (i--) n = n->next;
        } else {
            n = tail_;
            for (std::size_t k = size_ - 1; k > i; --k) n = n->prev;
        }
        return n;
    }

    Node* head_ = nullptr;
    Node* tail_ = nullptr;
    std::size_t size_ = 0;
};

}  // namespace dna
