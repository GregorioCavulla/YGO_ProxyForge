import sys
from pathlib import Path

if getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS"):
    ROOT_DIR = Path(sys._MEIPASS)
    CACHE_DIR = Path(sys.executable).resolve().parent / "cache"
else:
    ROOT_DIR = Path(__file__).resolve().parent.parent
    CACHE_DIR = ROOT_DIR / "cache"

CLIENT_DIR = ROOT_DIR
ASSETS_DIR = ROOT_DIR / "assets"
ARTWORK_CACHE_DIR = CACHE_DIR / "artworks"

ARTWORK_CACHE_DIR.mkdir(parents=True, exist_ok=True)

CARD_WIDTH = 813
CARD_HEIGHT = 1185
BASE_CARD_W_MM = 59.0
BASE_CARD_H_MM = 86.0
BLEED_MM = 0.5

FRAME_FILES = {
    "normal": "frames/Card-normal.webp",
    "effect": "frames/Card-effect.webp",
    "ritual": "frames/Card-ritual.webp",
    "fusion": "frames/Card-fusion.webp",
    "synchro": "frames/Card-synchro.webp",
    "spell": "frames/Card-spell.webp",
    "trap": "frames/Card-trap.webp",
}

ATTRIBUTE_FILES = {
    "DARK": "attributes/Dark_cn.webp",
    "LIGHT": "attributes/Light_cn.webp",
    "EARTH": "attributes/Earth_cn.webp",
    "WATER": "attributes/Water_cn.webp",
    "FIRE": "attributes/Fire_cn.webp",
    "WIND": "attributes/Wind_cn.webp",
    "DIVINE": "attributes/Divine_cn.webp",
    "SPELL": "attributes/Spell_cn.webp",
    "TRAP": "attributes/Trap_cn.webp",
}

ICON_FILES = {
    "level": "icons/Level1_Star.png",
    "quick-play": "icons/Quick-Play.webp",
    "continuous": "icons/Continuous.webp",
    "equip": "icons/Equip.webp",
    "field": "icons/Field.webp",
    "ritual": "icons/Ritual.webp",
    "counter": "icons/Counter.webp",
}

BACK_FILES = {
    "proxyforge": "backs/Back_card_yugioh_hd_ProxyForge.webp",
    "classic": "backs/Back_card_yugioh_hd.webp",
}

FONT_FILES = {
    "title": "fonts/card-title.ttf",
    "type_bold": "fonts/card-type-bold.ttf",
    "effect": "fonts/card-effect.ttf",
    "lore_italic": "fonts/card-lore-italic.ttf",
    "edition": "fonts/card-edition.ttf",
}
