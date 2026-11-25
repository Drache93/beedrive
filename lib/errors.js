module.exports = class BeedriveError extends Error {
  constructor(msg, code, fn = BeedriveError) {
    super(`${code}: ${msg}`)

    this.code = code

    if (Error.captureStackTrace) {
      Error.captureStackTrace(this, fn)
    }
  }

  get name() {
    return 'BeedriveError'
  }

  static UPGRADE_NEEDED(msg) {
    return new BeedriveError(msg, 'UPGRADE_NEEDED', BeedriveError.UPGRADE_NEEDED)
  }

  static UNSUPPORTED(msg) {
    return new BeedriveError(msg, 'UNSUPPORTED', BeedriveError.UNSUPPORTED)
  }
}
