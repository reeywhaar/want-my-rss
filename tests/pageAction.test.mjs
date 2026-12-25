import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { launch, sleep, waitFor } from "./firefox.mjs";
import { serve } from "./server.mjs";

const pages = {
  "/feeds.html": `<!doctype html><html><head><title>Feeds</title>
    <link rel="alternate" type="application/rss+xml" title="Posts" href="/rss.xml">
    <link rel="alternate" type="application/atom+xml" href="/atom.xml">
    <link rel="alternate" type="text/html" href="/other.html">
    </head><body>Feeds</body></html>`,
  "/no-feeds.html": `<!doctype html><html><head><title>No feeds</title></head><body>No feeds</body></html>`,
  "/feed-scheme.html": `<!doctype html><html><head><title>feed: links</title>
    <link rel="alternate" type="application/rss+xml" href="feed://example.com/releases.rss">
    <link rel="alternate" type="application/atom+xml" href="feed:http://example.com/atom.xml">
    </head><body><a href="feed://example.com/releases.rss" style="font-size: 40px">Releases</a></body></html>`,
};

let firefox;
let server;
let base;

before(
  async () => {
    server = await serve(pages);
    base = server.url;
    firefox = await launch();
  },
  { timeout: 60000 }
);

after(async () => {
  await firefox?.close();
  await server?.close();
});

test("shows feeds the page advertises", async () => {
  await firefox.newTab(`${base}/feeds.html`);
  const feeds = await waitFor(() =>
    firefox.pageActionFeeds(`${base}/feeds.html`)
  );
  assert.deepEqual(feeds, [
    { type: "application/rss+xml", url: `${base}/rss.xml`, title: "Posts" },
    { type: "application/atom+xml", url: `${base}/atom.xml`, title: null },
  ]);
});

test("shows every feed testdata/index.html links, even broken ones", async () => {
  await firefox.newTab(`${base}/testdata/index.html`);
  const feeds = await waitFor(() =>
    firefox.pageActionFeeds(`${base}/testdata/index.html`)
  );
  assert.deepEqual(feeds, [
    {
      type: "application/rss+xml",
      url: `${base}/testdata/broken.rss`,
      title: null,
    },
    {
      type: "application/atom+xml",
      url: `${base}/testdata/loose-atom.xml`,
      title: null,
    },
    {
      type: "application/rss+xml",
      url: `${base}/testdata/missing.xml`,
      title: null,
    },
    {
      type: "application/json",
      url: `${base}/testdata/broken.json`,
      title: null,
    },
  ]);
});

test("gives feed: links as the http(s) addresses they stand for (#94)", async () => {
  await firefox.newTab(`${base}/feed-scheme.html`);
  const feeds = await waitFor(() =>
    firefox.pageActionFeeds(`${base}/feed-scheme.html`)
  );
  assert.deepEqual(
    feeds?.map((x) => x.url),
    ["https://example.com/releases.rss", "http://example.com/atom.xml"]
  );
});

test("opens clicked feed: links in the preview (#94)", async () => {
  const tab = await firefox.newTab(`${base}/feed-scheme.html`);
  const link = await firefox.evaluate(
    tab,
    `document.querySelector("a").getBoundingClientRect().toJSON()`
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
            x: Math.round(link.x + 10),
            y: Math.round(link.y + link.height / 2),
          },
          { type: "pointerDown", button: 0 },
          { type: "pointerUp", button: 0 },
        ],
      },
    ],
  });
  const url = await waitFor(async () => {
    const href = await firefox.evaluate(tab, "location.href").catch(() => null);
    return href?.includes("show.html") ? href : null;
  });
  assert.equal(
    url,
    firefox.extUrl("show.html?url=https://example.com/releases.rss")
  );
});

test("hides the icon when the page has no feeds", async () => {
  await firefox.newTab(`${base}/no-feeds.html`);
  await sleep(2000);
  assert.equal(await firefox.pageActionFeeds(`${base}/no-feeds.html`), null);
});

test("toolbar button shows the feeds too", async () => {
  await firefox.newTab(`${base}/feeds.html?toolbar`);
  const button = await waitFor(() =>
    firefox.toolbarButton(`${base}/feeds.html?toolbar`)
  );
  assert.equal(button?.badge, "2");
  assert.equal(button.button, "toolbar", "popup knows to be roomier");
  assert.deepEqual(
    button.feeds.map((x) => x.url),
    [`${base}/rss.xml`, `${base}/atom.xml`]
  );

  await firefox.newTab(`${base}/no-feeds.html?toolbar`);
  await sleep(2000);
  assert.equal(
    await firefox.toolbarButton(`${base}/no-feeds.html?toolbar`),
    null,
    "disabled without feeds"
  );
});

test("address bar icon can be turned off", async () => {
  await firefox.extension(
    `browser.storage.sync.set({ showInAddressBar: false })`
  );
  try {
    await firefox.newTab(`${base}/feeds.html?no-address-bar`);
    await waitFor(() =>
      firefox.toolbarButton(`${base}/feeds.html?no-address-bar`)
    );
    assert.equal(
      await firefox.pageActionFeeds(`${base}/feeds.html?no-address-bar`),
      null
    );
  } finally {
    await firefox.extension(`browser.storage.sync.remove("showInAddressBar")`);
  }
});

test("popup shows titles from the page as text", async () => {
  const links = [
    {
      type: "application/rss+xml",
      url: `${base}/rss.xml`,
      title: `Posts <b id="pwned">BOLD</b><img src="${base}/pwned-popup.png">`,
    },
  ];
  const tab = await firefox.newTab(
    firefox.extUrl(
      `popup.html?links=${encodeURIComponent(JSON.stringify(links))}`
    )
  );
  await waitFor(() =>
    firefox.evaluate(tab, `!!document.querySelector(".items__item-link")`)
  );
  assert.deepEqual(
    await firefox.evaluate(
      tab,
      `({
      text: document.querySelector(".items__item-link").textContent,
      injected: !!document.querySelector("#pwned, img"),
    })`
    ),
    { text: `${links[0].title} rss`, injected: false }
  );
  await sleep(500);
  assert.deepEqual(
    server.requests.filter((x) => x.startsWith("/pwned")),
    []
  );
});

test(
  "youtube: feed follows in-app navigation",
  { timeout: 90000 },
  async () => {
    const MKBHD =
      "https://www.youtube.com/feeds/videos.xml?channel_id=UCBJycsmduvYEL83R_U4JriQ";
    const VERITASIUM =
      "https://www.youtube.com/feeds/videos.xml?channel_id=UCHnyfMqiRRG1u-2MsSQLbXA";
    const youtubeFeedUrls = async () =>
      (await firefox.pageActionFeeds("https://www.youtube.com/"))?.map(
        (f) => f.url
      ) ?? [];
    // Detection hides the icon before each run, so require the result to hold for a second.
    // Resolves to the expected urls, or to what was there last when they never showed up.
    const waitForFeeds = async (expected) => {
      let last;
      const matches = async () => {
        last = await youtubeFeedUrls();
        return JSON.stringify(last) === JSON.stringify(expected);
      };
      const ok = await waitFor(async () => {
        if (!(await matches())) return false;
        await sleep(1000);
        return matches();
      });
      return ok
        ? expected
        : { url: await firefox.evaluate(tab, "location.href"), feeds: last };
    };

    let tab;
    tab = await firefox.newTab("https://www.youtube.com/@mkbhd");
    assert.deepEqual(
      await waitForFeeds([MKBHD]),
      [MKBHD],
      "fresh load of a channel"
    );

    // Search, then open another channel, all without reloading the page
    await firefox.evaluate(
      tab,
      `(window.__wmrNoReload = true, document.querySelector("input[name=search_query]").focus())`
    );
    await firefox.typeText(tab, "veritasium");
    await waitFor(() =>
      firefox.evaluate(tab, `location.pathname === "/results"`)
    );
    assert.deepEqual(await waitForFeeds([]), [], "search results have no feed");

    await waitFor(() =>
      firefox.evaluate(
        tab,
        `!!document.querySelector("ytd-channel-renderer a[href^='/@']")`
      )
    );
    await firefox.evaluate(
      tab,
      `document.querySelector("ytd-channel-renderer a[href^='/@']").click()`
    );
    assert.deepEqual(
      await waitForFeeds([VERITASIUM]),
      [VERITASIUM],
      "other channel opened in-app"
    );

    await waitFor(() =>
      firefox.evaluate(
        tab,
        `!!document.querySelector("ytd-browse:not([hidden]) a[href^='/watch']")`
      )
    );
    await firefox.evaluate(
      tab,
      `document.querySelector("ytd-browse:not([hidden]) a[href^='/watch']").click()`
    );
    assert.deepEqual(
      await waitForFeeds([VERITASIUM]),
      [VERITASIUM],
      "video of that channel opened in-app"
    );
    assert.match(await firefox.evaluate(tab, "location.pathname"), /^\/watch/);

    assert.equal(
      await firefox.evaluate(tab, "window.__wmrNoReload === true"),
      true,
      "page never reloaded"
    );
  }
);
