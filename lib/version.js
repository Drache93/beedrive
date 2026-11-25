// the versions of the shared format this build applies
const MIN_VERSION = 1
const MAX_VERSION = 1

// append-only: a feature keeps its id, and the version it arrived at, forever
const FEATURES = {
  FILES: { id: 1, version: 1 },
  WRITERS: { id: 2, version: 1 },
  UPGRADE: { id: 3, version: 1 },
  PATCH: { id: 4, version: 1 }
}

// the feature each op belongs to, so an op is only valid at a version that has it
const OPS = {
  '@beedrive/put': FEATURES.FILES,
  '@beedrive/del': FEATURES.FILES,
  '@beedrive/add-writer': FEATURES.WRITERS,
  '@beedrive/upgrade': FEATURES.UPGRADE,
  '@beedrive/migrate': FEATURES.UPGRADE,
  '@beedrive/remove-writer': FEATURES.WRITERS,
  '@beedrive/patch': FEATURES.PATCH
}

const ids = Object.values(FEATURES).map((feature) => feature.id)
if (new Set(ids).size !== ids.length) throw new Error('Feature ids must be unique')

function supports(version, feature) {
  return version >= feature.version
}

module.exports = { MIN_VERSION, MAX_VERSION, FEATURES, OPS, supports }
