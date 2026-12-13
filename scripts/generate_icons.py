"""Generate warm cinema app icons & Android TV 320x180 banner for 九月影院."""
import pathlib
from PIL import Image, ImageDraw, ImageFont

ROOT = pathlib.Path(r"C:\Users\admin\jiuyue-cinema")
PET = ROOT / "public" / "pets" / "celebrate-duo.webp"
FONT_PATH = r"C:\Windows\Fonts\NotoSansSC-VF.ttf"


def load_font(size: int, bold: bool = True):
    f = ImageFont.truetype(FONT_PATH, size)
    try:
        f.set_variation_by_name("Bold" if bold else "Regular")
    except Exception:
        pass
    return f


def make_square_icon(size: int) -> Image.Image:
    img = Image.new("RGBA", (size, size), (255, 249, 241, 255))
    d = ImageDraw.Draw(img)
    pad = int(size * 0.08)
    rad = int(size * 0.22)
    # 暖红相框底
    d.rounded_rectangle((pad, pad, size - pad, size - pad), radius=rad, fill=(217, 83, 79, 255))
    # 内层奶油圆角屏幕
    in_pad = int(size * 0.14)
    d.rounded_rectangle((in_pad, in_pad, size - in_pad, size - in_pad), radius=int(rad * 0.72), fill=(255, 249, 241, 255))

    if PET.exists():
        pet = Image.open(PET).convert("RGBA")
        pw = int(size * 0.64)
        ph = int(pet.height * pw / pet.width)
        pet = pet.resize((pw, ph), Image.LANCZOS)
        img.alpha_composite(pet, ((size - pw) // 2, int(size * 0.19)))

    # 底部播放徽章
    badge_h = int(size * 0.22)
    by = size - in_pad - badge_h - int(size * 0.03)
    d.rounded_rectangle((in_pad + int(size * 0.08), by, size - in_pad - int(size * 0.08), by + badge_h), radius=badge_h // 2, fill=(217, 83, 79, 255))
    # 居中白色播放三角 + 文字
    font = load_font(int(size * 0.105))
    label = "九月影院"
    tw = d.textlength(label, font=font)
    d.text(((size - tw) / 2, by + (badge_h - int(size * 0.125)) / 2), label, font=font, fill=(255, 255, 255, 255))
    return img


def make_tv_banner() -> Image.Image:
    w, h = 320, 180
    img = Image.new("RGBA", (w, h), (255, 249, 241, 255))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle((8, 8, w - 8, h - 8), radius=24, fill=(255, 243, 228, 255), outline=(217, 83, 79, 255), width=4)
    if PET.exists():
        pet = Image.open(PET).convert("RGBA")
        pw = 116
        ph = int(pet.height * pw / pet.width)
        pet = pet.resize((pw, ph), Image.LANCZOS)
        img.alpha_composite(pet, (22, (h - ph) // 2))
    d.text((150, 48), "九月影院", font=load_font(34), fill=(61, 38, 28, 255))
    d.rounded_rectangle((150, 98, 286, 130), radius=16, fill=(217, 83, 79, 255))
    d.text((168, 104), "天翼云盘 · TV", font=load_font(16), fill=(255, 255, 255, 255))
    return img


base512 = make_square_icon(512)
base512.save(ROOT / "public" / "icon-512.png")
base512.resize((192, 192), Image.LANCZOS).save(ROOT / "public" / "icon-192.png")
base512.resize((180, 180), Image.LANCZOS).save(ROOT / "public" / "apple-touch-icon.png")

res = ROOT / "android" / "app" / "src" / "main" / "res"
(res / "drawable").mkdir(parents=True, exist_ok=True)
make_tv_banner().save(res / "drawable" / "tv_banner.png")

mipmap_sizes = {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}
for density, sz in mipmap_sizes.items():
    mdir = res / f"mipmap-{density}"
    if mdir.exists():
        ic = base512.resize((sz, sz), Image.LANCZOS)
        ic.save(mdir / "ic_launcher.png")
        ic.save(mdir / "ic_launcher_round.png")
        ic.save(mdir / "ic_launcher_foreground.png")

print("Generated cinema icons + TV banner successfully.")
