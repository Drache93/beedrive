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

  static NOT_ADMIN(msg) {
    return new BeedriveError(msg, 'NOT_ADMIN', BeedriveError.NOT_ADMIN)
  }

  static LAST_ADMIN(msg) {
    return new BeedriveError(msg, 'LAST_ADMIN', BeedriveError.LAST_ADMIN)
  }

  static INLINE_TOO_LARGE(msg) {
    return new BeedriveError(msg, 'INLINE_TOO_LARGE', BeedriveError.INLINE_TOO_LARGE)
  }

  static UNSUPPORTED(msg) {
    return new BeedriveError(msg, 'UNSUPPORTED', BeedriveError.UNSUPPORTED)
  }
}
