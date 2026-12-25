// Takes the readme's screenshots, into screenshots/: the extension in headless Firefox,
// reading a made-up feed from a made-up site. Run after compiling: npm run screenshots
//
// The site is served from here, with Firefox sent to it as its http proxy, so the feed
// has a plain address of its own rather than 127.0.0.1 and a port. The pages are then
// put in a drawn browser window, with rounded corners and a shadow on transparency.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { launch, sleep, waitFor } from "../tests/firefox.mjs";
import { serve } from "../tests/server.mjs";

const OUT = resolve(import.meta.dirname, "../screenshots");
// .example is reserved for examples: it can never be somebody's site
const SITE = "http://dailyrefrain.example";
const FEED = `${SITE}/feed.xml`;
// A wide enough window for the titles column, at twice the pixels for sharp images
const WIDTH = 1280;
const HEIGHT = 800;
const SCALE = 2;

// --- Pictures -----------------------------------------------------------------------------

/** A PNG of `width` by `height`, each pixel's [r, g, b] from `pixel(x, y)` */
function png(width, height, pixel) {
  const row = width * 3 + 1;
  const raw = Buffer.alloc(row * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = pixel(x, y);
      const i = y * row + 1 + x * 3;
      raw[i] = r;
      raw[i + 1] = g;
      raw[i + 2] = b;
    }
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bits per channel
  header[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const hex = (s) => [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16));
const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));

/** Hills under a sky with a sun, as a flat illustration */
function landscape({ sky, sun, hills }, width = 1200, height = 600) {
  const [top, bottom] = sky.map(hex);
  const sunColor = hex(sun.color);
  const layers = hills.map((h) => ({ ...h, color: hex(h.color) }));
  return png(width, height, (x, y) => {
    // Nearest hill first
    for (let i = layers.length - 1; i >= 0; i--) {
      const { level, waves, color } = layers[i];
      const line =
        height *
        (level +
          waves.reduce(
            (sum, [amp, freq, phase]) =>
              sum + amp * Math.sin((x / width) * freq + phase),
            0
          ));
      if (y >= line) return color;
    }
    if (Math.hypot(x - sun.x * width, y - sun.y * height) < sun.r * height)
      return sunColor;
    return mix(top, bottom, y / height);
  });
}

const pictures = {
  "/covers/hills.png": landscape({
    sky: ["#9fd3e6", "#f4e3c1"],
    sun: { x: 0.78, y: 0.32, r: 0.09, color: "#fff3c4" },
    hills: [
      {
        level: 0.55,
        waves: [
          [0.06, 5, 0.4],
          [0.02, 13, 1],
        ],
        color: "#8fb39a",
      },
      {
        level: 0.68,
        waves: [
          [0.05, 4, 2],
          [0.02, 11, 0.3],
        ],
        color: "#5f8f6e",
      },
      { level: 0.82, waves: [[0.04, 3, 1.2]], color: "#3f6b4f" },
    ],
  }),
  "/covers/fog.png": landscape({
    sky: ["#d9dde3", "#eef0f2"],
    sun: { x: 0.25, y: 0.3, r: 0.07, color: "#f7f7f2" },
    hills: [
      {
        level: 0.5,
        waves: [
          [0.05, 6, 0],
          [0.02, 15, 2],
        ],
        color: "#c4cad3",
      },
      { level: 0.63, waves: [[0.05, 4, 1.5]], color: "#a9b2be" },
      {
        level: 0.78,
        waves: [
          [0.04, 5, 0.7],
          [0.015, 17, 0],
        ],
        color: "#8a95a4",
      },
    ],
  }),
  "/covers/dusk.png": landscape({
    sky: ["#2e3a6b", "#e8a87c"],
    sun: { x: 0.6, y: 0.62, r: 0.11, color: "#ffd59a" },
    hills: [
      {
        level: 0.62,
        waves: [
          [0.05, 5, 2.4],
          [0.02, 12, 0],
        ],
        color: "#4a4e7a",
      },
      { level: 0.74, waves: [[0.04, 4, 0.2]], color: "#33365c" },
      { level: 0.86, waves: [[0.03, 6, 1]], color: "#22243f" },
    ],
  }),
  // The paper's icon, shown beside its name: a record, for a paper called the Refrain
  "/icon.png": png(160, 160, (x, y) => {
    const d = Math.hypot(x - 80, y - 80);
    if (d > 78 || d < 5) return hex("#fafaf8");
    if (d < 30) return hex("#ffaa00");
    return Math.floor(d / 3) % 2 ? hex("#1f1e24") : hex("#2c2b33");
  }),
};

// --- The feed -------------------------------------------------------------------------------
// A small town's newspaper, where every headline is a line from a song: the lines the
// extension's releases are named after, reported as local news.

const DAY = 24 * 60 * 60 * 1000;
const now = Date.now();
const escape = (s) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const stories = [
  {
    title: "I Swear They Moved That Sign",
    section: "Town",
    days: 0.12,
    cover: "/covers/hills.png",
    text: [
      "Residents of Lower Allegro insist the sign at the reservoir crossroads now points four miles north. Four miles north is the sea.",
      "The council denies touching it. A spokesperson added that the sign is \u201cwhere it has always been, broadly speaking.\u201d",
    ],
  },
  {
    title: "Don't Chain My Heart",
    section: "Town",
    days: 1,
    text: [
      "Workers removed three thousand love locks from the old bridge on Tuesday, citing the weight.",
      "Couples are asked to find another way to say it. The florist on Mill Street reports a busy week.",
    ],
  },
  {
    title: "Coastal Service",
    section: "Coast",
    days: 2,
    cover: "/covers/fog.png",
    text: [
      "The 7:40 ferry is back after a winter in dry dock, with a fresh coat of paint and the same timetable nobody believes.",
    ],
  },
  {
    title: "A Go Go",
    section: "Culture",
    days: 4,
    text: [
      "The dance hall on Harbour Street reopens on Friday, sixty years after its last night. Doors at eight. Shoes optional.",
    ],
  },
  {
    title: "Traffic Lights",
    section: "Town",
    days: 7,
    text: [
      "The town's only set of traffic lights turns fifty this week. Drivers celebrated the way they always have: by waiting.",
    ],
  },
  {
    title: "Tu as le droit de tenir le silence",
    section: "Courts",
    days: 12,
    text: [
      "A visitor from our twin town in France has been praised by the magistrate for the quietest hearing on record.",
    ],
  },
  {
    title: "The Direction of the Eye",
    section: "Culture",
    days: 19,
    text: [
      "A study by the museum finds that nine visitors in ten look left first. The gift shop has been moved accordingly.",
    ],
  },
  {
    title: "You Paint Yourself White",
    section: "Coast",
    days: 33,
    text: [
      "Volunteers gave the lighthouse its first fresh coat in a decade. Most of them came home the same colour.",
    ],
  },
  {
    title: "She Sits Alone Waiting for Suggestions",
    section: "Town",
    days: 41,
    text: [
      "The library's new advice desk opens on Tuesdays. So far: three questions about tomatoes, one about the meaning of life.",
    ],
  },
  {
    title: "August 10",
    section: "What's on",
    days: 52,
    cover: "/covers/dusk.png",
    text: [
      "The summer fair returns on August 10, with the pie contest moved indoors after last year's incident with the gulls.",
    ],
  },
  {
    title: "The Past Recedes",
    section: "Coast",
    days: 60,
    text: [
      "The old pier has lost another metre to the tide. Historians call it a lesson. Anglers call it a longer cast.",
    ],
  },
  {
    title: "This Is How We Chill",
    section: "Weather",
    days: 75,
    text: [
      "With a heatwave on the way, the council is opening the ice rink for free. The ice cream van has extended its route to the allotments.",
    ],
  },
];

const when = (story) => new Date(now - story.days * DAY);
const cover = (story) =>
  story.cover
    ? `<figure><img src="${SITE}${story.cover}" alt=""></figure>`
    : "";
const paragraphs = (story) =>
  story.text.map((line) => `<p>${escape(line)}</p>`).join("");
const feed = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/">
<channel>
  <title>The Daily Refrain</title>
  <link>${SITE}/</link>
  <description>News from Port Allegro, as heard on the radio</description>
  <image><url>${SITE}/icon.png</url><title>The Daily Refrain</title><link>${SITE}/</link></image>
  ${stories
    .map(
      (story, i) => `<item>
    <title>${escape(story.title)}</title>
    <link>${SITE}/${story.section.toLowerCase().replace(/\W+/g, "-")}/${stories.length - i}</link>
    <guid>${SITE}/stories/${stories.length - i}</guid>
    <category>${escape(story.section)}</category>
    <dc:creator>Staff reporter</dc:creator>
    <pubDate>${when(story).toUTCString()}</pubDate>
    <description><![CDATA[${paragraphs(story)}${cover(story)}]]></description>
  </item>`
    )
    .join("\n  ")}
</channel>
</rss>`;

// The paper's front page, for the popup to open over
const [lead, ...rest] = stories;
const site = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>The Daily Refrain</title>
<link rel="alternate" type="application/rss+xml" title="The Daily Refrain" href="/feed.xml">
<style>
  /* A scrollbar would sit inside the drawn window */
  html { scrollbar-width: none; }
  body { margin: 0; background: #f7f4ee; color: #1d1c1a; font: 16px/1.5 Georgia, "Times New Roman", serif; }
  .page { max-width: 1060px; margin: 0 auto; padding: 0 32px; }
  .masthead { padding: 26px 0 10px; text-align: center; border-bottom: 3px double #1d1c1a; }
  .masthead h1 { margin: 0; font-size: 58px; line-height: 1.1; letter-spacing: -0.01em; }
  .masthead .motto { margin-top: 2px; font-style: italic; color: #6b675e; }
  .dateline { display: flex; justify-content: space-between; padding: 6px 0; border-bottom: 1px solid #1d1c1a;
    font: 12px system-ui, sans-serif; letter-spacing: 0.05em; text-transform: uppercase; color: #4a4741; }
  .sections a { margin-left: 18px; color: inherit; text-decoration: none; font-weight: 600; }
  .lead { display: grid; grid-template-columns: 1.35fr 1fr; gap: 28px; padding: 24px 0; border-bottom: 1px solid #cfc8b8; }
  .lead img { display: block; width: 100%; border-radius: 2px; }
  .kicker { font: 600 12px system-ui, sans-serif; letter-spacing: 0.08em; text-transform: uppercase; color: #b3261e; }
  .lead h2 { margin: 6px 0 10px; font-size: 38px; line-height: 1.1; }
  .lead p { margin: 0 0 10px; font-size: 18px; color: #3a3833; }
  .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 0 28px; padding-top: 8px; }
  .grid article { padding: 16px 0; border-bottom: 1px solid #e2dccf; }
  .grid h3 { margin: 4px 0 6px; font-size: 21px; line-height: 1.2; }
  .grid p { margin: 0; color: #4a4741; font-size: 15px; }
  .when { font: 12px system-ui, sans-serif; color: #8a8579; }
  figure { margin: 0; }
</style></head><body><div class="page">
<div class="masthead">
  <h1>The Daily Refrain</h1>
  <div class="motto">News from Port Allegro, as heard on the radio</div>
</div>
<div class="dateline">
  <span>${new Date(now).toLocaleDateString("en", { weekday: "long", month: "long", day: "numeric", year: "numeric" })} · Drizzle, then more drizzle</span>
  <span class="sections"><a>Town</a><a>Coast</a><a>Culture</a><a>Weather</a></span>
</div>
<div class="lead">
  <div>${cover(lead)}</div>
  <div>
    <div class="kicker">${escape(lead.section)}</div>
    <h2>${escape(lead.title)}</h2>
    ${paragraphs(lead)}
    <div class="when">${Math.max(1, Math.round(lead.days * 24))} hours ago · Staff reporter</div>
  </div>
</div>
<div class="grid">
  ${rest
    .slice(0, 6)
    .map(
      (story) => `<article>
    <div class="kicker">${escape(story.section)}</div>
    <h3>${escape(story.title)}</h3>
    <p>${escape(story.text[0])}</p>
  </article>`
    )
    .join("")}
</div>
</div></body></html>`;

// --- The browser window ---------------------------------------------------------------------

// Room around the window for its shadow, in page pixels
const MARGIN = 32;
const CHROME = { tabs: 44, toolbar: 41 };

const stroke = (d) =>
  `<svg viewBox="0 0 16 16" class="stroke"><path d="${d}"/></svg>`;
const icons = {
  back: stroke("M10 3 5 8l5 5"),
  forward: stroke("m6 3 5 5-5 5"),
  reload: stroke("M13 8a5 5 0 1 1-1.47-3.54M13 2.5V5h-2.5"),
  lock: `<svg viewBox="0 0 16 16" class="stroke"><rect x="3.5" y="7" width="9" height="6.5" rx="1.5"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/></svg>`,
  menu: stroke("M3 4.5h10M3 8h10M3 11.5h10"),
  star: stroke(
    "M8 2.3l1.73 3.5 3.87.56-2.8 2.73.66 3.85L8 11.12l-3.46 1.82.66-3.85-2.8-2.73 3.87-.56z"
  ),
  extensions: `<svg viewBox="0 0 16 16"><rect x="2" y="2" width="5" height="5" rx="1.2" fill="currentColor"/><rect x="9" y="2" width="5" height="5" rx="1.2" fill="currentColor"/><rect x="2" y="9" width="5" height="5" rx="1.2" fill="currentColor"/><rect x="9.5" y="9.5" width="4" height="4" rx="1" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>`,
  close: stroke("m5 5 6 6m0-6-6 6"),
  plus: stroke("M8 3.5v9M3.5 8h9"),
  // The extension's own toolbar icon, in the window's text color
  feed: `<svg viewBox="0 0 32 32"><circle cx="3" cy="30" r="2.5" fill="currentColor"/><circle cx="0" cy="32" r="17" fill="none" stroke="currentColor" stroke-width="2.5"/><circle cx="0" cy="32" r="28" fill="none" stroke="currentColor" stroke-width="2.5"/></svg>`,
};

/**
 * A page drawing a browser window around `content`: its tab and address bar, with
 * `panel` open under the extension's address bar button when given
 */
function browserWindow({ theme, title, favicon, address, content, panel }) {
  return `<!doctype html><html lang="en" data-theme="${theme}"><head><meta charset="utf-8"><style>
  :root {
    --frame: #f0f0f4; --toolbar: #f9f9fb; --tab: #fff; --urlbar: #f0f0f4; --text: #15141a;
    --faint: #5b5b66; --line: #e0e0e6; --pressed: rgba(21, 20, 26, 0.1); --panel: #fff;
  }
  [data-theme="dark"] {
    --frame: #1c1b22; --toolbar: #2b2a33; --tab: #42414d; --urlbar: #1c1b22; --text: #fbfbfe;
    --faint: #bfbfc9; --line: #0c0c0d; --pressed: rgba(251, 251, 254, 0.14); --panel: #42414d;
  }
  html, body { margin: 0; background: #fff; }
  body { padding: ${MARGIN}px; }
  .window { position: relative; width: ${WIDTH}px; background: var(--frame); color: var(--text);
    font: 13px system-ui, -apple-system, sans-serif; }
  svg { width: 16px; height: 16px; display: block; }
  svg.stroke { fill: none; stroke: currentColor; stroke-width: 1.4; stroke-linecap: round; stroke-linejoin: round; }
  .tabs { height: ${CHROME.tabs}px; display: flex; align-items: center; gap: 6px; padding: 0 8px; box-sizing: border-box; }
  .lights { display: flex; gap: 8px; padding: 0 12px 0 8px; }
  .lights i { width: 12px; height: 12px; border-radius: 50%; background: #ff5f57; }
  .lights i:nth-child(2) { background: #febc2e; }
  .lights i:nth-child(3) { background: #28c840; }
  .tab { width: 240px; height: 32px; display: flex; align-items: center; gap: 8px; padding: 0 8px 0 10px;
    box-sizing: border-box; border-radius: 6px; background: var(--tab); box-shadow: 0 0 4px rgba(0, 0, 0, 0.18); }
  .tab img { width: 16px; height: 16px; border-radius: 3px; }
  .tab .title { flex: 1; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .tab svg, .newtab svg { opacity: 0.7; width: 14px; height: 14px; }
  .newtab { padding: 6px; }
  .toolbar { height: ${CHROME.toolbar}px; display: flex; align-items: center; gap: 2px; padding: 0 6px;
    box-sizing: border-box; background: var(--toolbar); border-bottom: 1px solid var(--line); }
  .button { position: relative; width: 32px; height: 32px; display: grid; place-items: center; border-radius: 4px; }
  .button.off { opacity: 0.4; }
  .button.pressed, .action.pressed { background: var(--pressed); }
  .urlbar { flex: 1; height: 32px; display: flex; align-items: center; gap: 8px; margin: 0 6px;
    padding: 0 4px 0 10px; box-sizing: border-box; border-radius: 4px; background: var(--urlbar); font-size: 14px; }
  .urlbar .identity { display: flex; align-items: center; gap: 6px; opacity: 0.8; }
  .urlbar .identity img { width: 16px; height: 16px; }
  .urlbar .address { flex: 1; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .urlbar .faint { color: var(--faint); }
  .action { width: 28px; height: 28px; display: grid; place-items: center; border-radius: 50%; }
  .urlbar .star { padding: 0 6px; opacity: 0.8; }
  .content, .content img, .content iframe { display: block; width: ${WIDTH}px; height: ${HEIGHT}px; border: 0; }
  /* As round as Firefox's own panels. Firefox pads nothing: the popup fills it, edge to edge */
  .panel { position: absolute; overflow: hidden; border-radius: 16px; background: var(--panel);
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.18), 0 0 0 1px rgba(0, 0, 0, 0.08); }
  .panel img { display: block; }
</style></head><body>
<div class="window">
  <div class="tabs">
    <span class="lights"><i></i><i></i><i></i></span>
    <span class="tab"><img src="${favicon}" alt=""><span class="title">${title}</span>${icons.close}</span>
    <span class="newtab">${icons.plus}</span>
  </div>
  <div class="toolbar">
    <span class="button">${icons.back}</span>
    <span class="button off">${icons.forward}</span>
    <span class="button">${icons.reload}</span>
    <div class="urlbar">
      <span class="identity">${address.identity}</span>
      <span class="address">${address.text}</span>
      ${panel ? `<span class="action pressed">${icons.feed}</span>` : ""}
      <span class="star">${icons.star}</span>
    </div>
    <span class="button">${icons.extensions}</span>
    <span class="button">${icons.menu}</span>
  </div>
  <div class="content">${content}</div>
  ${panel ? `<div class="panel"><img src="${panel}" alt=""></div>` : ""}
</div>
<script>
  // Shots are twice the pixels: shown at half their size. The panel hangs from the address bar button.
  addEventListener("load", () => {
    for (const img of document.querySelectorAll(".content img, .panel img")) img.width = img.naturalWidth / 2;
    const panel = document.querySelector(".panel");
    if (!panel) return;
    const action = document.querySelector(".action").getBoundingClientRect();
    const window_ = document.querySelector(".window").getBoundingClientRect();
    // Its right edge under the button's, as Firefox lines up a panel near the window's edge
    panel.style.top = action.bottom - window_.top + 10 + "px";
    panel.style.left = action.right - window_.left - panel.offsetWidth + 8 + "px";
    document.body.dataset.ready = "true";
  });
</script>
</body></html>`;
}

// Gives a shot of the window rounded corners and a shadow, on transparency
const rounder = `<!doctype html><meta charset="utf-8"><script>
  async function round(src, frame) {
    const img = new Image();
    img.src = src;
    await img.decode();
    const scale = ${SCALE}, margin = ${MARGIN} * scale, radius = 10 * scale;
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth + 2 * margin;
    canvas.height = img.naturalHeight + 2 * margin;
    const ctx = canvas.getContext("2d");
    const shape = () => {
      ctx.beginPath();
      ctx.roundRect(margin, margin, img.naturalWidth, img.naturalHeight, radius);
    };
    ctx.save();
    ctx.shadowColor = "rgba(0, 0, 0, 0.3)";
    ctx.shadowBlur = 28 * scale;
    ctx.shadowOffsetY = 10 * scale;
    ctx.fillStyle = frame;
    shape();
    ctx.fill();
    ctx.restore();
    ctx.save();
    shape();
    ctx.clip();
    ctx.drawImage(img, margin, margin);
    ctx.restore();
    // An edge that shows on a background as dark as the window
    ctx.strokeStyle = "rgba(128, 128, 128, 0.35)";
    ctx.lineWidth = scale;
    shape();
    ctx.stroke();
    return canvas.toDataURL("image/png");
  }
</script>`;

// --- Taking them ----------------------------------------------------------------------------

// Served as the made-up site, and to the pages drawing the window: shots are added as taken
const pages = { "/feed.xml": feed, "/": site, ...pictures };
const server = await serve(pages);
const port = new URL(server.url).port;
const firefox = await launch({
  prefs: {
    // Everything over http goes to the local server, which serves the made-up site
    "network.proxy.type": 1,
    "network.proxy.http": "127.0.0.1",
    "network.proxy.http_port": Number(port),
    // The site's pictures are http on a secure page: show them as they are
    "security.mixed_content.upgrade_display_content": false,
    "layout.css.devPixelsPerPx": String(SCALE),
  },
});

try {
  await mkdir(OUT, { recursive: true });
  const chrome = (
    await firefox.send("browsingContext.getTree", { "moz:scope": "chrome" })
  ).contexts[0].context;
  const inChrome = async (expression) =>
    (
      await firefox.send("script.evaluate", {
        expression,
        target: { context: chrome },
        awaitPromise: false,
      })
    ).result.value;

  /** What `context` shows, or the part of it in `box` (page pixels), as a PNG */
  const capture = async (context, box) => {
    const { data } = await firefox.send("browsingContext.captureScreenshot", {
      context,
      ...(box ? { origin: "document", clip: { type: "box", ...box } } : {}),
    });
    return Buffer.from(data, "base64");
  };

  /** Waits for every image in the page, shadow roots included, to finish loading */
  const imagesLoaded = (tab) =>
    waitFor(() =>
      firefox.evaluate(
        tab,
        `(() => {
          const roots = [document, ...[...document.querySelectorAll("*")].map((el) => el.shadowRoot).filter(Boolean)];
          return roots.every((root) => [...root.querySelectorAll("img")].every((img) => img.complete));
        })()`
      )
    );

  await firefox.extension(`browser.storage.sync.set({ theme: "day" })`);
  const preview = await firefox.newTab(
    firefox.extUrl(`show.html?url=${encodeURI(FEED)}`)
  );

  // The window sized so the page itself is WIDTH by HEIGHT
  await inChrome(`window.resizeTo(${WIDTH}, ${HEIGHT})`);
  await sleep(500);
  const inner = await firefox.evaluate(preview, `[innerWidth, innerHeight]`);
  await inChrome(
    `window.resizeTo(${2 * WIDTH - inner[0]}, ${2 * HEIGHT - inner[1]})`
  );
  await waitFor(async () => {
    const [w, h] = await firefox.evaluate(preview, `[innerWidth, innerHeight]`);
    return w === WIDTH && h === HEIGHT;
  });

  // The preview at the top, with the titles column beside it
  await waitFor(() =>
    firefox.evaluate(
      preview,
      `!!document.querySelector(".titles [aria-current]")`
    )
  );
  await imagesLoaded(preview);
  await sleep(1000);
  pages["/shots/preview.png"] = await capture(preview);

  // The popup, listing a page's feeds
  const links = [
    {
      type: "application/rss+xml",
      url: FEED,
      title: "The Daily Refrain: Top stories",
    },
    {
      type: "application/atom+xml",
      url: `${SITE}/coast.xml`,
      title: "The Daily Refrain: Coast",
    },
    {
      type: "application/feed+json",
      url: `${SITE}/weather.json`,
      title: "The Daily Refrain: Weather",
    },
  ];
  const popup = await firefox.newTab(
    firefox.extUrl(
      `popup.html?links=${encodeURIComponent(JSON.stringify(links))}`
    )
  );
  await waitFor(() =>
    firefox.evaluate(
      popup,
      `document.querySelectorAll(".items__item-link").length === 3`
    )
  );
  await imagesLoaded(popup);
  // As wide as what it lists, the way Firefox sizes the panel
  await firefox.evaluate(
    popup,
    `(document.body.style.width = "max-content", true)`
  );
  await sleep(500);
  const popupBox = await firefox.evaluate(
    popup,
    `(() => { const r = document.body.getBoundingClientRect(); return { x: 0, y: 0, width: r.width, height: r.height }; })()`
  );
  pages["/shots/popup.png"] = await capture(popup, popupBox);

  // Each in the window, as Firefox would show it
  const svg = async (path) =>
    `data:image/svg+xml;base64,${(await readFile(resolve(import.meta.dirname, "../ext", path))).toString("base64")}`;
  const extensionIcon = await svg("icons/icon-color.svg");
  const extensionPage = {
    identity: `<img src="${extensionIcon}" alt=""> Want My RSS`,
    text: `<span class="faint">moz-extension://…/show.html?url=</span>${FEED}`,
  };
  // The site with the popup open over it, then the feed in the preview
  const windows = {
    popup: {
      frame: "#f0f0f4",
      page: browserWindow({
        theme: "light",
        title: "The Daily Refrain",
        favicon: "/icon.png",
        address: { identity: icons.lock, text: "dailyrefrain.example" },
        content: `<iframe src="${SITE}/"></iframe>`,
        panel: "/shots/popup.png",
      }),
    },
    preview: {
      frame: "#f0f0f4",
      page: browserWindow({
        theme: "light",
        title: "The Daily Refrain",
        favicon: extensionIcon,
        address: extensionPage,
        content: `<img src="/shots/preview.png" alt="">`,
      }),
    },
  };
  pages["/mockup/round.html"] = rounder;

  const mockup = await firefox.newTab();
  await firefox.send("browsingContext.setViewport", {
    context: mockup,
    viewport: {
      width: WIDTH + 2 * MARGIN,
      height: CHROME.tabs + CHROME.toolbar + HEIGHT + 2 * MARGIN,
    },
    devicePixelRatio: SCALE,
  });
  for (const [name, { frame, page }] of Object.entries(windows)) {
    pages[`/mockup/${name}.html`] = page;
    await firefox.navigate(mockup, `${server.url}/mockup/${name}.html`);
    await imagesLoaded(mockup);
    if (page.includes(`class="panel"`)) {
      await waitFor(() =>
        firefox.evaluate(mockup, `document.body.dataset.ready === "true"`)
      );
    }
    await sleep(500);
    const box = await firefox.evaluate(
      mockup,
      `document.querySelector(".window").getBoundingClientRect().toJSON()`
    );
    pages[`/shots/window-${name}.png`] = await capture(mockup, {
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height,
    });

    await firefox.navigate(mockup, `${server.url}/mockup/round.html`);
    const png = await firefox.evaluate(
      mockup,
      `round("/shots/window-${name}.png", "${frame}")`
    );
    await writeFile(
      join(OUT, `${name}.png`),
      Buffer.from(png.slice(png.indexOf(",") + 1), "base64")
    );
    console.log(`screenshots/${name}.png`);
  }
} finally {
  await firefox.close();
  await server.close();
}
