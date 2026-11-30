<div align="center">

# 🃏 YGO Edison Proxy Forge

**Print-ready, authentic Yu-Gi-Oh! Edison Format (Pre-Xyz) proxies — 100% static, deeply multilingual, zero build step.**

![Static](https://img.shields.io/badge/100%25-Static_HTML5_%2B_ES_Modules-blue?style=for-the-badge)
![Format](https://img.shields.io/badge/Format-Edison_(2010)-f59e0b?style=for-the-badge)
![Multilingual](https://img.shields.io/badge/Multilingual-IT_%7C_EN_%7C_FR_%7C_DE_%7C_PT-22c55e?style=for-the-badge)
![Zero Backend](https://img.shields.io/badge/Backend-Zero_(GitHub_Pages_Ready)-8b5cf6?style=for-the-badge)

</div>

---

**Ciao, fellow duelists!** 👋 *(Built with ❤️ from Italy!)*

Tired of squinting at blurry Word screenshots or spending a fortune on a playset of Ultimate *Caius* just to test a new Edison brew with friends? **YGO Edison Proxy Forge** turns any decklist into crisp **350 DPI (`59 × 86 mm`)** printable proxies straight inside your browser — using real card frames, official Yu-Gi-Oh! typography, and full multilingual localization.

---

## 🌍 Built Multilingual From the Ground Up

Unlike most proxy tools locked to English only, **YGO Edison Proxy Forge** treats **5 TCG languages (`IT` default, `EN`, `FR`, `DE`, `PT`)** as first-class citizens across every layer of the card:

- **🌐 Full UI & Card Translation:** Instantly switch the entire interface and all loaded cards between **Italian, English, French, German, and Portuguese** — zero page reload required.
- **🧠 Smart Cross-Language Resolution:** Paste a messy mixed-language list (e.g. `3 Drago Bianco Occhi Blu`, `2 Stardust Dragon`, `1 46986414`, `1 Force de Miroir`) and the **YGOPRODeck v7** resolver automatically looks up each card and outputs **every single card in your chosen language**.
- **🏷️ Localized Card Anatomy:** Automatically translates Monster Types & Subtypes (`[Bestia Alata / Effetto]`, `[Spellcaster / Synchro]`), Spell/Trap headers (`[Carta Magia]`, `[Carte Piège]`, `[Zauberkarte]`), and even overlays localized Attribute labels (`OSCURITÀ`, `DARK`, `TÉNÈBRES`, `FINSTERNIS`, `TREVAS`) onto the attribute orb.
- **🔤 Authentic Typography & Accents:** Uses official Yu-Gi-Oh! fonts (*Matrix Regular Small Caps 1*, *Matrix Book*, *ITC Stone Serif Small Caps Bold*, *ITC Stone Serif LT Italic*, *Stone Serif Semibold*) with native accented glyph support (`à è é ì ò ù â ê î ô û ä ö ü ç ã õ...`) and authentic Small Caps handling for articles/prepositions across all 5 languages.

---

## ✨ Core Features

- **🎯 Dedicated Edison Perimeter (Pre-Xyz):** Laser-focused visual fidelity across all 7 classic frames (*Normal, Effect, Ritual, Fusion, Synchro, Spell, Trap*).
- **📥 Multi-Format Deck Import:**
  - Free-form text lists (supports quantities and alternate art selector `[1]`, `[2]`, ...).
  - **`.ydk`** files (drag & drop or file picker).
  - **`ydke://`** links (Base64 little-endian `Main / Extra / Side` decoding).
- **🎨 5-Layer HTML5 Canvas Engine (`813 × 1185 px`):**
  - Justified effect text with progressive auto-scaling so long effects never overflow.
  - Per-card live controls: quantity `−`/`+`, alternate artwork switcher (`‹ 1/N ›`), and local custom artwork upload.
  - Customizable proxy watermark (bottom-right or diagonal across the artwork).
- **🔖 Persistent Set Codes (`GPRX-IT001`, `GPRX-EN001`, ...):**
  - Automatically assigns an incremental unique ID per card, adapts the 2-letter language tag to the active language, persists in `localStorage` / `catalog.json`, and supports optional Google Sheets sync.
- **🖨️ Print-Ready PDF Export (`jsPDF`):**
  - Centered **3×3 grid** on **A4** or **Letter**, exact `59 × 86 mm` proportions, configurable scale & gap, corner crop marks, and lossless PNG card fronts.
  - **Duplex Card Backs:** classic YGO back or custom upload with horizontally mirrored columns (`col 0 ↔ col 2`) for clean double-sided printing.

---

## 🛠️ Run Locally

No Node, npm, or build step required. Since the app uses native **ES Modules**, serve it through any static HTTP server (do not open `index.html` over `file://`):

```bash
# Python
python3 -m http.server 8080

# Or Node.js
npx serve .

# Or VS Code "Live Server" extension
```

Then open `http://localhost:8080` in your browser.

---

## 🚀 Deploy on GitHub Pages

1. Push this repository to GitHub (including `.nojekyll`, `catalog.json`, and the `assets/` folder).
2. Open **Settings → Pages** in your GitHub repository.
3. Under **Build and deployment**, choose **Deploy from a branch** → branch `main` → folder `/ (root)`.
4. Save — your static proxy forge will be live in seconds!

---

## 🗂️ Project Structure

```text
├── index.html          # Two-column UI (controls sidebar + live preview grid)
├── catalog.json        # Seed set registry (fixed prefix GPRX)
├── css/style.css       # Dark theme & official @font-face declarations
├── js/
│   ├── app.js          # Global state & UI orchestration
│   ├── i18n.js         # UI strings, Races, Subtypes & Attributes (IT/EN/FR/DE/PT)
│   ├── parser.js       # Multi-format parser (text, .ydk, ydke://)
│   ├── api.js          # YGOPRODeck v7 client, batching, cache & CORS image proxy
│   ├── model.js        # Decoupled CardRenderModel mapper
│   ├── catalog.js      # Incremental GPRX set registry & optional Google Sheets sync
│   ├── assets.js       # Asset/font preloader & automatic artwork window cutout
│   ├── renderer.js     # 5-layer 813×1185 Canvas compositing engine
│   └── pdf.js          # A4/Letter 3×3 PDF exporter with mirrored duplex backs
└── assets/             # Card frames, attributes, icons, card back & .ttf fonts
```

---

## ⭐ Support the Project

If **YGO Edison Proxy Forge** saved you hours of formatting or helped you sleeve up your next Edison deck, feel free to drop a star on GitHub or buy me an espresso!

<div align="center">

[![Star on GitHub](https://img.shields.io/badge/⭐_Star_on_GitHub-181717?style=for-the-badge&logo=github)](https://github.com/TUO_USERNAME/TUO_REPO/stargazers)
[![Report a Bug](https://img.shields.io/badge/🐛_Report_a_Bug-Issues-ef4444?style=for-the-badge&logo=github)](https://github.com/TUO_USERNAME/TUO_REPO/issues)
[![Buy Me a Coffee](https://img.shields.io/badge/☕_Buy_Me_a_Coffee-Ko--fi-FF5E5B?style=for-the-badge&logo=ko-fi&logoColor=white)](https://ko-fi.com/TUO_USERNAME)
[![Donate via PayPal](https://img.shields.io/badge/💙_Donate_via-PayPal-00457C?style=for-the-badge&logo=paypal&logoColor=white)](https://paypal.me/TUO_USERNAME)

</div>

---

<p align="center">
  <sub>Disclaimer: Fan-made tool for casual playtesting and Edison Format cube/deck building only. Yu-Gi-Oh! and all related trademarks belong to Konami / Kazuki Takahashi / Studio Dice. Never use proxies in sanctioned official tournaments.</sub>
</p>
