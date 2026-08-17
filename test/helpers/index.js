const Hyperswarm = require('hyperswarm')

exports.replicate = replicate
exports.sync = sync
exports.replicateAndSync = replicateAndSync
exports.swarm = swarm

function swarm(t, testnet, drive) {
  const node = new Hyperswarm({ bootstrap: testnet.bootstrap })

  node.on('connection', (conn) => drive.replicate(conn))
  t.teardown(() => node.destroy())

  return node
}

function replicate(...autos) {
  const teardowns = []

  while (autos.length > 1) {
    const a = autos.pop()
    for (let i = 0; i < autos.length; i++) {
      const b = autos[i]

      const s1 = a.replicate(true)
      const s2 = b.replicate(false)

      s1.pipe(s2).pipe(s1)

      s1.on('error', console.error)
      s2.on('error', console.error)

      teardowns.push(async () => {
        s1.destroy()
        s2.destroy()
        await Promise.all([
          new Promise((resolve) => s1.once('close', resolve)),
          new Promise((resolve) => s2.once('close', resolve))
        ])
      })
    }
  }

  return async () => {
    for (const teardown of teardowns) await teardown()
  }
}

async function sync(...autos) {
  const scale = [10, 10, 20, 30, 40, 50]

  while (true) {
    if (await check()) {
      for (const a of autos) await a.flush()
      if (await check()) {
        return
      }
    }
    await new Promise((resolve) => setTimeout(resolve, scale.shift() || 100))
  }

  async function check() {
    for (const a of autos) {
      await a.updated()

      for (const b of autos) {
        if (a === b) continue

        await b.updated()

        const info = await b.system.get(a.local.key)
        const length = info ? info.length : 0

        if (length !== a.local.length) {
          return false
        }
      }
    }

    return true
  }
}

async function replicateAndSync(...autos) {
  const done = replicate(...autos)
  await sync(...autos)
  await done()
}
