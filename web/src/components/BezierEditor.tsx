import React, { useRef, useState } from "react";

interface BezierEditorProps {
  value: [number, number, number, number];
  onChange: (next: [number, number, number, number]) => void;
}

export const BezierEditor: React.FC<BezierEditorProps> = ({ value, onChange }) => {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [dragging, setDragging] = useState<1 | 2 | null>(null);

  const size = 148;
  const pad = 16;
  const inner = size - pad * 2;

  const toSvg = (x: number, y: number) => ({
    cx: pad + x * inner,
    cy: pad + (1 - y) * inner,
  });

  const p1 = toSvg(value[0], value[1]);
  const p2 = toSvg(value[2], value[3]);
  const start = toSvg(0, 0);
  const end = toSvg(1, 1);

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!dragging || !svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    const nx = Math.max(0, Math.min(1, (e.clientX - rect.left - pad) / inner));
    const ny = Math.max(-0.35, Math.min(1.35, 1 - (e.clientY - rect.top - pad) / inner));
    const rx = Number(nx.toFixed(2));
    const ry = Number(ny.toFixed(2));
    if (dragging === 1) {
      onChange([rx, ry, value[2], value[3]]);
    } else {
      onChange([value[0], value[1], rx, ry]);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <svg
        ref={svgRef}
        width={size}
        height={size}
        style={{
          background: "#f8fafc",
          border: "1px solid #cbd5e1",
          borderRadius: 8,
          touchAction: "none",
        }}
        onPointerMove={handlePointerMove}
        onPointerUp={() => setDragging(null)}
        onPointerLeave={() => setDragging(null)}
      >
        <rect
          x={pad}
          y={pad}
          width={inner}
          height={inner}
          fill="none"
          stroke="#cbd5e1"
          strokeDasharray="3 3"
        />
        <line x1={start.cx} y1={start.cy} x2={p1.cx} y2={p1.cy} stroke="#64748b" strokeWidth={1.5} />
        <line x1={end.cx} y1={end.cy} x2={p2.cx} y2={p2.cy} stroke="#64748b" strokeWidth={1.5} />
        <path
          d={`M ${start.cx} ${start.cy} C ${p1.cx} ${p1.cy}, ${p2.cx} ${p2.cy}, ${end.cx} ${end.cy}`}
          fill="none"
          stroke="#2563eb"
          strokeWidth={2.5}
        />
        <circle
          cx={p1.cx}
          cy={p1.cy}
          r={6}
          fill="#e11d48"
          stroke="#ffffff"
          strokeWidth={1.5}
          style={{ cursor: "grab" }}
          onPointerDown={() => setDragging(1)}
        />
        <circle
          cx={p2.cx}
          cy={p2.cy}
          r={6}
          fill="#2563eb"
          stroke="#ffffff"
          strokeWidth={1.5}
          style={{ cursor: "grab" }}
          onPointerDown={() => setDragging(2)}
        />
      </svg>
      <div className="tabular" style={{ fontSize: 11, color: "var(--muted)" }}>
        cubic-bezier({value.join(", ")})
      </div>
    </div>
  );
};
