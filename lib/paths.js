const unixPathResolve = require('unix-path-resolve')

function std(name, removeSlash) {
  name = unixPathResolve('/', name)
  if (removeSlash && name.endsWith('/')) name = name.slice(0, -1)
  if (name === '/') throw new Error('Invalid filename: ' + name)
  return name
}

function prefixRange(name, prev = '/') {
  // '0' is binary +1 of /
  return { gt: name + prev, lt: name + '0' }
}

function keyRange(range) {
  if (!range) return {}

  const bounds = {}
  for (const bound of ['gt', 'gte', 'lt', 'lte']) {
    if (range[bound] !== undefined) bounds[bound] = { key: range[bound] }
  }

  return bounds
}

function toIgnoreFunction(ignore) {
  if (typeof ignore === 'function') return ignore

  const all = [].concat(ignore).map((e) => std(e, true))
  return (key) => all.some((path) => path === key || key.startsWith(path + '/'))
}

module.exports = { std, prefixRange, keyRange, toIgnoreFunction }
