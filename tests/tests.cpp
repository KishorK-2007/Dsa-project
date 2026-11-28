// Randomised correctness tests: every structure is checked against std::string,
// and banded alignment is checked against the exact full-matrix score.
#include <iostream>
#include <map>
#include <random>
#include <string>

#include "dna/alignment.hpp"
#include "dna/dna_array.hpp"
#include "dna/dna_linked_list.hpp"
#include "dna/kmer_table.hpp"
#include "dna/packed_dna.hpp"

using namespace dna;

static int failures = 0;
#define CHECK(cond)                                                                   \
    do {                                                                              \
        if (!(cond)) { ++failures; std::cerr << "FAIL " << __LINE__ << ": " #cond "\n"; } \
    } while (0)

static std::vector<std::size_t> naiveFindAll(const std::string& s, const std::string& p) {
    std::vector<std::size_t> v;
    if (p.empty()) return v;
    for (std::size_t i = s.find(p); i != std::string::npos; i = s.find(p, i + 1)) v.push_back(i);
    return v;
}

static void testSequences(std::mt19937_64& rng) {
    std::string ref = randomSequence(500, rng);
    DnaArray arr(ref);
    DnaLinkedList list(ref);
    std::uniform_int_distribution<int> op(0, 3), len(0, 15);
    for (int step = 0; step < 3000; ++step) {
        const int o = op(rng);
        if (o == 0) {
            std::size_t pos = ref.empty() ? 0 : rng() % (ref.size() + 1);
            std::string frag = randomSequence(static_cast<std::size_t>(len(rng)), rng);
            ref.insert(pos, frag); arr.insert(pos, frag); list.insert(pos, frag);
        } else if (o == 1 && !ref.empty()) {
            std::size_t pos = rng() % (ref.size() + 1), l = static_cast<std::size_t>(len(rng));
            ref.erase(pos, l); arr.erase(pos, l); list.erase(pos, l);
        } else if (o == 2 && !ref.empty()) {
            std::size_t i = rng() % ref.size();
            CHECK(arr.at(i) == ref[i]);
            CHECK(list.at(i) == ref[i]);
        } else if (!ref.empty()) {
            std::string p = randomSequence(1 + rng() % 4, rng);
            std::size_t from = rng() % ref.size();
            std::size_t want = ref.find(p, from);
            long long w = want == std::string::npos ? -1 : static_cast<long long>(want);
            CHECK(arr.find(p, from) == w);
            CHECK(list.find(p, from) == w);
        }
    }
    CHECK(arr.str() == ref);
    CHECK(list.str() == ref);
    CHECK(arr.size() == ref.size() && list.size() == ref.size());
    CHECK(arr.findAll("AC") == naiveFindAll(ref, "AC"));
    CHECK(list.findAll("ACG") == naiveFindAll(ref, "ACG"));
    CHECK(arr.findAll("AAAA") == naiveFindAll(ref, "AAAA"));  // overlapping matches

    DnaLinkedList copy(list);
    copy.set(0, 'g');
    CHECK(copy.at(0) == 'G');
    CHECK(list.str() == ref);

    bool threw = false;
    try { arr.insert(0, "ACXT"); } catch (const std::invalid_argument&) { threw = true; }
    CHECK(threw);
    CHECK(arr.str() == ref);  // failed insert leaves the sequence unchanged
}

static void testPacked(std::mt19937_64& rng) {
    std::string s = randomSequence(1003, rng);
    PackedDna p(s);
    CHECK(p.str() == s);
    p.set(500, 'T'); s[500] = 'T';
    p.set(31, 'C');  s[31] = 'C';
    CHECK(p.str() == s);
    CHECK(p.memoryBytes() < s.size() / 3);
}

static void testKmers(std::mt19937_64& rng) {
    std::string s = randomSequence(2000, rng) + "NN" + randomSequence(300, rng);
    const unsigned k = 5;
    KmerTable t(k);
    t.addSequence(s);
    std::map<std::string, unsigned> naive;
    for (std::size_t i = 0; i + k <= s.size(); ++i) {
        std::string w = s.substr(i, k);
        if (w.find('N') == std::string::npos) ++naive[w];
    }
    CHECK(t.distinct() == naive.size());
    bool allMatch = true;
    unsigned best = 0;
    for (auto& [w, c] : naive) { allMatch &= t.count(w) == c; best = std::max(best, c); }
    CHECK(allMatch);
    auto top = t.mostFrequent(3);
    CHECK(top.size() == 3 && top[0].second == best);
    CHECK(top[0].second >= top[1].second && top[1].second >= top[2].second);

    KmerTable same(k);
    same.addSequence(s);
    CHECK(t.jaccard(same) == 1.0);
    std::size_t before = t.distinct();
    std::size_t dropped = t.pruneBelow(2);
    CHECK(t.distinct() + dropped == before);
}

static void testAlignment(std::mt19937_64& rng) {
    Scoring sc;
    int proven = 0;
    for (int trial = 0; trial < 300; ++trial) {
        std::string a = randomSequence(rng() % 120, rng);
        std::string b = (trial % 3 == 0) ? randomSequence(rng() % 120, rng) : mutate(a, 0.1, rng);
        const long long exact = globalScoreLinearSpace(a, b, sc);
        AlignmentResult r = bandedGlobalAlign(a, b, sc, 1 + rng() % 12);

        // Re-score the reported alignment column by column.
        CHECK(r.alignedA.size() == r.alignedB.size());
        long long s = 0;
        std::string ua, ub;
        for (std::size_t i = 0; i < r.length(); ++i) {
            char x = r.alignedA[i], y = r.alignedB[i];
            CHECK(!(x == '-' && y == '-'));
            if (x == '-' || y == '-') s += sc.gap; else s += x == y ? sc.match : sc.mismatch;
            if (x != '-') ua.push_back(x);
            if (y != '-') ub.push_back(y);
        }
        CHECK(s == r.score);
        CHECK(ua == a && ub == b);
        CHECK(r.score <= exact);
        if (r.provablyOptimal) { CHECK(r.score == exact); ++proven; }

        AlignmentResult ad = adaptiveAlign(a, b, sc, 2, 256);
        CHECK(ad.score == exact);  // band 256 >= length, so always optimal here
    }
    CHECK(proven > 0);
}

int main() {
    std::mt19937_64 rng(12345);
    testSequences(rng);
    testPacked(rng);
    testKmers(rng);
    testAlignment(rng);
    if (failures) { std::cerr << failures << " check(s) failed\n"; return 1; }
    std::cout << "all tests passed\n";
    return 0;
}
