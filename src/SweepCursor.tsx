import type { PlotlyHTMLElement, PlotMouseEvent } from "plotly.js";
import { useEffect, useMemo, useRef, useState } from "react";
import type { LoadUnit } from "./calibration";
import {
  formatMeasurement,
  metricUnit,
  metrics,
  percentDifference,
  type Metric,
} from "./MeasurementsChart";
import type { SurfaceGrid } from "./sweep";

type Coordinate = { seconds: number; voltage: number };
type Pick = Coordinate & { layer: number; left: number; top: number };
export type CursorLayer = {
  raw: SurfaceGrid;
  grid: SurfaceGrid;
  metric: Metric;
  chartIndex: number;
  color: string;
  visible: boolean;
  traceCount: number;
};

function bracket(values: number[], target: number) {
  let lo = 0;
  let hi = values.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (values[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  if (values[lo] === target) return { from: lo, to: lo, fraction: 0 };
  if (lo === 0 || lo === values.length) return undefined;
  return {
    from: lo - 1,
    to: lo,
    fraction: (target - values[lo - 1]) / (values[lo] - values[lo - 1]),
  };
}

function interpolate(a: number | null, b: number | null, fraction: number) {
  return a === null || b === null ? null : a + (b - a) * fraction;
}

function cut(grid: SurfaceGrid, { seconds, voltage }: Coordinate) {
  const time = bracket(grid.x, seconds);
  const start = bracket(grid.y, voltage);
  const acrossTime = (column: number) =>
    start
      ? interpolate(
          grid.z[start.from][column],
          grid.z[start.to][column],
          start.fraction,
        )
      : null;
  const acrossVoltage = (row: number) =>
    time
      ? interpolate(grid.z[row][time.from], grid.z[row][time.to], time.fraction)
      : null;
  const value = time
    ? interpolate(acrossTime(time.from), acrossTime(time.to), time.fraction)
    : null;
  return { value, acrossTime, acrossVoltage };
}

export function sweepValue(grid: SurfaceGrid, coordinate: Coordinate) {
  return cut(grid, coordinate).value ?? undefined;
}

type Point = [number, number, number];
function slices(grid: SurfaceGrid, point: Coordinate) {
  const { value, acrossTime, acrossVoltage } = cut(grid, point);
  const time = grid.x.map((seconds, i): Point | null => {
    const z = acrossTime(i);
    return z === null ? null : [seconds, point.voltage, z];
  });
  const voltage = grid.y.map((voltage, i): Point | null => {
    const z = acrossVoltage(i);
    return z === null ? null : [point.seconds, voltage, z];
  });
  const marker: Point | null =
    value === null ? null : [point.seconds, point.voltage, value];
  return { time, voltage, marker };
}

// Plotly does not expose a public 3D projection API. Read its current camera
// matrices here so highlights can follow rotation without rebuilding surfaces
// or adding geometry that interferes with WebGL picking.
type CameraMatrices = {
  model: ArrayLike<number>;
  view: ArrayLike<number>;
  projection: ArrayLike<number>;
};
type PlotWithScene = PlotlyHTMLElement & {
  _fullLayout?: {
    scene?: {
      _scene?: {
        container: HTMLElement;
        dataScale: Point;
        glplot?: { cameraParams?: CameraMatrices };
      };
    };
  };
};

function transform(matrix: ArrayLike<number>, vector: number[]) {
  return [0, 1, 2, 3].map(
    (i) =>
      matrix[i] * vector[0] +
      matrix[4 + i] * vector[1] +
      matrix[8 + i] * vector[2] +
      matrix[12 + i] * vector[3],
  );
}

function drawSlices(
  canvas: HTMLCanvasElement,
  plot: PlotWithScene,
  highlights: (ReturnType<typeof slices> & { color: string })[],
) {
  let last = "";
  let frame = 0;
  function draw() {
    frame = requestAnimationFrame(draw);
    const scene = plot._fullLayout?.scene?._scene;
    const camera = scene?.glplot?.cameraParams;
    const context = canvas.getContext("2d");
    if (!scene || !camera || !context) return;

    const bounds = canvas.getBoundingClientRect();
    const viewport = scene.container.getBoundingClientRect();
    const scale = window.devicePixelRatio;
    const left = viewport.left - bounds.left;
    const top = viewport.top - bounds.top;
    const key = [
      bounds.width,
      bounds.height,
      viewport.width,
      viewport.height,
      left,
      top,
      scale,
      ...scene.dataScale,
      ...Array.from(camera.model),
      ...Array.from(camera.view),
      ...Array.from(camera.projection),
    ].join(",");
    if (key === last) return;
    last = key;

    canvas.width = Math.round(bounds.width * scale);
    canvas.height = Math.round(bounds.height * scale);
    context.setTransform(scale, 0, 0, scale, 0, 0);
    context.beginPath();
    context.rect(left, top, viewport.width, viewport.height);
    context.clip();

    const [x, y, z, origin] = [0, 1, 2, 3].map((axis) =>
      transform(
        camera.projection,
        transform(
          camera.view,
          transform(
            camera.model,
            [0, 1, 2, 3].map((i) =>
              i === axis ? (scene.dataScale[i] ?? 1) : 0,
            ),
          ),
        ),
      ),
    );
    function project([a, b, c]: Point) {
      const w = x[3] * a + y[3] * b + z[3] * c + origin[3];
      return [
        left +
          0.5 *
            viewport.width *
            (1 + (x[0] * a + y[0] * b + z[0] * c + origin[0]) / w),
        top +
          0.5 *
            viewport.height *
            (1 - (x[1] * a + y[1] * b + z[1] * c + origin[1]) / w),
      ];
    }
    context.lineWidth = 2;
    for (const { time, voltage, color } of highlights) {
      context.strokeStyle = color;
      for (const line of [time, voltage]) {
        context.setLineDash(line === time ? [] : [4, 3]);
        let started = false;
        context.beginPath();
        for (const point of line) {
          if (!point) {
            started = false;
            continue;
          }
          const [px, py] = project(point);
          if (started) context.lineTo(px, py);
          else context.moveTo(px, py);
          started = true;
        }
        context.stroke();
      }
    }
    context.setLineDash([]);
    for (const { marker, color } of highlights) {
      if (!marker) continue;
      const [px, py] = project(marker);
      context.fillStyle = color;
      context.strokeStyle = "#fff";
      context.beginPath();
      context.arc(px, py, 4, 0, 2 * Math.PI);
      context.fill();
      context.stroke();
    }
  }
  draw();
  return () => cancelAnimationFrame(frame);
}

function signed(value: number | undefined, unit: string, digits = 1) {
  if (value === undefined) return "—";
  const rounded = Number(value.toFixed(digits));
  return (rounded > 0 ? "+" : "") + rounded.toFixed(digits) + unit;
}

export function SweepCursor({
  plot,
  layers,
  names,
  unit,
}: {
  plot: PlotlyHTMLElement;
  layers: CursorLayer[];
  names: string[];
  unit: LoadUnit;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [hover, setHover] = useState<Pick>();
  const [locked, setLocked] = useState<Pick>();
  const point = locked ?? hover;
  const seconds = point?.seconds;
  const voltage = point?.voltage;

  useEffect(() => {
    const traceLayer = layers.flatMap((layer, i) =>
      Array.from({ length: layer.traceCount }, () => i),
    );
    let pointer: { x: number; y: number } | undefined;
    let down: typeof pointer;
    let clicked: typeof pointer;
    let dragged = false;
    let current: Pick | undefined;
    function move(event: PointerEvent) {
      pointer = { x: event.clientX, y: event.clientY };
      if (
        clicked &&
        Math.hypot(pointer.x - clicked.x, pointer.y - clicked.y) > 2
      ) {
        clicked = undefined;
      }
      if (down && Math.hypot(pointer.x - down.x, pointer.y - down.y) > 4) {
        dragged = true;
        clear();
      }
    }
    function start(event: PointerEvent) {
      if (event.button !== 0 || !(event.target instanceof HTMLCanvasElement))
        return;
      down = { x: event.clientX, y: event.clientY };
      pointer = down;
      dragged = false;
    }
    function end(event: PointerEvent) {
      if (!down || event.button !== 0) return;
      down = undefined;
      if (dragged || !(event.target instanceof HTMLCanvasElement)) return;
      const picked = current;
      clicked = pointer;
      setLocked((previous) => (previous ? undefined : picked));
      setHover(undefined);
    }
    function clear() {
      if (!current) return;
      current = undefined;
      setHover(undefined);
    }
    function leave() {
      pointer = undefined;
      clicked = undefined;
      down = undefined;
      clear();
    }
    function pick(event: PlotMouseEvent) {
      const hit = event.points[0];
      if (
        !pointer ||
        clicked ||
        (down && dragged) ||
        !hit ||
        typeof hit.x !== "number" ||
        typeof hit.y !== "number"
      )
        return;
      const layer = traceLayer[hit.curveNumber];
      if (layer === undefined) return;
      const bounds = canvas.current?.getBoundingClientRect();
      if (!bounds) return;
      const next = {
        seconds: hit.x,
        voltage: hit.y,
        layer,
        left: Math.round(pointer.x - bounds.left),
        top: Math.round(pointer.y - bounds.top),
      };
      if (
        current &&
        current.seconds === next.seconds &&
        current.voltage === next.voltage &&
        current.layer === next.layer &&
        current.left === next.left &&
        current.top === next.top
      )
        return;
      current = next;
      setHover(next);
    }
    function escape(event: KeyboardEvent) {
      if (event.key === "Escape") setLocked(undefined);
    }

    if (!plot.on) return;
    setHover(undefined);
    plot.on("plotly_hover", pick);
    plot.on("plotly_click", pick);
    plot.on("plotly_unhover", clear);
    plot.addEventListener("pointermove", move);
    plot.addEventListener("pointerdown", start);
    plot.addEventListener("pointerleave", leave);
    plot.addEventListener("pointercancel", leave);
    window.addEventListener("pointerup", end);
    window.addEventListener("keydown", escape);
    return () => {
      plot.removeAllListeners?.("plotly_hover");
      plot.removeAllListeners?.("plotly_click");
      plot.removeAllListeners?.("plotly_unhover");
      plot.removeEventListener("pointermove", move);
      plot.removeEventListener("pointerdown", start);
      plot.removeEventListener("pointerleave", leave);
      plot.removeEventListener("pointercancel", leave);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("keydown", escape);
    };
  }, [plot, layers]);

  const highlights = useMemo(() => {
    if (seconds === undefined || voltage === undefined) return [];
    return layers
      .filter((layer) => layer.visible)
      .map(({ grid, color }) => ({
        color,
        ...slices(grid, { seconds, voltage }),
      }));
  }, [layers, seconds, voltage]);

  useEffect(() => {
    const overlay = canvas.current;
    if (!overlay) return;
    if (highlights.length) return drawSlices(overlay, plot, highlights);
    overlay.getContext("2d")?.clearRect(0, 0, overlay.width, overlay.height);
  }, [plot, highlights]);

  const rows = useMemo(() => {
    if (seconds === undefined || voltage === undefined) return [];
    return [
      ...new Set(
        layers.filter((layer) => layer.visible).map((layer) => layer.metric),
      ),
    ].map((metric) => ({
      metric,
      values: layers
        .filter((layer) => layer.metric === metric)
        .map(({ visible, raw }) =>
          visible ? sweepValue(raw, { seconds, voltage }) : undefined,
        ),
    }));
  }, [layers, seconds, voltage]);

  const freeLayer = locked && hover ? layers[hover.layer] : undefined;
  const freeValue =
    freeLayer && hover ? sweepValue(freeLayer.raw, hover) : undefined;
  const bounds = canvas.current?.getBoundingClientRect();
  return (
    <>
      <canvas
        ref={canvas}
        className="sweep-cursor-overlay"
        aria-hidden="true"
      />
      {point && rows.length > 0 && (
        <div
          className={`chart-tooltip sweep-cursor-table${locked ? " locked" : ""}${
            point.left > (bounds?.width ?? 0) / 2 ? " place-left" : ""
          }`}
        >
          <div className="tooltip-time">
            {point.seconds.toFixed(3)} s · {point.voltage.toFixed(2)} V start
            {locked && (
              <button type="button" onClick={() => setLocked(undefined)}>
                Unlock
              </button>
            )}
          </div>
          <div className="tooltip-legend">
            {names.map((name, index) => (
              <div className="tooltip-legend-row" key={index}>
                {names.length > 1 && (
                  <span className="tooltip-order">#{index + 1}</span>
                )}
                <span className="tooltip-note">{name}</span>
              </div>
            ))}
          </div>
          <table className="tooltip-table">
            <thead>
              <tr>
                <th>Measurement</th>
                {names.map((_, index) => (
                  <th key={index}>
                    {names.length === 1
                      ? "Value"
                      : index === 0
                        ? "#1 base"
                        : `#${index + 1} Δ`}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(({ metric, values }) => (
                <tr key={metric}>
                  <th>
                    <span className="tooltip-metric-label">
                      <span
                        className="tooltip-metric-key"
                        style={{ backgroundColor: metrics[metric].color }}
                      />
                      {metrics[metric].label} ({metricUnit(metric, unit)})
                    </span>
                  </th>
                  {values.map((value, index) => {
                    const delta = percentDifference(value, values[0]);
                    const rounded = Number(delta?.toFixed(1));
                    return (
                      <td key={index}>
                        <strong>{formatMeasurement(value, metric)}</strong>
                        {index > 0 && (
                          <small
                            className={
                              rounded > 0
                                ? "delta-up"
                                : rounded < 0
                                  ? "delta-down"
                                  : ""
                            }
                          >
                            {signed(delta, "%")}
                          </small>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {locked && hover && freeLayer && freeValue !== undefined && (
        <>
          <span
            className="chart-pointer-marker"
            style={{
              left: hover.left,
              top: hover.top,
              backgroundColor: freeLayer.color,
            }}
          />
          <div
            className="chart-pointer-tooltip"
            style={{
              left: hover.left,
              top: hover.top,
              transform: `translate(${hover.left > (bounds?.width ?? 0) / 2 ? "calc(-100% - 10px)" : "10px"}, ${hover.top < 90 ? "10px" : "calc(-100% - 10px)"})`,
            }}
          >
            <span
              className="chart-pointer-key"
              style={{ backgroundColor: freeLayer.color }}
            />
            <strong>
              {formatMeasurement(freeValue, freeLayer.metric)}
              <small>{metricUnit(freeLayer.metric, unit)}</small>
            </strong>
            <span className="chart-pointer-meta">
              {names.length > 1 ? `#${freeLayer.chartIndex + 1} ` : ""}
              {metrics[freeLayer.metric].label} · {hover.seconds.toFixed(3)} s ·{" "}
              {hover.voltage.toFixed(2)} V start
            </span>
            <span className="chart-pointer-meta">
              Δ{" "}
              {signed(
                percentDifference(freeValue, sweepValue(freeLayer.raw, locked)),
                "%",
              )}{" "}
              · Δt {signed((hover.seconds - locked.seconds) * 1000, " ms")} · ΔV{" "}
              {signed(hover.voltage - locked.voltage, " V", 2)}
            </span>
          </div>
        </>
      )}
    </>
  );
}
