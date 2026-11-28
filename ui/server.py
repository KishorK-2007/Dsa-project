#!/usr/bin/env python3
"""Local web UI for the DNA Sequence Alignment System.

Serves ui/static/ and exposes a small JSON API that runs the compiled C++
program (build/dna_align) in `json` mode, so every result shown in the browser
comes from the C++ implementation. Python standard library only.

    ./start.sh                     # builds if needed, picks a free port, opens the browser
    python3 ui/server.py [--port 8000] [--host 127.0.0.1] [--no-browser]
"""

import argparse
import glob
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import webbrowser
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STATIC = os.path.join(ROOT, "ui", "static")
BINARY = os.environ.get("DNA_ALIGN_BIN", os.path.join(ROOT, "build", "dna_align"))

MAX_BODY = 8 * 1024 * 1024          # bytes per request
MAX_SEQ = 1_000_000                 # bases per sequence
TIMEOUT = {"align": 180, "kmers": 60, "ops": 60, "bench": 300, "generate": 60}
VALID_SEQ = re.compile(r"^[ACGTNacgtn]*$")

BUILD_STATE = {"ok": False, "message": "not built"}


def log(msg):
    print(msg, flush=True)


# ---------------------------------------------------------------- build

def sources_newer_than_binary():
    if not os.path.exists(BINARY):
        return True
    built = os.path.getmtime(BINARY)
    patterns = ["src/*.cpp", "src/*.hpp", "include/dna/*.hpp", "Makefile"]
    return any(os.path.getmtime(p) > built
               for pat in patterns for p in glob.glob(os.path.join(ROOT, pat)))


def ensure_binary():
    """Builds build/dna_align with make when it is missing or out of date."""
    if "DNA_ALIGN_BIN" in os.environ:
        BUILD_STATE.update(ok=os.path.exists(BINARY),
                           message="ok" if os.path.exists(BINARY) else f"{BINARY} not found")
        return BUILD_STATE["ok"]
    if not sources_newer_than_binary():
        BUILD_STATE.update(ok=True, message="ok")
        return True
    if not shutil.which("make") or not (shutil.which("clang++") or shutil.which("g++")):
        BUILD_STATE.update(ok=False, message="A C++ compiler and make are required. On macOS run: xcode-select --install")
        return False
    log("Building the C++ engine (make)…")
    proc = subprocess.run(["make", "build/dna_align"], cwd=ROOT, capture_output=True, text=True)
    if proc.returncode != 0:
        tail = (proc.stderr or proc.stdout).strip().splitlines()[-8:]
        BUILD_STATE.update(ok=False, message="Build failed:\n" + "\n".join(tail))
        log(BUILD_STATE["message"])
        return False
    BUILD_STATE.update(ok=True, message="ok")
    log("Build complete.")
    return True


# ---------------------------------------------------------------- helpers

class ApiError(Exception):
    def __init__(self, message, status=HTTPStatus.BAD_REQUEST):
        super().__init__(message)
        self.status = status


def clean_sequence(raw, name):
    """Accepts raw text or FASTA; returns the bases with headers/whitespace removed."""
    if not isinstance(raw, str):
        raise ApiError(f"{name} must be a string")
    lines = [ln for ln in raw.splitlines() if not ln.startswith((">", ";"))]
    seq = re.sub(r"\s+", "", "".join(lines))
    if not VALID_SEQ.match(seq):
        bad = sorted(set(re.sub(r"[ACGTNacgtn]", "", seq)))[:5]
        raise ApiError(f"{name} contains invalid characters: {' '.join(bad)} (allowed: A C G T N)")
    if len(seq) > MAX_SEQ:
        raise ApiError(f"{name} is {len(seq):,} bases; the limit is {MAX_SEQ:,}")
    return seq


def int_param(body, key, default, lo, hi):
    value = body.get(key, default)
    try:
        value = int(value)
    except (TypeError, ValueError):
        raise ApiError(f"{key} must be an integer")
    if not lo <= value <= hi:
        raise ApiError(f"{key} must be between {lo} and {hi}")
    return value


def require_engine():
    if not BUILD_STATE["ok"] and not ensure_binary():
        raise ApiError(BUILD_STATE["message"], HTTPStatus.SERVICE_UNAVAILABLE)


def run_binary(args, timeout):
    require_engine()
    try:
        proc = subprocess.run([BINARY, *args], capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        raise ApiError(f"Computation exceeded {timeout} s", HTTPStatus.GATEWAY_TIMEOUT)
    out = proc.stdout.strip()
    try:
        data = json.loads(out) if out else {}
    except json.JSONDecodeError:
        data = {"error": (proc.stderr or out or "unexpected output").strip()[:500]}
    if proc.returncode != 0 or "error" in data:
        raise ApiError(data.get("error") or proc.stderr.strip() or "dna_align failed")
    return data


def write(tmp, name, content):
    path = os.path.join(tmp, name)
    with open(path, "w") as f:
        f.write(content)
    return path


# ---------------------------------------------------------------- endpoints

def api_align(body):
    a = clean_sequence(body.get("a", ""), "Sequence A")
    b = clean_sequence(body.get("b", ""), "Sequence B")
    if not a or not b:
        raise ApiError("Both sequences are required")
    band = int_param(body, "band", 32, 1, 4096)
    max_band = int_param(body, "maxBand", 1024, band, 4096)
    k = int_param(body, "k", 12, 1, 31)
    with tempfile.TemporaryDirectory() as tmp:
        return run_binary(["json", "align", write(tmp, "a.txt", a), write(tmp, "b.txt", b),
                           "--band", str(band), "--max-band", str(max_band), "--k", str(k)],
                          TIMEOUT["align"])


def api_kmers(body):
    seq = clean_sequence(body.get("seq", ""), "Sequence")
    if not seq:
        raise ApiError("A sequence is required")
    k = int_param(body, "k", 8, 1, 31)
    top = int_param(body, "top", 20, 1, 200)
    with tempfile.TemporaryDirectory() as tmp:
        return run_binary(["json", "kmers", write(tmp, "s.txt", seq), str(k), str(top)],
                          TIMEOUT["kmers"])


def api_ops(body):
    seq = clean_sequence(body.get("seq", ""), "Sequence")
    script = body.get("script", "")
    if not isinstance(script, str) or not script.strip():
        raise ApiError("Add at least one operation")
    if script.count("\n") > 500:
        raise ApiError("At most 500 operations per run")
    with tempfile.TemporaryDirectory() as tmp:
        return run_binary(["json", "ops", write(tmp, "s.txt", seq), write(tmp, "ops.txt", script)],
                          TIMEOUT["ops"])


def api_generate(body):
    n = int_param(body, "n", 10000, 1, MAX_SEQ)
    seed = int_param(body, "seed", 42, 0, 2**63 - 1)
    try:
        rate = float(body.get("rate", 0.03))
    except (TypeError, ValueError):
        raise ApiError("rate must be a number")
    if not 0 <= rate <= 1:
        raise ApiError("rate must be between 0 and 1")
    require_engine()
    with tempfile.TemporaryDirectory() as tmp:
        pa, pb = os.path.join(tmp, "a.fa"), os.path.join(tmp, "b.fa")
        proc = subprocess.run([BINARY, "generate", str(n), str(rate), pa, pb, str(seed)],
                              capture_output=True, text=True, timeout=TIMEOUT["generate"])
        if proc.returncode != 0:
            raise ApiError(proc.stderr.strip() or "generate failed")

        def read(p):
            with open(p) as f:
                return "".join(ln.strip() for ln in f if not ln.startswith(">"))
        return {"a": read(pa), "b": read(pb)}


def api_bench(query):
    quick = query.get("quick", ["1"])[0] != "0"
    return run_binary(["json", "bench"] + (["quick"] if quick else []), TIMEOUT["bench"])


POST_ROUTES = {"/api/align": api_align, "/api/kmers": api_kmers, "/api/ops": api_ops,
               "/api/generate": api_generate}


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=STATIC, **kwargs)

    def log_message(self, fmt, *args):
        if "/api/" in (args[0] if args else ""):
            sys.stderr.write("%s %s\n" % (self.log_date_time_string(), fmt % args))

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def send_json(self, status, payload):
        data = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def handle_api(self, fn, arg):
        try:
            self.send_json(HTTPStatus.OK, fn(arg))
        except ApiError as e:
            self.send_json(e.status, {"error": str(e)})
        except Exception as e:  # unexpected: report, keep serving
            self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": f"Server error: {e}"})

    def do_GET(self):
        url = urlparse(self.path)
        if url.path == "/api/bench":
            return self.handle_api(api_bench, parse_qs(url.query))
        if url.path == "/api/health":
            return self.send_json(HTTPStatus.OK, {"engine": BUILD_STATE["ok"], "message": BUILD_STATE["message"]})
        if url.path.startswith("/api/"):
            return self.send_json(HTTPStatus.NOT_FOUND, {"error": "Unknown endpoint"})
        return super().do_GET()

    def do_POST(self):
        fn = POST_ROUTES.get(urlparse(self.path).path)
        if fn is None:
            return self.send_json(HTTPStatus.NOT_FOUND, {"error": "Unknown endpoint"})
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if length > MAX_BODY:
            return self.send_json(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, {"error": "Request too large"})
        try:
            body = json.loads(self.rfile.read(length) or b"{}")
            if not isinstance(body, dict):
                raise ValueError
        except ValueError:
            return self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Body must be a JSON object"})
        self.handle_api(fn, body)


def bind(host, port, attempts=20):
    """Binds to `port`, or the next free port if it is taken."""
    last = None
    for p in range(port, port + attempts):
        try:
            return ThreadingHTTPServer((host, p), Handler), p
        except OSError as e:
            last = e
    raise SystemExit(f"No free port between {port} and {port + attempts - 1}: {last}")


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--no-browser", action="store_true", help="do not open a browser tab")
    args = parser.parse_args()

    if not ensure_binary():
        log("warning: " + BUILD_STATE["message"])
        log("The UI will start, but computations fail until the engine builds.")
    server, port = bind(args.host, args.port)
    url = f"http://{'localhost' if args.host in ('127.0.0.1', '0.0.0.0') else args.host}:{port}"
    log(f"\n  DNA Sequence Aligner is running at {url}\n  Press Ctrl+C to stop.\n")
    if not args.no_browser:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        log("\nStopped.")


if __name__ == "__main__":
    main()
