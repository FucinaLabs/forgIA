import pg from "pg";

type Slot = { key: string; pool: pg.Pool; busy: boolean; lastUse: number };
type Request = {
  key: string;
  create: () => pg.Pool;
  start: (slot: Slot) => void;
  reject: (reason: Error) => void;
};
type Callback = Parameters<pg.Pool["connect"]>[0];

// Pool.query also uses connect(callback). Every checkout must pass the same gate.
class ScopedPool extends pg.Pool {
  constructor(private checkout: () => Promise<pg.PoolClient>) {
    super();
  }
  override connect(): Promise<pg.PoolClient>;
  override connect(cb: Callback): void;
  override connect(cb?: Callback) {
    const pending = this.checkout();
    if (!cb) return pending;
    void pending.then(
      (client) => cb(undefined, client, client.release),
      (error) => cb(error, undefined, () => {}),
    );
  }
}

export class ConnectionBudget {
  private slots: Slot[] = [];
  private queue: Request[] = [];
  private usage = new Map<
    string,
    { checkouts: number; waitMs: number; heldMs: number; failures: number }
  >();
  private sample(key: string, failed: boolean, wait: number, held: number) {
    const row = this.usage.get(key) ?? {
      checkouts: 0,
      waitMs: 0,
      heldMs: 0,
      failures: 0,
    };
    if (failed) row.failures++;
    else row.checkouts++;
    row.waitMs += wait;
    row.heldMs += held;
    this.usage.set(key, row);
  }
  drainUsage() {
    const rows = Array.from(this.usage, ([key, usage]) => ({ key, ...usage }));
    this.usage.clear();
    return rows;
  }
  private closing = false;
  private retiring = 0;
  private rejected = 0;
  private waitMs = 0;
  constructor(
    private max: number,
    private timeout = 10000,
    private queueLimit = 256,
  ) {
    if (!Number.isSafeInteger(max) || max < 1 || max > 500)
      throw new Error("Invalid organization connection budget");
  }
  stats() {
    return {
      limit: this.max,
      connections: this.slots.reduce((n, s) => n + s.pool.totalCount, 0),
      busy: this.slots.filter((s) => s.busy).length,
      waiting: this.queue.length,
      rejected: this.rejected,
      waitMs: this.waitMs,
    };
  }
  scope(key: string, create: () => pg.Pool): pg.Pool {
    return new ScopedPool(async () => {
      const start = Date.now();
      try {
        return await this.acquire(key, create);
      } catch (error) {
        this.sample(key, true, Date.now() - start, 0);
        throw error;
      }
    });
  }
  private drain() {
    if (this.closing) return;
    while (this.queue.length) {
      const i = this.queue.findIndex(
        (req) =>
          this.slots.filter((s) => s.busy && s.key === req.key).length < 5,
      );
      if (i < 0) return;
      const req = this.queue[i]!;
      let slot = this.slots.find((s) => !s.busy && s.key === req.key);
      if (!slot && this.slots.length + this.retiring < this.max) {
        try {
          slot = { key: req.key, pool: req.create(), busy: false, lastUse: 0 };
          this.slots.push(slot);
        } catch (error) {
          this.queue.splice(i, 1);
          req.reject(
            error instanceof Error
              ? error
              : new Error("Database initialization failed"),
          );
          continue;
        }
      }
      if (!slot) {
        const idle = this.slots
          .filter((s) => !s.busy)
          .sort((a, b) => a.lastUse - b.lastUse)[0];
        if (idle && this.retiring < this.queue.length) void this.retire(idle);
        return;
      }
      this.queue.splice(i, 1);
      slot.busy = true;
      req.start(slot);
    }
  }
  private async retire(slot: Slot) {
    this.slots.splice(this.slots.indexOf(slot), 1);
    this.retiring++;
    try {
      await slot.pool.end();
    } finally {
      this.retiring--;
      this.drain();
    }
  }
  private async acquire(key: string, create: () => pg.Pool) {
    if (this.closing || this.queue.length >= this.queueLimit) {
      this.rejected++;
      throw new Error("Database queue unavailable");
    }
    const start = Date.now();
    const slot = await new Promise<Slot>((resolve, reject) => {
      const request: Request = {
        key,
        create,
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
        start: (s) => {
          clearTimeout(timer);
          resolve(s);
        },
      };
      const timer = setTimeout(() => {
        const idx = this.queue.indexOf(request);
        if (idx < 0) return;
        this.queue.splice(idx, 1);
        this.rejected++;
        reject(new Error("Database queue timeout"));
      }, this.timeout);
      this.queue.push(request);
      this.drain();
    });
    this.waitMs += Date.now() - start;
    const done = () => {
      slot.busy = false;
      slot.lastUse = Date.now();
      this.drain();
    };
    try {
      const client = await slot.pool.connect();
      const acquired = Date.now();
      const release = client.release.bind(client);
      client.release = (err) => {
        release(err);
        this.sample(key, false, acquired - start, Date.now() - acquired);
        done();
      };
      return client;
    } catch (error) {
      done();
      throw error;
    }
  }
  async evict(maxIdleMs: number) {
    const victims = this.slots.filter(
      (s) => !s.busy && s.lastUse <= Date.now() - maxIdleMs,
    );
    await Promise.all(victims.map((slot) => this.retire(slot)));
    return victims.length;
  }
  async close() {
    this.closing = true;
    for (const req of this.queue.splice(0))
      req.reject(new Error("Database closed"));
    await Promise.all(this.slots.map((s) => s.pool.end()));
  }
}
