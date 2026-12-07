# HYCROS marketing site

The public website: home, features, pricing, security, contact, terms and privacy. Plain static HTML built by a small Node
script with no dependencies, so there is nothing to install. It lives in its own repository, apart from the HYCROS product code.

```bash
node build.mjs            # build into dist
node build.mjs --serve    # build and serve on http://localhost:4300
```

## Development and production

`APP_ENV=development` in `.env` points the sign-up and app links at the local product (the `development` block in
`site.config.json`). `APP_ENV=production`, or no setting, uses the live addresses. `.env` is not in git, so the server
keeps its own.

## Layout

| Path                | What                                                                                          |
| ------------------- | --------------------------------------------------------------------------------------------- |
| `site.config.json`  | Domains, sign-up link, contact email, prices per currency (`currencies`, `defaultCurrency`), `annualDiscountPercent`, `afterTrialOffer` (free people and months after the trial; `null` removes it from every page) and the `legal` details. A `null` price shows "Announced at launch" |
| `src/pages/*.html`  | One file per page. The first line is a comment with `title`, `description`, `path`, `noindex` |
| `src/partials/`     | Shared header and footer                                                                      |
| `src/css`, `src/js` | Styles and the small script (menu, tour tabs, screenshot fallback); `screens.*` animate the product screens |
| `src/public/`       | Copied as is: favicon, `og.svg`. Screenshots go in `src/public/shots/`                        |
| `dist/`             | The build output (not in git). Serve it from nginx at the marketing domain                    |

Tokens such as `{{SIGNUP_URL}}` and `{{PRICE_PRO}}` in pages are filled from `site.config.json`. `{{FEATURES}}` on the
features page is built from `data/help-features.json`, a copy of the product's `server/src/data/help-features.json`. Refresh it when the product's features change:

```bash
cp <hycros checkout>/server/src/data/help-features.json data/help-features.json
```

The website does not show the product's help text. Each feature's name and one-line description come from
`data/feature-copy.json`, written in plain words for managers and non-technical buyers. After a refresh, the build lists
any new feature that has no entry there yet, so add a line for it. Group headings, their intros and the features left
off the page are set in `GROUPS` and `HIDE` in `build.mjs`.

## Screenshots

The real product screens come from a demo company: `HYCROS_REPO=<hycros checkout> node capture-shots.cjs` (the steps to set it up are at the top of
that file and run in the product repository; the seed is `server/scripts/seed-demo.ts` there). Re-run it when the product's look changes.

Pages expect these files in `src/public/shots/` (WebP, 1440x900): `dashboard`, `team` (Team assigned tasks), `tasks`, `boards`, `leads`, `timesheet`,
`people`, `reports`. A missing file shows a marked "Product screenshot goes here" box, so the site never shows a broken image.
Capture them from a demo company, never from real customer data.

After capturing, run `HYCROS_REPO=<hycros checkout> node resize-shots.cjs`. It writes `name-720.webp` and `name-1080.webp` next to
each screenshot, and the build gives every screenshot `<img>` a `srcset` of them, so phones and normal screens download a smaller file.
Re-run it whenever a screenshot changes, or the old copies keep showing.

### Animated screens

On the home page each screenshot is played as a short animated scene: a live copy of that screen drawn in HTML and CSS
(`src/js/screens.js`, `src/css/screens.css`), turned on by `data-screen="<name>"` on the `<figure class="shot">`. The pages that use it
load those two files on their own. Each scene repeats the demo data in the screenshot and plays a short story, such as pressing
Resume, dragging a card or approving leave. It plays only while it is on screen, and the frame bar has a pause button. The screenshot
stays in the figure: visitors without JavaScript, or with reduce motion turned on, see the screenshot, and screen readers read its alt text.
When the product's look or the demo data changes, update the matching scene in `screens.js` as well as the screenshot. Note: the scenes in `screens.js` still draw the product's older screens (the screenshots were refreshed from the latest build on 2026-11-29, the scenes were not).

The home page hero does not use a scene: it shows real screenshots, `team` plus `hero-start` and `hero-running` (My Tasks before and after the one-click timer), the last two from `node capture-hero.cjs`, run the same way as `capture-shots.cjs`.

### Interactive pieces

Each piece has its own CSS and JS file, loaded by the build only on pages that contain its marker, so other pages stay light.
Every piece is off with reduce motion or without JavaScript, and shows the plain page instead. All of the code is in external files, as
the site's content security policy requires.

| Piece | Where | Marker | Files |
| ----- | ----- | ------ | ----- |
| Hero: messages swarm a blurred screen, sort into it, the logo frame draws around it, then three real product states play (an employee's My Tasks with only the one-click Start button lit, the timer running, then management's Team assigned tasks); Replay button; one screen tall | Home page top | `data-chaos` | `chaos.css`, `chaos.js` |
| "Any update?" team chat demo | `/try/` | `data-ask` | `ask.css`, `ask.js` |
| Before and after slider | `/try/` | `data-ba` | `ba.css`, `ba.js` |
| Monday morning game (30 second clock) | `/try/` | `data-sim` | `sim.css`, `sim.js` |
| Cost calculator and its pile of chasing messages | `/try/` | `data-pile` | `pile.css`, `pile.js` (the sums are in `site.js`) |
| "No more" strip that crosses itself out | Home page | `class="strip"` | `strip.css`, `strip.js` |
| Sections that fade in as they scroll, and numbers that count up | All pages | none | end of `site.css` and `site.js` |

The wording of each demo (chat replies, game items, pile messages) is a list at the top of its script. The home page links to `/try/` with a short
teaser; the client list lives on `/clients/` (set in `customers` in `site.config.json`), with a one-line version on the home page (`{{CLIENT_PROOF}}`).

### Logo

The mark is the product's own: an H in an open frame with two amber dots (`BrandMark` in the product repository, `packages/ui/src/components/BrandMark.tsx`).
The header and footer draw it inline in the page colours, `favicon.svg` is the same mark with no tile, in ink and indigo (white and light blue on a dark tab bar), `apple-touch-icon.png` is the dark tile version (the same as the app's
`logo.png`), and `og.svg` draws it in white on the indigo background. Do not redraw it by hand. Note: the Logo section of the product's
`docs/design/brand-guidelines.html` still describes an older mark (a white H on a blue square) and should be updated to match.

## Before launch

`node build.mjs` prints a "Before launch" line for each setting that is still missing.

- Set `contactEmail`, the real prices, and `annualDiscountPercent`
  ("Save 20% with yearly billing") in `site.config.json`. Until then the site shows the wording without figures.
- Have the privacy policy (`/privacy/`) approved by your legal
  adviser, and fill in the `legal` block in `site.config.json` (company name, address, Grievance Officer, hosting
  provider and location, email provider, log retention). Missing details show as highlighted placeholders, and the
  build counts them. The terms page is still an outline and needs writing.
- Once approved, remove `"noindex": true` and the draft notice from the terms and privacy pages. The sign-up
  page stores the version of the terms each person accepted (`TERMS_VERSION` in `platform-admin/src/signup/signup.ts`
  in the product repository); bump it whenever the terms or privacy text changes.
- Point `signupUrl` at the platform-admin sign-up page and `appUrl` at the product.

### Sign-up closed (sales-led mode)

While the product servers are not ready, `"signupOpen": false` in `site.config.json` turns self-serve sign-up off
without deleting it. Every free-trial button becomes **Book a demo** (to `demoUrl`, or the contact page when that is
empty), the Sign in links and the after-trial offer are hidden, and trial wording is swapped for sales wording.
Pages mark the two versions with `<!--if-signup-->…<!--/if-signup-->` and `<!--if-no-signup-->…<!--/if-no-signup-->`.
A trial button can name its sales label with `data-sales-label="…"`, and a page can give a `noSignupDescription`.
Set `demoUrl` or `contactEmail` (the build warns if neither is set). To bring the trial back, set `"signupOpen": true`;
`SIGNUP_OPEN=1 node build.mjs` previews that for one build.
- In Platform Admin → Plans, create the plans with the codes `starter` and `pro` (the same keys as `prices` here) and
  a monthly and yearly price in each currency. The yearly price is the discounted monthly price times 12.
- Build for release with `PLANS_URL=https://<sign-up domain>/api/signup/plans node build.mjs`. The build then stops if
  any price on the site differs from what people are billed.

### The plan link

Every sign-up link carries the visitor's currency and period (`?currency=GBP&interval=year`), and the Start with
Starter and Start with Pro buttons (`data-plan`) also carry the plan. The sign-up page keeps the choice, and the
product's Settings → Subscription opens on it when the trial ends. `src/js/site.js` writes the links when the currency
or period changes.
- The platform-admin sign-up page needs `PLATFORM_SIGNUP_ENABLED=1` and a CSP that allows the captcha (see the plan, Phase 4).

## Social image and icons

`src/public/og.png` (1200x630) is the link preview that social sites show; `og.svg` is its source. `apple-touch-icon.png` (180x180)
is the home-screen icon. When `og.svg` changes, re-render the PNG at 1200x630, for example with headless Chrome:
`chrome --headless --hide-scrollbars --window-size=1200,630 --screenshot=og.png og.svg`.

## Deploy

Security headers (CSP, HSTS, X-Frame-Options, COOP) for the live site are in `src/public/_headers`, which Cloudflare reads from `dist/`.
`node build.mjs --serve` sends the same headers (`PORT=4301` picks another port). Keep the CSP in `deploy/marketing-site.sh` in step with it.

The contact form posts to `/api/contact`, which emails the message to support@hycros.com over SMTP (Zoho):

- **Cloudflare Pages (hycros.com):** `functions/api/contact.js`, a Pages Function. Pages deploys it from the `functions/`
  folder at the repository root (a Git-connected build, or `wrangler pages deploy dist` run from the root; a drag-and-drop
  upload of `dist/` leaves it out). Add `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD` and `SMTP_FROM` as secrets
  in the Pages project (Settings > Variables and Secrets), and optionally `CONTACT_TO`. For a per-IP limit, add a Cloudflare
  rate-limiting rule on `/api/contact`.
- **Locally and on nginx:** `contact-mail.mjs`, which reads the same settings from `.env`. `node build.mjs --serve` serves
  it; `deploy/marketing-site.sh` runs it as the `hycros-contact` service.

`deploy/marketing-site.sh` builds the site, serves it on nginx at the marketing domain, and publishes only the sign-up pages of the
Platform Admin service on a second domain (the console stays private), with a CSP that allows Cloudflare Turnstile and HTTPS from
certbot. Run the script as root on the server, with both domains pointing at it; its header lists the settings. The Platform Admin
service itself, and its systemd unit `deploy/platform-admin.service`, live in the product repository.
