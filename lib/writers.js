const b4a = require('b4a')

async function isAdmin(tx, key) {
  const writer = await tx.get('@beedrive/writers', { key })
  return writer !== null && writer.admin
}

// the writers collection is small, one record per device
async function otherAdmin(db, key) {
  for await (const writer of db.find('@beedrive/writers')) {
    if (writer.admin && !b4a.equals(writer.key, key)) return true
  }

  return false
}

module.exports = { isAdmin, otherAdmin }
