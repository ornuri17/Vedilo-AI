import type { LedgerSnapshot, ModelUsage } from "./types.ts";

const empty = (): LedgerSnapshot => ({ calls: 0, replayed: 0, live: 0, misses: 0, failures: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 0 });

/** Calls, tokens and cost of a run. Replayed calls count, at the usage recorded with their cassette. */
export class Ledger {
  private state = empty();
  private attempts = 0;

  /** Attempts so far, failed ones included: a failed live call may still have cost money, so it counts against the cap. */
  get attempted(): number {
    return this.attempts;
  }

  reserve(): void {
    this.attempts += 1;
  }

  settle(source: "replay" | "record", usage: ModelUsage): void {
    this.state.calls += 1;
    if (source === "replay") this.state.replayed += 1;
    else this.state.live += 1;
    this.spend(usage);
  }

  /** Tokens and cost, also for a live call whose answer was rejected: it was paid for. */
  spend(usage: ModelUsage): void {
    this.state.inputTokens += usage.inputTokens;
    this.state.outputTokens += usage.outputTokens;
    this.state.cacheReadTokens += usage.cacheReadTokens;
    this.state.cacheCreationTokens += usage.cacheCreationTokens;
    this.state.costUsd += usage.costUsd;
  }

  /** A reserved call that produced no answer. */
  fail(): void {
    this.state.failures += 1;
  }

  /** A replay miss: nothing was asked, so it is not a call and does not count against the cap. */
  miss(): void {
    this.state.misses += 1;
  }

  snapshot(): LedgerSnapshot {
    return { ...this.state, costUsd: Number(this.state.costUsd.toFixed(6)) };
  }
}

export function addLedgers(...parts: LedgerSnapshot[]): LedgerSnapshot {
  const total = empty();
  for (const part of parts) for (const key of Object.keys(total) as (keyof LedgerSnapshot)[]) total[key] += part[key];
  total.costUsd = Number(total.costUsd.toFixed(6));
  return total;
}
