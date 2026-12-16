// Whole-site audit on the production build, in a real GPU Chromium.
// Usage: BASE_PATH=/bhagavadgita/ npm run build && npx vite preview --port 4173 --base /bhagavadgita/
//        node scripts/audit-site.mjs [http://127.0.0.1:4173/bhagavadgita/]
// Reports console errors, failed requests, carvings that never load when in
// view, paintings that fail, broken internal links, and whether the wall is
// still drawing after going back to a page.
import { chromium } from "@playwright/test";

const BASE = process.argv[2] || "http://127.0.0.1:4173/bhagavadgita/";
const PAGES = [
  "",
  "hastinapura/",
  "sabha/",
  "vana/",
  "kurukshetra/",
  "svarga/",
];
const problems = [];
const note = (page, what) => {
  problems.push(`${page || "home"}: ${what}`);
  console.log(`  ✗ ${what}`);
};

const browser = await chromium.launch({
  // Keep the back/forward cache on: that is what a visitor gets.
  ignoreDefaultArgs: ["--disable-back-forward-cache"],
  headless: true,
  args: [
    "--use-angle=d3d11",
    "--ignore-gpu-blocklist",
    "--force_high_performance_gpu",
    "--autoplay-policy=no-user-gesture-required",
    "--no-sandbox",
  ],
});
const MOBILE = !!process.env.MOBILE;
const context = await browser.newContext(
  MOBILE
    ? {
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        deviceScaleFactor: 2,
      }
    : { viewport: { width: 1600, height: 900 } },
);
console.log(
  MOBILE ? "Phone pass (390 × 844, touch)" : "Desktop pass (1600 × 900)",
);

function watch(page, label) {
  page.on("console", (m) => {
    if (m.type() === "error")
      note(label, `console error: ${m.text().slice(0, 160)}`);
  });
  page.on("pageerror", (e) =>
    note(label, `page error: ${String(e).slice(0, 160)}`),
  );
  page.on("requestfailed", (r) => {
    const f = r.failure()?.errorText || "";
    if (/ERR_ABORTED/.test(f)) return; // our own aborts when panels unload
    note(label, `request failed: ${r.url().replace(BASE, "")} ${f}`);
  });
  page.on("response", (r) => {
    if (r.status() >= 400)
      note(label, `HTTP ${r.status()}: ${r.url().replace(BASE, "")}`);
  });
}

async function enter(page, label) {
  const t0 = Date.now();
  if (label === "") {
    await page.waitForSelector("#loader.is-ready", { timeout: 30000 });
    // The music should already be in memory, fetched in the background.
    const music = await page.evaluate(() =>
      performance
        .getEntriesByType("resource")
        .some((e) => e.name.includes("flute") && e.responseEnd > 0),
    );
    if (!music) note(label, "music not preloaded before Enter");
    if (MOBILE) await page.touchscreen.tap(195, 420);
    else await page.mouse.click(800, 450);
  }
  await page.waitForFunction(
    () => !document.documentElement.classList.contains("is-loading"),
    null,
    {
      timeout: 30000,
    },
  );
  return Date.now() - t0;
}

const wall = (page) => page.evaluate(() => window.__wall?.debug?.());

// Panels whose anchor is on screen but which never finished loading.
async function stuckInView(page) {
  return page.evaluate(() => {
    const d = window.__wall?.debug?.();
    if (!d) return ["no wall"];
    const anchors = [...document.querySelectorAll("[data-scene]")];
    const out = [];
    d.panels.forEach((p, i) => {
      const a = anchors[i];
      if (!a) return;
      const r = a.getBoundingClientRect();
      if (r.height === 0 || a.closest("details:not([open]) > :not(summary)"))
        return;
      const centre = r.top + r.height / 2;
      if (centre > 0 && centre < innerHeight && p.status !== "ready")
        out.push(`${p.name}=${p.status}`);
    });
    return out;
  });
}

for (const path of PAGES) {
  const label = path;
  console.log(`\n▶ ${path || "home"}`);
  const page = await context.newPage();
  watch(page, label);
  await page.goto(BASE + path, { waitUntil: "domcontentloaded" });
  const ms = await enter(page, label);
  console.log(`  loader lifted after ${ms} ms`);
  if (ms > 12000) note(label, `loader took ${ms} ms`);
  // Scroll the whole page the way a visitor does, sweeping the cursor.
  const height = await page.evaluate(
    () => document.documentElement.scrollHeight,
  );
  let y = 0;
  let steps = 0;
  while (y < height && steps < 160) {
    if (MOBILE) {
      // Scroll only: a tap here could land on a link and leave the page.
      await page.evaluate(() => window.scrollBy(0, innerHeight * 0.7));
    } else {
      await page.mouse.wheel(0, 640);
      for (let x = 200; x <= 1400; x += 300)
        await page.mouse.move(x, 300 + ((x / 300) % 2) * 300, { steps: 4 });
    }
    await page.waitForTimeout(450);
    y = await page.evaluate(() => scrollY + innerHeight);
    steps++;
    const stuck = await stuckInView(page);
    if (stuck.length) {
      await page.waitForTimeout(3500);
      const still = await stuckInView(page);
      if (still.length)
        note(
          label,
          `carving not loaded in view at y=${Math.round(y)}: ${still.join(", ")}`,
        );
    }
  }
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - innerWidth,
  );
  if (overflow > 1) note(label, `page scrolls sideways by ${overflow}px`);
  // Paintings.
  const broken = await page.evaluate(() =>
    [...document.querySelectorAll("img")]
      .filter((i) => i.complete && i.naturalWidth === 0)
      .map((i) => i.getAttribute("src")),
  );
  broken.forEach((src) => note(label, `painting failed: ${src}`));
  // Internal links.
  const links = await page.evaluate(() =>
    [
      ...new Set([...document.querySelectorAll("a[href]")].map((a) => a.href)),
    ].filter((h) => h.startsWith(location.origin) && !h.includes("#")),
  );
  for (const href of links) {
    const r = await page.request.get(href).catch(() => null);
    if (!r || r.status() >= 400)
      note(label, `broken link ${href.replace(BASE, "")} (${r?.status()})`);
  }
  if (
    !page.url().startsWith(BASE + path) ||
    (path === "" &&
      /\/(hastinapura|sabha|vana|kurukshetra|svarga)\//.test(page.url()))
  )
    note(label, `left the page during the audit: ${page.url()}`);
  const d = await wall(page);
  console.log(
    `  frames drawn: ${d?.rendered}, panels: ${d?.panels.length}, links checked: ${links.length}`,
  );
  await page.close();
}

// Leaving a chapter and coming back.
console.log("\n▶ back and forward");
{
  const page = await context.newPage();
  watch(page, "back/forward");
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await enter(page, "");
  await page.locator('a[href*="hastinapura"]').first().click();
  await page.waitForURL(/hastinapura/);
  await enter(page, "hastinapura/");
  await page.goBack();
  await page.waitForTimeout(4000);
  const covered = await page.evaluate(() =>
    document.documentElement.classList.contains("is-loading"),
  );
  if (covered) {
    // A fresh load (no back/forward cache) shows the entry title again.
    await enter(page, "");
  }
  const a = await wall(page);
  if (!MOBILE) await page.mouse.move(400, 400, { steps: 10 });
  await page.waitForTimeout(1500);
  const b = await wall(page);
  console.log(
    `  after back: covered=${covered} frames ${a?.rendered} → ${b?.rendered}, lost=${b?.contextLost}`,
  );
  if (!b || b.contextLost)
    note("back/forward", "wall context lost after going back");
  else if (b.rendered <= a.rendered)
    note("back/forward", "wall stopped drawing after going back");
  const stuck = await stuckInView(page);
  if (stuck.length)
    note(
      "back/forward",
      `carving not loaded after going back: ${stuck.join(", ")}`,
    );
  await page.goForward();
  await page.waitForTimeout(4000);
  if (
    await page.evaluate(() =>
      document.documentElement.classList.contains("is-loading"),
    )
  )
    await enter(page, "hastinapura/");
  const c = await wall(page);
  if (!MOBILE) await page.mouse.move(900, 500, { steps: 10 });
  await page.waitForTimeout(1500);
  const e = await wall(page);
  console.log(`  after forward: frames ${c?.rendered} → ${e?.rendered}`);
  if (!e || e.rendered <= c.rendered)
    note("back/forward", "wall stopped drawing after going forward");
  await page.close();
}

await browser.close();
console.log(
  `\n${problems.length ? problems.length + " problem(s)" : "No problems found"}`,
);
problems.forEach((p) => console.log(" - " + p));
process.exit(problems.length ? 1 : 0);
