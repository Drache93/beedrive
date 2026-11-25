// line edits on inline text, applied in apply, so they are a pure function of the text and
// the edits. An edit whose anchor is gone is dropped, the rest still apply

const BLOCK_ID = /^\^[A-Za-z0-9-]+$/

// on the wire an edit is { anchor, after, set, remove }: set cannot be null there, since an
// optional empty string encodes as null, so remove says delete
function toWire(edit) {
  if (edit.after !== undefined) return { anchor: edit.after, after: true, set: edit.set }
  return { anchor: edit.anchor, after: false, set: edit.set, remove: edit.set === null }
}

function isTextEdit({ anchor, after, set, remove }) {
  if (!anchor) return false
  if (after && remove) return false
  return set === null || !set.includes('\n')
}

function patchText(text, edits) {
  const lines = text.split('\n')

  for (const { anchor, after, set, remove } of edits) {
    const i = findLine(lines, anchor)
    if (i === -1) continue

    if (after) lines.splice(i + 1, 0, set ?? '')
    else if (remove) lines.splice(i, 1)
    else lines[i] = set ?? ''
  }

  return lines.join('\n')
}

// a block id (^t7f2) matches the line it ends, anything else the first line equal to it
function findLine(lines, anchor) {
  if (BLOCK_ID.test(anchor)) {
    return lines.findIndex((line) => line === anchor || line.endsWith(' ' + anchor))
  }

  return lines.indexOf(anchor)
}

module.exports = { toWire, isTextEdit, patchText }
