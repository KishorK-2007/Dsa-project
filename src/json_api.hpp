#pragma once

namespace dna {
// Handles `dna_align json <command> ...`. Always writes one JSON object to stdout;
// on failure it is {"error": "..."} and the exit code is non-zero.
int runJsonCommand(int argc, char** argv);
}  // namespace dna
