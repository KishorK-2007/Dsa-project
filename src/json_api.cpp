// Machine-readable CLI used by the web UI (ui/server.py).
#include "json_api.hpp"

#include <chrono>
#include <fstream>
#include <iostream>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>

#include "benchmark.hpp"
#include "dna/alignment.hpp"
#include "dna/dna_array.hpp"
#include "dna/dna_linked_list.hpp"
#include "dna/dna_utils.hpp"
#include "dna/kmer_table.hpp"
#include "json.hpp"

namespace dna {

namespace {

using Clock = std::chrono::steady_clock;

double usSince(Clock::time_point t0) {
    return std::chrono::duration<double, std::micro>(Clock::now() - t0).count();
}

void jsonAlign(int argc, char** argv) {
    if (argc < 5) throw std::invalid_argument("usage: json align <A> <B> [--band W] [--max-band W] [--k K]");
    std::size_t band = 32, maxBand = 1024;
    unsigned k = 12;
    for (int i = 5; i + 1 < argc; i += 2) {
        const std::string opt = argv[i];
        const unsigned long v = std::stoul(argv[i + 1]);
        if (opt == "--band") band = v;
        else if (opt == "--max-band") maxBand = v;
        else if (opt == "--k") k = static_cast<unsigned>(v);
        else throw std::invalid_argument("unknown option " + opt);
    }
    const std::string a = readSequenceFile(argv[3]);
    const std::string b = readSequenceFile(argv[4]);
    if (a.empty() || b.empty()) throw std::invalid_argument("both sequences must be non-empty");

    const auto t0 = Clock::now();
    const AlignmentResult r = adaptiveAlign(a, b, Scoring{}, band, maxBand);
    const double ms = usSince(t0) / 1000.0;

    KmerTable ka(k), kb(k);
    ka.addSequence(a);
    kb.addSequence(b);

    std::cout << "{\"n\":" << a.size() << ",\"m\":" << b.size() << ",\"score\":" << r.score
              << ",\"length\":" << r.length() << ",\"matches\":" << r.matches
              << ",\"mismatches\":" << r.mismatches << ",\"gaps\":" << r.gaps
              << ",\"identity\":" << json::num(r.identity()) << ",\"band\":" << r.band
              << ",\"proven\":" << json::boolean(r.provablyOptimal) << ",\"cells\":" << r.dpCells
              << ",\"tracebackBytes\":" << r.tracebackBytes << ",\"ms\":" << json::num(ms)
              << ",\"k\":" << k << ",\"jaccard\":" << json::num(ka.jaccard(kb))
              << ",\"alignedA\":" << json::str(r.alignedA) << ",\"alignedB\":" << json::str(r.alignedB)
              << "}\n";
}

void jsonKmers(int argc, char** argv) {
    if (argc < 6) throw std::invalid_argument("usage: json kmers <file> <k> <top>");
    const std::string s = readSequenceFile(argv[3]);
    KmerTable km(static_cast<unsigned>(std::stoul(argv[4])));
    const auto t0 = Clock::now();
    km.addSequence(s);
    const double ms = usSince(t0) / 1000.0;
    const auto top = km.mostFrequent(std::stoul(argv[5]));
    std::cout << "{\"length\":" << s.size() << ",\"k\":" << km.k() << ",\"total\":" << km.total()
              << ",\"distinct\":" << km.distinct() << ",\"memoryBytes\":" << km.memoryBytesEstimate()
              << ",\"ms\":" << json::num(ms) << ",\"top\":[";
    for (std::size_t i = 0; i < top.size(); ++i)
        std::cout << (i ? "," : "") << "{\"kmer\":" << json::str(top[i].first) << ",\"count\":" << top[i].second << '}';
    std::cout << "]}\n";
}

std::string positionsList(const std::vector<std::size_t>& v) {
    std::ostringstream os;
    os << v.size() << " match" << (v.size() == 1 ? "" : "es");
    if (!v.empty()) {
        os << " at ";
        for (std::size_t i = 0; i < v.size() && i < 8; ++i) os << (i ? ", " : "") << v[i];
        if (v.size() > 8) os << ", ...";
    }
    return os.str();
}

// Applies one script line to a structure, returning a human-readable result.
template <class Seq>
std::string applyOp(Seq& s, const std::string& op, std::istringstream& args) {
    auto need = [&](auto& value, const char* what) {
        if (!(args >> value)) throw std::invalid_argument(std::string("missing ") + what);
    };
    if (op == "insert") {
        std::size_t pos; std::string frag;
        need(pos, "position"); need(frag, "fragment");
        s.insert(pos, frag);
        return "length " + std::to_string(s.size());
    }
    if (op == "erase") {
        std::size_t pos, len;
        need(pos, "position"); need(len, "length");
        s.erase(pos, len);
        return "length " + std::to_string(s.size());
    }
    if (op == "find") {
        std::string p; std::size_t from = 0;
        need(p, "pattern");
        args >> from;
        const long long r = s.find(p, from);
        return r < 0 ? "not found" : "index " + std::to_string(r);
    }
    if (op == "findall") {
        std::string p;
        need(p, "pattern");
        return positionsList(s.findAll(p));
    }
    if (op == "at") {
        std::size_t pos;
        need(pos, "position");
        return std::string(1, s.at(pos));
    }
    if (op == "set") {
        std::size_t pos; char b;
        need(pos, "position"); need(b, "base");
        s.set(pos, b);
        return "ok";
    }
    throw std::invalid_argument("unknown operation '" + op + "'");
}

template <class Seq>
void runOp(Seq& s, const std::string& line, std::string& result, double& us, bool& ok) {
    std::istringstream in(line);
    std::string op;
    in >> op;
    const auto t0 = Clock::now();
    try {
        result = applyOp(s, op, in);
        ok = true;
    } catch (const std::out_of_range&) {
        result = "position out of range (length " + std::to_string(s.size()) + ")";
        ok = false;
    } catch (const std::exception& e) {
        result = e.what();
        ok = false;
    }
    us = usSince(t0);
}

void jsonOps(int argc, char** argv) {
    if (argc < 5) throw std::invalid_argument("usage: json ops <sequenceFile> <scriptFile>");
    const std::string seq = readSequenceFile(argv[3]);
    std::ifstream script(argv[4]);
    if (!script) throw std::runtime_error("cannot open script");

    DnaArray arr(seq);
    DnaLinkedList list(seq);
    std::cout << "{\"initialLength\":" << seq.size() << ",\"steps\":[";
    std::string line;
    bool first = true;
    while (std::getline(script, line)) {
        const auto start = line.find_first_not_of(" \t\r");
        if (start == std::string::npos || line[start] == '#') continue;
        line = line.substr(start);
        while (!line.empty() && (line.back() == '\r' || line.back() == ' ')) line.pop_back();
        std::string ra, rl;
        double ua, ul;
        bool oka, okl;
        runOp(arr, line, ra, ua, oka);
        runOp(list, line, rl, ul, okl);
        std::cout << (first ? "" : ",") << "{\"op\":" << json::str(line)
                  << ",\"array\":{\"result\":" << json::str(ra) << ",\"us\":" << json::num(ua)
                  << ",\"ok\":" << json::boolean(oka) << "},\"list\":{\"result\":" << json::str(rl)
                  << ",\"us\":" << json::num(ul) << ",\"ok\":" << json::boolean(okl) << "}}";
        first = false;
    }
    const std::string as = arr.str();
    const std::string preview = as.substr(0, 2000);
    std::cout << "],\"finalLength\":" << arr.size() << ",\"listLength\":" << list.size()
              << ",\"identical\":" << json::boolean(as == list.str())
              << ",\"preview\":" << json::str(preview) << ",\"truncated\":" << json::boolean(as.size() > preview.size())
              << ",\"arrayMemoryBytes\":" << arr.memoryBytes() << ",\"listMemoryBytes\":" << list.memoryBytes()
              << "}\n";
}

}  // namespace

int runJsonCommand(int argc, char** argv) {
    try {
        if (argc < 3) throw std::invalid_argument("usage: json <align|kmers|ops|bench> ...");
        const std::string cmd = argv[2];
        if (cmd == "align") jsonAlign(argc, argv);
        else if (cmd == "kmers") jsonKmers(argc, argv);
        else if (cmd == "ops") jsonOps(argc, argv);
        else if (cmd == "bench") printJson(std::cout, runFullBenchmark(argc > 3 && std::string(argv[3]) == "quick"));
        else throw std::invalid_argument("unknown json command '" + cmd + "'");
        std::cout.flush();
        return 0;
    } catch (const std::exception& e) {
        std::cout << "{\"error\":" << json::str(e.what()) << "}\n";
        std::cout.flush();
        return 2;
    }
}

}  // namespace dna
