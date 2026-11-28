CXX      ?= clang++
CXXFLAGS ?= -std=c++17 -O2 -Wall -Wextra -pedantic
CPPFLAGS += -Iinclude -Isrc

BIN := build/dna_align
TEST := build/tests
HEADERS := $(wildcard include/dna/*.hpp) src/benchmark.hpp

all: $(BIN) $(TEST)

$(BIN): src/main.cpp src/alignment.cpp src/benchmark.cpp src/json_api.cpp $(HEADERS) src/json.hpp src/json_api.hpp | build
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) src/main.cpp src/alignment.cpp src/benchmark.cpp src/json_api.cpp -o $@

$(TEST): tests/tests.cpp src/alignment.cpp $(HEADERS) | build
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) -fsanitize=address,undefined tests/tests.cpp src/alignment.cpp -o $@

build:
	mkdir -p build

test: $(TEST)
	./$(TEST)

demo: $(BIN)
	./$(BIN) demo

bench: $(BIN)
	./$(BIN) bench

clean:
	rm -rf build

.PHONY: all test demo bench clean

ui: $(BIN)
	python3 ui/server.py

.PHONY: ui

# Static website for GitHub Pages: the C++ engine compiled to WebAssembly plus the UI.
# Requires Emscripten (em++). Output goes to docs/, which Pages serves from the main branch.
WEB := docs
EMFLAGS := -std=c++17 -O3 -fexceptions -Iinclude -Isrc \
	-sMODULARIZE=1 -sEXPORT_NAME=createEngine -sENVIRONMENT=worker \
	-sALLOW_MEMORY_GROWTH=1 -sMAXIMUM_MEMORY=4GB -sINVOKE_RUN=0 -sEXIT_RUNTIME=0 \
	-sFORCE_FILESYSTEM=1 -sEXPORTED_RUNTIME_METHODS=callMain,FS

web: src/main.cpp src/alignment.cpp src/benchmark.cpp src/json_api.cpp $(HEADERS) src/json.hpp src/json_api.hpp ui/static/*
	mkdir -p $(WEB)
	em++ $(EMFLAGS) src/main.cpp src/alignment.cpp src/benchmark.cpp src/json_api.cpp -o $(WEB)/engine.js
	cp ui/static/index.html ui/static/style.css ui/static/app.js ui/static/engine-worker.js $(WEB)/
	touch $(WEB)/.nojekyll

.PHONY: web
