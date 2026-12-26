import { useState, useEffect, useRef } from "react";
import { ChartTitle } from "./ChartTitle";
import { Viewer, type SavedView } from "./SweepViewer";
import { download, sweepStore, type SweepEntry } from "./storage";
import type { LoadUnit } from "./calibration";
import type { Run } from "./types";
import { chartExport, prepareSweep, type Sweep } from "./sweep";
type Chart = { id: string; rows: Sweep };

export function useSweeps() {
  const [savedView] = useState<SavedView>(() => ({ name: "Orbit" }));
  const [entries, setEntries] = useState<SweepEntry[]>([]);
  const [charts, setCharts] = useState<Chart[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    sweepStore
      .list()
      .then((list) => {
        if (active) setEntries(list);
      })
      .catch((e) => {
        if (active) setError(String(e));
      });
    return () => {
      active = false;
    };
  }, []);
  async function perform(task: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await task();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  function create(runs: Run[], open: () => void) {
    return perform(async () => {
      if (runs.length < 3) throw Error("Select at least three runs.");
      const rows = prepareSweep(runs);
      const description =
        rows[0].voltage.toFixed(2) +
        "–" +
        rows.at(-1)!.voltage.toFixed(2) +
        " V · " +
        rows.length +
        " runs";
      const entry = {
        id: crypto.randomUUID(),
        name: runs[0].profile.name + " · " + description,
        description,
        createdAt: new Date().toISOString(),
      };
      await sweepStore.save(entry, runs);
      setEntries((current) => [entry, ...current]);
      setCharts([{ id: entry.id, rows }]);
      open();
    });
  }
  function select(ids: string[]) {
    return perform(async () => {
      const next = await Promise.all(
        ids.map(
          async (id) =>
            charts.find((c) => c.id === id) ?? {
              id,
              rows: prepareSweep(await sweepStore.read(id)),
            },
        ),
      );
      setCharts(next);
    });
  }
  function rename(id: string, title: string) {
    return perform(async () => {
      await sweepStore.rename(id, title);
      setEntries(
        entries.map((e) => (e.id === id ? { ...e, name: title.trim() } : e)),
      );
    });
  }
  function exportChart(entry: SweepEntry) {
    return perform(async () => {
      const runs = await sweepStore.read(entry.id);
      download(
        entry.name + ".json",
        JSON.stringify(chartExport(entry.name, runs)),
      );
    });
  }
  function remove(id: string) {
    return perform(async () => {
      await sweepStore.remove(id);
      setEntries(entries.filter((e) => e.id !== id));
      setCharts(charts.filter((c) => c.id !== id));
    });
  }
  return {
    exportChart,
    savedView,
    entries,
    charts,
    busy,
    error,
    create,
    select,
    rename,
    remove,
  };
}

export function SweepLibrary({
  library,
  unit,
  theme,
  disabled,
  goToRuns,
}: {
  library: ReturnType<typeof useSweeps>;
  unit: LoadUnit;
  theme: string;
  disabled: boolean;
  goToRuns: () => void;
}) {
  const { entries, charts, busy, error, select, rename, remove } = library;
  useEffect(() => {
    window.scrollTo(0, 0);
  }, []);
  const [deleting, setDeleting] = useState<string>();
  const ids = charts.map((c) => c.id);
  const locked = busy || disabled;
  const all = entries.length > 0 && charts.length === entries.length;
  const master = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (master.current)
      master.current.indeterminate = charts.length > 0 && !all;
  }, [charts, all]);
  return (
    <section className="panel history-panel sweep-library">
      <div className="section-heading">
        <h2>Chart comparison</h2>
        <button onClick={goToRuns}>Back to run history</button>
      </div>
      {error && <p role="alert">{error}</p>}
      {charts.length > 0 ? (
        <>
          <Viewer
            savedView={library.savedView}
            entries={entries}
            charts={charts}
            unit={unit}
            theme={theme}
          />
        </>
      ) : (
        <div className="history-comparison-chart">
          <div className="empty-chart">
            {entries.length
              ? "Select saved charts below to compare them here."
              : "Select at least three runs in Run history to make a 3D VBat chart."}
          </div>
        </div>
      )}
      <div className="actions library-selection">
        <label className="topbar-select">
          <input
            ref={master}
            type="checkbox"
            aria-label="Select all saved charts"
            checked={all}
            disabled={locked || !entries.length}
            onChange={(e) =>
              void select(
                e.target.checked ? entries.map((entry) => entry.id) : [],
              )
            }
          />
          {all ? "Unselect all" : "Select all"} ({ids.length}/{entries.length})
        </label>
        <h2>Saved charts</h2>
      </div>
      <div className="run-list">
        {entries.map((entry) => {
          const { id, name } = entry;
          const index = ids.indexOf(id);
          const checked = index !== -1;
          return (
            <article
              key={id}
              className={"run-row" + (checked ? " overlay-selected" : "")}
            >
              <input
                type="checkbox"
                aria-label={"Compare " + name}
                disabled={locked}
                checked={checked}
                onChange={(e) =>
                  void select(
                    e.target.checked
                      ? [...ids, id]
                      : ids.filter((key) => key !== id),
                  )
                }
              />
              <div>
                <strong>
                  {checked && (
                    <span className="overlay-order">#{index + 1}</span>
                  )}
                  <ChartTitle
                    name={name}
                    disabled={locked}
                    onSave={(value) => void rename(id, value)}
                  />
                </strong>
                <p>
                  {entry.createdAt &&
                    new Date(entry.createdAt).toLocaleString()}
                  {entry.description && " · " + entry.description}
                </p>
              </div>
              <div className="actions">
                {deleting === id ? (
                  <>
                    <button disabled={locked} onClick={() => void remove(id)}>
                      Confirm delete chart
                    </button>
                    <button onClick={() => setDeleting(undefined)}>
                      Cancel
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      disabled={locked}
                      onClick={() => void library.exportChart(entry)}
                    >
                      JSON
                    </button>
                    <button disabled={locked} onClick={() => setDeleting(id)}>
                      Delete chart
                    </button>
                  </>
                )}
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
