import { APPLICATION_ERROR_CODES, ApplicationError } from '../../core/errors.mts'

export class SearchCapacity {
  private readonly limit: number
  private active: number

  constructor(limit: number) {
    this.limit = limit
    this.active = 0
  }

  acquire() {
    if (this.active >= this.limit) {
      throw new ApplicationError(APPLICATION_ERROR_CODES.RESOURCE_EXHAUSTED, 'Too many concurrent searches')
    }
    this.active += 1
    let released = false
    return () => {
      if (released) return
      released = true
      this.active -= 1
    }
  }

  async run<T>(action: () => T | Promise<T>) {
    const release = this.acquire()
    try { return await action() }
    finally { release() }
  }
}
