import { createSignal, For, onCleanup, Show } from "solid-js";

function formatElapsed(ms: number): string {
  const totalTenths = Math.floor(ms / 100);
  const tenths = totalTenths % 10;
  const totalSecs = Math.floor(totalTenths / 10);
  const secs = totalSecs % 60;
  const mins = Math.floor(totalSecs / 60) % 60;
  const hrs = Math.floor(totalSecs / 3600);
  const mm = String(mins).padStart(2, "0");
  const ss = String(secs).padStart(2, "0");
  if (hrs > 0) {
    return `${String(hrs).padStart(2, "0")}:${mm}:${ss}.${tenths}`;
  }
  return `${mm}:${ss}.${tenths}`;
}

export function StopwatchWidget() {
  const [open, setOpen] = createSignal(false);
  const [running, setRunning] = createSignal(false);
  const [elapsedMs, setElapsedMs] = createSignal(0);
  const [laps, setLaps] = createSignal<number[]>([]);

  let baseElapsed = 0;
  let startedAt = 0;
  let timer: number | undefined;

  const start = () => {
    if (running()) return;
    startedAt = performance.now();
    setRunning(true);
    timer = window.setInterval(() => {
      setElapsedMs(baseElapsed + (performance.now() - startedAt));
    }, 100);
  };

  const pause = () => {
    if (!running()) return;
    window.clearInterval(timer);
    baseElapsed += performance.now() - startedAt;
    setElapsedMs(baseElapsed);
    setRunning(false);
  };

  const reset = () => {
    window.clearInterval(timer);
    baseElapsed = 0;
    startedAt = 0;
    setElapsedMs(0);
    setLaps([]);
    setRunning(false);
  };

  const addLap = () => {
    const cur = running() ? baseElapsed + (performance.now() - startedAt) : baseElapsed;
    if (cur <= 0) return;
    setLaps((prev) => [cur, ...prev]);
  };

  onCleanup(() => {
    window.clearInterval(timer);
  });

  return (
    <div class="stopwatch-wrap">
      <button
        type="button"
        class={`btn-subtle stopwatch-trigger ${running() ? "running" : ""}`}
        title="Stopwatch"
        onClick={() => setOpen((v) => !v)}
      >
        ⏱ {elapsedMs() > 0 || running() ? formatElapsed(elapsedMs()) : ""}
      </button>

      <Show when={open()}>
        <div class="stopwatch-popover" onClick={(e) => e.stopPropagation()}>
          <div class="stopwatch-display">{formatElapsed(elapsedMs())}</div>
          <div class="stopwatch-controls">
            <Show
              when={running()}
              fallback={
                <button type="button" class="btn btn-primary" onClick={start}>
                  {elapsedMs() > 0 ? "Resume" : "Start"}
                </button>
              }
            >
              <button type="button" class="btn" onClick={pause}>
                Pause
              </button>
            </Show>
            <button
              type="button"
              class="btn"
              disabled={!running() && elapsedMs() === 0}
              onClick={addLap}
            >
              Lap
            </button>
            <button
              type="button"
              class="btn"
              disabled={elapsedMs() === 0 && laps().length === 0}
              onClick={reset}
            >
              Reset
            </button>
          </div>
          <Show when={laps().length > 0}>
            <div class="stopwatch-laps">
              <For each={laps()}>
                {(lapMs, idx) => (
                  <div class="stopwatch-lap-row">
                    <span>Lap {laps().length - idx()}</span>
                    <code>{formatElapsed(lapMs)}</code>
                  </div>
                )}
              </For>
            </div>
          </Show>
        </div>
      </Show>
    </div>
  );
}
