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
