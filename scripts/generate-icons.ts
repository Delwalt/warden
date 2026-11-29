// Borrows the e2e suite's Chromium rather than adding an image toolchain. Outputs are committed.
import { readFileSync, writeFileSync } from "node:fs";
import { chromium } from "@playwright/test";

const OUTPUTS = [
  {
    svg: "public/brand/warden-app-icon.svg",
    file: "public/icons/icon-192.png",
    size: 192,
  },
  {
    svg: "public/brand/warden-app-icon.svg",
    file: "public/icons/icon-512.png",
    size: 512,
  },
  {
    svg: "public/brand/warden-app-icon-maskable.svg",
    file: "public/icons/icon-maskable-512.png",
    size: 512,
  },
  {
    // iOS paints transparency black, so the home-screen icon is a full-bleed square.
    svg: "public/brand/warden-app-icon-square.svg",
    file: "public/icons/apple-touch-icon.png",
    size: 180,
  },
  {
    svg: "public/brand/warden-favicon.svg",
    file: "public/icons/favicon-32.png",
    size: 32,
  },
];

// The pinned Playwright build is only fetched for e2e runs; this script isn't worth a download.
const browser = await chromium.launch(
  process.env.CHROMIUM_PATH
    ? { executablePath: process.env.CHROMIUM_PATH }
    : { channel: "chrome" },
);
for (const { svg, file, size } of OUTPUTS) {
  const markup = readFileSync(svg, "utf8");
  // Shrinking one page's viewport between shots left stale tiles in smaller screenshots.
  const page = await browser.newPage({
    viewport: { width: size, height: size },
  });
  await page.setContent(
    `<style>html,body{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${markup}`,
  );
  writeFileSync(file, await page.screenshot({ omitBackground: true }));
  await page.close();
  console.log(`${file} (${size}px)`);
}

await browser.close();
