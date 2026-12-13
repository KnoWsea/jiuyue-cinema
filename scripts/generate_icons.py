"""Generate 四宝影院 app icons (Phone + Android TV 320x180 banner + knowsea portal icon) from the new kawaii mochi cinema mascot."""
import pathlib
import shutil
from PIL import Image, ImageDraw, ImageFont

ROOT = pathlib.Path(r"C:\Users\admin\jiuyue-cinema")
PORTAL_ICON = pathlib.Path(r"C:\Users\admin\knowsea.github.io\assets\icon-cinema.png")
SRC_MASTER = pathlib.Path(r"C:\Users\admin\.gemini\antigravity-cli\brain\91fd47c7-72e6-49db-a622-7c75c9c96a2e\cinema_mochi_icon_1797160013670.jpg")
SAVED_SRC = ROOT / "public" / "icon-source.png"
FONT_PATH = r"C:\Windows\Fonts\NotoSansSC-VF.ttf"
BG_CREAM = (255, 245, 235, 255)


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


def make_tv_banner(master: Image.Image) -> Image.Image:
    w, h = 320, 180
    bg = master.getpixel((4, 4))
    img = Image.new("RGBA", (w, h), bg)
    d = ImageDraw.Draw(img)
    d.rounded_rectangle((6, 6, w - 6, h - 6), radius=24, fill=bg, outline=(217, 83, 79, 255), width=4)

    # 左侧居中放团子影院图标（保留柔和奶油底融合）
    icon_sz = 132
    ic = master.resize((icon_sz, icon_sz), Image.LANCZOS)
    img.alpha_composite(ic, (16, (h - icon_sz) // 2))

    # 右侧清晰标题「四宝影院」+ TV 标签
    d.text((156, 46), "四宝影院", font=load_font(34), fill=(61, 38, 28, 255))
    d.rounded_rectangle((156, 98, 292, 130), radius=16, fill=(217, 83, 79, 255))
    d.text((174, 104), "天翼云盘 · TV", font=load_font(16), fill=(255, 255, 255, 255))
    return img


master = load_master()
base512 = master.resize((512, 512), Image.LANCZOS)
base512.save(ROOT / "public" / "icon-512.png", "PNG", optimize=True)
base192 = master.resize((192, 192), Image.LANCZOS)
base192.save(ROOT / "public" / "icon-192.png", "PNG", optimize=True)
master.resize((180, 180), Image.LANCZOS).save(ROOT / "public" / "apple-touch-icon.png", "PNG", optimize=True)

if PORTAL_ICON.parent.exists():
    base192.save(PORTAL_ICON, "PNG", optimize=True)

res = ROOT / "android" / "app" / "src" / "main" / "res"
(res / "drawable").mkdir(parents=True, exist_ok=True)
make_tv_banner(master).save(res / "drawable" / "tv_banner.png", "PNG", optimize=True)

mipmap_sizes = {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}
for density, sz in mipmap_sizes.items():
    mdir = res / f"mipmap-{density}"
    if mdir.exists():
        ic = master.resize((sz, sz), Image.LANCZOS)
        ic.save(mdir / "ic_launcher.png", "PNG", optimize=True)
        ic.save(mdir / "ic_launcher_round.png", "PNG", optimize=True)
        make_adaptive_foreground(master, sz).save(mdir / "ic_launcher_foreground.png", "PNG", optimize=True)

print("Generated 四宝影院 icons + TV banner + portal icon successfully.")
