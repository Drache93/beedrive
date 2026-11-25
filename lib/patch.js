const { isJSON } = require('./valid.js')

// edits on inline files, applied in apply, so they are a pure function of the file and the
// edits. An edit whose anchor or parent is gone is dropped, the rest still apply

const BLOCK_ID = /^\^[A-Za-z0-9-]+$/

// on the wire an edit is { anchor, after, path, set, remove }: set cannot be null there, since
// an optional empty string encodes as null, so remove says delete. A JSON set is JSON text
function toWire(edit) {
  if (edit.path !== undefined) {
    const remove = edit.set === null
    return { path: edit.path, set: remove ? null : JSON.stringify(edit.set), remove }
  }

  if (edit.after !== undefined) return { anchor: edit.after, after: true, set: edit.set }
  return { anchor: edit.anchor, after: false, set: edit.set, remove: edit.set === null }
}

function isTextEdit({ anchor, after, path, set, remove }) {
  if (!anchor || path) return false
  if (after && remove) return false
  return set === null || !set.includes('\n')
}

function isJsonEdit({ anchor, after, path, set, remove }) {
  if (anchor || after || !path || path[0] !== '/') return false
  return remove ? set === null : set !== null && isJSON(set)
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

// edits address object keys by JSON Pointer and never array positions, so an edit whose path
// runs through an array, or whose parent is gone, is dropped. Returns null when none applied
function patchJson(text, edits) {
  const root = JSON.parse(text)
  let changed = false

  for (const { path, set, remove } of edits) {
    const segments = path.slice(1).split('/').map(unescape)
    const last = segments.pop()

    let parent = root
    for (const segment of segments) parent = isObject(parent) ? own(parent, segment) : undefined
    if (!isObject(parent)) continue

    if (remove) {
      if (!Object.hasOwn(parent, last)) continue
      delete parent[last]
    } else {
      // defined, not assigned, so a key like __proto__ is a plain key
      Object.defineProperty(parent, last, {
        value: JSON.parse(set),
        enumerable: true,
        writable: true,
        configurable: true
      })
    }

    changed = true
  }

  return changed ? JSON.stringify(root) : null
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function own(object, key) {
  return Object.hasOwn(object, key) ? object[key] : undefined
}

function unescape(segment) {
  return segment.replaceAll('~1', '/').replaceAll('~0', '~')
}

module.exports = { toWire, isTextEdit, isJsonEdit, patchText, patchJson }
