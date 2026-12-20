export type IconName =
  | "folder-open"
  | "rotate-ccw"
  | "upload"
  | "folder-search"
  | "chevron-down"
  | "chevron-right"
  | "check"
  | "copy"
  | "x"
  | "search"
  | "help-circle"
  | "sparkles";

type SvgShape =
  | { readonly tag: "path"; readonly attrs: Readonly<Record<string, string>> }
  | { readonly tag: "circle"; readonly attrs: Readonly<Record<string, string>> }
  | { readonly tag: "rect"; readonly attrs: Readonly<Record<string, string>> };

const SVG_NS = "http://www.w3.org/2000/svg";

const ICON_SHAPES: Readonly<Record<IconName, readonly SvgShape[]>> = {
  "folder-open": [
    {
      tag: "path",
      attrs: {
        d: "m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"
      }
    }
  ],
  "rotate-ccw": [
    {
      tag: "path",
      attrs: { d: "M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" }
    },
    { tag: "path", attrs: { d: "M3 3v5h5" } }
  ],
  upload: [
    { tag: "path", attrs: { d: "M12 3v12" } },
    { tag: "path", attrs: { d: "m17 8-5-5-5 5" } },
    { tag: "path", attrs: { d: "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" } }
  ],
  "folder-search": [
    {
      tag: "path",
      attrs: {
        d: "M10.7 20H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2v4.1"
      }
    },
    { tag: "path", attrs: { d: "m21 21-1.9-1.9" } },
    { tag: "circle", attrs: { cx: "17", cy: "17", r: "3" } }
  ],
  "chevron-down": [{ tag: "path", attrs: { d: "m6 9 6 6 6-6" } }],
  "chevron-right": [{ tag: "path", attrs: { d: "m9 18 6-6-6-6" } }],
  check: [{ tag: "path", attrs: { d: "M20 6 9 17l-5-5" } }],
  copy: [
    {
      tag: "rect",
      attrs: { width: "14", height: "14", x: "8", y: "8", rx: "2", ry: "2" }
    },
    {
      tag: "path",
      attrs: { d: "M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" }
    }
  ],
  x: [
    { tag: "path", attrs: { d: "M18 6 6 18" } },
    { tag: "path", attrs: { d: "m6 6 12 12" } }
  ],
  search: [
    { tag: "path", attrs: { d: "m21 21-4.34-4.34" } },
    { tag: "circle", attrs: { cx: "11", cy: "11", r: "8" } }
  ],
  "help-circle": [
    { tag: "circle", attrs: { cx: "12", cy: "12", r: "10" } },
    { tag: "path", attrs: { d: "M9 9.5a3 2.5 0 0 1 6 0c0 2-2 2-3 3.5" } },
    { tag: "path", attrs: { d: "M12 17h.01" } }
  ],
  sparkles: [
    {
      tag: "path",
      attrs: {
        d: "M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594z"
      }
    },
    { tag: "path", attrs: { d: "M20 2v4" } },
    { tag: "path", attrs: { d: "M22 4h-4" } },
    { tag: "circle", attrs: { cx: "4", cy: "20", r: "2" } }
  ]
};

function makeSvgNode<K extends keyof SVGElementTagNameMap>(tag: K): SVGElementTagNameMap[K] {
  if (typeof createSvg === "function") {
    return createSvg(tag);
  }
  const doc = typeof activeDocument !== "undefined" ? activeDocument : document;
  return doc.createElementNS(SVG_NS, tag);
}

export function createIconElement(name: IconName, size = 16): SVGSVGElement {
  const svg = makeSvgNode("svg");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");

  for (const shape of ICON_SHAPES[name]) {
    const child = makeSvgNode(shape.tag);
    for (const [key, value] of Object.entries(shape.attrs)) {
      child.setAttribute(key, value);
    }
    svg.appendChild(child);
  }
  return svg;
}
