'use strict';

const { Duplex, Readable } = require('node:stream');
const tar = require('tar');

// Only bridge the stream calls used by pacote and node-gyp. File operations
// from Electron Builder and node-gyp already use tar 8's promise API.
function extract(options) {
  // A skipped entry must fail the download, even if other files were written.
  const extraction = { ...options, strict: true };
  if (options.file || options.input) return tar.extract(extraction);

  const sink = Duplex.from(async source => {
    // tar can stop at its end marker. Keep the source open to consume any
    // remaining bytes so the caller finishes verifying the entire download.
    const input = { [Symbol.asyncIterator]: () => ({ next: () => source.next() }) };
    await tar.extract({ ...extraction, input });
    for await (const _ of source) { /* drain trailing padding */ }
  });
  // pacote waits for 'end'. Only signal success once extraction has finished.
  sink.once('finish', () => sink.emit('end'));
  return sink;
}

function create(options, files) {
  // tar 8 otherwise skips a missing source and reports a successful archive.
  const result = tar.create({ strict: true, ...options }, files);
  return options.file ? result : Readable.fromWeb(result);
}

module.exports = { create, c: create, extract, x: extract };
