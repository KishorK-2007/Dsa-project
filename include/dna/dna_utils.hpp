// dna_utils.hpp - base validation, 2-bit encoding, random generation, file I/O.
#pragma once

#include <cctype>
#include <cstdint>
#include <fstream>
#include <random>
#include <stdexcept>
#include <string>

namespace dna {

// Normalises a nucleotide to upper case. Accepts A, C, G, T and N (unknown base).
inline char normalizeBase(char c) {
    char u = static_cast<char>(std::toupper(static_cast<unsigned char>(c)));
    switch (u) {
        case 'A': case 'C': case 'G': case 'T': case 'N': return u;
        default:
            throw std::invalid_argument(std::string("invalid DNA base '") + c + "'");
    }
}

inline std::string normalizeSequence(const std::string& s) {
    std::string out;
    out.reserve(s.size());
    for (char c : s) out.push_back(normalizeBase(c));
    return out;
}

// 2-bit code: A=0 C=1 G=2 T=3, -1 for anything else (N).
inline int encode2bit(char c) {
    switch (c) {
        case 'A': case 'a': return 0;
        case 'C': case 'c': return 1;
        case 'G': case 'g': return 2;
        case 'T': case 't': return 3;
        default: return -1;
    }
}

inline char decode2bit(unsigned code) { return "ACGT"[code & 3u]; }

inline std::string randomSequence(std::size_t n, std::mt19937_64& rng) {
    std::uniform_int_distribution<int> d(0, 3);
    std::string s(n, 'A');
    for (auto& c : s) c = decode2bit(static_cast<unsigned>(d(rng)));
    return s;
}

// Applies point mutations at the given per-base rate:
// 70% substitutions, 15% single-base insertions, 15% single-base deletions.
inline std::string mutate(const std::string& src, double rate, std::mt19937_64& rng) {
    std::uniform_real_distribution<double> u(0.0, 1.0);
    std::uniform_int_distribution<int> base(0, 3);
    std::string out;
    out.reserve(src.size() + src.size() / 10 + 8);
    for (char c : src) {
        if (u(rng) >= rate) { out.push_back(c); continue; }
        double kind = u(rng);
        if (kind < 0.70) {
            char r;
            do { r = decode2bit(static_cast<unsigned>(base(rng))); } while (r == c);
            out.push_back(r);
        } else if (kind < 0.85) {
            out.push_back(c);
            out.push_back(decode2bit(static_cast<unsigned>(base(rng))));
        }  // else: deletion, emit nothing
    }
    return out;
}

// Reads a raw or FASTA file. Header lines ('>' or ';') and whitespace are skipped.
inline std::string readSequenceFile(const std::string& path) {
    std::ifstream in(path);
    if (!in) throw std::runtime_error("cannot open " + path);
    std::string line, seq;
    while (std::getline(in, line)) {
        if (!line.empty() && (line[0] == '>' || line[0] == ';')) continue;
        for (char c : line)
            if (!std::isspace(static_cast<unsigned char>(c))) seq.push_back(normalizeBase(c));
    }
    return seq;
}

inline void writeFasta(const std::string& path, const std::string& name, const std::string& seq) {
    std::ofstream out(path);
    if (!out) throw std::runtime_error("cannot write " + path);
    out << '>' << name << '\n';
    for (std::size_t i = 0; i < seq.size(); i += 70) out << seq.substr(i, 70) << '\n';
}

}  // namespace dna
