// Builds the marketing site: src/pages/*.html wrapped in the shared header and footer, written to dist/.
// No dependencies, only Node.
//
//   node build.mjs            build into dist
//   node build.mjs --serve    build, then serve dist on http://localhost:4300
//   PLANS_URL=https://signup.example.com/api/signup/plans node build.mjs
//                             also stop the build if a price differs from what people are billed
//
// Settings (domains, prices, contact email) are in site.config.json. A page starts with one comment holding
// {"title": "...", "description": "...", "path": "/features/", "noindex": false}.
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const src = join(root, "src");
const dist = join(root, "dist");
const config = JSON.parse(readFileSync(join(root, "site.config.json"), "utf8"));

const escape = (s) =>
  String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// Currencies: every price is written into the page once per currency, and site.js shows the visitor's one
// (picked from their time zone, or the one they chose). Without JavaScript the default currency shows.
const currencies = Object.entries(config.currencies);
const defaultCurrency = config.defaultCurrency;
if (!config.currencies[defaultCurrency])
  throw new Error(`defaultCurrency "${defaultCurrency}" is not one of the currencies in site.config.json.`);
const money = (code, value) =>
  new Intl.NumberFormat(config.currencies[code].locale, {
    style: "currency",
    currency: code,
    maximumFractionDigits: Number.isInteger(value) ? 0 : 2,
  }).format(value);
const symbol = (code) =>
  new Intl.NumberFormat(config.currencies[code].locale, { style: "currency", currency: code })
    .formatToParts(0)
    .find((p) => p.type === "currency").value;
const TBD = `<span class="tbd">Announced at launch</span>`;
const hasPrice = (plan) => currencies.some(([code]) => typeof config.prices[plan]?.[code] === "number");
const anyPrice = Object.keys(config.prices).some(hasPrice);
// Yearly billing: the monthly price less annualDiscountPercent, shown per month. Rupees round to the whole rupee,
// other currencies to the cent. With no discount set there is no yearly price and no Monthly / Yearly switch.
const discount = typeof config.annualDiscountPercent === "number" ? config.annualDiscountPercent : null;
const periods = discount === null ? ["monthly"] : ["monthly", "yearly"];
const yearly = (code, value) => {
  const v = value * (1 - discount / 100);
  // toFixed on the rounded string avoids 1.275 coming out as 1.27 from floating point.
  return code === "INR" ? Math.round(v) : Number(Math.round(Number(v.toFixed(6) + "e2")) + "e-2");
};
// One span per currency and billing period; only the default currency, monthly, is visible until site.js runs.
const price = (plan) =>
  hasPrice(plan)
    ? currencies
        .flatMap(([code]) =>
          periods.map((period) => {
            const value = config.prices[plan][code];
            const shown =
              typeof value !== "number" ? TBD : money(code, period === "yearly" ? yearly(code, value) : value);
            const visible = code === defaultCurrency && period === "monthly";
            return `<span data-price-cur="${code}" data-period="${period}"${visible ? "" : " hidden"}>${shown}</span>`;
          })
        )
        .join("")
    : TBD;
// The Monthly / Yearly switch, next to the currency switcher. Hidden until site.js runs.
const periodPicker = () =>
  discount === null
    ? ""
    : `<div class="curpick" role="group" aria-label="Billing period" hidden><button type="button" data-period-pick="monthly" aria-pressed="true">Monthly</button><button type="button" data-period-pick="yearly" aria-pressed="false">Yearly <span class="save">-${discount}%</span></button></div>`;
// The currency switcher. Hidden until site.js runs, since it needs JavaScript to work.
const picker = (extraClass = "") =>
  `<div class="curpick${extraClass}" role="group" aria-label="Currency" data-default="${defaultCurrency}" hidden>${currencies
    .map(
      ([code, c]) =>
        `<button type="button" data-pick="${code}" data-symbol="${escape(symbol(code))}" data-locale="${escape(
          c.locale
        )}" data-rate="${c.hourlyRate}" aria-pressed="${code === defaultCurrency}" title="${escape(
          c.label
        )}">${escape(symbol(code))} ${code}</button>`
    )
    .join("")}</div>`;
// Settings from .env next to this file; variables already in the environment win.
const envFile = join(root, ".env");
const env = {};
for (const line of existsSync(envFile) ? readFileSync(envFile, "utf8").split(/\r?\n/) : []) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
  if (m) env[m[1]] = m[2].replace(/^(["'])(.*)\1$/, "$2");
}
Object.assign(env, process.env);
// APP_ENV=development uses the "development" addresses in site.config.json. Anything else, or no .env at all, is
// production, so a server or Cloudflare build never links to localhost by accident.
const appEnv = env.APP_ENV === "development" ? "development" : "production";
const urls = appEnv === "development" ? { ...config, ...config.development } : config;
// APP_URL and SIGNUP_URL override either one, for a staging test.
const appUrl = env.APP_URL || urls.appUrl;
// Self-serve sign-up switch. "signupOpen": false in site.config.json (or SIGNUP_OPEN=0 for one build) turns the free
// trial off everywhere without deleting it, for while the product servers are not ready:
//  - every trial link (data-trial) becomes a "Book a demo" link to demoUrl, or to the contact page when that is empty.
//    The button's new label is its data-sales-label, else "Book a demo" when the old one talks about a trial or
//    starting free, else the old label;
//  - <!--if-signup-->...<!--/if-signup--> blocks are dropped and <!--if-no-signup-->...<!--/if-no-signup--> blocks shown
//    (pages and the header and footer), so trial wording such as "7 days free, no card" disappears;
//  - the after-trial offer (afterTrialOffer) is left off every page.
// Set it back to true (or remove it) to bring the trial back exactly as it was.
const signupOpen = process.env.SIGNUP_OPEN ? process.env.SIGNUP_OPEN !== "0" : config.signupOpen !== false;
const salesUrl = config.demoUrl || "/contact/";
const gate = (text) =>
  text
    .replace(signupOpen ? /<!--if-no-signup-->[\s\S]*?<!--\/if-no-signup-->/g : /<!--if-signup-->[\s\S]*?<!--\/if-signup-->/g, "")
    .replace(/<!--\/?if-(no-)?signup-->/g, "");
const ctas = (text) =>
  text.replace(/<a\b([^>]*\sdata-trial\b[^>]*)>([\s\S]*?)<\/a>/g, (m, attrs, label) => {
    const custom = attrs.match(/\sdata-sales-label="([^"]*)"/);
    attrs = attrs.replace(/\sdata-sales-label="[^"]*"/, "");
    if (signupOpen) return `<a${attrs}>${label}</a>`;
    const next = custom ? custom[1] : /trial|free|start|7 days/i.test(label) ? "Book a demo" : label;
    attrs = attrs
      .replace(/\sdata-trial\b/, " data-demo")
      .replace(/\sdata-plan="[^"]*"/, "")
      .replace(/href="[^"]*"/, `href="${escape(salesUrl)}"${config.demoUrl ? ' target="_blank" rel="noopener"' : ""}`);
    return `<a${attrs}>${next}</a>`;
  });
const tokens = {
  SITE_URL: config.siteUrl.replace(/\/$/, ""),
  APP_URL: appUrl.replace(/\/$/, ""),
  APP_HOST: new URL(appUrl).host,
  SIGNUP_URL: env.SIGNUP_URL || urls.signupUrl,
  // "Book a demo": a calendar link set as demoUrl in site.config.json. Empty means no button anywhere on the site.
  // With sign-up closed the main button already books the demo, so this second one is left out.
  DEMO_BTN: config.demoUrl && signupOpen
    ? `<a class="btn ghost lg" href="${escape(config.demoUrl)}" target="_blank" rel="noopener" data-demo>Book a demo</a>`
    : "",
  DEMO_CARD: config.demoUrl
    ? `<div class="card">
        <h3>Book a demo</h3>
        <p>A short walk-through of HYCROS with our team, using your kind of work as the example.</p>
        <p><a class="btn primary" href="${escape(config.demoUrl)}" target="_blank" rel="noopener" data-demo>Pick a time</a></p>
      </div>`
    : "",
  CONTACT_EMAIL: config.contactEmail,
  // The default currency's symbol; site.js swaps every [data-cur-symbol] for the visitor's currency.
  CURRENCY: `<span data-cur-symbol>${escape(symbol(defaultCurrency))}</span>`,
  CURRENCY_RATE: String(config.currencies[defaultCurrency].hourlyRate),
  // Over the plan cards only once a price is set; a switcher over "Announced at launch" would do nothing.
  CURRENCY_PICKER: anyPrice ? `<div class="pricectl">${periodPicker()}${picker()}</div>` : "",
  // The cost calculator always gets one, since its figures are in money.
  CALC_CURRENCY_PICKER: picker(" calc-pick"),
  PRICE_STARTER: price("starter"),
  PRICE_PRO: price("pro"),
  // Fixed US-dollar figures for the comparison page, whose competitor prices are all in dollars.
  PRICE_STARTER_USD: typeof config.prices.starter?.USD === "number" ? money("USD", config.prices.starter.USD) : "",
  PRICE_PRO_USD: typeof config.prices.pro?.USD === "number" ? money("USD", config.prices.pro.USD) : "",
  PRICE_NOTE:
    discount === null
      ? "per person, per month"
      : `<span data-period="monthly">per person, per month</span><span data-period="yearly" hidden>per person, per month, billed yearly</span>`,
  YEAR: String(new Date().getFullYear()),
  // "Save 20% with yearly billing" once annualDiscountPercent is set.
  ANNUAL_NOTE:
    typeof config.annualDiscountPercent === "number"
      ? `Save ${config.annualDiscountPercent}% with yearly billing`
      : "Save with yearly billing",
};
// The client list on the home page: customers who agreed to be named ("customers" in site.config.json), one card each,
// then a "your team next" card. Only facts go here (name, site, team size, since when). "logo" is an optional wordmark
// under src/public (shown on a white plate, so it reads in dark mode too, with the name kept for screen readers);
// without one the name is shown next to its first letter. An empty list leaves the whole section off.
const customers = config.customers ?? [];
const host = (u) => {
  try {
    return new URL(u).host.replace(/^www\./, "");
  } catch {
    return u;
  }
};
// The client cards on /clients/. The page's own header already introduces them, so the section has no heading.
tokens.CLIENTS = customers.length
  ? ctas(`<section class="band soft" id="clients" aria-label="Our clients">
  <div class="wrap">
    <ul class="clients">${customers
      .map((c) => {
        const facts = [c.people ? `${c.people} people` : "", c.since ? `Client since ${escape(c.since)}` : ""].filter(Boolean);
        const head = c.logo
          ? `<div class="client-logo"><img src="${escape(c.logo)}" alt="" loading="lazy"></div>
        <h3 class="sr">${escape(c.name)}</h3>`
          : `<div class="client-mark"><span aria-hidden="true">${escape(c.name.trim()[0] ?? "?")}</span></div>
        <h3>${escape(c.name)}</h3>`;
        return `
      <li class="client">
        ${head}
        ${facts.length ? `<p class="client-facts">${facts.map((f) => `<span>${f}</span>`).join("")}</p>` : ""}
        ${c.url ? `<a class="client-link" href="${escape(c.url)}" target="_blank" rel="noopener">${escape(host(c.url))} <span aria-hidden="true">↗</span></a>` : ""}
      </li>`;
      })
      .join("")}
      <li class="client next">
        <div class="client-mark"><span aria-hidden="true">+</span></div>
        <h3>Your team next</h3>
        <p class="client-facts"><span>Free onboarding call</span><span>Set up with you</span></p>
        <a class="btn primary" href="${escape(tokens.SIGNUP_URL)}" data-trial>Start free trial</a>
      </li>
    </ul>
  </div>
</section>`)
  : "";

// The slim "Run by teams like" proof line is switched off on request; set SHOW_PROOF_LINE to true to bring it back.
const SHOW_PROOF_LINE = false;
tokens.CLIENT_PROOF = SHOW_PROOF_LINE && customers.length
  ? `<section class="proof" aria-label="Clients">
  <div class="wrap">
    <p class="proof-line"><span class="proof-k">Run by teams like</span>${customers
      .slice(0, 3)
      .map((c) => {
        const mark = `<b>${escape(c.name)}</b>`;
        const fact = [c.people ? `${c.people} people` : "", c.since ? `since ${escape(c.since)}` : ""].filter(Boolean).join(" · ");
        return `<span class="proof-c">${mark}${fact ? `<span class="proof-f">${fact}</span>` : ""}</span>`;
      })
      .join("")}<a class="proof-more" href="/clients/">See our clients <span aria-hidden="true">→</span></a></p>
  </div>
</section>`
  : "";

// The free plan after the trial (product decision D45): with up to N people, keep using the basic (Starter) features
// free for M months; with more people the workspace becomes read-only until a plan is chosen. Set "afterTrialOffer" to
// null in site.config.json to take it off every page; each token below is then empty.
const offer = signupOpen ? config.afterTrialOffer : null;
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
if (offer) {
  const people = plural(offer.freePeople, "person").replace("persons", "people");
  const months = plural(offer.freeMonths, "month");
  tokens.OFFER_SHORT = `Then free for up to ${people} for ${months}`;
  // A sentence that follows another one, so it starts with a space.
  tokens.OFFER_LINE = ` After the trial, teams of up to ${people} keep the basic features free for ${months}.`;
  tokens.OFFER_ASSURE = `<li>Free basic plan for up to ${people} for ${months} after the trial</li>`;
  // The hero strip: the offer first, in bold, ahead of "No card needed".
  tokens.OFFER_HERO = `<span class="hot">Free for up to ${people} for ${months} after the trial</span>`;
  // The footer strip: "7-day free trial · then free for up to 5 people for 2 months · No card needed".
  tokens.OFFER_FOOTER = ` · then free for up to ${people} for ${months}`;
  tokens.OFFER_BANNER = `<p class="offer"><b>Free for up to ${people} for ${months} after the trial.</b> Try every Pro feature for 7 days, then keep using the basic features (Starter) free for ${months} with up to ${people}. With more people, choose Starter or Pro to keep working.</p>`;
  tokens.OFFER_FAQ = `<details>
      <summary>Is anything free after the trial?</summary>
      <p>
        Yes. After the 7-day trial with every feature, teams of up to ${people} keep using the basic
        features (Starter) free for ${months}. Features outside Starter switch off until you choose a plan.
        With more than ${people}, the workspace becomes read-only until you choose Starter or Pro. After
        the ${months}, choose a plan to keep working; your data is kept.
      </p>
    </details>`;
} else for (const t of ["OFFER_SHORT", "OFFER_HERO", "OFFER_LINE", "OFFER_ASSURE", "OFFER_FOOTER", "OFFER_BANNER", "OFFER_FAQ"]) tokens[t] = "";

// Legal pages: an empty setting shows a highlighted placeholder, and the build lists what is left to fill in.
const todo = (label) => `<mark class="todo">${label}</mark>`;
// site.config.json "legal": [setting, token, placeholder shown while it is empty].
const legal = config.legal ?? {};
for (const [key, token, label] of [
  ["legalName", "LEGAL_NAME", "company legal name"],
  ["registeredAddress", "LEGAL_ADDRESS", "registered address"],
  ["grievanceOfficer", "GRIEVANCE_OFFICER", "Grievance Officer's name"],
  ["hostingProvider", "HOSTING_PROVIDER", "hosting provider"],
  ["hostingLocation", "HOSTING_LOCATION", "country or region of the servers"],
  ["emailProvider", "EMAIL_PROVIDER", "email delivery provider"],
  ["logRetention", "LOG_RETENTION", "how long server logs are kept, e.g. 30 days"],
])
  tokens[token] = legal[key] ? escape(legal[key]) : todo(label);
tokens.CONTACT_EMAIL_LINK = config.contactEmail
  ? `<a href="mailto:${escape(config.contactEmail)}">${escape(config.contactEmail)}</a>`
  : todo("contact email");

// Settings that must be filled in before launch. The build still runs, but says what is missing.
const warnings = [];
if (!config.contactEmail) warnings.push("contactEmail is empty: the contact page shows no address or form.");
if (!signupOpen && !config.contactEmail && !config.demoUrl)
  warnings.push(
    "signupOpen is false and neither demoUrl nor contactEmail is set: every \"Book a demo\" button leads to a contact page with no way to reach you. Set at least one.",
  );
for (const plan of ["starter", "pro"]) {
  const missing = currencies.map(([code]) => code).filter((code) => typeof config.prices[plan]?.[code] !== "number");
  if (missing.length)
    warnings.push(`prices.${plan} has no ${missing.join(", ")} price: the pricing shows "Announced at launch" for it.`);
}
if (typeof config.annualDiscountPercent !== "number")
  warnings.push('annualDiscountPercent is not set: the site says "Save with yearly billing" without a figure.');

// Price check: with PLANS_URL set (the sign-up service's /api/signup/plans), every price on the site must be the price
// people are billed, or the build stops. Monthly: the price itself. Yearly: the discounted monthly price times 12.
// Amounts are compared in the smallest unit (cents, pence, paise). Without PLANS_URL the check is skipped.
if (process.env.PLANS_URL) {
  let billed;
  try {
    const res = await fetch(process.env.PLANS_URL, { signal: AbortSignal.timeout(10_000) });
    billed = (await res.json()).plans;
    if (!res.ok || !Array.isArray(billed)) throw new Error(`answered ${res.status}`);
  } catch (err) {
    console.error(`Price check: could not read ${process.env.PLANS_URL} (${err.message}).`);
    process.exit(1);
  }
  const problems = [];
  for (const [plan, byCurrency] of Object.entries(config.prices)) {
    const live = billed.find((p) => p.code === plan);
    for (const [code, value] of Object.entries(byCurrency)) {
      if (typeof value !== "number") continue;
      const expected = { month: Math.round(value * 100) };
      if (discount !== null) expected.year = Math.round(yearly(code, value) * 12 * 100);
      for (const [interval, amount] of Object.entries(expected)) {
        const got = live?.prices.find((x) => x.currency === code && x.interval === interval)?.seatAmount;
        if (got !== amount)
          problems.push(
            `${plan} ${code} ${interval === "month" ? "monthly" : "yearly"}: the site says ${amount / 100}, billing ${got === undefined ? "has no price" : `charges ${got / 100}`}`,
          );
      }
    }
  }
  if (problems.length) {
    console.error("Price check failed: the site's prices differ from what people are billed.");
    for (const p of problems) console.error(`  ${p}`);
    console.error("Fix site.config.json or the plan prices in Platform Admin, then build again.");
    process.exit(1);
  }
  console.log("Price check: the site's prices match billing.");
}

// The features page lists the product's own feature guide (data/help-features.json, a copy of the product's
// server/src/data/help-features.json; refresh it with the steps in README.md), so it cannot drift from the product.
// The website wording (title and one line per feature) comes from data/feature-copy.json, written for managers and
// non-technical readers rather than the product's step-by-step help text.
// [category in the data, heading shown on the website, one-line intro], in the order a manager reads them.
const GROUPS = [
  ["Projects", "Plan and run projects", "See every project's progress in one place, and spot the late ones early."],
  ["Tasks", "Hand out work and see it done", "Every piece of work has an owner, a deadline and a clear next step."],
  ["Approvals", "Approvals and sign-off", "The decisions that need you, in one place, with the reasons attached."],
  ["Reports", "Reports and insight", "Answers to the questions managers ask every week, without building a spreadsheet."],
  ["Time and meetings", "Time and meetings", "Know where the hours go, without chasing timesheets at the end of the month."],
  ["Leave and attendance", "Leave and attendance", "Who is in, who is off, and who has room for more work."],
  ["People and knowledge", "People and growth", "Weekly updates, growth plans and the documents your teams rely on."],
  ["Assignments", "Checklists", "Give people a checklist to work through, and approve the proof when it is done."],
  ["Leads and clients", "Sales and clients", "Follow every enquiry to a decision, and keep clients informed."],
  ["Getting started", "For every employee", "What each person sees when they sign in, so they always know what to do next."],
  ["Wellness and fun", "Wellbeing and team spirit", "Small touches that keep people well and connected."],
  ["Administration", "Setup and control", "Set HYCROS up once to match how your organisation works."],
];
// Guide entries that are internal tools, admin plumbing or how-to notes rather than features worth listing.
const HIDE = new Set([
  "Error log",
  "Feature owners",
  "Online users",
  "Date and time pickers",
  "Signing in and resetting your password",
  "Resigned/exited employees in reports",
  "Mascot gallery",
  "About & health, starter content and members import",
  "Scheduled jobs",
  "Task categories and visibility",
  "Workflow settings",
  "Interest categories and requests",
  "Point settings",
  "Meeting action tasks",
  "Client status page (what clients see)",
  "Edit or delete assignments",
  "Team Lead members",
  "New updates",
]);
const COPY = JSON.parse(readFileSync(join(root, "data", "feature-copy.json"), "utf8"));
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
// One short line per feature: the summary's first sentence, cut at a colon or bracket when it runs long.
function blurb(summary = "") {
  const text = summary.replace(/HYCROS — Hybrid Cross-functional Organization Suite/g, "HYCROS").trim();
  let first = text.split(/(?<=[.!?])\s+(?=[A-Z])/)[0];
  if (first.length > 160) {
    const cut = first.search(/:| \(/);
    if (cut >= 40) first = `${first.slice(0, cut)}.`;
  }
  return first;
}
function featureLists() {
  const raw = JSON.parse(readFileSync(join(root, "data", "help-features.json"), "utf8"));
  const list = Array.isArray(raw) ? raw : raw.features;
  // A title is listed once, under the first group it appears in (Task lifecycles is in Tasks and Administration).
  const seen = new Set();
  const groups = GROUPS.map(([category, heading, intro]) => {
    const items = list.filter(
      (f) => f.category === category && !HIDE.has(f.title) && !seen.has(f.title) && seen.add(f.title),
    );
    return { heading, intro, id: slug(heading), items };
  }).filter((g) => g.items.length > 0);
  const known = new Set(GROUPS.map(([c]) => c));
  const unknown = [...new Set(list.map((f) => f.category))].filter((c) => !known.has(c));
  if (unknown.length) warnings.push(`help-features.json has categories the features page skips: ${unknown.join(", ")}.`);
  const listed = groups.flatMap((g) => g.items.map((f) => f.title));
  const uncopied = listed.filter((t) => !Array.isArray(COPY[t]));
  if (uncopied.length)
    warnings.push(`data/feature-copy.json has no plain wording for: ${uncopied.join(", ")} (the product's help text is shown instead).`);
  const stale = Object.keys(COPY).filter((t) => !t.startsWith("_") && !listed.includes(t));
  if (stale.length) warnings.push(`data/feature-copy.json has entries for features that are not listed: ${stale.join(", ")}.`);
  const words = (f) => (Array.isArray(COPY[f.title]) ? COPY[f.title] : [f.title, blurb(f.summary)]);
  const total = groups.reduce((n, g) => n + g.items.length, 0);
  const jump = `<nav class="chips jump" aria-label="Feature groups">${groups
    .map((g) => `<a class="chip" href="#${g.id}">${escape(g.heading)} <span>${g.items.length}</span></a>`)
    .join("")}</nav>`;
  // For the feature showcase (src/js/features.js): each group's Bootstrap icon (the one the product's sidebar uses), colour (hue) and the animated illustration
  // drawn beside its features (the scene names are in features.js).
  const LOOK = {
    "Plan and run projects": ["folder2-open", 238, "board"],
    "Hand out work and see it done": ["check2-square", 160, "task"],
    "Approvals and sign-off": ["clipboard-check", 28, "approve"],
    "Reports and insight": ["diagram-3", 280, "chart"],
    "Time and meetings": ["clock", 198, "timer"],
    "Leave and attendance": ["calendar3", 42, "calendar"],
    "People and growth": ["chat-square-text", 330, "updates"],
    Checklists: ["list-check", 120, "checklist"],
    "Sales and clients": ["funnel", 8, "pipeline"],
    "For every employee": ["house", 258, "today"],
    "Wellbeing and team spirit": ["cup-hot", 350, "wellbeing"],
    "Setup and control": ["toggles", 215, "setup"],
  };
  const body = groups
    .map((g) => {
      const [icon, hue, scene] = LOOK[g.heading] || ["circle", 238, ""];
      return `<section class="fgroup" id="${g.id}" aria-labelledby="${g.id}-h" data-hue="${hue}" data-scene="${scene}"><span class="fs-icon" hidden><i class="bi bi-${icon}"></i></span><h2 id="${g.id}-h">${escape(g.heading)}</h2><p class="fintro">${escape(g.intro)}</p><ul class="flist">${g.items
        .map((f) => {
          const [title, line] = words(f);
          return `<li><b>${escape(title)}</b><span>${escape(line)}</span></li>`;
        })
        .join("")}</ul></section>`;
    })
    .join("\n");
  return { html: `<div class="fs" data-showcase>${jump}\n${body}</div>`, total, groups: groups.length };
}
const fill = (text) => text.replace(/\{\{([A-Z_]+)\}\}/g, (m, k) => (k in tokens ? tokens[k] : m));
// Icons: the product uses Bootstrap Icons (MIT, data/bi/LICENSE), so the site does too. Write <i class="bi bi-key"></i>
// in a page and the build swaps in the SVG from data/bi/key.svg, inline (no icon font to load). A missing icon stops
// the build; copy it from the bootstrap-icons package into data/bi/.
const biCache = {};
function biIcons(html) {
  return html.replace(/<i class="bi bi-([a-z0-9-]+)"><\/i>/g, (m, name) => {
    if (!(name in biCache)) {
      const file = join(root, "data", "bi", `${name}.svg`);
      if (!existsSync(file)) throw new Error(`Icon bi-${name} is used but data/bi/${name}.svg does not exist.`);
      biCache[name] = readFileSync(file, "utf8")
        .replace(/\s*\n\s*/g, "")
        .replace(/ width="16" height="16"/, ' width="1em" height="1em"')
        .replace(/ class="[^"]*"/, ' class="bi" aria-hidden="true" focusable="false"');
    }
    return biCache[name];
  });
}
const read = (path) => readFileSync(join(src, path), "utf8");

// Smaller copies of the screenshots (name-540.webp, name-720.webp, name-1080.webp, made by resize-shots.cjs): every <img> of a
// screenshot gets a srcset of the copies that exist, so a phone or a normal screen downloads the size it shows. The
// default sizes fit a screenshot in a half-width column; an img that sets its own sizes keeps it.
const SHOT_SIZES = "(max-width: 940px) calc(100vw - 32px), 680px";
const shotBase = (process.env.BASE || "").replace(/\/$/, "");
const srcsets = (text) =>
  text.replace(/<img\b(?![^>]*\ssrcset=)([^>]*?)\ssrc="\/shots\/([\w-]+)\.webp"([^>]*)>/g, (m, before, name, after) => {
    const copies = [540, 720, 1080].filter((w) => existsSync(join(src, "public", "shots", `${name}-${w}.webp`)));
    if (!copies.length) return m;
    const set = [...copies.map((w) => `${shotBase}/shots/${name}-${w}.webp ${w}w`), `${shotBase}/shots/${name}.webp 1440w`].join(", ");
    const sizes = /\ssizes=/.test(before + after) ? "" : ` sizes="${SHOT_SIZES}"`;
    return `<img${before} src="/shots/${name}.webp" srcset="${set}"${sizes}${after}>`;
  });
const header = ctas(gate(read("partials/header.html")));
const footer = ctas(gate(read("partials/footer.html")));
const features = featureLists();
tokens.FEATURES = features.html;
tokens.FEATURE_COUNT = String(features.total);
tokens.FEATURE_GROUPS = String(features.groups);
tokens.CONTACT_BLOCK =
  tokens.CONTACT_EMAIL === ""
    ? signupOpen
      ? `<div class="notice"><b>Our contact address is on its way.</b> In the meantime you can <a href="${escape(tokens.SIGNUP_URL)}" data-trial>start a free trial</a> and use <b>Contact support</b> inside the product.</div>`
      : config.demoUrl
        ? `<div class="notice"><b>The quickest way to reach us is a demo.</b> <a href="${escape(config.demoUrl)}" target="_blank" rel="noopener" data-demo>Pick a time</a> and we will walk you through HYCROS and answer your questions.</div>`
        : `<div class="notice"><b>Our contact address is on its way.</b> Please check back soon.</div>`
    : // The form posts to /api/contact (contact-mail.mjs), which emails it to the support address over SMTP.
      `<p class="lede" style="margin-bottom:22px">Fill in the form and our team will contact you within 24 to 48 hours. You can also write to <a href="mailto:${escape(tokens.CONTACT_EMAIL)}"><b>${escape(tokens.CONTACT_EMAIL)}</b></a>.</p>
<form class="form" id="form" action="/api/contact" method="post" data-contact>
  <label>Your name<input name="name" type="text" autocomplete="name" maxlength="120" required></label>
  <label>Work email<input name="email" type="email" autocomplete="email" maxlength="190" required></label>
  <label>Organisation<input name="organisation" type="text" autocomplete="organization" maxlength="160"></label>
  <label>How can we help?<textarea name="message" maxlength="8000" required></textarea></label>
  <label class="hp" aria-hidden="true" style="position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden">Leave this empty<input name="website" type="text" tabindex="-1" autocomplete="off"></label>
  <input name="t" type="hidden" value="">
  <button class="btn primary lg" type="submit">Send message</button>
  <p class="form-status" role="status" aria-live="polite" hidden></p>
</form>`;

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });
cpSync(join(src, "public"), dist, { recursive: true });
cpSync(join(src, "css"), join(dist, "css"), { recursive: true });
cpSync(join(src, "js"), join(dist, "js"), { recursive: true });

const pages = [];
for (const file of readdirSync(join(src, "pages")).filter((f) => f.endsWith(".html"))) {
  const raw = read(`pages/${file}`);
  const m = raw.match(/^<!--(\{[\s\S]*?\})-->\s*/);
  if (!m)
    throw new Error(
      `${file}: the first line must be a <!--{...}--> comment with title, description and path.`,
    );
  const meta = JSON.parse(m[1]);
  // A page whose description mentions the trial gives a "noSignupDescription" for while sign-up is closed.
  if (!signupOpen && meta.noSignupDescription) meta.description = meta.noSignupDescription;
  const body = srcsets(ctas(gate(raw.slice(m[0].length))));
  const url = `${tokens.SITE_URL}${meta.path}`;
  const title = meta.path === "/" ? meta.title : `${meta.title} | HYCROS`;
  // Mark the link to the current page in the header and footer.
  const current = (part) =>
    part.replaceAll(`<a href="${meta.path}">`, `<a href="${meta.path}" aria-current="page">`);
  // Structured data for search engines, on the homepage only (a data block, so the CSP's script-src does not apply).
  // Offers use the default currency's monthly prices, which is what the page shows first.
  const offers = ["starter", "pro"]
    .filter((plan) => typeof config.prices[plan]?.[defaultCurrency] === "number")
    .map((plan) => ({
      "@type": "Offer",
      name: plan === "pro" ? "Pro" : "Starter",
      price: config.prices[plan][defaultCurrency],
      priceCurrency: defaultCurrency,
      url: `${tokens.SITE_URL}/pricing/`,
      priceSpecification: {
        "@type": "UnitPriceSpecification",
        price: config.prices[plan][defaultCurrency],
        priceCurrency: defaultCurrency,
        unitText: "per person per month",
        referenceQuantity: { "@type": "QuantitativeValue", value: 1, unitCode: "MON" },
      },
    }));
  const graph = [];
  if (meta.path === "/") {
    graph.push(
      {
        "@type": "Organization",
        "@id": `${tokens.SITE_URL}/#org`,
        name: "HYCROS",
        url: `${tokens.SITE_URL}/`,
        logo: `${tokens.SITE_URL}/apple-touch-icon.png`,
        ...(config.contactEmail ? { email: config.contactEmail } : {}),
      },
      {
        "@type": "WebSite",
        name: "HYCROS",
        url: `${tokens.SITE_URL}/`,
        publisher: { "@id": `${tokens.SITE_URL}/#org` },
      },
      {
        "@type": "SoftwareApplication",
        name: "HYCROS",
        alternateName: "Hybrid Cross-functional Organization Suite",
        applicationCategory: "BusinessApplication",
        operatingSystem: "Web, Windows, Android",
        description: meta.description,
        url: `${tokens.SITE_URL}/`,
        publisher: { "@id": `${tokens.SITE_URL}/#org` },
        ...(offers.length ? { offers } : {}),
      },
    );
  } else if (!meta.noindex) {
    // Inner pages: a breadcrumb trail (Home > page) so results can show the path.
    graph.push({
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Home", item: `${tokens.SITE_URL}/` },
        { "@type": "ListItem", position: 2, name: meta.title, item: url },
      ],
    });
  }
  // Question-and-answer sections (<details>) become FAQPage data, so search results can show the questions.
  if (!meta.noindex) {
    const plain = (s) =>
      fill(s)
        .replace(/<[^>]+>/g, " ")
        .replace(/&amp;/g, "&")
        .replace(/&nbsp;/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    const faq = [...body.matchAll(/<details>\s*<summary>([\s\S]*?)<\/summary>\s*<p>([\s\S]*?)<\/p>\s*<\/details>/g)]
      .map((q) => ({ "@type": "Question", name: plain(q[1]), acceptedAnswer: { "@type": "Answer", text: plain(q[2]) } }))
      .filter((q) => q.name && q.acceptedAnswer.text);
    if (faq.length) graph.push({ "@type": "FAQPage", mainEntity: faq });
  }
  const ld = graph.length
    ? `<script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", "@graph": graph }).replace(/</g, "\\u003c")}</script>`
    : "";
  // Page analytics: one cookie-free script, only when "analytics" is set in site.config.json (null removes it).
  const stats =
    config.analytics?.provider === "plausible" && config.analytics.domain
      ? `<script defer data-domain="${escape(config.analytics.domain)}" src="https://plausible.io/js/script.js"></script>`
      : "";
  // The home page hero (data-chaos) loads its own styles and script.
  const chaos = body.includes("data-chaos");
  // The "Any update?" chat demo (data-ask) loads its own styles and script.
  const ask = body.includes("data-ask");
  // The cost calculator's pile of chasing messages (data-pile) loads its own styles and script.
  const pile = body.includes("data-pile");
  // The before/after slider (data-ba) loads its own styles and script.
  const ba = body.includes("data-ba");
  // The Monday morning game (data-sim) loads its own styles and script.
  const sim = body.includes("data-sim");
  // The "No more" strip under the home page hero crosses its items out as it scrolls into view.
  const strip = body.includes("class=\"strip\"");
  // The feature showcase (data-showcase, written into {{FEATURES}}) loads its own styles and script.
  const fx = body.includes("{{FEATURES}}");
  // The animated illustrations (class="scene" data-scene=…) are shared; the feature showcase draws them too.
  const scenes = fx || body.includes('class="scene"');
  // The games on /try/ (data-game) load their own styles and script.
  const games = body.includes("data-game=");
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>
<meta name="description" content="${escape(meta.description)}">
<link rel="canonical" href="${url}">
${meta.noindex ? '<meta name="robots" content="noindex, follow">' : ""}
<meta name="color-scheme" content="light dark">
<meta property="og:type" content="website">
<meta property="og:site_name" content="HYCROS">
<meta property="og:locale" content="en_IN">
<meta property="og:title" content="${escape(title)}">
<meta property="og:description" content="${escape(meta.description)}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${tokens.SITE_URL}/og.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="HYCROS: Know what your team is working on. Without chasing.">
<meta name="twitter:card" content="summary_large_image">
<meta name="theme-color" content="#4145D8">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,500;12..96,700;12..96,800&family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;600&display=swap">
<link rel="stylesheet" href="/css/site.css">
${chaos ? `<link rel="stylesheet" href="/css/chaos.css">
` : ""}${ask ? `<link rel="stylesheet" href="/css/ask.css">
` : ""}${pile ? `<link rel="stylesheet" href="/css/pile.css">
` : ""}${ba ? `<link rel="stylesheet" href="/css/ba.css">
` : ""}${sim ? `<link rel="stylesheet" href="/css/sim.css">
` : ""}${strip ? `<link rel="stylesheet" href="/css/strip.css">
` : ""}${scenes ? `<link rel="stylesheet" href="/css/scenes.css">
` : ""}${games ? `<link rel="stylesheet" href="/css/games.css">
` : ""}${fx ? `<link rel="stylesheet" href="/css/features.css">
` : ""}${ld}
${stats}
</head>
<body data-page="${escape(meta.path)}">
<a class="skip" href="#main">Skip to content</a>
${current(header)}
<main id="main">
${body}
</main>
${current(footer)}
<script src="/js/site.js" defer></script>
${chaos ? `<script src="/js/chaos.js" defer></script>
` : ""}${ask ? `<script src="/js/ask.js" defer></script>
` : ""}${pile ? `<script src="/js/pile.js" defer></script>
` : ""}${ba ? `<script src="/js/ba.js" defer></script>
` : ""}${sim ? `<script src="/js/sim.js" defer></script>
` : ""}${strip ? `<script src="/js/strip.js" defer></script>
` : ""}${scenes ? `<script src="/js/scenes.js" defer></script>
` : ""}${games ? `<script src="/js/games.js" defer></script>
` : ""}${fx ? `<script src="/js/features.js" defer></script>
` : ""}</body>
</html>
`;
  const out = meta.path === "/" ? join(dist, "index.html") : join(dist, meta.path, "index.html");
  mkdirSync(dirname(out), { recursive: true });
  // BASE=/hycros_website/dist node build.mjs  prefixes root-absolute links, for serving from a subfolder.
  const base = (process.env.BASE || "").replace(/\/$/, "");
  // Our CSS and JS links carry ?v=<content hash>, so a browser holding a cached copy fetches the new file after a deploy.
  const filled = biIcons(fill(html)).replace(/(href|src)="\/(css|js)\/([\w.-]+\.(?:css|js))"/g, (m, attr, dir, name) => {
    const file = join(dist, dir, name);
    return existsSync(file) ? `${attr}="/${dir}/${name}?v=${createHash("sha1").update(readFileSync(file)).digest("hex").slice(0, 10)}"` : m;
  });
  writeFileSync(
    out,
    base ? filled.replace(/(href|src)="\/(?!\/)/g, `$1="${base}/`) : filled,
  );
  pages.push(meta);
  const gaps = (filled.match(/<mark class="todo">/g) || []).length;
  if (gaps) warnings.push(`${meta.path} has ${gaps} highlighted placeholder${gaps === 1 ? "" : "s"} to fill in.`);
}

const indexable = pages.filter((p) => !p.noindex);
writeFileSync(
  join(dist, "sitemap.xml"),
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${indexable
    .map((p) => `  <url><loc>${tokens.SITE_URL}${p.path}</loc></url>`)
    .join("\n")}\n</urlset>\n`,
);
writeFileSync(
  join(dist, "robots.txt"),
  `User-agent: *\nAllow: /\n\nSitemap: ${tokens.SITE_URL}/sitemap.xml\n`,
);
console.log(`Built ${pages.length} pages (${appEnv}) into ${dist}${signupOpen ? "" : " (sign-up closed: trial links book a demo)"}`);
for (const w of warnings) console.warn(`  Before launch: ${w}`);

if (process.argv.includes("--serve")) {
  const types = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css",
    ".js": "text/javascript",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".webp": "image/webp",
    ".xml": "application/xml",
    ".txt": "text/plain; charset=utf-8",
    ".json": "application/json",
    ".ico": "image/x-icon",
  };
  // The same headers the host sends (src/public/_headers, the "/*" block), so the content policy is tested locally too.
  const pageHeaders = {};
  if (existsSync(join(dist, "_headers"))) {
    let inAll = false;
    for (const line of readFileSync(join(dist, "_headers"), "utf8").split(/\r?\n/)) {
      if (/^\S/.test(line) && !line.startsWith("#")) inAll = line.trim() === "/*";
      else if (inAll && /^\s+[\w-]+:/.test(line)) {
        const at = line.indexOf(":");
        pageHeaders[line.slice(0, at).trim()] = line.slice(at + 1).trim();
      }
    }
  }
  // The contact form's endpoint, as nginx forwards it in production (contact-mail.mjs reads SMTP settings from .env).
  const { handleContact } = await import("./contact-mail.mjs");
  createServer((req, res) => {
    if ((req.url ?? "").split("?")[0] === "/api/contact") return handleContact(req, res);
    const path = normalize(decodeURIComponent((req.url ?? "/").split("?")[0])).replace(
      /^([/\\])+/,
      "",
    );
    let file = join(dist, path);
    if (!file.startsWith(dist)) return res.writeHead(403).end();
    if (existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
    if (!existsSync(file)) {
      res.writeHead(404, { ...pageHeaders, "content-type": types[".html"] });
      return res.end(readFileSync(join(dist, "404", "index.html")));
    }
    res.writeHead(200, { ...pageHeaders, "content-type": types[extname(file)] ?? "application/octet-stream" });
    res.end(readFileSync(file));
  }).listen(Number(process.env.PORT) || 4300, () => console.log(`Serving http://localhost:${Number(process.env.PORT) || 4300}`));
}
