import { SubscribeButtonFactory } from "./subscribeButton.js";
import RelativeDate from "./relativeDate.js";
import { Storage } from "./storage.js";
import { Sorting, Sortings, SortingObjects } from "./sortings.js";
import {
  vif,
  t,
  longest,
  findParent,
  escapeHtml,
  withDomain,
  sleep,
} from "./utils.js";
import { RSSData, RSSDataItem } from "./rssDataType.js";
import { ThemeSwitcherFactory } from "./themeSwitcher.js";
import { ThemeService } from "./theme.js";
import { feedActivity } from "./activity.js";

const DEFAULT_CHARSET = "utf-8";

window.customElements.define(
  "subscribe-button",
  new SubscribeButtonFactory(Storage).create()
);
window.customElements.define("relative-date", RelativeDate, {
  extends: "time",
});
window.customElements.define(
  "theme-switch",
  new ThemeSwitcherFactory(Storage).create()
);

async function main(): Promise<void> {
  // Before anything renders, so a dark theme doesn't flash light first
  const themeService = new ThemeService(Storage);
  themeService.apply(await themeService.get());

  let url = decodeURI(window.location.search.substring("?url=".length));
  if (url.indexOf("ext%2Brss%3A") === 0) {
    url = decodeURIComponent(url.substr(12));
    window.location.replace("/show.html?url=" + encodeURI(url));
  }

  const urlObj = new URL(url);
  // The url comes from the page address, which any site can link to
  const escapedUrl = escapeHtml(url);

  setExpansion();

  setHotkeyNavigation();

  const fetchResp = async () => {
    return await fetch(url, {
      cache: "no-cache",
      headers: {
        "Cache-Control": "no-cache",
        "If-None-Match": "",
        Pragma: "no-cache",
      },
    });
  };

  let resp: Response;
  try {
    resp = await fetchResp();
    if (resp.status === 304) {
      // If the response is cached (even though fetch is set to no-cache), we can get an empty body, which makes it impossible to parse the feed.
      await sleep(500);
      resp = await fetchResp();
    }
    if (resp.status >= 400) {
      const notFound = document.createElement("div");
      notFound.innerHTML = `
        <div>
          <h1>404</h1>
          <p>Feed <a href="${escapedUrl}">${escapedUrl}</a> not found</p>
        </div>
      `;
      document.body.appendChild(notFound);
      return;
    }
  } catch (e) {
    const error = document.createElement("div");
    error.innerHTML = `
        <div>
          <h1>Error</h1>
          <p>Error while fetching feed</p>
          <a href="${escapedUrl}">${escapedUrl}</a>
        </div>
      `;
    document.body.appendChild(error);
    return;
  }

  let data: RSSData;
  try {
    const type = resp.headers.get("Content-Type");
    if (type?.includes("xml")) {
      data = parseXML(
        urlObj.origin,
        await resp.arrayBuffer(),
        getCharset(resp.headers.get("content-type"))
      );
    } else if (type?.includes("json")) {
      data = parseJSON(urlObj.origin, await resp.json());
    } else {
      throw new Error("Unsupported format");
    }
    data.feedUrl = url;
  } catch (e) {
    const error = document.createElement("div");
    error.innerHTML = `
        <div>
          <h1>Error</h1>
          <p>Error while parsing feed: <span style="color: red">${escapeHtml(
            e instanceof Error ? e.message : String(e)
          )}</span></p>
          <a href="${escapedUrl}">${escapedUrl}</a>
        </div>
      `;
    document.body.appendChild(error);
    console.error(e);
    return;
  }

  const container = document.body;
  vif(
    () => data.title || data.description,
    (description) => (document.title = description)
  );
  mediaHidden = await Storage.get("hideMedia");
  const fr = document.createElement("template");
  fr.innerHTML = await render({ data, url });
  if (mediaHidden) hideMedia(fr.content.querySelector("#items")!);
  // Lays the page out with the titles column, where there's room for it
  container.classList.toggle("body--feed", await Storage.get("showSidebar"));
  container.append(fr.content);
  setTopBar();

  const sortArticles = (sort: Sorting) => {
    const articleContainer = document.getElementById("items")!;
    const articles = articleContainer.querySelectorAll(":scope > .item");

    Array.from(articles)
      .sort(SortingObjects[sort].fn as any)
      .forEach((x, i) => {
        (x as HTMLElement).dataset.sortIndex = i.toString();
        articleContainer.appendChild(x);
      });
    orderTitles();
  };
  const sort = await Storage.get("sort");
  if (sort !== "none") sortArticles(sort);

  Storage.subscribe((changes) => {
    if (changes.hasOwnProperty("hideMedia")) {
      mediaHidden = changes.hideMedia!.newValue;
      const items = document.getElementById("items")!;
      if (mediaHidden) hideMedia(items);
      else items.querySelectorAll(".media-placeholder").forEach(showMedia);
    }
    if (changes.hasOwnProperty("showSidebar")) {
      container.classList.toggle("body--feed", changes.showSidebar!.newValue);
      markCurrentTitle();
    }
    if (changes.hasOwnProperty("useRelativeTime")) {
      document.querySelectorAll("time[is='relative-date']").forEach((el) => {
        (el as HTMLElement).dataset.relative =
          changes.useRelativeTime!.newValue.toString();
      });
    }
  });

  document
    .querySelector(".relative-time-checkbox")!
    .addEventListener("change", async (e) => {
      Storage.set("useRelativeTime", (e.target as HTMLInputElement).checked);
    });

  document.addEventListener("click", (e) => {
    const placeholder = (e.target as Element).closest?.(".media-placeholder");
    if (!placeholder) return;
    // It may sit in a link that held the image
    e.preventDefault();
    showMedia(placeholder);
  });

  document.addEventListener("click", (e) => {
    const link = (e.target as Element).closest?.(".titles__link");
    if (!link) return;
    if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey)
      return;
    const article = document.getElementById(
      link.getAttribute("href")!.slice(1)
    );
    if (!article) return;
    e.preventDefault();
    unwrapAround(article, data.items);
    scrollToArticle(article, () => unwrapNearbyItems(data.items));
  });

  document
    .querySelector(".items-sort__select")!
    .addEventListener("change", async (e) => {
      const sort = (e.target as HTMLInputElement).value as Sorting;
      Storage.set("sort", sort);
      sortArticles(sort);
    });

  unwrapNearbyItems(data.items);
  markCurrentTitle();

  const resizeScrollHandler = throttle(() => {
    // Articles passed on the way to a picked one aren't loaded
    if (titleJump && !titleJump.ended) return;
    unwrapNearbyItems(data.items);
    // The picked title stays marked, even if its article can't reach the top
    if (titleJump) return;
    markCurrentTitle();
  }, 150);

  // Scrolling by hand ends a jump to an article, and its title's mark
  for (const type of ["wheel", "keydown", "touchstart", "mousedown"]) {
    window.addEventListener(type, () => (titleJump = null), {
      capture: true,
      passive: true,
    });
  }

  window.addEventListener("scroll", resizeScrollHandler);
  window.addEventListener("resize", resizeScrollHandler);
}

const MEDIA_SELECTOR = "img, picture, video, audio, iframe, embed, object";

/** Media swapped out by hideMedia, by the placeholder standing in for it */
const hiddenMedia = new WeakMap<Element, Element>();

let mediaHidden = false;

/**
 * Swaps media under `root` for "Show media" placeholders. Done on markup
 * that isn't in the page yet, it keeps the media from loading at all.
 */
function hideMedia(root: ParentNode) {
  for (const el of Array.from(root.querySelectorAll(MEDIA_SELECTOR))) {
    // Goes with the media around it, like an img in a picture
    if (el.parentElement?.closest(MEDIA_SELECTOR)) continue;
    const placeholder = document.createElement("button");
    placeholder.type = "button";
    placeholder.className = el.classList.contains("item__image")
      ? "media-placeholder media-placeholder--thumbnail"
      : "media-placeholder";
    placeholder.textContent = "Show media";
    hiddenMedia.set(placeholder, el);
    el.replaceWith(placeholder);
  }
}

function showMedia(placeholder: Element) {
  const media = hiddenMedia.get(placeholder);
  if (media) placeholder.replaceWith(media);
}

function renderActivity(data: RSSData, useRelativeTime: boolean): string {
  const { frequency, latest } = feedActivity(data.items.map((x) => x.date));
  if (!latest) return "";
  const parts = [
    frequency,
    `Latest: <time is="relative-date" data-relative="${useRelativeTime}" datetime="${latest}" title="${latest}">${latest}</time>`,
  ];
  return `<p class="header__activity">${parts
    .filter((x) => x)
    .join(" · ")}</p>`;
}

async function render({
  data,
  url,
}: {
  data: RSSData;
  url: string;
}): Promise<string> {
  const escapedUrl = escapeHtml(url);
  const store = await Storage.getAll();
  return `
    <nav class="titles body__titles" aria-label="Articles">
      <ol class="titles__list">
        ${data.items
          .map(
            (item, index) =>
              `<li class="titles__item" data-index="${index}"><a class="titles__link" href="#item-${index}"><span class="titles__title">${t(
                item,
                ".title",
                "Untitled",
                t.escape
              )}</span>${vif(
                () => item.date!,
                (date) =>
                  `<time is="relative-date" class="titles__date" data-relative="${store.useRelativeTime}" datetime="${date}" title="${date}">${date}</time>`
              )}</a></li>`
          )
          .join("")}
      </ol>
    </nav>
    <div class="topbar body__topbar">
      <div class="topbar__inner">
        <span class="topbar__title" aria-hidden="true">${t(
          data,
          ".title",
          "",
          t.escape
        )}</span>
        <subscribe-button class="topbar__subscribe" link="${escapedUrl}"></subscribe-button>
      </div>
    </div>
    <div class="controls body__controls">
      <theme-switch class="controls__theme-switch"></theme-switch>
      <label class="capsule items-sort">
        <span class="items-sort__label">Sort</span><select class="items-sort__select">
          ${Sortings.map(
            (sort) =>
              `<option value="${sort}" ${
                sort === store.sort ? "selected" : ""
              }>${SortingObjects[sort].label}</option>`
          ).join("")}
        </select>
      </label>
      <label class="capsule controls__relative-time-switch"><span>Relative time</span><input class="relative-time-checkbox controls__relative-time-checkbox" type="checkbox" ${
        store.useRelativeTime === true ? "checked" : ""
      }></label>
      <div class="controls__spacer"></div>
      <subscribe-button class="header__subscribe" link="${escapedUrl}"></subscribe-button>
    </div>
    <header class="header body__header">
      ${vif(
        () => data.image,
        (url) => `<img class="header__image" src="${escapeHtml(url)}"/>`
      )}
      <div class="header__top">
        ${vif(
          () => t(data, ".url", null, t.escape),
          (mainUrl) =>
            `<h1 class="header__title"><a class="header__main-url" href="${mainUrl}">${t(
              data,
              ".title",
              "",
              t.escape
            )}</a></h1>`,
          () =>
            `<h1 class="header__title"><span class="header__title-span">${t(
              data,
              ".title",
              "",
              t.escape
            )}</span></h1>`
        )}
      </div>
      <div class="header__links">
        <a class="header__original-url" href="${escapedUrl}">${escapeHtml(decodeURI(url))}</a><a class="header__original-url-source" href="view-source:${escapedUrl}">source</a>
      </div>
      ${vif(
        () => t(data, ".description", null, t.escape),
        (description) => `<p class="header__description">${description}</p>`
      )}
      ${renderActivity(data, store.useRelativeTime)}
    </header>
    <main class="main body__main">
      <div class="items" id="items">
        ${data.items
          .map(
            (item, index) => `
              <article class="item items__item" id="item-${index}" data-index="${index}" data-datetime="${vif(
                () => item.date!.getTime(),
                (date) => date,
                () => 0
              )}">
                <header class="item__header">
                  ${vif(
                    () => item.image,
                    (url) =>
                      `<img class="item__image" src="${escapeHtml(url)}"/>`
                  )}
                  <h2 class="item__title">
                    ${vif(
                      () => t(item, ".url", null, t.escape),
                      (link) => `
                        <a class="noline" href="${link}">
                          ${t(item, ".title", "Untitled", t.escape)}
                        </a>
                      `,
                      () => t(item, ".title", "Untitled", t.escape)
                    )}
                  </h2>
                  <p class="item__info">
                    ${vif(
                      () => item.date!,
                      (date) => `
                        <time
                          is="relative-date"
                          data-relative="${store.useRelativeTime}"
                          class="item__pubDate"
                          datetime="${date}"
                          title="${date}"
                        >
                          ${date}
                        </time>
                      `
                    )}
                    ${vif(
                      () => t(item, ".author", null, t.escape),
                      (author) =>
                        `<span class="item__author">by ${author}</span>`
                    )}
                  </p>
                  <div style="clear: both;"></div>
                </header>
                <div class="item__content" data-content="${item.id}"></div>
                <div style="clear: both;"></div>
                <div class="item__bottom-spacer"></div>
                <div class="item__expand">Expand</div>
                ${vif(
                  () => item.media,
                  (media) => {
                    if (media!.type.indexOf("image/") === 0) {
                      const eurl = t(media as any, ".url", "", t.escape);
                      const link = `<a href="${eurl}">${
                        media!.name || "link"
                      }</a>`;
                      return `
                        <div class="item__media">
                          <h4 class="item__media-title">Media ${link}</h4>
                          <img
                            loading="lazy"
                            class="item__media-element item__media-element-image"
                            src="${eurl}"
                          />
                        </div>`;
                    }
                    const strtype =
                      media!.type.indexOf("audio/") === 0 ? "audio" : "video";
                    const eurl = t(media as any, ".url", "", t.escape);
                    const link = `<a href="${eurl}">${
                      media!.name || "link"
                    }</a>`;
                    return `
                      <div class="item__media">
                          <h4 class="item__media-title">Media ${link}</h4>
                          <${strtype}
                            controls
                            class="item__media-element item__media-element-${strtype}"
                            preload="none"
                            src="${eurl}"
                            type="${t(media as any, ".type", "", t.escape)}"
                          />
                      </div>`;
                  }
                )}
                <div class="item__bottom-spacer"></div>
                ${vif(
                  () => t(item, ".url", "", t.escape),
                  (link) => `<a class="item__bottom-link" href="${link}"></a>`
                )}
              </article>
        `
          )
          .join("")}
      </div>
    </main>
    <footer class="footer body__footer">
      <a href="https://github.com/Reeywhaar/want-my-rss">Want My RSS</a>
    </footer>
  `;
}

/**
 * Shows the bar with the feed's title and subscribe button once the page's
 * title has left the screen
 */
function setTopBar() {
  const bar = document.querySelector<HTMLElement>(".topbar");
  const title = document.querySelector(".header__title");
  if (!bar || !title) return;
  new IntersectionObserver(([entry]) => {
    bar.toggleAttribute(
      "data-shown",
      !entry.isIntersecting && entry.boundingClientRect.top < 0
    );
  }).observe(title);
}

/** How far below the top articles scroll to, clear of the bar */
function articleInset(): number {
  const article = document.querySelector("#items > .item");
  if (!article) return 0;
  return parseFloat(getComputedStyle(article).scrollMarginTop) || 0;
}

/** Puts the titles column in the order the articles are in */
function orderTitles() {
  const list = document.querySelector(".titles__list");
  if (!list) return;
  const articles = document.querySelectorAll<HTMLElement>("#items > .item");
  for (const article of Array.from(articles)) {
    const entry = list.querySelector(
      `:scope > [data-index="${article.dataset.index}"]`
    );
    if (entry) list.appendChild(entry);
  }
}

/**
 * A scroll to an article picked in the titles column, until the reader
 * scrolls on by hand
 */
let titleJump: { ended: boolean } | null = null;

/**
 * Scrolls smoothly to the article, marking its title. `onEnd` runs once it's
 * there, as the scroll handler leaves the articles alone on the way.
 */
function scrollToArticle(article: HTMLElement, onEnd: () => void) {
  const jump = { ended: false };
  titleJump = jump;
  markTitle(article.dataset.index);
  const end = () => {
    window.removeEventListener("scrollend", end);
    window.clearTimeout(timer);
    if (titleJump !== jump) return;
    jump.ended = true;
    onEnd();
  };
  window.addEventListener("scrollend", end);
  // There's no scrollend without a scroll, nor before Firefox 109
  const timer = window.setTimeout(end, 1500);
  article.scrollIntoView({ behavior: "smooth", block: "start" });
}

let currentTitleIndex: string | undefined;

/** Marks the title of the article being read */
function markCurrentTitle() {
  markTitle(findCurrentArticle()?.dataset.index);
}

/** Marks the article's title, scrolling the titles column to keep it in sight */
function markTitle(index: string | undefined) {
  const column = document.querySelector<HTMLElement>(".titles");
  // Not shown without room for it
  if (!column || column.getClientRects().length === 0) return;
  if (index === currentTitleIndex) return;
  currentTitleIndex = index;
  column.querySelector("[aria-current]")?.removeAttribute("aria-current");
  if (index === undefined) return;
  const link = column.querySelector(
    `.titles__item[data-index="${index}"] > .titles__link`
  );
  if (!link) return;
  link.setAttribute("aria-current", "location");
  // Not scrollIntoView, which would scroll the page along with the column
  const box = column.getBoundingClientRect();
  const rect = link.getBoundingClientRect();
  if (rect.top < box.top) column.scrollTop -= box.top - rect.top;
  else if (rect.bottom > box.bottom)
    column.scrollTop += rect.bottom - box.bottom;
}

function findCurrentArticle(): HTMLElement | null {
  const items = document.getElementById("items");
  if (!items) return null;
  // The middle of the articles, wherever the titles column puts them
  const box = items.getBoundingClientRect();
  const center = box.left + box.width / 2;
  const height = window.innerHeight;
  // Below the bar at the top
  let startPosition = articleInset();
  while (startPosition <= height) {
    const target = document
      .elementsFromPoint(center, startPosition)
      .find((x) => x.matches(".item"));
    if (target) return target as HTMLElement;
    startPosition += 10;
  }
  return null;
}

function setExpansion() {
  document.body.addEventListener("click", (e) => {
    if (e.target instanceof HTMLDivElement === false) return;
    if (!e.target.matches(".item__expand")) return;
    const parent = findParent(e.target, ".item");
    if (!parent) throw new Error("Parent not found");
    // Opened by the reader: it stays open, whatever its content does after
    parent.dataset.collapsed = "false";
    parent.dataset.opened = "true";
  });
}

/** Decides again when an article's content changes size, as its pictures load */
const contentSizes = new ResizeObserver((entries) => {
  for (const entry of entries) {
    const item = (entry.target as HTMLElement).closest<HTMLElement>(".item");
    if (item) fitContent(item);
  }
});

/**
 * Clips an article that runs well past the clipped height, with an "Expand" to
 * open it. Decided once its content is in, so it doesn't change size later on
 * its own.
 */
function fitContent(item: HTMLElement) {
  if (item.dataset.opened) return;
  const contentEl = item.querySelector<HTMLElement>(".item__content");
  const body = contentEl?.firstElementChild as HTMLElement | null;
  if (!contentEl || !body) return;
  const clipped = parseFloat(
    getComputedStyle(contentEl).getPropertyValue("--clipped-height")
  );
  // Hiding a little would save less than the "Expand" costs
  item.dataset.collapsed = body.offsetHeight - clipped > 100 ? "true" : "false";
}

async function setHotkeyNavigation(): Promise<void> {
  document.addEventListener("keydown", (e) => {
    switch (e.keyCode) {
      // <-, j
      case 37:
      case 74: {
        e.preventDefault();
        const currentEl = findCurrentArticle();
        if (!currentEl) return;
        const rect = currentEl.getBoundingClientRect();
        const next =
          rect.y < articleInset() - 2
            ? currentEl
            : currentEl.previousElementSibling;
        if (!next) {
          window.scrollTo({
            top: 0,
            behavior: "smooth",
          });
        } else {
          next.scrollIntoView({ behavior: "smooth", block: "start" });
        }
        break;
      }
      // ->, k
      case 39:
      case 75: {
        e.preventDefault();
        const currentEl = findCurrentArticle();
        if (!currentEl) return;
        const rect = currentEl.getBoundingClientRect();
        const next =
          rect.y > articleInset() + 2
            ? currentEl
            : currentEl.nextElementSibling;
        if (next) {
          next.scrollIntoView({ behavior: "smooth", block: "start" });
        } else {
          window.scrollTo({
            top: document.body.scrollHeight,
            behavior: "smooth",
          });
        }
        break;
      }
    }
  });
}

/**
 *
 * @param tag xml tag (i.e "<?xml encoding="UTF-8"?>)
 */
function getXMLCharset(tag: string): string | null {
  const reg = /encoding=("|')(\S*)?("|')/i;
  const matches = tag.match(reg);
  if (!matches) return null;
  if (matches.length < 3) return null;
  return matches[2].toLocaleLowerCase();
}

/**
 * Tries to instantiate TextDecoder, and returns utf-8 decoder on fail
 *
 * @param enc encoding
 */
function getSafeDecoder(enc: string): TextDecoder {
  try {
    return new TextDecoder(enc);
  } catch {
    return new TextDecoder("utf-8");
  }
}

function parseXML(
  base: string,
  input: ArrayBuffer,
  presumedCharset: string = DEFAULT_CHARSET
): RSSData {
  const utfdec = getSafeDecoder(presumedCharset);
  let string = utfdec.decode(input);
  const data = {} as RSSData;
  const xmlHeaderIndex = string.indexOf("<?xml");
  const xmlHeaderEndIndex =
    xmlHeaderIndex === -1 ? null : string.indexOf("?>", xmlHeaderIndex);
  const xmlTag =
    xmlHeaderIndex === -1
      ? null
      : string.substr(xmlHeaderIndex, xmlHeaderEndIndex! + 2);

  // convert input again if presumed encoding and xml header encoding don't match
  if (xmlTag) {
    const enc = getXMLCharset(xmlTag);
    if (enc && enc !== presumedCharset) {
      const dec = getSafeDecoder(enc);
      try {
        string = dec.decode(input);
      } catch {}
    }
  }

  const dom = new DOMParser().parseFromString(
    string.substr(xmlHeaderIndex === -1 ? 0 : xmlHeaderIndex),
    "text/xml"
  );
  if (dom.documentElement.tagName === "parsererror")
    throw new Error("XML corrupted");
  vif(
    () => t(dom, ">image>url:"),
    (image) => (data.image = image)
  );
  vif(
    () =>
      t(dom, ">link\\:not([rel]):") || t(dom, ">link:") || t(dom, ">link^href"),
    (link) => (data.url = withDomain(base, link))
  );
  data.title = t(dom, ">title:", "Untitled");

  vif(
    () => longest(t(dom, ">description:", ""), t(dom, ">subtitle:", "")),
    (description) => (data.description = description)
  );

  let items = Array.from(dom.querySelectorAll("item"));
  if (items.length === 0) items = Array.from(dom.querySelectorAll("entry"));

  data.items =
    items.map((item) => {
      const parsed = {
        id: Math.random().toFixed(16).substring(2),
      } as RSSDataItem;
      vif(
        () =>
          t(item, ">pubDate:") || t(item, ">published:") || t(item, ">date:"),
        (date) => (parsed.date = new Date(date))
      );

      vif(
        () =>
          t(item, ">link:") ||
          t(item, ">guid[isPermalink='true']:") ||
          t(item, ">link^href"),
        (url) => (parsed.url = withDomain(base, url))
      );

      let baseURL = "";
      if (parsed.url) {
        try {
          const url = new URL(withDomain(base, parsed.url));
          baseURL = url.origin;
        } catch {}
      }

      parsed.title = t(item, ">title:", "Untitled");

      vif(
        () =>
          t(item, ">author>name:") ||
          t(item, ">author>email:") ||
          t(item, ">author:") ||
          t(item, ">creator:"),
        (author) => (parsed.author = author)
      );

      vif(
        () =>
          longest(
            t(item, ">encoded:"),
            t(item, ">description:"),
            t(item, ">content:"),
            t(item, ">summary:")
          ),
        (content) => {
          const doc = document.implementation.createHTMLDocument();
          const base = document.createElement("base");
          base.href = baseURL;
          doc.head.appendChild(base);
          doc.body.innerHTML = content;
          const links = doc.body.querySelectorAll("a");
          for (let link of Array.from(links)) {
            // transforming relative url to absolute url
            link.href = link.href;
          }
          parsed.content = doc.body.innerHTML;
        }
      );

      vif(
        () => t(item, ">enclosure"),
        (media) => {
          const out = {} as {
            type: string | "";
            url: string | "";
            name: string | "";
          };
          out.type = t(media as any, "^type");
          out.url = t(media as any, "^url");
          out.name = !out.url
            ? ""
            : new URL(withDomain(base, out.url)).pathname
                .split("/")
                .reverse()
                .find((x) => x.length > 0) || "";
          parsed.media = out;
        }
      );

      return parsed;
    }) || [];
  return data;
}

function parseJSON(base: string, json: any): RSSData {
  const data = {} as RSSData;
  data.title = t(json, ".title", "Untitled");
  vif(
    () => json.home_page_url,
    (url) => (data.url = withDomain(base, url))
  );
  vif(
    () => json.icon,
    (image) => (data.image = image)
  );

  try {
    data.items = json.items.map((item: any) => {
      const out = {
        id: Math.random().toFixed(16).substring(2),
      } as RSSDataItem;
      out.title = t(item, ".title", "Untitled");
      vif(
        () => item.url,
        (url) => (out.url = withDomain(base, url))
      );
      vif(
        () => item.image,
        (image) => (out.image = image)
      );
      vif(
        () => item.date_published || item.date_modified,
        (date) => (out.date = new Date(date))
      );
      vif(
        () => item.content_html,
        (content) => (out.content = content)
      );
      return out;
    });
  } catch (e) {
    data.items = [];
  }

  return data;
}

/**
 * Parses charset out of Content-Type header;
 *
 * @param input content-type header (i.e. "application/xml; charset=ISO-8859-1")
 */
function getCharset(input: string | null): string {
  if (!input) return DEFAULT_CHARSET;
  const reg = /charset='?(.*?)'?$/i;
  const matches = input.match(reg);
  if (!matches) return DEFAULT_CHARSET;
  if (matches.length < 2) return DEFAULT_CHARSET;
  return matches[1].toLocaleLowerCase();
}

/**
 * Loads the articles on screen and those within a screen of it, so they have
 * their size before they come into view. Those that grow above the screen
 * don't move it: the browser keeps what is on screen in place.
 */
function unwrapNearbyItems(rssitems: RSSDataItem[]) {
  const margin = window.innerHeight;
  for (const item of Array.from(
    document.querySelectorAll<HTMLElement>("#items > .item")
  )) {
    const rect = item.getBoundingClientRect();
    if (rect.bottom > -margin && rect.top < window.innerHeight + margin) {
      unwrapContent(item, rssitems);
    }
  }
}

/**
 * Loads a picked article and those that will be around it before going there,
 * so nothing on screen changes size once it's reached. The ones on the way
 * stay as they are, and so does where the article is.
 */
function unwrapAround(article: HTMLElement, rssitems: RSSDataItem[]) {
  const margin = window.innerHeight;
  const top = () => article.getBoundingClientRect().top;
  unwrapContent(article, rssitems);
  for (let el = article.nextElementSibling; el; el = el.nextElementSibling) {
    if (el.getBoundingClientRect().top - top() > window.innerHeight + margin)
      break;
    unwrapContent(el as HTMLElement, rssitems);
  }
  for (
    let el = article.previousElementSibling;
    el;
    el = el.previousElementSibling
  ) {
    if (top() - el.getBoundingClientRect().bottom > margin) break;
    unwrapContent(el as HTMLElement, rssitems);
  }
}

function unwrapContent(item: HTMLElement, rssitems: RSSDataItem[]) {
  const contentEl = item.querySelector<HTMLElement>(".item__content");
  if (!contentEl) return;
  const id = contentEl.dataset.content;
  const data = rssitems.find((x) => x.id === id);
  if (!data) return;
  // Parsed in a template, where nothing loads until it's in the page
  const template = document.createElement("template");
  template.innerHTML = data.content ?? "";
  if (mediaHidden) hideMedia(template.content);
  // Its own height, whether the article is clipped or not
  const body = document.createElement("div");
  body.className = "content item__body";
  body.append(template.content);
  contentEl.replaceChildren(body);
  delete contentEl.dataset.content;
  fitContent(item);
  contentSizes.observe(body);
}

const throttle = (fn: () => void, delay: number): (() => void) => {
  let wait = false;
  let trailing = false;
  return () => {
    trailing = true;
    if (wait) return;

    const val = fn();

    wait = true;

    window.setTimeout(() => {
      wait = false;
      if (trailing) {
        fn();
        trailing = false;
      }
    }, delay);

    return val;
  };
};

main().catch((e) => {
  console.error(e);
});
