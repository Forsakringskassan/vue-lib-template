<!-- Genererad av generate.mjs, redigera config.json i stället -->

# Generell verktygskedja

Genererad 2026-12-16 från `vue-lib-template` 1.12.15.

**Ett projekt får 26 paket från verktygskedjan**, varav 3 är inbyggda i andra paket.

```mermaid
flowchart TB
    subgraph create["Skapa och uppdatera"]
        n0["<b>vue-lib-template</b><br/>ett fungerande bibliotek från dag ett"]
        n1["<b>cloneman</b><br/>skapar och uppdaterar projekt"]
    end
    subgraph develop["Utveckla och bygga"]
        n2["<b>apimock-express</b><br/>utveckla utan riktig backend"]
        n3["<b>vite-lib-config</b><br/>bygger bibliotek utan egen konfiguration"]
    end
    subgraph quality["Kvalitetskontroller"]
        n4["<b>html-validate ○</b><br/>hittar ogiltig markup"]
        n5["<b>eslint-config-* (8)</b><br/>hittar problem i koden"]
        n6["<b>prettier-config</b><br/>sätter stopp för formateringsdebatter"]
        n7["<b>stylelint-config</b><br/>enhetlig stylingkod"]
    end
    subgraph test["Testa"]
        n8["<b>cypress-axe</b><br/>automatiska tillgänglighetskontroller"]
        n9["<b>cypress-config</b><br/>testar komponenter i en webbläsare"]
        n10["<b>cypress-visual-regression</b><br/>upptäcker oavsiktliga visuella ändringar"]
        n11["<b>vitest-config-* (2)</b><br/>färdigkonfigurerade enhetstester"]
    end
    subgraph document["Dokumentera"]
        n12["<b>API Extractor ○</b><br/>visar ändringar i det publika API:et"]
        n13["<b>docs-generator</b><br/>bygger dokumentationssajten"]
        n14["<b>docs-live-example</b><br/>körbara exempel i dokumentationen"]
    end
    subgraph release["Releasa"]
        n15["<b>release-scripts ○</b><br/>förbereder paketet för publicering"]
        n16["<b>commitlint-config</b><br/>commitmeddelanden som en release kan läsa"]
        n17["<b>semantic-release-* (3)</b><br/>automatisk version, ändringslogg och publicering"]
    end
    subgraph current["Hålla uppdaterat"]
        n18["<b>renovate-config</b><br/>beroendeuppdateringar kommer som PR:er"]
    end
    create --> develop --> quality --> test --> document --> release --> current
    current -. nya mallversioner .-> create
```

Grafen visar 24 av 26 paket. Inte med: get-application-slug, sass-module-importer (finns i tabellerna).
Siffran efter en gruppruta är antalet paket i den.
○ = räknas inte som ett eget paket i verktygskedjan, men är en del av upplägget. Pilarna visar en ungefärlig ordning, inte beroenden.

## Paket

### Skapa och uppdatera

| Paket | Hjälper till med | Hittat via |
|---|---|---|
| `@forsakringskassan/get-application-slug` | gör om ett paketnamn till en säker identifierare | inbyggt i cloneman, cypress-config |
| `cloneman` | skapar och uppdaterar projekt | lockfil |

### Utveckla och bygga

| Paket | Hjälper till med | Hittat via |
|---|---|---|
| `@forsakringskassan/apimock-express` | utveckla utan riktig backend | lockfil |
| `@forsakringskassan/vite-lib-config` | bygger bibliotek utan egen konfiguration | lockfil |

### Kvalitetskontroller

| Paket | Hjälper till med | Hittat via |
|---|---|---|
| `@forsakringskassan/eslint-config` | grundläggande lintregler | lockfil |
| `@forsakringskassan/eslint-config-cli` | lintregler för kommandoradsskript | lockfil |
| `@forsakringskassan/eslint-config-cypress` | lintregler för Cypress-tester | lockfil |
| `@forsakringskassan/eslint-config-jest` | lintregler för Jest-tester | lockfil |
| `@forsakringskassan/eslint-config-typescript` | lintregler för TypeScript | lockfil |
| `@forsakringskassan/eslint-config-typescript-typeinfo` | lintregler för TypeScript med typinformation | lockfil |
| `@forsakringskassan/eslint-config-vitest` | lintregler för Vitest-tester | lockfil |
| `@forsakringskassan/eslint-config-vue` | lintregler för Vue | lockfil |
| `@forsakringskassan/prettier-config` | sätter stopp för formateringsdebatter | lockfil |
| `@forsakringskassan/stylelint-config` | enhetlig stylingkod | lockfil |

### Testa

| Paket | Hjälper till med | Hittat via |
|---|---|---|
| `@forsakringskassan/cypress-axe` | automatiska tillgänglighetskontroller | lockfil |
| `@forsakringskassan/cypress-config` | testar komponenter i en webbläsare | lockfil |
| `@forsakringskassan/cypress-visual-regression` | upptäcker oavsiktliga visuella ändringar | lockfil |
| `@forsakringskassan/vitest-config` | grundkonfiguration för enhetstester | inbyggt i vitest-config-jsdom |
| `@forsakringskassan/vitest-config-jsdom` | enhetstester med simulerad webbläsare | lockfil |

### Dokumentera

| Paket | Hjälper till med | Hittat via |
|---|---|---|
| `@forsakringskassan/docs-generator` | bygger dokumentationssajten | lockfil |
| `@forsakringskassan/docs-live-example` | körbara exempel i dokumentationen | lockfil |
| `@forsakringskassan/sass-module-importer` | importerar Sass-filer från paket | inbyggt i docs-generator |

### Releasa

| Paket | Hjälper till med | Hittat via |
|---|---|---|
| `@forsakringskassan/commitlint-config` | commitmeddelanden som en release kan läsa | lockfil |
| `@forsakringskassan/semantic-release-cloneman-config` | automatisk version, ändringslogg och publicering | releasekonfiguration |
| `@forsakringskassan/semantic-release-cloneman-plugin` | release-steg för Cloneman-mallar | manuellt tillagt |
| `@forsakringskassan/semantic-release-common` | gemensamma release-inställningar | manuellt tillagt |

## Så räknas det

- Paket i varje malls lockfil, plus de paket som mallens CI-konfiguration nämner (till exempel release-förinställningen) och de som lagts till för hand i config.json.
- Ignorerade: `@fkui/*`.
- Inbyggda paket hittas via filsökvägar som finns kvar i publicerade byggen. En bundler som inte lämnar några sökvägar skulle dölja dem.
- Bara repon och paket som är publika, eller som de konfigurerade tokens kan läsa, syns.
- Release-paket och inbyggda paket läses från sina senast publicerade versioner.
