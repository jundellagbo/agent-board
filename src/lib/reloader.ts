export type Loaded<T> = { ok: true; value: T } | { ok: false; error: unknown };

/**
 * Loads whatever is selected now, and only ever shows that.
 *
 * Switching projects quickly left loads for earlier projects in flight, and the
 * last to land won: another project's cards on screen, which auto-run would
 * then claim. A load only reaches `apply` if nothing was selected since it
 * started (even re-selecting the same key starts a new generation), and
 * refreshes asked for while one is loading collapse into a single follow-up.
 */
export class Reloader<K, T> {
  private key: K;
  private generation = 0;
  private inFlight: Promise<void> | null = null;
  private again = false;
  private readonly load: (key: K) => Promise<T>;
  private readonly apply: (key: K, result: Loaded<T>) => void;

  constructor(
    initial: K,
    load: (key: K) => Promise<T>,
    apply: (key: K, result: Loaded<T>) => void,
  ) {
    this.key = initial;
    this.load = load;
    this.apply = apply;
  }

  select(key: K): Promise<void> {
    this.key = key;
    this.generation += 1;
    this.inFlight = null;
    this.again = false;
    return this.refresh();
  }

  refresh(): Promise<void> {
    if (this.inFlight) {
      this.again = true;
      return this.inFlight;
    }
    const generation = this.generation;
    const key = this.key;
    const running = (async () => {
      do {
        this.again = false;
        let result: Loaded<T>;
        try {
          result = { ok: true, value: await this.load(key) };
        } catch (error) {
          result = { ok: false, error };
        }
        if (generation !== this.generation) return;
        this.apply(key, result);
      } while (this.again && generation === this.generation);
    })();
    this.inFlight = running;
    return running.finally(() => {
      if (this.inFlight === running) this.inFlight = null;
    });
  }
}
