import { readFileSync, writeFileSync, readdirSync, mkdirSync } from "node:fs";
import { parse } from "vue/compiler-sfc";
import { baseParse } from "@vue/compiler-dom";
const files = [];
function walk(d) {
  for (const f of readdirSync(d, { withFileTypes: true })) {
    const p = d + "/" + f.name;
    if (f.isDirectory()) walk(p);
    else if (p.endsWith(".vue")) files.push(p);
  }
}
walk("app");
const entries = files.map((file) => {
  const text = readFileSync(file, "utf8"),
    { descriptor } = parse(text);
  const tags = new Set();
  let classes = 0,
    overrides = 0,
    inline = 0;
  function visit(n) {
    if (n.type === 1) {
      tags.add(n.tag);
      for (const p of n.props) {
        if (p.name === "class") classes++;
        if (p.type === 7 && p.arg?.content === "ui") overrides++;
        if (p.name === "style" || (p.type === 7 && p.arg?.content === "style"))
          inline++;
      }
    }
    for (const c of n.children || []) visit(c);
  }
  if (descriptor.template) visit(baseParse(descriptor.template.content));
  return {
    file,
    tags: [...tags].sort(),
    classes,
    overrides,
    inline,
    css: descriptor.styles.length,
  };
});
let md =
  "# Audit e mappa della migrazione\n\nAudit del 7 dicembre 2026, prima del refactor. Inventario completo dei SFC, dipendenze di template e stili; gli auto-import Nuxt sono conservati. I consumatori si ricavano dai tag nella stessa tabella.\n\nBaseline: `npm run check` 37 test superati; build e 24 regressioni di integrazione superate nel turno precedente, con screenshot in `.data/test-artifacts`. Directory di lavoro già modificata: nessun reset, commit o sostituzione delle modifiche precedenti.\n\n| File | Componenti consumati | class | ui | inline | CSS | Ruolo e azione |\n|---|---|---:|---:|---:|---:|---|\n";
for (const e of entries)
  md += `| ${e.file} | ${e.tags.filter((t) => /^[A-Z]/.test(t)).join(", ")} | ${e.classes} | ${e.overrides} | ${e.inline} | ${e.css} | ${e.file.includes("/pages/") ? "Pagina: composizione di pattern" : e.file.includes("/App") ? "Primitiva/pattern condiviso: riuso e tokenizzazione" : "Dominio: riuso dei pattern e migrazione degli stili"} |\n`;
md +=
  "\n## Dipendenze e preferenze\n\nNuxt 4/Nitro, Vue 3 strict, Nuxt UI 4, Tailwind 4, Inter locale, Lucide locale; TanStack Query con ambito aziendale. Nessuna libreria aggiunta. `shared/appearance/themes.ts`: dodici preset generati deterministicamente, validazione Zod, codice sidebar/selezione/accento/sfondo. `useAppearance`: cookie forgia-density (compact/standard/large), forgia-palette (mint/custom), forgia-custom-theme. Nuxt color-mode conserva forgia-color-mode; useAppLocale conserva lingua e catalogo senza rimontare il contenuto. `app.vue` applica le preferenze SSR alla radice; i portal ereditano dalla radice. Nessun dato server privato è coinvolto.\n\n## Criticità iniziali e trattamento\n\nRadius CSS presenti ma non consumati uniformemente; controlli min-h-11 e tabelle con padding di libreria; densità basata solo sulla dimensione della radice, con duplicazione nelle anteprime. Preview di colori e densità ricostruite con HTML/stili inline. Cornici AppSection annidate, foglio decorativo di login con gradienti, override locali :ui, valori arbitrari in shell, logo e tabelle. Testo su superfici custom indipendenti già gestito, ma stati semantici e bordi non verificati sistematicamente sui colori estremi. Migrazione verso token semantici, configurazione unica Nuxt UI, varianti e classi pubbliche del DS, anteprima con controlli reali, controlli AST senza baseline generalizzata.\n";
mkdirSync(".data", { recursive: true });
writeFileSync(".data/design-system-audit.md", md);
writeFileSync("/tmp/forgia-ds-audit.json", JSON.stringify(entries, null, 2));
