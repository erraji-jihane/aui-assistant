import { useLayoutEffect, useRef, useState } from "react";

// A line chart over two numeric axes (either can be logarithmic), drawn in real pixels so its text never
// scales. Each series has its own marker shape as well as its own color, so identity never rests on color
// alone. Hovering anywhere near a point, or focusing it with the keyboard, shows its tooltip.

export type Shape = "circle" | "square" | "diamond";
export type XYPoint = { x: number; y: number; value: string; details: string[] };
export type XYSeries = {
  id: string;
  label: string;
  color: string;
  shape: Shape;
  points: XYPoint[];
  line?: boolean; // join the points (default true)
  markers?: boolean; // draw a marker on each point (default true); a line without them is a reference line
  endLabel?: boolean; // name the series at its last point (default true); off where labels would collide
};
export type Axis = { label: string; log?: boolean; min?: number; max?: number; format: (v: number) => string };

const MARGIN = { top: 28, right: 20, bottom: 44, left: 56 };
const HIT_RADIUS = 28; // the pointer only has to be this close to a point, not on it
const SURFACE = "#FFFFFF";
const GRID = "#E7E1D3";
const AXIS_TEXT = "#6B7570";
const LABEL_TEXT = "#1C2421";

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

function domain(axis: Axis, values: number[]): [number, number] {
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  if (axis.log) return [axis.min ?? lo / 1.5, axis.max ?? hi * 1.5];
  const pad = (hi - lo) * 0.08 || 1;
  return [axis.min ?? lo - pad, axis.max ?? hi + pad];
}

function scale(axis: Axis, [lo, hi]: [number, number], from: number, to: number) {
  if (axis.log) {
    const a = Math.log10(lo);
    const b = Math.log10(hi);
    return (v: number) => from + ((Math.log10(v) - a) / (b - a)) * (to - from);
  }
  return (v: number) => from + ((v - lo) / (hi - lo)) * (to - from);
}

// Round values inside the domain: 1, 2 and 5 of each power of ten on a log axis (only the powers of ten
// when that's too many), and a 1-2-5 step on a linear one
function ticks(axis: Axis, [lo, hi]: [number, number]): number[] {
  if (axis.log) {
    const all: number[] = [];
    for (let e = Math.floor(Math.log10(lo)); e <= Math.ceil(Math.log10(hi)); e++) {
      for (const m of [1, 2, 5]) all.push(m * 10 ** e);
    }
    const inside = all.filter((v) => v >= lo && v <= hi);
    return inside.length > 8 ? inside.filter((v) => Number.isInteger(Math.log10(v))) : inside;
  }
  const raw = (hi - lo) / 5;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * power).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(Number(v.toFixed(10)));
  return out;
}

function Marker(props: { shape: Shape; x: number; y: number; color: string; size?: number }) {
  const { shape, x, y, color } = props;
  const s = props.size ?? 9;
  const ring = { stroke: SURFACE, strokeWidth: 2, paintOrder: "stroke" as const };
  if (shape === "square") return <rect x={x - s / 2} y={y - s / 2} width={s} height={s} rx={1.5} fill={color} {...ring} />;
  if (shape === "diamond") {
    const r = s * 0.7;
    return <path d={`M${x} ${y - r}L${x + r} ${y}L${x} ${y + r}L${x - r} ${y}Z`} fill={color} {...ring} />;
  }
  return <circle cx={x} cy={y} r={s / 2} fill={color} {...ring} />;
}

export function LegendKey(props: { shape: Shape; color: string; line?: boolean; marker?: boolean }) {
  return (
    <svg width={22} height={12} aria-hidden="true" className="shrink-0">
      {props.line !== false && <line x1={1} x2={21} y1={6} y2={6} stroke={props.color} strokeWidth={2} strokeLinecap="round" />}
      {props.marker !== false && <Marker shape={props.shape} x={11} y={6} color={props.color} size={8} />}
    </svg>
  );
}

function XYChart(props: {
  series: XYSeries[];
  x: Axis;
  y: Axis;
  height?: number;
  label: string; // what the chart shows, for screen readers
  marker?: { x: number; label: string }; // a vertical line marking one x value
}) {
  const [ref, width] = useWidth();
  const [hover, setHover] = useState<{ s: number; p: number } | null>(null);
  const height = props.height ?? 300;

  const points = props.series.flatMap((s) => s.points);
  const plotRight = Math.max(width - MARGIN.right, MARGIN.left + 1);
  const plotBottom = height - MARGIN.bottom;
  const xDomain = domain(props.x, points.map((p) => p.x));
  const yDomain = domain(props.y, points.map((p) => p.y));
  const sx = scale(props.x, xDomain, MARGIN.left, plotRight);
  const sy = scale(props.y, yDomain, plotBottom, MARGIN.top);

  const nearest = (px: number, py: number) => {
    let best: { s: number; p: number; d: number } | null = null;
    props.series.forEach((s, si) => {
      if (s.markers === false) return; // reference lines aren't data to inspect
      s.points.forEach((p, pi) => {
        const d = Math.hypot(sx(p.x) - px, sy(p.y) - py);
        if (d <= HIT_RADIUS && (!best || d < best.d)) best = { s: si, p: pi, d };
      });
    });
    return best as { s: number; p: number } | null;
  };

  const hovered = hover ? { series: props.series[hover.s], point: props.series[hover.s].points[hover.p] } : null;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted">
        {props.series.map((s) => (
          <span key={s.id} className="inline-flex items-center gap-1.5">
            <LegendKey shape={s.shape} color={s.color} line={s.line !== false && s.points.length > 1} marker={s.markers !== false} />
            {s.label}
          </span>
        ))}
      </div>
      <div ref={ref} className="relative" onPointerLeave={() => setHover(null)}>
        {width > 0 && (
          <svg
            width={width}
            height={height}
            role="img"
            aria-label={props.label}
            className="block select-none"
            onPointerMove={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              const found = nearest(e.clientX - rect.left, e.clientY - rect.top);
              setHover(found);
            }}
          >
            {/* Grid and axes: solid hairlines, one step off the surface */}
            {ticks(props.y, yDomain).map((t) => (
              <g key={`y${t}`}>
                <line x1={MARGIN.left} x2={plotRight} y1={sy(t)} y2={sy(t)} stroke={GRID} strokeWidth={1} />
                <text x={MARGIN.left - 8} y={sy(t)} dy="0.32em" textAnchor="end" fontSize={11} fill={AXIS_TEXT} className="tabular-nums">
                  {props.y.format(t)}
                </text>
              </g>
            ))}
            {ticks(props.x, xDomain).map((t) => (
              <g key={`x${t}`}>
                <line x1={sx(t)} x2={sx(t)} y1={MARGIN.top} y2={plotBottom} stroke={GRID} strokeWidth={1} opacity={0.6} />
                <text x={sx(t)} y={plotBottom + 16} textAnchor="middle" fontSize={11} fill={AXIS_TEXT} className="tabular-nums">
                  {props.x.format(t)}
                </text>
              </g>
            ))}
            <line x1={MARGIN.left} x2={plotRight} y1={plotBottom} y2={plotBottom} stroke={AXIS_TEXT} strokeWidth={1} />
            <text x={MARGIN.left} y={14} fontSize={11} fill={AXIS_TEXT}>
              {props.y.label}
            </text>
            <text x={(MARGIN.left + plotRight) / 2} y={height - 6} textAnchor="middle" fontSize={11} fill={AXIS_TEXT}>
              {props.x.label}
            </text>

            {props.marker && (
              <g>
                <line x1={sx(props.marker.x)} x2={sx(props.marker.x)} y1={MARGIN.top} y2={plotBottom} stroke={LABEL_TEXT} strokeWidth={1} />
                {/* Left of the line: series labels sit at the right end of the plot */}
                <text x={sx(props.marker.x) - 6} y={MARGIN.top + 12} textAnchor="end" fontSize={11} fill={LABEL_TEXT}>
                  {props.marker.label}
                </text>
              </g>
            )}

            {/* Hover crosshair on the point found */}
            {hovered && (
              <line
                x1={sx(hovered.point.x)}
                x2={sx(hovered.point.x)}
                y1={MARGIN.top}
                y2={plotBottom}
                stroke={AXIS_TEXT}
                strokeWidth={1}
                opacity={0.5}
              />
            )}

            {props.series.map((s) => (
              <g key={s.id}>
                {s.line !== false && s.points.length > 1 && (
                  <polyline
                    points={s.points.map((p) => `${sx(p.x)},${sy(p.y)}`).join(" ")}
                    fill="none"
                    stroke={s.color}
                    strokeWidth={2}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                )}
                {s.markers !== false &&
                  s.points.map((p, i) => <Marker key={i} shape={s.shape} x={sx(p.x)} y={sy(p.y)} color={s.color} />)}
              </g>
            ))}

            {/* Direct labels at each series' last point, in text ink beside the colored mark */}
            {props.series.map((s) => {
              const last = s.points[s.points.length - 1];
              if (!last || s.endLabel === false) return null;
              const x = sx(last.x);
              const nearRight = x > plotRight - 120;
              return (
                <text
                  key={`label-${s.id}`}
                  x={nearRight ? x - 10 : x + 10}
                  y={sy(last.y) - 10}
                  textAnchor={nearRight ? "end" : "start"}
                  fontSize={11}
                  fontWeight={500}
                  fill={LABEL_TEXT}
                  stroke={SURFACE}
                  strokeWidth={3}
                  paintOrder="stroke"
                >
                  {s.label}
                </text>
              );
            })}

            {hovered && <Marker shape={hovered.series.shape} x={sx(hovered.point.x)} y={sy(hovered.point.y)} color={hovered.series.color} size={13} />}

            {/* Keyboard: every point can be focused, and shows the same tooltip as on hover */}
            {props.series.map((s, si) =>
              (s.markers === false ? [] : s.points).map((p, pi) => (
                <circle
                  key={`focus-${s.id}-${pi}`}
                  cx={sx(p.x)}
                  cy={sy(p.y)}
                  r={12}
                  fill="transparent"
                  tabIndex={0}
                  aria-label={`${s.label}: ${p.value}, ${p.details.join(", ")}`}
                  onFocus={() => setHover({ s: si, p: pi })}
                  onBlur={() => setHover(null)}
                  className="outline-none"
                />
              ))
            )}
          </svg>
        )}
        {hovered && (
          <div
            className="pointer-events-none absolute z-10 min-w-40 -translate-x-1/2 -translate-y-full rounded-md bg-ink px-2.5 py-1.5 text-xs text-cream shadow-sm"
            style={{
              left: Math.min(Math.max(sx(hovered.point.x), 90), width - 90),
              top: sy(hovered.point.y) - 12,
            }}
          >
            <div className="font-semibold tabular-nums">{hovered.point.value}</div>
            <div className="mt-0.5 flex items-center gap-1.5 text-cream/75">
              <svg width={12} height={4} aria-hidden="true">
                <line x1={0} x2={12} y1={2} y2={2} stroke={hovered.series.color} strokeWidth={2} />
              </svg>
              {hovered.series.label}
            </div>
            {hovered.point.details.map((d) => (
              <div key={d} className="text-cream/75 tabular-nums">
                {d}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export default XYChart;
