# Test plan: API test suite stability under load

## Scope

- `services/api/vitest.config.ts` (projects `parallel` and `payout-totals`).
- `services/api/src/bootstrap/tests/crash-handlers.test.ts`.

The problem was random `Test timed out in 5000ms` failures in files that pass alone (import-aliases, contracts.cron, notice-store, crash-handlers, and DB-backed tests in agency search, meetings, messaging, jobs and proposals). There was also a follow-on failure: a crash-handlers test timed out during its dynamic import, and the import then finished after the test had ended and registered real `process` handlers.

## Configuration before the change

Neither project set any of these options, so vitest 5.1.0 defaults applied:

- `pool`: `forks`, with isolation on.
- `testTimeout`: 5000 ms. `hookTimeout`: 10000 ms.
- `maxWorkers`: available cores minus 1, which is 15 on the 16-core machine that was measured.
- `payout-totals` holds the serial integration files (`fileParallelism: false`, `groupOrder` 1). It runs after `parallel` (`groupOrder` 0).

## What was measured

Command: `pnpm --filter @onemarketplace/api exec vitest run --reporter=dot`, full suite, 228 files and 4611 tests. The machine had 16 logical cores, with Postgres, Redis and RabbitMQ running in local Docker.

| Configuration                                   | Runs | Duration (s)        | Result                                                                                                            |
| ----------------------------------------------- | ---- | ------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Defaults                                        | 2    | 148.1, 133.6        | 1 pass, 1 with 6 timeouts (agency permissions, agency search, contracts cancellation, messaging, jobs, proposals) |
| Timeouts raised                                 | 2    | 128.5, 128.7        | pass                                                                                                              |
| Timeouts raised, 8 workers                      | 2    | 138.8, 122.6        | pass                                                                                                              |
| Same, `pool: "threads"`                         | 2    | 136.3, 138.8        | pass, but no faster than forks, so reverted                                                                       |
| Final (timeouts, 8 workers, crash-handlers fix) | 3    | 124.8, 122.9, 128.4 | pass                                                                                                              |
| Final with `maxWorkers: "50%"` (8 here)         | 1    | 143.9               | pass                                                                                                              |

Imports take about 65% of the summed worker time. That share is added up across workers, so it is not wall-clock time. The slowest `payout-totals` test takes 1.19 s when it runs on its own.

## What changed and why

- `parallel`: `testTimeout` and `hookTimeout` are 20000 ms. The timeouts came from DB-backed tests and cold module imports waiting on a saturated CPU, not from hangs. A real hang still fails, after 20 s instead of 5 s, and the CI job's `timeout-minutes` still caps the whole run.
- `parallel`: `maxWorkers` is `"50%"`. That is 8 workers on a 16-core machine, which leaves the other half of the CPU for the Docker services, the vitest main process and the OS. On a 4-vCPU CI runner it is 2 workers instead of 3. A fixed number was rejected because it would raise the worker count on small CI runners. Wall time stayed the same as with 15 workers.
- `payout-totals`: `testTimeout` and `hookTimeout` are 10000 ms, about 8 times its slowest test. It runs alone after `parallel`, so it does not compete with that load.
- `pool: "threads"` brought no improvement, so it was not kept. `isolate: false` was not tried: test files rely on `vi.mock`, module-level state (outbox mode, the notification pusher) and `process` spies, so sharing modules between files would cause failures that depend on file order.
- `crash-handlers.test.ts`: the dynamic import moved into `beforeEach`, after `vi.resetModules()` and the `process.on` and `process.exit` spies. If the import is slow, the hook times out and the test never runs, so `registerCrashHandlers()` cannot run after the spies are restored. Importing the module registers nothing, which the test "does not register anything on import" still asserts. Every assertion is unchanged.

## How to read a timeout failure

1. Rerun the failing file on its own: `pnpm --filter @onemarketplace/api test:quiet <path>`.
2. If it passes alone, the cause is load. Check that Docker is healthy and that nothing else is using the CPU, then rerun the full suite. If it keeps happening, lower `maxWorkers` rather than raising timeouts again.
3. If it fails alone, it is a real bug or a hang in that file. Look for an unresolved promise, a lock held by another test (`src/test/support/lock-holder.ts`), or an external call that is not mocked.
4. If a failure follows a timeout in the same worker, such as handlers or mocks leaking into a later file, fix the test that timed out first.

## How to run

```
pnpm --filter @onemarketplace/api test:quiet
pnpm --filter @onemarketplace/api test:quiet src/bootstrap/tests/crash-handlers.test.ts
```
