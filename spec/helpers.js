// part of the format: index maps change only with a new index

// every blob an entry points at, so one seek answers whether anything still does
exports.blobRef = (record) =>
  record.blob ? [{ blobs: record.blobs, blockOffset: record.blob.blockOffset }] : []
