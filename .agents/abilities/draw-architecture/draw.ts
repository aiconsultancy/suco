const icons = {
  code: "M8 6l-6 6 6 6M16 6l6 6-6 6M14 3l-4 18",
  file: "M5 2h9l5 5v15H5z M14 2v6h5M9 12h6M9 16h4",
  run: "M5 3l15 9-15 9z",
  store:
    "M3 6a9 4 0 1 0 18 0a9 4 0 1 0-18 0v12a9 4 0 0 0 18 0V6M3 12a9 4 0 0 0 18 0",
  layers: "M2 7l10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5",
  check: "M12 2l9 4v5q0 7-9 11-9-4-9-11V6zM8 12l3 3 5-6",
  clock: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 6v6l4 2",
  branch: "M4 3v13q0 4 4 4h11M4 7h15M15 3l4 4-4 4M15 16l4 4-4 4",
  pulse: "M1 12h5l4-9 4 18 4-9h5",
  terminal: "M3 5l7 7-7 7M13 19h8",
};

const colors = {
  ink: ["#202a35", "#ffffff", "#d0dce6"],
  sky: ["#e8efff", "#193b99", "#354e80"],
  leaf: ["#def3e7", "#105e3c", "#285441"],
  zest: ["#ffead6", "#9b3909", "#773c20"],
} as const;

type Card = readonly [
  keyof typeof icons,
  string,
  string,
  keyof typeof colors,
  string,
];
type Row = readonly [Card, ...Card[]];

const escape = (value: string) =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
const width = 720;
const step = 118;
const height = 80;
const centre = (index: number, count: number) =>
  18 + ((index + 0.5) * 684) / count;

const card = (
  [icon, label, detail, color, note]: Card,
  i: number,
  row: readonly Card[],
) => {
  const [fill, ink, muted] = colors[color];
  const w = 684 / row.length - 16;
  const x = centre(i, row.length) - w / 2;
  return `<g transform="translate(${x} 0)">
    <desc>${escape(note)}</desc>
    <rect width="${w}" height="${height}" rx="13" fill="${fill}"/>
    <path transform="translate(16 28)" d="${icons[icon]}" stroke="${ink}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
    <text x="54" y="35" fill="${ink}" font-size="19" font-weight="700">${escape(label)}</text>
    <text x="54" y="58" fill="${muted}" font-size="16">${escape(detail)}</text>
  </g>`;
};

// Connect parallel lanes directly. A change of lane count joins or splits at the midpoint.
const connect = (from: Row, to: Row) => {
  const joined = from.length !== to.length;
  const stems = from.map((_, i) => `M${centre(i, from.length)} 80v19`);
  const ends = to.map(
    (_, i) =>
      `<path stroke="#637384" stroke-width="2" marker-end="url(#arrow)" d="M${centre(i, to.length)} 99v13"/>`,
  );
  const n = Math.max(from.length, to.length);
  const bar = joined ? `M${centre(0, n)} 99H${centre(n - 1, n)}` : "";
  return `<path stroke="#637384" stroke-width="2" d="${stems.join("")}${bar}"/>
  ${ends.join("\n  ")}`;
};

export const draw = (number: string, title: string, ...rows: Row[]) => {
  const h = rows.length * step + 64;
  const description = rows
    .map((row) =>
      row.map(([, label, detail]) => `${label}: ${detail}`).join("; "),
    )
    .join(". ");
  const body = rows.map((row, i) => {
    const next = rows[i + 1];
    return `<g transform="translate(0 ${76 + i * step})">
  ${row.map(card).join("\n  ")}
  ${next ? connect(row, next) : "<!-- End of flow -->"}
</g>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${h}" viewBox="0 0 ${width} ${h}" role="img" aria-labelledby="title desc" font-family="Arial, sans-serif">
<title id="title">${escape(title)}</title>
<desc id="desc">${escape(description)}.</desc>
<defs><marker id="arrow" markerWidth="6" markerHeight="6" refX="4" refY="3" orient="auto"><path d="M0 0L5 3 0 6Z" fill="#637384"/></marker></defs>
<rect x="1" y="1" width="718" height="${h - 2}" rx="20" fill="#fffdf9" stroke="#e4dccb" stroke-width="2"/>
<circle cx="45" cy="39" r="18" fill="#b8480b"/>
<text x="45" y="45" text-anchor="middle" fill="white" font-size="16" font-weight="700">${number}</text>
<text x="78" y="47" font-size="24" font-weight="700" fill="#202a35">${escape(title)}</text>
<text x="691" y="45" text-anchor="end" fill="#9b3909" font-size="15" letter-spacing="3" font-weight="700">SUCO</text>
${body.join("\n")}
</svg>
`;
};
