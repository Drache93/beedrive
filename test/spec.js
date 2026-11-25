const test = require('brittle')
const tmp = require('test-tmp')
const b4a = require('b4a')
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')

const RELEASE = 'v0.1.4'
const ROOT = path.join(__dirname, '..')
const SPEC = path.join(ROOT, 'spec')
const DEFINITIONS = ['hyperschema/schema.json', 'hyperdb/db.json', 'hyperdispatch/dispatch.json']

test('committed spec is what build.js generates', async (t) => {
  const dir = await tmp(t)
  fs.cpSync(SPEC, path.join(dir, 'spec'), { recursive: true })

  execFileSync(process.execPath, [path.join(ROOT, 'build.js')], { cwd: dir })

  t.alike(changed(SPEC, path.join(dir, 'spec')), [])
})

test('every collection has a versionField', (t) => {
  const db = JSON.parse(fs.readFileSync(path.join(SPEC, 'hyperdb/db.json')))

  for (const entry of db.schema) {
    if (entry.type === 1) t.ok(entry.versionField, entry.name)
  }
})

// format 1 reshapes the collections and ops, so it is not an append on v0.1.4. The check
// moves to the first format 1 release once that is tagged (PLAN.md, Schemas)
test.skip(`spec only appends to ${RELEASE}`, (t) => {
  for (const file of DEFINITIONS) {
    const released = JSON.parse(
      execFileSync('git', ['show', `${RELEASE}:spec/${file}`], { cwd: ROOT })
    )
    const current = JSON.parse(fs.readFileSync(path.join(SPEC, file)))

    t.alike(breaks(released, current), [], file)

    const ids = current.schema.filter((entry) => 'id' in entry).map((entry) => entry.id)
    t.is(new Set(ids).size, ids.length, `${file} ids are unique`)
  }
})

function changed(a, b) {
  const files = new Set([...list(a), ...list(b)])
  return [...files].filter((file) => !b4a.equals(read(a, file), read(b, file)))
}

function list(dir) {
  return fs
    .readdirSync(dir, { recursive: true })
    .filter((file) => fs.statSync(path.join(dir, file)).isFile())
}

function read(dir, file) {
  const full = path.join(dir, file)
  return fs.existsSync(full) ? fs.readFileSync(full) : b4a.alloc(0)
}

// every released value is still there, unchanged, at the same position; arrays
// may only grow at the end, versions only go up, and a struct may gain flags
function breaks(released, current, at = '') {
  if (Array.isArray(released)) {
    if (!Array.isArray(current) || current.length < released.length) return [at]
    return released.flatMap((value, i) => breaks(value, current[i], `${at}[${i}]`))
  }

  if (released !== null && typeof released === 'object') {
    if (current === null || typeof current !== 'object') return [at]
    return Object.keys(released).flatMap((key) => {
      if (key === 'version' && current.version >= released.version) return []
      if (key === 'flagsPosition' && released.flagsPosition === -1) return []
      return breaks(released[key], current[key], `${at}.${key}`)
    })
  }

  return released === current ? [] : [at]
}
