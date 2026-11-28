// DNA Sequence Alignment System - command-line front end.
#include <chrono>
#include <cstdlib>
#include <iostream>
#include <random>
#include <string>

#include "benchmark.hpp"
#include "json_api.hpp"
#include "dna/alignment.hpp"
#include "dna/dna_array.hpp"
#include "dna/dna_linked_list.hpp"
#include "dna/dna_utils.hpp"
#include "dna/kmer_table.hpp"

using namespace dna;

static void usage() {
    std::cout <<
        "Usage:\n"
        "  dna_align demo                         walk through every feature\n"
        "  dna_align align <A> <B> [opts]         align two FASTA/raw files\n"
        "      --band W     initial band half-width (default 32)\n"
        "      --max-band W maximum band half-width (default 1024)\n"
        "      --k K        k for k-mer similarity (default 12)\n"
        "      --show N     print the first N alignment columns (default 240)\n"
        "  dna_align generate <n> <rate> <outA> <outB> [seed]\n"
        "                                         random sequence + mutated copy\n"
        "  dna_align kmers <file> <k> <top>       most frequent k-mers\n"
        "  dna_align bench [quick]                performance + memory analysis\n"
        "  dna_align json <command> ...           machine-readable output for the web UI\n"
        "      align <A> <B> [--band W] [--max-band W] [--k K]\n"
        "      kmers <file> <k> <top>\n"
        "      ops <sequenceFile> <scriptFile>    insert/erase/find/findall/at/set on both structures\n"
        "      bench [quick]\n";
}

static void printSummary(const AlignmentResult& r, std::size_t n, std::size_t m, double ms) {
    std::cout << "Lengths            : " << n << " x " << m << '\n'
              << "Score              : " << r.score << '\n'
              << "Alignment length   : " << r.length() << '\n'
              << "Matches/mismatches : " << r.matches << " / " << r.mismatches << '\n'
              << "Gaps               : " << r.gaps << '\n'
              << "Identity           : " << r.identity() * 100 << " %\n"
              << "Band half-width    : " << r.band << (r.provablyOptimal ? " (optimal: proven)" : " (optimal: not proven)") << '\n'
              << "DP cells           : " << r.dpCells << '\n'
              << "Traceback memory   : " << humanBytes(double(r.tracebackBytes)) << '\n'
              << "Time               : " << ms << " ms\n";
}

static int cmdDemo() {
    std::cout << "=== 1. Sequence storage and editing ===\n";
    DnaArray arr("ACGTTGCAACGT");
    DnaLinkedList list("ACGTTGCAACGT");
    std::cout << "initial         array=" << arr.str() << "  list=" << list.str() << '\n';
    arr.insert(4, "GGG");   list.insert(4, "GGG");
    std::cout << "insert(4,GGG)   array=" << arr.str() << "  list=" << list.str() << '\n';
    arr.erase(0, 2);        list.erase(0, 2);
    std::cout << "erase(0,2)      array=" << arr.str() << "  list=" << list.str() << '\n';
    std::cout << "find(\"ACG\")     array=" << arr.find("ACG") << "  list=" << list.find("ACG") << '\n';
    std::cout << "findAll(\"G\")    count=" << arr.findAll("G").size() << '\n';
    std::cout << "array == list   " << (arr.str() == list.str() ? "yes" : "no") << "\n\n";

    std::cout << "=== 2. Frequent subsequences (k-mer table) ===\n";
    std::mt19937_64 rng(7);
    std::string genome = randomSequence(50000, rng);
    for (int i = 0; i < 200; ++i) genome.insert(rng() % genome.size(), "TATAAAAG");  // a repeated motif
    KmerTable km(8);
    km.addSequence(genome);
    std::cout << "indexed " << km.total() << " 8-mers, " << km.distinct() << " distinct, ~"
              << humanBytes(double(km.memoryBytesEstimate())) << '\n';
    for (const auto& [kmer, c] : km.mostFrequent(5)) std::cout << "  " << kmer << "  x" << c << '\n';
    std::cout << '\n';

    std::cout << "=== 3. Alignment of two short sequences ===\n";
    const std::string a = "GATTACAGATTACACCGTAGGCTAACGTTAGC";
    const std::string b = "GATTCAGATTACAACCGTAGCTAACGTTTAGC";
    AlignmentResult small = adaptiveAlign(a, b);
    std::cout << formatAlignment(small);
    std::cout << "score " << small.score << ", identity " << small.identity() * 100
              << "%, exact NW score " << globalScoreLinearSpace(a, b) << "\n\n";

    std::cout << "=== 4. Alignment of two 100,000-base sequences (3% mutations) ===\n";
    const std::string big = randomSequence(100000, rng);
    const std::string big2 = mutate(big, 0.03, rng);
    auto t0 = std::chrono::steady_clock::now();
    AlignmentResult r = adaptiveAlign(big, big2);
    double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
    printSummary(r, big.size(), big2.size(), ms);
    KmerTable ka(12), kb(12);
    ka.addSequence(big);
    kb.addSequence(big2);
    std::cout << "12-mer Jaccard     : " << ka.jaccard(kb) << "\n\n" << formatAlignment(r, 60, 120);
    return 0;
}

static int cmdAlign(int argc, char** argv) {
    if (argc < 4) { usage(); return 1; }
    std::size_t band = 32, maxBand = 1024, show = 240;
    unsigned k = 12;
    for (int i = 4; i + 1 < argc; i += 2) {
        std::string opt = argv[i];
        unsigned long v = std::stoul(argv[i + 1]);
        if (opt == "--band") band = v;
        else if (opt == "--max-band") maxBand = v;
        else if (opt == "--k") k = static_cast<unsigned>(v);
        else if (opt == "--show") show = v;
        else { std::cerr << "unknown option " << opt << '\n'; return 1; }
    }
    const std::string a = readSequenceFile(argv[2]);
    const std::string b = readSequenceFile(argv[3]);
    auto t0 = std::chrono::steady_clock::now();
    AlignmentResult r = adaptiveAlign(a, b, Scoring{}, band, maxBand);
    double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
    printSummary(r, a.size(), b.size(), ms);
    KmerTable ka(k), kb(k);
    ka.addSequence(a);
    kb.addSequence(b);
    std::cout << k << "-mer Jaccard     : " << ka.jaccard(kb) << "\n\n" << formatAlignment(r, 60, show);
    return 0;
}

static int cmdGenerate(int argc, char** argv) {
    if (argc < 6) { usage(); return 1; }
    const std::size_t n = std::stoul(argv[2]);
    const double rate = std::stod(argv[3]);
    std::mt19937_64 rng(argc > 6 ? std::stoull(argv[6]) : 42);
    const std::string a = randomSequence(n, rng);
    const std::string b = mutate(a, rate, rng);
    writeFasta(argv[4], "seqA", a);
    writeFasta(argv[5], "seqB_mutated", b);
    std::cout << "wrote " << argv[4] << " (" << a.size() << " bp) and " << argv[5] << " ("
              << b.size() << " bp)\n";
    return 0;
}

static int cmdKmers(int argc, char** argv) {
    if (argc < 5) { usage(); return 1; }
    const std::string s = readSequenceFile(argv[2]);
    KmerTable km(static_cast<unsigned>(std::stoul(argv[3])));
    km.addSequence(s);
    std::cout << km.total() << " k-mers, " << km.distinct() << " distinct\n";
    for (const auto& [kmer, c] : km.mostFrequent(std::stoul(argv[4]))) std::cout << kmer << '\t' << c << '\n';
    return 0;
}

static int cmdBench(bool quick) {
    printMarkdown(std::cout, runFullBenchmark(quick));
    return 0;
}

int main(int argc, char** argv) {
    if (argc >= 2 && std::string(argv[1]) == "json") return runJsonCommand(argc, argv);
    try {
        if (argc < 2) { usage(); return 1; }
        const std::string cmd = argv[1];
        if (cmd == "demo") return cmdDemo();
        if (cmd == "align") return cmdAlign(argc, argv);
        if (cmd == "generate") return cmdGenerate(argc, argv);
        if (cmd == "kmers") return cmdKmers(argc, argv);
        if (cmd == "bench") return cmdBench(argc > 2 && std::string(argv[2]) == "quick");
        usage();
        return 1;
    } catch (const std::exception& e) {
        std::cerr << "error: " << e.what() << '\n';
        return 2;
    }
}
