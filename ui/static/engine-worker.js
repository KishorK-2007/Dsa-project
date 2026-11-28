/* Runs the C++ engine (compiled to WebAssembly by `make web`) in a background
   thread. Each request writes its input files into the in-memory file system,
   calls the program's main() with the same arguments as the command line, and
   returns what it printed. */
'use strict';

importScripts('engine.js');  // defines createEngine (Emscripten MODULARIZE output)

let stdout = [];
let stderr = [];
const ready = createEngine({
  print: (line) => stdout.push(line),
  printErr: (line) => stderr.push(line),
});

ready.then(
  () => postMessage({ type: 'ready' }),
  (e) => postMessage({ type: 'fatal', error: String((e && e.message) || e) }),
);

onmessage = async (event) => {
  const { id, args, files = {}, read = [] } = event.data;
  let M;
  try {
    M = await ready;
  } catch (e) {
    postMessage({ id, ok: false, error: 'The WebAssembly engine failed to load.' });
    return;
  }
  const created = [];
  try {
    for (const [name, content] of Object.entries(files)) {
      M.FS.writeFile(name, content);
      created.push(name);
    }
    stdout = [];
    stderr = [];
    let code = 0;
    try {
      code = M.callMain(args);
    } catch (e) {
      if (e && typeof e.status === 'number') code = e.status;  // ExitStatus
      else throw e;
    }
    const outFiles = {};
    for (const name of read) {
      outFiles[name] = M.FS.readFile(name, { encoding: 'utf8' });
      created.push(name);
    }
    postMessage({ id, ok: true, code, stdout: stdout.join('\n'), stderr: stderr.join('\n'), files: outFiles });
  } catch (e) {
    // An abort (for example running out of memory) leaves the module unusable;
    // the page restarts the worker when it sees `fatal`.
    postMessage({ id, ok: false, fatal: true, error: String((e && e.message) || e) });
  } finally {
    for (const name of created) {
      try { M.FS.unlink(name); } catch (_) { /* already gone */ }
    }
  }
};
