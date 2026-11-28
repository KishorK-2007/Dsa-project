#include "dna/alignment.hpp"

#include <algorithm>
#include <climits>
#include <cstdint>
#include <sstream>
#include <stdexcept>
#include <vector>

namespace dna {

namespace {
constexpr long long NEG = LLONG_MIN / 4;
enum : std::uint8_t { NONE = 0, DIAG = 1, UP = 2, LEFT = 3 };  // UP consumes a, LEFT consumes b
}  // namespace

long long globalScoreLinearSpace(std::string_view a, std::string_view b, const Scoring& sc) {
    const std::size_t m = b.size();
    std::vector<long long> prev(m + 1), cur(m + 1);
    for (std::size_t j = 0; j <= m; ++j) prev[j] = static_cast<long long>(j) * sc.gap;
    for (std::size_t i = 1; i <= a.size(); ++i) {
        cur[0] = static_cast<long long>(i) * sc.gap;
        for (std::size_t j = 1; j <= m; ++j) {
            const long long d = prev[j - 1] + (a[i - 1] == b[j - 1] ? sc.match : sc.mismatch);
            cur[j] = std::max({d, prev[j] + sc.gap, cur[j - 1] + sc.gap});
        }
        std::swap(prev, cur);
    }
    return prev[m];
}

bool bandIsProvablyOptimal(std::size_t n, std::size_t m, const Scoring& sc, std::size_t band,
                           long long score) {
    const long long N = static_cast<long long>(n), M = static_cast<long long>(m);
    const long long diff = M - N, w = static_cast<long long>(band);
    const long long lo = std::min(0LL, diff) - w, hi = std::max(0LL, diff) + w;
    if (lo <= -N && hi >= M) return true;  // band covers the whole matrix
    // A path that leaves the band touches diagonal hi+1 or lo-1, so it has at least
    // gmin = |m-n| + 2(w+1) gap columns, and therefore at most (n+m-gmin)/2 aligned
    // pairs. With gap < 0 and match > 0 its score is at most `bound`.
    const long long gmin = std::llabs(diff) + 2 * (w + 1);
    if (gmin > N + M) return true;
    if (sc.gap >= 0 || sc.match <= 0) return false;  // bound argument needs these
    const long long bestPair = std::max(sc.match, sc.mismatch);
    const long long bound = ((N + M - gmin) / 2) * bestPair + gmin * sc.gap;
    return score >= bound;
}

AlignmentResult bandedGlobalAlign(std::string_view a, std::string_view b, const Scoring& sc,
                                  std::size_t band) {
    const std::size_t n = a.size(), m = b.size();
    const long long diff = static_cast<long long>(m) - static_cast<long long>(n);
    const long long w = static_cast<long long>(band);
    // Cell (i, j) is stored at offset k = j - i - lo, valid when lo <= j - i <= hi.
    const long long lo = std::min(0LL, diff) - w;
    const long long hi = std::max(0LL, diff) + w;
    const std::size_t W = static_cast<std::size_t>(hi - lo + 1);

    std::vector<long long> prev(W, NEG), cur(W, NEG);
    std::vector<std::uint8_t> tb((n + 1) * W, NONE);
    std::size_t cells = 0;

    for (std::size_t k = 0; k < W; ++k) {  // row 0
        const long long j = lo + static_cast<long long>(k);
        if (j < 0 || j > static_cast<long long>(m)) continue;
        prev[k] = j * sc.gap;
        tb[k] = j > 0 ? LEFT : NONE;
    }

    for (std::size_t i = 1; i <= n; ++i) {
        std::fill(cur.begin(), cur.end(), NEG);
        std::uint8_t* row = &tb[i * W];
        const long long kStart = std::max(0LL, -(static_cast<long long>(i) + lo));
        for (long long kk = kStart; kk < static_cast<long long>(W); ++kk) {
            const std::size_t k = static_cast<std::size_t>(kk);
            const long long j = static_cast<long long>(i) + lo + kk;
            if (j > static_cast<long long>(m)) break;
            ++cells;
            long long best;
            std::uint8_t dir;
            if (j == 0) {
                best = static_cast<long long>(i) * sc.gap;
                dir = UP;
            } else {
                best = NEG;
                dir = NONE;
                if (prev[k] > NEG) {  // (i-1, j-1) has the same offset
                    best = prev[k] + (a[i - 1] == b[static_cast<std::size_t>(j) - 1] ? sc.match : sc.mismatch);
                    dir = DIAG;
                }
                if (k + 1 < W && prev[k + 1] > NEG && prev[k + 1] + sc.gap > best) {  // (i-1, j)
                    best = prev[k + 1] + sc.gap;
                    dir = UP;
                }
                if (k > 0 && cur[k - 1] > NEG && cur[k - 1] + sc.gap > best) {  // (i, j-1)
                    best = cur[k - 1] + sc.gap;
                    dir = LEFT;
                }
            }
            cur[k] = best;
            row[k] = dir;
        }
        std::swap(prev, cur);
    }

    AlignmentResult r;
    r.band = band;
    r.dpCells = cells;
    r.tracebackBytes = tb.size();
    r.score = prev[static_cast<std::size_t>(diff - lo)];

    std::size_t i = n, j = m;
    r.alignedA.reserve(n + m / 8 + 16);
    r.alignedB.reserve(n + m / 8 + 16);
    while (i > 0 || j > 0) {
        const std::size_t k = static_cast<std::size_t>(static_cast<long long>(j) - static_cast<long long>(i) - lo);
        switch (tb[i * W + k]) {
            case DIAG:
                r.alignedA.push_back(a[i - 1]);
                r.alignedB.push_back(b[j - 1]);
                (a[i - 1] == b[j - 1] ? r.matches : r.mismatches)++;
                --i; --j;
                break;
            case UP:
                r.alignedA.push_back(a[i - 1]);
                r.alignedB.push_back('-');
                ++r.gaps; --i;
                break;
            case LEFT:
                r.alignedA.push_back('-');
                r.alignedB.push_back(b[j - 1]);
                ++r.gaps; --j;
                break;
            default:
                throw std::logic_error("traceback left the band");
        }
    }
    std::reverse(r.alignedA.begin(), r.alignedA.end());
    std::reverse(r.alignedB.begin(), r.alignedB.end());
    r.provablyOptimal = bandIsProvablyOptimal(n, m, sc, band, r.score);
    return r;
}

AlignmentResult adaptiveAlign(std::string_view a, std::string_view b, const Scoring& sc,
                              std::size_t initialBand, std::size_t maxBand,
                              std::size_t maxTracebackBytes) {
    const std::size_t n = a.size(), m = b.size();
    std::size_t band = std::max<std::size_t>(1, std::min(initialBand, maxBand));
    const std::size_t lenDiff = n > m ? n - m : m - n;
    for (;;) {
        const std::size_t W = lenDiff + 2 * band + 1;
        if ((n + 1) > maxTracebackBytes / W)
            throw std::length_error("alignment band needs more memory than allowed");
        AlignmentResult r = bandedGlobalAlign(a, b, sc, band);
        const bool coversAll = band >= std::max(n, m);
        if (r.provablyOptimal || coversAll || band >= maxBand) return r;
        band = std::min(band * 2, maxBand);
    }
}

std::string formatAlignment(const AlignmentResult& r, std::size_t width, std::size_t maxColumns) {
    std::ostringstream os;
    const std::size_t L = std::min(r.length(), maxColumns);
    std::size_t posA = 0, posB = 0;
    for (std::size_t s = 0; s < L; s += width) {
        const std::size_t e = std::min(L, s + width);
        std::string mid;
        std::size_t startA = posA + 1, startB = posB + 1;
        for (std::size_t c = s; c < e; ++c) {
            const char x = r.alignedA[c], y = r.alignedB[c];
            mid.push_back(x == '-' || y == '-' ? ' ' : (x == y ? '|' : '.'));
            posA += x != '-';
            posB += y != '-';
        }
        os << "A " << std::string(8 - std::min<std::size_t>(8, std::to_string(startA).size()), ' ')
           << startA << ' ' << r.alignedA.substr(s, e - s) << ' ' << posA << '\n'
           << "           " << mid << '\n'
           << "B " << std::string(8 - std::min<std::size_t>(8, std::to_string(startB).size()), ' ')
           << startB << ' ' << r.alignedB.substr(s, e - s) << ' ' << posB << "\n\n";
    }
    if (L < r.length()) os << "... (" << r.length() - L << " more columns)\n";
    return os.str();
}

}  // namespace dna
