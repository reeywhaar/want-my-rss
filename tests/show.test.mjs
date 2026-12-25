import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { launch, sleep, waitFor } from "./firefox.mjs";
import { serve } from "./server.mjs";

const DAY = 24 * 60 * 60 * 1000;
const now = Date.now();

const pages = {
  // A post every 2 days, the latest a day ago
  "/activity.rss": `<?xml version="1.0"?><rss version="2.0"><channel><title>Activity</title>
    ${[1, 3, 5, 7, 9]
      .map(
        (days) =>
          `<item><title>${days} days ago</title><pubDate>${new Date(now - days * DAY).toUTCString()}</pubDate></item>`
      )
      .join("")}
    </channel></rss>`,
};

let firefox;
let server;

before(
  async () => {
    server = await serve(pages);
    // A 1x1 png, and a feed whose items show it in all the ways a feed can
    pages["/pixel.png"] = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
      "base64"
    );
    pages["/media.rss"] =
      `<?xml version="1.0"?><rss version="2.0"><channel><title>Media</title>
    <item><title>With media</title>
      <description><![CDATA[<p>Text <img src="${server.url}/pixel.png?inline"></p>
        <a href="${server.url}/elsewhere"><img src="${server.url}/pixel.png?linked"></a>
        <figure><img src="${server.url}/pixel.png?figure"><figcaption>Caption</figcaption></figure>]]></description>
    </item></channel></rss>`;
    firefox = await launch();
  },
  { timeout: 60000 }
);

after(async () => {
  await firefox?.close();
  await server?.close();
});

/** Opens the feed preview for a path on the test server and returns what it rendered */
async function preview(path) {
  const url = `${server.url}${path}`;
  const tab = await firefox.newTab(
    firefox.extUrl(`show.html?url=${encodeURI(url)}`)
  );
  const read = () =>
    firefox.evaluate(
      tab,
      `(() => {
        const items = [...document.querySelectorAll("#items > .item")]
          .sort((a, b) => a.dataset.index - b.dataset.index)
          .map((el) => el.querySelector(".item__title").textContent.trim());
        const error = document.querySelector("body > div > div > h1")?.textContent ?? null;
        if (!items.length && !error) return null;
        return {
          title: document.querySelector(".header__title")?.textContent.trim() ?? null,
          activity: document.querySelector(".header__activity")?.textContent.replace(/\\s+/g, " ").trim() ?? null,
          items,
          error,
        };
      })()`
    );
  return {
    tab,
    ...((await waitFor(read)) ?? {
      title: null,
      items: [],
      error: "nothing rendered",
    }),
  };
}

test("renders RSS with junk before the XML declaration (#7)", async () => {
  const { title, items, error } = await preview("/testdata/broken.rss");
  assert.deepEqual(
    { title, items, error },
    {
      title: "Title with html</div>",
      items: ["Title with html</b>", 'Title with quote in " it'],
      error: null,
    }
  );
});

test("renders Atom without an XML declaration (#9)", async () => {
  const { title, items, error } = await preview("/testdata/loose-atom.xml");
  assert.equal(error, null);
  assert.equal(title, "Siemens ProductCERT Security Advisories");
  assert.equal(items.length, 125);
  assert.equal(
    items[0],
    "SSA-982399 (Last Update: 2018-12-17): Missing Authentication in TIM 1531 IRC Modules"
  );
});

test("shows not found for a missing feed", async () => {
  const { items, error } = await preview("/testdata/missing.xml");
  assert.deepEqual(items, []);
  assert.equal(error, "404");
});

test("shows how often the feed posts", async () => {
  const { activity } = await preview("/activity.rss");
  assert.equal(activity, "~4 posts a week · Latest: A day ago");
});

test("no activity line without item dates", async () => {
  const { activity, items } = await preview("/testdata/loose-atom.xml");
  assert.equal(items.length, 125);
  assert.equal(activity, null);
});

test("renders the body of JSON Feed items", async () => {
  pages["/feed.json"] = JSON.stringify({
    version: "https://jsonfeed.org/version/1.1",
    title: "JSON",
    items: [{ id: "1", title: "Post", content_html: "<p>Body text</p>" }],
  });
  const { tab, items, error } = await preview("/feed.json");
  assert.deepEqual({ items, error }, { items: ["Post"], error: null });
  const body = () =>
    firefox.evaluate(
      tab,
      `document.querySelector("#items .item__content")?.textContent.trim()`
    );
  await waitFor(async () => (await body()) === "Body text");
  assert.equal(await body(), "Body text");
});

test("dates that aren't relative spell the month out", async () => {
  const old = new Date(now - 100 * DAY);
  pages["/old.rss"] =
    `<?xml version="1.0"?><rss version="2.0"><channel><title>Old</title><description>Old posts</description>
    <item><title>Recent</title><pubDate>${new Date(now - 2 * DAY).toUTCString()}</pubDate></item>
    <item><title>Old</title><pubDate>${old.toUTCString()}</pubDate></item>
    </channel></rss>`;
  const { tab } = await preview("/old.rss");
  const dates = () =>
    firefox.evaluate(
      tab,
      `[...document.querySelectorAll("#items .item__pubDate")].map((el) => el.textContent.trim())`
    );
  // Like 11/14/2026 or 14.11.2026, which reads differently from place to place
  const allNumbers = /\d+[./-]\d+[./-]\d+/;

  const [recent, past] = await dates();
  assert.equal(recent, "2 days ago");
  assert.doesNotMatch(past, allNumbers);
  assert.match(
    past,
    new RegExp(`\\b${old.getFullYear()}\\b`),
    "older than a month: an absolute date"
  );

  await firefox.extension(
    `browser.storage.sync.set({ useRelativeTime: false })`
  );
  try {
    await waitFor(async () => (await dates())[0] !== "2 days ago");
    const [recentAbsolute] = await dates();
    assert.doesNotMatch(recentAbsolute, allNumbers);
    assert.notEqual(recentAbsolute, "2 days ago", "relative time off");
  } finally {
    await firefox.extension(`browser.storage.sync.remove("useRelativeTime")`);
  }
});

test("lists article titles in a column beside the articles, where there's room", async () => {
  const HOUR = 60 * 60 * 1000;
  const text =
    `<p>${"Some words to make the article tall. ".repeat(60)}</p>`.repeat(4);
  // A description of its own, or the page header takes an article's and fills the window
  pages["/titles.rss"] =
    `<?xml version="1.0"?><rss version="2.0"><channel><title>Titles</title><description>Posts</description>
    ${Array.from(
      { length: 30 },
      (_, i) =>
        `<item><title>Post ${i + 1}</title><pubDate>${new Date(now - (i * 7 + 3) * HOUR).toUTCString()}</pubDate>
        <description><![CDATA[${text}]]></description></item>`
    ).join("")}
    </channel></rss>`;
  const { tab } = await preview("/titles.rss");
  const column = () =>
    firefox.evaluate(
      tab,
      `(() => {
      const column = document.querySelector(".titles");
      return {
        shown: getComputedStyle(column).display !== "none",
        titles: [...column.querySelectorAll(".titles__title")].map((el) => el.textContent),
        dates: [...column.querySelectorAll(".titles__date")].slice(0, 3).map((el) => el.textContent),
        current: column.querySelector("[aria-current] .titles__title")?.textContent ?? null,
      };
    })()`
    );

  // Marked once the page has finished setting up, a moment after the articles show
  await waitFor(async () => (await column()).current);
  const first = await column();
  assert.equal(first.shown, true, "the test window is wide enough for it");
  assert.deepEqual(
    first.titles,
    Array.from({ length: 30 }, (_, i) => `Post ${i + 1}`)
  );
  assert.deepEqual(first.dates, [
    "3 hours ago",
    "10 hours ago",
    "17 hours ago",
  ]);
  assert.equal(first.current, "Post 1");

  // Picking a title scrolls its article to the top, without loading those passed
  const link = await firefox.evaluate(
    tab,
    `(() => {
    const column = document.querySelector(".titles");
    const link = column.querySelectorAll(".titles__link")[19];
    column.scrollTop += link.getBoundingClientRect().top - innerHeight / 2;
    return link.getBoundingClientRect().toJSON();
  })()`
  );
  await firefox.send("input.performActions", {
    context: tab,
    actions: [
      {
        type: "pointer",
        id: "mouse",
        parameters: { pointerType: "mouse" },
        actions: [
          {
            type: "pointerMove",
            x: Math.round(link.x + 20),
            y: Math.round(link.y + 10),
          },
          { type: "pointerDown", button: 0 },
          { type: "pointerUp", button: 0 },
        ],
      },
    ],
  });
  // Its top just below the bar at the top
  const articleTop = () =>
    firefox.evaluate(
      tab,
      `(() => {
      const article = document.getElementById("item-19");
      return Math.round(article.getBoundingClientRect().top - parseFloat(getComputedStyle(article).scrollMarginTop));
    })()`
    );
  await waitFor(async () => (await articleTop()) === 0);
  assert.equal(await articleTop(), 0);
  assert.equal((await column()).current, "Post 20");
  assert.equal(
    await firefox.evaluate(
      tab,
      `!!document.querySelector("#item-9 .item__content").dataset.content`
    ),
    true,
    "an article passed on the way stays unloaded"
  );

  // Gone without room for it
  const chrome = (
    await firefox.send("browsingContext.getTree", { "moz:scope": "chrome" })
  ).contexts[0].context;
  const resize = (width) =>
    firefox.send("script.evaluate", {
      expression: `window.resizeTo(${width}, window.outerHeight)`,
      target: { context: chrome },
      awaitPromise: false,
    });
  const width = (
    await firefox.send("script.evaluate", {
      expression: "window.outerWidth",
      target: { context: chrome },
      awaitPromise: false,
    })
  ).result.value;
  try {
    await resize(1100);
    await waitFor(async () => !(await column()).shown);
    assert.equal((await column()).shown, false);
  } finally {
    await resize(width);
  }
});

test("the sidebar can be turned off, and on again, without a reload (#95)", async () => {
  const { tab } = await preview("/activity.rss");
  const column = () =>
    firefox.evaluate(
      tab,
      `(() => {
      const column = document.querySelector(".titles");
      return {
        shown: getComputedStyle(column).display !== "none",
        current: column.querySelector("[aria-current] .titles__title")?.textContent ?? null,
        articlesLeft: Math.round(document.getElementById("items").getBoundingClientRect().left),
      };
    })()`
    );
  await waitFor(async () => (await column()).current);
  const on = await column();
  assert.equal(on.shown, true, "shown by default");

  try {
    await firefox.extension(`browser.storage.sync.set({ showSidebar: false })`);
    await waitFor(async () => !(await column()).shown);
    const off = await column();
    assert.equal(off.shown, false);
    assert.ok(
      off.articlesLeft < on.articlesLeft,
      "the articles take its place"
    );

    await firefox.extension(`browser.storage.sync.set({ showSidebar: true })`);
    await waitFor(async () => (await column()).shown);
    assert.deepEqual(await column(), on);
  } finally {
    await firefox.extension(`browser.storage.sync.remove("showSidebar")`);
  }
});

test("articles on screen keep still once a picked one is reached", async () => {
  // Short articles, like a link aggregator's, and one long one
  pages["/short.rss"] =
    `<?xml version="1.0"?><rss version="2.0"><channel><title>Short</title><description>Links</description>
    ${Array.from(
      { length: 30 },
      (_, i) =>
        `<item><title>Link ${i + 1}</title><description><![CDATA[<p>${
          i === 16
            ? "Long. ".repeat(2000)
            : `<a href="${server.url}/c/${i}">Comments</a>`
        }</p>]]></description></item>`
    ).join("")}
    </channel></rss>`;
  const { tab } = await preview("/short.rss");
  await waitFor(() =>
    firefox.evaluate(tab, `!!document.querySelector(".titles [aria-current]")`)
  );

  assert.equal(
    await firefox.evaluate(
      tab,
      `(() => {
      const below = [...document.querySelectorAll("#items > .item")].find((el) => el.getBoundingClientRect().top > innerHeight);
      return !below.querySelector(".item__content").dataset.content;
    })()`
    ),
    true,
    "the article below the screen has its content before it comes into view"
  );

  const link = await firefox.evaluate(
    tab,
    `(() => {
    const column = document.querySelector(".titles");
    const link = column.querySelectorAll(".titles__link")[14];
    column.scrollTop += link.getBoundingClientRect().top - innerHeight / 2;
    return link.getBoundingClientRect().toJSON();
  })()`
  );
  await firefox.send("input.performActions", {
    context: tab,
    actions: [
      {
        type: "pointer",
        id: "mouse",
        parameters: { pointerType: "mouse" },
        actions: [
          {
            type: "pointerMove",
            x: Math.round(link.x + 20),
            y: Math.round(link.y + 10),
          },
          { type: "pointerDown", button: 0 },
          { type: "pointerUp", button: 0 },
        ],
      },
    ],
  });
  const onScreen = () =>
    firefox.evaluate(
      tab,
      `[...document.querySelectorAll("#items > .item")]
      .map((el) => [el.id, el.getBoundingClientRect().toJSON()])
      .filter(([, r]) => r.bottom > 0 && r.top < innerHeight)
      .map(([id, r]) => [id, Math.round(r.top), Math.round(r.height)])`
    );
  // Reached: its top just below the bar
  await waitFor(() =>
    firefox.evaluate(
      tab,
      `(() => {
      const article = document.getElementById("item-14");
      return Math.round(article.getBoundingClientRect().top - parseFloat(getComputedStyle(article).scrollMarginTop)) === 0;
    })()`
    )
  );
  await sleep(300);
  const reached = await onScreen();
  await sleep(1500);
  assert.deepEqual(await onScreen(), reached);

  const expand = (n) =>
    firefox.evaluate(
      tab,
      `getComputedStyle(document.querySelector("#item-${n} .item__expand")).display !== "none"`
    );
  assert.equal(await expand(16), true, "the long article can be expanded");
  assert.equal(await expand(15), false, "a short one has nothing to expand");
});

test("shows a bar with the title and subscribe button once the page title has left the screen", async () => {
  pages["/bar.rss"] =
    `<?xml version="1.0"?><rss version="2.0"><channel><title>Feed with a bar</title><description>Posts</description>
    ${Array.from({ length: 10 }, (_, i) => `<item><title>Post ${i + 1}</title><description><![CDATA[<p>${"Words. ".repeat(300)}</p>]]></description></item>`).join("")}
    </channel></rss>`;
  const { tab } = await preview("/bar.rss");
  const bar = () =>
    firefox.evaluate(
      tab,
      `(() => {
      const bar = document.querySelector(".topbar");
      return {
        visible: getComputedStyle(bar).visibility === "visible",
        title: bar.querySelector(".topbar__title").textContent,
        subscribe: !!bar.querySelector("subscribe-button"),
      };
    })()`
    );

  assert.deepEqual(await bar(), {
    visible: false,
    title: "Feed with a bar",
    subscribe: true,
  });

  await firefox.evaluate(
    tab,
    `(scrollTo(0, document.querySelector(".header__title").getBoundingClientRect().bottom + scrollY + 50), true)`
  );
  await waitFor(async () => (await bar()).visible);
  assert.equal((await bar()).visible, true, "title scrolled off");

  await firefox.evaluate(tab, `(scrollTo(0, 0), true)`);
  await waitFor(async () => !(await bar()).visible);
  assert.equal((await bar()).visible, false, "back at the top");
});

test("hides media behind placeholders, loading it only when asked", async () => {
  await firefox.extension(`browser.storage.sync.set({ hideMedia: true })`);
  try {
    const { tab } = await preview("/media.rss");
    const media = () =>
      firefox.evaluate(
        tab,
        `({
        images: document.querySelectorAll("#items img").length,
        placeholders: document.querySelectorAll("#items .media-placeholder").length,
      })`
      );
    const loaded = () =>
      server.requests.filter((x) => x.startsWith("/pixel.png")).sort();

    await waitFor(async () => (await media()).placeholders === 3);
    assert.deepEqual(await media(), { images: 0, placeholders: 3 });
    await sleep(500);
    assert.deepEqual(loaded(), [], "nothing hidden was downloaded");
    assert.equal(
      await firefox.evaluate(
        tab,
        `document.querySelector("figcaption")?.textContent`
      ),
      "Caption",
      "text around media stays"
    );

    // The one in a link shows up instead of following the link
    await firefox.evaluate(
      tab,
      `document.querySelector("#items a .media-placeholder").click()`
    );
    assert.deepEqual(await media(), { images: 1, placeholders: 2 });
    assert.match(await firefox.evaluate(tab, "location.href"), /show\.html/);
    await waitFor(() => loaded().length === 1);
    assert.deepEqual(loaded(), ["/pixel.png?linked"]);

    // Turning it off in preferences brings back the rest
    await firefox.extension(`browser.storage.sync.set({ hideMedia: false })`);
    await waitFor(async () => (await media()).placeholders === 0);
    assert.deepEqual(await media(), { images: 3, placeholders: 0 });
  } finally {
    await firefox.extension(`browser.storage.sync.remove("hideMedia")`);
  }
});

test("markup in the feed url stays text", async () => {
  // Any site can send a user here: clicking a feed link redirects to the preview
  const payload = (name) =>
    `?x="><b id="pwned">BOLD</b><img src="${server.url}/pwned-${name}.png">`;
  const injected = (tab) =>
    firefox.evaluate(
      tab,
      `!!document.querySelector("#pwned, img[src*=pwned]")`
    );
  const loaded = () => server.requests.filter((x) => x.startsWith("/pwned"));

  const missing = `${server.url}/missing${payload("404")}`;
  const notFound = await preview(`/missing${payload("404")}`);
  assert.equal(notFound.error, "404");
  assert.equal(await injected(notFound.tab), false, "404 page");
  assert.equal(
    await firefox.evaluate(
      notFound.tab,
      `document.querySelector("body > div a").textContent`
    ),
    missing
  );

  const feed = `${server.url}/activity.rss${payload("render")}`;
  const rendered = await preview(`/activity.rss${payload("render")}`);
  assert.equal(rendered.error, null);
  assert.equal(await injected(rendered.tab), false, "feed preview");
  assert.equal(
    await firefox.evaluate(
      rendered.tab,
      `document.querySelector("subscribe-button").getAttribute("link")`
    ),
    feed,
    "subscribe still gets the real url"
  );

  await sleep(500);
  assert.deepEqual(loaded(), []);
});
