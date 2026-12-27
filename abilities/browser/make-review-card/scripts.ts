/** An area is `[left, top, right, bottom]`, and a picture has the `data` of its pixels. */
const COMPARE = `
  const around = (one, other) => one.map((edge, side) => (side < 2 ? Math.min : Math.max)(edge, other[side]));
  // The smallest area around all pixels that are so, or nothing.
  const boundsOf = ([left, top, right, bottom], isSo) => {
    let found;
    for (let y = top; y < bottom; y += 1) for (let x = left; x < right; x += 1)
      if (isSo(x, y)) found = around(found ?? [x, y, x + 1, y + 1], [x, y, x + 1, y + 1]);
    return found;
  };
  // How far the colours of two pixels are apart, in the channel with the largest step.
  const stepOf = ({ data, width }, [x, y], [toX, toY]) => {
    const [one, other] = [(y * width + x) * 4, (toY * width + toX) * 4];
    return Math.max(Math.abs(data[one] - data[other]), Math.abs(data[one + 1] - data[other + 1]), Math.abs(data[one + 2] - data[other + 2]));
  };
  // What has another colour than the corner of this area, or nothing if it is empty.
  const inkOf = (picture, area) => {
    const inner = area.map((edge, side) => Math.max(0, Math.min(edge, side % 2 ? picture.height : picture.width)));
    return boundsOf(inner, (x, y) => stepOf(picture, [x, y], inner) > 40);
  };
  const compare = (after, before) => {
    const { width, height } = after;
    // If this part of \`after\` is not as \`before\`, \`up\` rows higher, by the mean of its colours. A row that is not there never is.
    const differs = (left, top, up, limit, columns = 8, rows = 8, other = before) => {
      const [right, bottom] = [Math.min(left + columns, width), Math.min(top + rows, height)];
      const most = limit * (right - left) * (bottom - top);
      let sum = 0;
      for (let row = top; row < bottom && !(sum > most); row += 1) {
        for (let at = left * 4; at < right * 4; at += 1) {
          sum += Math.abs(after.data[row * width * 4 + at] - other.data[(row - up) * width * 4 + at]);
        }
      }
      return !(sum <= most);
    };
    const isNew = (left, top, ups, ...size) => ups.every((up) => differs(left, top, up, 30, ...size));
    const steps = (end) => Array.from({ length: Math.ceil(end / 8) }, (_, index) => index * 8);
    const find = (ups) => steps(height).flatMap((top) => steps(width)
      .filter((left) => differs(left, top, 0, 2) && isNew(left, top, ups)).map((left) => [left, top, Math.min(left + 8, width), Math.min(top + 8, height)]));
    // Cells that are near each other are one change. A JPEG is also a little different beside it, so it ends at the last clear pixel.
    const join = (cells, ups) => cells.reduce((areas, area) => {
      const isNear = (one) => [0, 1].every((side) => one[side] < area[side + 2] + 24 && area[side] < one[side + 2] + 24);
      for (let at; (at = areas.findIndex(isNear)) >= 0;) area = around(area, areas.splice(at, 1)[0]);
      return [...areas, area];
    }, []).map((area) => boundsOf(area, (x, y) => ups.every((up) => differs(x, y, up, 15, 1, 1))) ?? area);
    const sizeOf = (areas) => areas.reduce((all, [left, top, right, bottom]) => all + (right - left) * (bottom - top), 0);

    const cells = find([]);
    let areas = join(cells, [0]);
    // If something new, or gone, has moved the rest up or down, find how far. Only a cell with a shape can tell it.
    const shaped = cells.filter(([left, top]) => top > 0 && differs(left, top, 1, 30, 8, 8, after));
    const some = shaped.filter((_, index) => index % Math.ceil(shaped.length / 100) === 0);
    let [moved, most] = [0, some.length / 3];
    for (let up = 1 - before.height; up < height && sizeOf(areas) > (width * height) / 50; up += 1) {
      const hits = some.filter(([left, top]) => !isNew(left, top, [up])).length;
      if (hits > most) [moved, most] = [up, hits];
    }
    let [way, seam, columns] = [moved || height - before.height, Math.min(height, before.height), [0, width]];
    if (moved !== 0) {
      // Above the seam, all is as it was. Then come the new rows, and below them all has moved. A menu beside it can stay.
      columns = [...new Set(shaped.filter(([left, top]) => !isNew(left, top, [way])).map(([left]) => left))];
      const ups = [way - 1, way, way + 1]; // Half a pixel can go up or down.
      const count = (row, ups) => columns.filter((left) => isNew(left, row, ups, 8, 1)).length;
      let [cost, least, first, last] = [0, 0, 0, 0];
      for (let row = 1; row <= Math.min(height - Math.max(way, 0), before.height + Math.min(way, 0)); row += 1) {
        cost += count(row - 1, [0]) - count(row - 1 + Math.max(way, 0), ups);
        if (cost <= least) [first, last, least] = [cost < least ? row : first, row, cost];
      }
      seam = Math.round((first + last) / 2);
      areas = join(find(ups), [0, ...ups]);
    }
    // All in the new rows is one change, also if they are empty.
    const band = [Math.min(...columns), seam, Math.min(width, Math.max(...columns) + 8), seam + Math.max(way, 0)];
    const { true: inside = [], false: beside = [] } = Object.groupBy(areas, (one) => one[1] < band[3] && one[3] > seam);
    if (way !== 0) areas = [...beside, inside.reduce(around, inkOf(after, band) ?? band)];
    // The same area in \`before\`.
    const place = ([left, top, right, bottom]) => [left, top > seam ? Math.max(seam, top - way) : top,
      right, bottom >= band[3] ? bottom - way : Math.min(bottom, seam)];
    const share = Math.max(sizeOf(areas), sizeOf(areas.map(place))) / width / height;
    return { place, more: areas.length > 12, share: Math.min(1, Math.ceil(share * 10000) / 10000),
      areas: areas.toSorted((one, other) => sizeOf([other]) - sizeOf([one])).slice(0, 12).toSorted((one, other) => one[1] - other[1] || one[0] - other[0]) };
  };`;

export const STYLE = `
  * { box-sizing: border-box; margin: 0; }
  body { position: absolute; padding: 2rem; font: 1rem/1.4 system-ui, sans-serif; overflow-wrap: anywhere; color: #1b1f24; background: #f3f5f8; }
  .dark { color: #f0f3f6; background: #212730; } h1 { font-size: 1.7rem; line-height: 1.2; } h1 + p { font-size: 1.1rem; margin: 0.4rem 0 1.2rem; }
  section { display: flex; flex-wrap: wrap; gap: 1rem 2rem; padding: 1rem 0; border-top: 0.08rem solid #8b949e; }
  figure { position: relative; } figure > :is(b, div, i) { position: absolute; }
  figcaption { font-weight: 600; margin-bottom: 0.4rem; } canvas { display: block; outline: 0.08rem solid #8b949e; }
  div { border: 0.12rem solid #c4005f; border-radius: 0.3rem; box-shadow: 0 0 0 0.06rem #fff; }
  i { border: solid #c4005f; border-width: 0.08rem 0 0 0.08rem; translate: -0.08rem -0.08rem; }
  b { display: grid; place-items: center; width: 1.6rem; height: 1.6rem; border-radius: 1rem; line-height: 1; color: #fff; background: #c4005f; }
  li { display: flex; align-items: center; gap: 0.6rem; width: 100%; }`;

/** Compare the pictures, and draw the card in this empty page. All texts are only text, and never HTML. */
const DRAW = `async ({ style, names, files, title, text, crop, marks }) => {${COMPARE}
  const [after, before] = await Promise.all(files.map(async (data, index) => {
    const file = await (await fetch("data:;base64," + data)).blob();
    // This reads no SVG, so nothing in a picture can run.
    const image = await createImageBitmap(file).catch(() => { throw names[index] + " is no PNG, JPEG or WebP"; });
    const { x, y, width, height } = crop ?? { x: 0, y: 0, width: image.width, height: image.height };
    if (x + width > image.width || y + height > image.height) throw "The crop is not inside " + names[index] + ", which has " + image.width + " x " + image.height + " pixels";
    if (Math.max(width, height) > 16384 || width * height > 50e6) throw names[index] + " is too large: " + width + " x " + height + " pixels. Give a crop";
    const picture = new OffscreenCanvas(width, height);
    const context = Object.assign(picture.getContext("2d", { willReadFrequently: true }), { fillStyle: "white" });
    // What is transparent is white.
    context.fillRect(0, 0, width, height);
    context.drawImage(image, -x, -y);
    return { picture, width, height, data: context.getImageData(0, 0, width, height).data };
  }));
  const isCompared = before?.width === after.width;
  const { place = (area) => area, areas = [], ...rest } = isCompared ? compare(after, before) : {};
  const from = [crop?.x ?? 0, crop?.y ?? 0];
  const changes = areas.map(([x, y, right, bottom]) => ({ x: x + from[0], y: y + from[1], width: right - x, height: bottom - y }));
  const comparison = isCompared ? { isSame: areas.length === 0, ...rest, changes } : null;
  if (comparison?.isSame) return { comparison };
  const open = marks.filter(({ area }) => !area).length;
  if (open > 0 && (open !== areas.length || rest.share > 0.3)) throw open + " marks have no area. Give them one, or no marks if most of it is different: " + JSON.stringify(comparison);
  const next = areas.values();
  const edgesOf = ({ x, y, width, height }) => [x, y, x + width, y + height].map((edge, side) => edge - from[side % 2]);
  const marked = marks.map(({ area }) => (area ? edgesOf(area) : next.next().value));
  if (marked.some(([x, y, right, bottom]) => Math.min(x, y) < 0 || right > after.width || bottom > after.height)) throw "The area of a mark is not in what the card shows";
  const boxes = marks.length > 0 ? marked : areas.length > 4 || rest.share > 0.3 ? [] : areas;

  const views = [{ ...after, name: before ? "After" : "Screenshot", place: (area) => area }];
  if (before) views.unshift({ ...before, name: "Before", place });
  // Both pictures show the same part: all that changed, with what is around it.
  const [wide, high] = [Math.max(...views.map(({ width }) => width)), Math.max(...views.map(({ height }) => height))];
  const isWhole = crop || areas.length === 0;
  const near = isWhole ? [0, 0, wide, high] : views.flatMap(({ place }) => [...areas, ...marked].map(place)).reduce(around);
  const [space, slack] = isWhole ? [0, 0] : [72, 24];
  // Each edge is where a straight line meets the fewest other colours, so that it cuts no text or button, if there is such a place.
  const cuts = (count, pixelAt) => Array.from({ length: count }, (_, at) => stepOf(after, pixelAt(at), pixelAt(at + 1))).filter((step) => step > 12).length;
  const pick = (from, to, wanted, costOf) => Array.from({ length: Math.max(0, to - from) + 1 }, (_, index) => from + index)
    .map((at) => [at, costOf(at - 4) + costOf(at + 4), Math.abs(at - wanted)]).sort((one, other) => one[1] - other[1] || one[2] - other[2])[0][0];
  const [top, bottom] = [near[1] - space, near[3] + space].map((wanted) =>
    pick(Math.max(0, wanted - slack), Math.min(high, wanted + slack), wanted, (y) => cuts(wide, (x) => [x, y])));
  // GitHub shows a card about 800 pixels wide, so with 2 times the size, it looks as large as on a screen.
  const need = Math.min(wide, near[2] - near[0] + 2 * space);
  const isBeside = before && (need <= 352 || bottom - top > need);
  const panel = isBeside ? 704 : 1472;
  const scale = Math.min(2, panel / need);
  const reach = Math.min(wide, Math.round(panel / scale));
  const left = pick(Math.max(0, Math.min(wide, near[2] + slack) - reach), Math.min(wide - reach, near[0] - slack), (near[0] + near[2] - reach) / 2,
    (x) => cuts(bottom - top, (y) => [x, top + y]) + cuts(bottom - top, (y) => [x + reach, top + y]));
  const width = Math.max(800, Math.ceil((reach * scale) / (isBeside ? 0.44 : 0.92) - 0.001));

  // The size of each text and mark is in relation to the width.
  const rem = width / 50;
  const make = (parent, tag, textContent = "") => parent.appendChild(Object.assign(document.createElement(tag), { textContent, dir: "auto" }));
  const { head, body } = document;
  make(head, "style", style + "html { font-size: " + rem + "px; } body { width: " + width + "px; }");
  body.className = after.data[0] + after.data[1] + after.data[2] < 384 ? "dark" : "";
  make(body, "h1", title).after(make(body, "p", text));

  const grow = (area, by) => area.map((edge, side) => Math.round(edge + (side < 2 ? -by : by)));
  // What is in each area, from its corner.
  const inks = views.map((view) => boxes.map(view.place).map((area) => (area[1] < area[3] || undefined)
    && inkOf(view, grow(area, 2))?.map((edge, side) => edge - area[side % 2])));
  const section = make(body, "section");
  views.forEach((view, index) => {
    const figure = make(section, "figure");
    make(figure, "figcaption", view.name);
    const canvas = Object.assign(make(figure, "canvas"), { width: Math.round(reach * scale), height: Math.round((bottom - top) * scale) });
    Object.assign(canvas.getContext("2d"), { imageSmoothingEnabled: scale !== 2, imageSmoothingQuality: "high" })
      .drawImage(view.picture, left, top, reach, bottom - top, 0, 0, canvas.width, canvas.height);
    const draw = (tag, area, text) => {
      const [x, y, right, bottom] = area.map((edge, side) => (edge - (side % 2 ? top : left)) * scale);
      Object.assign(make(figure, tag, text).style, { left: x + "px", top: canvas.offsetTop + y + "px", width: right - x + "px", height: bottom - y + "px" });
    };
    boxes.map(view.place).forEach((area, at) => {
      const [here, other, now] = [index, 1 - index, views.length - 1].map((one) => inks[one]?.[at]);
      // Where there is nothing, a box would only confuse, if there is something in the other picture.
      if (!here && other) return;
      const box = grow(area, (rem * 0.22) / scale);
      draw("div", box);
      // The same thing at another place gets a line in both pictures, where it is now.
      if (here && other && [0, 1].every((side) => Math.abs(here[side + 2] - here[side] - other[side + 2] + other[side]) < 3)) {
        if (here[0] !== other[0]) draw("i", [area[0] + now[0], top, area[0] + now[0], bottom]);
        if (here[1] !== other[1]) draw("i", [left, area[1] + now[1], left + reach, area[1] + now[1]]);
      }
      // The number is on the right, or on the left if there it is outside of the picture or hides something.
      const spots = [box[2] + rem / scale, box[0] - rem / scale].map((x) => grow([x, (box[1] + box[3]) / 2, x, (box[1] + box[3]) / 2], (rem * 0.8) / scale));
      const isInside = (spot) => spot[0] >= left && spot[2] <= left + reach;
      if (marks.length > 0) draw("b", spots.find((spot) => isInside(spot) && !inkOf(view, spot)) ?? spots.find(isInside) ?? spots[0], at + 1);
    });
  });
  const key = marks.length > 0 && make(body, "section");
  marks.forEach((mark, index) => {
    const line = make(key, "li", mark.text);
    line.prepend(make(line, "b", index + 1));
  });
  const height = Math.ceil(body.getBoundingClientRect().height);
  if (height > 16384) throw "The card would be " + height + " pixels high. Give a crop";
  return { comparison, size: { width, height } };
}`;
/** `evaluate` does not tell what a script has thrown, so this gives it as a value. */
export const CARD = `(input) => (${DRAW})(input).catch((problem) => ({ problem: String(problem) }))`;
