const now: number = new Date().getTime();
const second: number = 1000;
const minute: number = 60 * second;
const hour: number = 60 * minute;
const day: number = 24 * hour;
const month: number = 31 * day;

/**
 * The month spelled out, as in "Nov 14, 2026, 9:08 PM". Pages often get a
 * locale more general than the system's (an "en-RU" system leaves pages with
 * "en"), and all-number dates in the wrong order read as other dates.
 */
const absoluteFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

function absoluteDate(dateString: string): string {
  const timestamp = Date.parse(dateString);
  if (Number.isNaN(timestamp)) return dateString;
  return absoluteFormat.format(timestamp);
}

function pluralize(n: number, label: string): string {
  if (n === 1) {
    switch (label) {
      case "second":
      case "minute":
      case "day":
        return `A ${label}`;
      case "hour":
        return "An hour";
    }
  }
  const nstr = `${n}`;
  if (nstr.endsWith("1") && !nstr.endsWith("11")) return `${nstr} ${label}`;
  return `${nstr} ${label}s`;
}

function relativeDate(dateString: string): string {
  try {
    const timestamp = Date.parse(dateString);
    const time = absoluteDate(dateString);
    const delta = now - timestamp;
    if (delta > month) return time;
    if (delta < 30 * second) return "now";
    if (delta < minute)
      return `${pluralize(Math.round(delta / second), "second")} ago`;
    if (delta < hour)
      return `${pluralize(Math.round(delta / minute), "minute")} ago`;
    if (delta < day)
      return `${pluralize(Math.round(delta / hour), "hour")} ago`;
    if (delta <= month)
      return `${pluralize(Math.round(delta / day), "day")} ago`;
    return time;
  } catch (e) {
    return dateString;
  }
}

export default class RelativeDate extends HTMLTimeElement {
  constructor() {
    super();
    this.attributeChangedCallback();
  }
  attributeChangedCallback() {
    if (this.dataset.relative === "true") {
      this.textContent = relativeDate(this.dateTime);
    } else {
      this.textContent = absoluteDate(this.dateTime);
    }
  }

  static get observedAttributes() {
    return ["datetime", "data-relative"];
  }
}
