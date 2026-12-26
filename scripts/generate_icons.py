"""Generate 四宝影院 app icons (Phone + Android TV 320x180 banner + Windows .ico + knowsea portal icon) from the Black-Gold cinema mascot."""
import pathlib
from PIL import Image, ImageDraw, ImageFont

ROOT = pathlib.Path(r"C:\Users\admin\jiuyue-cinema")
PORTAL_ICON = pathlib.Path(r"C:\Users\admin\knowsea.github.io\assets\icon-cinema.png")
SRC_MASTER = pathlib.Path(
    r"C:\Users\admin\.t3\userdata\providers\antigravity\ecb94447e50482d34946cd7053adf39f765b06dac5b64301aeb875c015a49d3c\antigravity-acp\brain\2a37593e-78bc-4c9e-9c55-39e7873c2830\icon_512_dark_gold_1798299322655.jpg"
)
SAVED_SRC = ROOT / "public" / "icon-source.png"
WIN_ICO = ROOT / "windows" / "SibaoCinema.Windows" / "Assets" / "app.ico"
FONT_PATH = r"C:\Windows\Fonts\NotoSansSC-VF.ttf"


def load_font(size: int, bold: bool = True):
    f = ImageFont.truetype(FONT_PATH, size)
    try:
        f.set_variation_by_name("Bold" if bold else "Regular")
    except Exception:
        pass
    return f


def load_master() -> Image.Image:
    if SRC_MASTER.exists():
        im = Image.open(SRC_MASTER).convert("RGBA")
        im.save(SAVED_SRC, "PNG")
        return im
    return Image.open(SAVED_SRC).convert("RGBA")


def make_adaptive_foreground(master: Image.Image, size: int) -> Image.Image:
    """Android Adaptive Icon foreground with safe-zone margin so circular/squircle masks never clip the mascot."""
    bg = master.getpixel((4, 4))
    canvas = Image.new("RGBA", (size, size), bg)
    inner = int(size * 0.78)
    resized = master.resize((inner, inner), Image.LANCZOS)
    off = (size - inner) // 2
    canvas.alpha_composite(resized, (off, off))
    return canvas


def make_rounded_icon(master: Image.Image, size: int, radius_ratio: float = 0.22) -> Image.Image:
    im = master.resize((size, size), Image.LANCZOS).convert("RGBA")
    mask = Image.new("L", (size, size), 0)
    md = ImageDraw.Draw(mask)
    r = max(2, int(round(size * radius_ratio)))
    md.rounded_rectangle((0, 0, size - 1, size - 1), radius=r, fill=255)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.paste(im, (0, 0), mask)
    return out


def make_tv_banner(master: Image.Image) -> Image.Image:
    w, h = 320, 180
    bg = master.getpixel((4, 4))
    img = Image.new("RGBA", (w, h), bg)
    d = ImageDraw.Draw(img)
    # 黑金影院描边
    d.rounded_rectangle((6, 6, w - 6, h - 6), radius=24, fill=bg, outline=(218, 165, 82, 255), width=3)

    # 左侧居中放黑金团子影院图标
    icon_sz = 136
    ic = master.resize((icon_sz, icon_sz), Image.LANCZOS)
    img.alpha_composite(ic, (14, (h - icon_sz) // 2))

    # 右侧清晰白字标题「四宝影院」+ 暖金胶囊标签
    d.text((156, 46), "四宝影院", font=load_font(34), fill=(255, 250, 240, 255))
    d.rounded_rectangle((156, 98, 294, 130), radius=16, fill=(212, 152, 66, 255))
    d.text((174, 104), "天翼云盘 · TV", font=load_font(16), fill=(20, 16, 12, 255))
    return img


master = load_master()
bg_rgba = master.getpixel((4, 4))
bg_hex = f"#{bg_rgba[0]:02X}{bg_rgba[1]:02X}{bg_rgba[2]:02X}"

base512 = master.resize((512, 512), Image.LANCZOS)
base512.save(ROOT / "public" / "icon-512.png", "PNG", optimize=True)
base192 = master.resize((192, 192), Image.LANCZOS)
base192.save(ROOT / "public" / "icon-192.png", "PNG", optimize=True)
master.resize((180, 180), Image.LANCZOS).save(ROOT / "public" / "apple-touch-icon.png", "PNG", optimize=True)

if PORTAL_ICON.parent.exists():
    base192.save(PORTAL_ICON, "PNG", optimize=True)

# Windows 多分辨率圆角 .ico（256 -> 16）
WIN_ICO.parent.mkdir(parents=True, exist_ok=True)
ico_256 = make_rounded_icon(master, 256, radius_ratio=0.22)
ico_256.save(
    WIN_ICO,
    format="ICO",
    sizes=[(256, 256), (128, 128), (64, 64), (48, 48), (32, 32), (24, 24), (16, 16)],
)

res = ROOT / "android" / "app" / "src" / "main" / "res"
(res / "drawable").mkdir(parents=True, exist_ok=True)
(res / "values").mkdir(parents=True, exist_ok=True)
(res / "values" / "ic_launcher_background.xml").write_text(
    f'<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">{bg_hex}</color>\n</resources>\n',
    encoding="utf-8",
)
make_tv_banner(master).save(res / "drawable" / "tv_banner.png", "PNG", optimize=True)

mipmap_sizes = {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}
for density, sz in mipmap_sizes.items():
    mdir = res / f"mipmap-{density}"
    if mdir.exists():
        ic = master.resize((sz, sz), Image.LANCZOS)
        ic.save(mdir / "ic_launcher.png", "PNG", optimize=True)
        ic.save(mdir / "ic_launcher_round.png", "PNG", optimize=True)
        make_adaptive_foreground(master, sz).save(mdir / "ic_launcher_foreground.png", "PNG", optimize=True)

print(f"Generated Black-Gold 四宝影院 icons (bg={bg_hex}) + TV banner + Windows .ico + portal icon successfully.")
