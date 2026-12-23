// Gives a T3 Code checkout this project's name and icon. T3's trademark policy asks that of every
// shared build. Edits by text, not by patch, so unrelated upstream changes nearby do not break it.
// Usage: node scripts/brand.mjs <checkout>
import { copyFileSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const NAME = "Voice Companion";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const web = join(process.argv[2], "apps/web");

/** Every rule must match, or the T3 name could ship unnoticed. */
function edit(file, rules) {
  const path = join(web, file);
  let text = readFileSync(path, "utf8");
  for (const [from, to] of rules) {
    const next = text.replace(from, () => to);
    if (next === text) throw new Error(`${file}: nothing matches ${from}. Update scripts/brand.mjs.`);
    text = next;
  }
  writeFileSync(path, text);
}

edit("src/branding.ts", [
  [/export const APP_BASE_NAME =[^;]*;/, `export const APP_BASE_NAME = "${NAME}";`],
  [
    /export const APP_DISPLAY_NAME =[^;]*;/,
    `export const APP_DISPLAY_NAME = formatAppDisplayName({ baseName: APP_BASE_NAME, stageLabel: "Unofficial" });`,
  ],
]);
edit("vite.config.ts", [
  [
    /formatAppDisplayName\(\{ baseName: "T3 Code", stageLabel \}\)/,
    `formatAppDisplayName({ baseName: "${NAME}", stageLabel: "Unofficial" })`,
  ],
]);
edit("index.html", [
  [/if \(desktopDisplayName\) document\.title = desktopDisplayName;/, `document.title = "${NAME} (Unofficial)";`],
  [/<title>[^<]*<\/title>/, `<title>${NAME} (Unofficial)</title>`],
  [/aria-label="T3 Code splash screen"/, `aria-label="${NAME} splash screen"`],
  [/alt="T3 Code"/, `alt="${NAME}"`],
]);
edit("public/manifest.webmanifest", [[/"T3 Code"/g, `"${NAME}"`]]);
edit("src/components/T3Wordmark.tsx", [
  [
    /<svg[\s\S]*<\/svg>/,
    `<svg {...props} viewBox="0 0 20 16" xmlns="http://www.w3.org/2000/svg">
      <path
        d="M2 6v4M6 3v10M10 0.9v14.2M14 4v8M18 6.5v3"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="1.8"
      />
    </svg>`,
  ],
]);
edit("src/components/sidebar/SidebarChrome.tsx", [
  [/<T3Wordmark aria-label="T3"/, "<T3Wordmark aria-hidden"],
  [/\{"Code"\}/, `{"${NAME}"}`],
]);
edit("src/components/ui/standalone-page.tsx", [
  [/aria-label="T3 Code"/, `aria-label="${NAME} (unofficial)"`],
  [/>Code<\/span>/, `>${NAME}</span>`],
]);

for (const file of readdirSync(join(root, "brand"))) {
  if (!file.endsWith(".svg")) copyFileSync(join(root, "brand", file), join(web, "public", file));
}
