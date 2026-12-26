import type { Data, Scene, PlotlyHTMLElement } from "plotly.js";
import { useEffect, useMemo, useRef, useState } from "react";

import { SweepCursor } from "./SweepCursor";
import type { LoadUnit } from "./calibration";
import {
  metrics,
  MetricSelector,
  isMotorMetric,
  type Metric,
} from "./MeasurementsChart";
type SweepEntry = { id: string; name: string };
import {
  lostBattery,
  surface,
  hasSurface,
  relativeSurface,
  surfacePeak,
  wireGrid,
  type Sweep,
} from "./sweep";

const views = {
  Orbit: { x: 1.35, y: -1.7, z: 1.1 },
  Front: { x: 0, y: -2.2, z: 0 },
  Side: { x: 2.2, y: 0, z: 0 },
  Top: { x: 0, y: 0, z: 2.2 },
};

type Chart = { id: string; rows: Sweep };
const palette = [
  "#35c581",
  "#ffbb00",
  "#3b82f6",
  "#f97316",
  "#a855f7",
  "#14b8a6",
  "#ff5757",
  "#84cc16",
];
const patterns = ["solid", "dash", "dot", "dashdot"] as const;
function chartColor(index: number) {
  return palette[index % palette.length];
}
function pattern(index: number) {
  return patterns[index % patterns.length];
}

export type SavedView = {
  name: keyof typeof views;
  camera?: Scene["camera"];
  aspectratio?: Scene["aspectratio"];
  metrics?: Metric[];
  motor?: number;
};
export function Viewer({
  savedView,
  entries,
  charts,
  unit,
  theme,
}: {
  savedView: SavedView;
  entries: SweepEntry[];
  charts: Chart[];
  unit: LoadUnit;
  theme: string;
}) {
  const rows = charts[0].rows;
  const motors = [
    ...new Set(charts.flatMap((c) => c.rows[0].run.selected)),
  ].sort();
  const [preferredMotor, setMotor] = useState(savedView.motor ?? motors[0]);
  const motor = motors.includes(preferredMotor) ? preferredMotor : motors[0];
  const [selected, setSelected] = useState<Metric[]>(
    () =>
      savedView.metrics ?? [
        rows.some((r) => r.run.samples.some((s) => s.thrustG !== undefined))
          ? "thrustG"
          : "voltage",
      ],
  );
  const [view, setView] = useState({
    name: savedView.name,
    revision: 1,
  });
  const [error, setError] = useState("");
  const graph = useRef<HTMLDivElement>(null);
  const [plot, setPlot] = useState<PlotlyHTMLElement>();
  const multi = selected.length > 1;
  const comparing = charts.length > 1;
  const nets = multi || comparing;
  const layers = useMemo(
    () =>
      selected.flatMap((metric) => {
        const grids = charts.map(({ rows }) => {
          const raw = surface(rows, metric, unit, motor);
          if (isMotorMetric(metric) && !rows[0].run.selected.includes(motor))
            raw.z.forEach((row) => row.fill(null));
          return raw;
        });
        const peak = multi ? Math.max(...grids.map(surfacePeak)) : 0;
        return grids.map((raw, index) => {
          const info = metrics[metric];
          const label =
            (comparing ? "#" + (index + 1) + " · " : "") +
            info.label +
            " (" +
            (metric === "thrustG" ? unit : info.unit) +
            ")";

          const grid = multi ? relativeSurface(raw, peak) : raw;
          const traces: Data[] = [];
          const visible = hasSurface(raw);
          const color = comparing && !multi ? chartColor(index) : info.color;
          if (visible) {
            const colorscale: [number, string][] = [
              [0, color],
              [1, color],
            ];
            traces.push({
              type: "surface",
              ...grid,
              connectgaps: false,
              colorscale: nets ? colorscale : "Viridis",
              showscale: !nets,
              opacity: nets ? Math.max(0.09, 0.24 / charts.length) : 1,
              showlegend: false,
              colorbar: { thickness: 14, len: 0.8 },
              hoverinfo: "none",
            });
            if (nets)
              traces.push({
                type: "scatter3d",
                mode: "lines",
                ...wireGrid(grid),
                connectgaps: false,
                line: { color, width: 2, dash: pattern(index) },
                opacity: 0.78,
                showlegend: false,
                hoverinfo: "skip",
              });
          }
          return {
            raw,
            grid,
            metric,
            chartIndex: index,
            color,
            visible,
            label,
            traces,
            traceCount: traces.length,
          };
        });
      }),
    [selected, charts, unit, motor, multi, comparing, nets],
  );
  const axes = useMemo(() => {
    const grids = layers.map((l) => l.grid);
    const voltages = [...new Set(grids.flatMap((g) => g.y))].sort(
      (a, b) => a - b,
    );
    return {
      voltages,
      start: Math.min(...grids.map((g) => g.x[0])),
      end: Math.max(...grids.map((g) => g.x.at(-1)!)),
    };
  }, [layers]);
  const hasFaces = layers.some((layer) => layer.traces.length);
  const label = multi
    ? "% of measurement peak"
    : layers[0]?.label.replace(/^#\d+ · /, "");
  const rendered = useRef<
    { plot: PlotlyHTMLElement; purge: () => void; revision: number } | undefined
  >(undefined);
  // Plotly stores orthographic zoom in aspectratio and pan/rotation in camera.
  // Keep both even when the last trace is hidden and its canvas is removed.
  useEffect(
    () => () => {
      const current = rendered.current;
      if (!current) return;
      const scene = current.plot.layout.scene;
      savedView.camera = scene?.camera;
      savedView.aspectratio = scene?.aspectratio;
      current.purge();
      rendered.current = undefined;
    },
    [hasFaces, savedView],
  );
  useEffect(() => {
    savedView.metrics = selected;
    savedView.motor = preferredMotor;
    savedView.name = view.name;
  }, [selected, preferredMotor, view, savedView]);
  useEffect(() => {
    const el = graph.current;
    if (!el || !hasFaces) return;
    let active = true;

    setError("");
    import("plotly.js-gl3d-dist-min")
      .then(async ({ default: P }) => {
        if (!active) return;
        const styles = getComputedStyle(el);
        const gridcolor = styles.getPropertyValue("--border");
        const axis = { gridcolor, zerolinecolor: gridcolor, showspikes: false };
        const previous = rendered.current;
        const preserved = previous
          ? previous.revision === view.revision
            ? previous.plot.layout.scene
            : undefined
          : savedView;
        const camera = preserved?.camera ?? {
          eye: { ...views[view.name] },
          up: view.name === "Top" ? { x: 0, y: 1, z: 0 } : { x: 0, y: 0, z: 1 },
          projection: { type: "orthographic" },
        };
        const plot = await P.react(
          el,
          layers.flatMap((l) => l.traces),
          {
            uirevision: view.revision,
            margin: { l: 4, r: 4, t: 8, b: 4 },
            paper_bgcolor: "transparent",
            font: { color: styles.color },
            scene: {
              aspectmode: "manual",
              aspectratio:
                preserved?.aspectratio ??
                (view.name === "Orbit"
                  ? { x: 1.33, y: 0.89, z: 0.72 }
                  : { x: 1.7, y: 1.1, z: 0.9 }),
              xaxis: {
                ...axis,
                visible: view.name !== "Side",
                range: [axes.start, axes.end],
                title: { text: "Profile time (s)" },
              },
              yaxis: {
                ...axis,
                title: { text: "Start VBat (V)" },
                visible: view.name !== "Front",
                range: [axes.voltages[0], axes.voltages.at(-1)!],
                tickvals: comparing ? undefined : axes.voltages,
              },
              zaxis: {
                ...axis,
                visible: view.name !== "Top",
                title: { text: label },
              },
              camera,
              hovermode: false,
            },
          },
          { responsive: true, scrollZoom: true, displaylogo: false },
        );
        if (active) {
          rendered.current = {
            plot,
            purge: () => P.purge(el),
            revision: view.revision,
          };
          setPlot(plot);
        }
      })
      .catch(() => {
        if (active)
          setError(
            "Unable to draw the 3D chart. Check WebGL support and reload.",
          );
      });
    return () => {
      active = false;
    };
  }, [layers, axes, view, label, theme, hasFaces, savedView]);
  return (
    <>
      <div className="actions chart-legend">
        {charts.map(({ id }, index) => (
          <strong
            key={id}
            style={{
              borderColor:
                comparing && !multi ? chartColor(index) : "var(--border)",
            }}
          >
            #{index + 1} {entries.find((e) => e.id === id)?.name}{" "}
            {charts.length > 1 && " · " + pattern(index)}
          </strong>
        ))}
      </div>
      <div className="section-heading">
        <div className="actions">
          <MetricSelector
            ariaPrefix="Surface"
            selected={selected}
            onChange={setSelected}
            unit={unit}
            showMotorTelemetry={motors.length > 0}
          />
          {selected.some(isMotorMetric) && (
            <select
              aria-label="Surface motor"
              value={motor}
              onChange={(e) => setMotor(Number(e.target.value))}
            >
              {motors.map((m) => (
                <option key={m} value={m}>
                  M{m + 1}
                </option>
              ))}
            </select>
          )}
        </div>
        <div className="actions">
          {(Object.keys(views) as (keyof typeof views)[]).map((name) => (
            <button
              type="button"
              key={name}
              onClick={() => setView({ name, revision: view.revision + 1 })}
            >
              {name}
            </button>
          ))}
        </div>
      </div>
      {!selected.length && <p>Select a measurement to draw its surface.</p>}
      {multi && (
        <p>
          Each measurement uses its highest absolute value across selected
          charts as 100%. Hover for measured values.
        </p>
      )}
      {layers
        .filter((l) => !l.traces.length)
        .map((l) => (
          <p key={l.label}>
            No overlapping measurements at adjacent voltages for {l.label}.
          </p>
        ))}
      {hasFaces && (
        <div className="sweep-graph-shell">
          <div ref={graph} className="sweep-graph" />
          {plot && (
            <SweepCursor
              plot={plot}
              layers={layers}
              names={charts.map(
                ({ id }, index) =>
                  entries.find((entry) => entry.id === id)?.name ??
                  `Chart ${index + 1}`,
              )}
              unit={unit}
            />
          )}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      <p>
        Drag to rotate · Scroll to zoom · Shift-drag to pan · Click a point to
        lock the cursor
      </p>
      {charts.map(({ id, rows }, index) => (
        <details key={id}>
          <summary>
            #{index + 1} · {rows.length} runs · First positive VBat reading per
            run · Missing current leaves gaps in current, power and efficiency
          </summary>
          {rows.map(({ run, voltage }) => {
            const lost = run.samples.filter(lostBattery);
            return (
              <p key={run.id}>
                <strong>{voltage.toFixed(2)} V</strong> ·{" "}
                {new Date(run.startedAt).toLocaleString()} {run.notes}{" "}
                {lost.length > 0 && (
                  <span className="rate-hint">
                    Battery undetected for {lost.length}/{run.samples.length}{" "}
                    samples, first at {(lost[0].t / 1000).toFixed(2)} s (
                    {lost[0].voltage?.toFixed(2)} V)
                  </span>
                )}
              </p>
            );
          })}
        </details>
      ))}
    </>
  );
}
