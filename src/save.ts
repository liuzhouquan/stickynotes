// Serialize commits so an older delayed write cannot overwrite a newer one.
export class Saver {
  private delay?: number
  private max?: number
  private revision = 0
  private committed = 0
  private queue = Promise.resolve()
  constructor(
    private write: () => Promise<void>,
    private error: (e: unknown) => void,
  ) {}
  change() {
    this.revision++
    clearTimeout(this.delay)
    const save = () => this.flush().catch(this.error)
    this.delay = window.setTimeout(save, 300)
    this.max ??= window.setTimeout(save, 1600)
  }
  flush() {
    clearTimeout(this.delay)
    clearTimeout(this.max)
    this.max = undefined
    const save = async () => {
      while (this.committed !== this.revision) {
        const target = this.revision
        await this.write()
        this.committed = target
      }
    }
    this.queue = this.queue.then(save, save)
    return this.queue
  }
}
