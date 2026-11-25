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

  static UNSUPPORTED(msg) {
    return new BeedriveError(msg, 'UNSUPPORTED', BeedriveError.UNSUPPORTED)
  }
}
