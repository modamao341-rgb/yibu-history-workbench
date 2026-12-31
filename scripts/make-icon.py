"""生成应用图标：build/icon.png + build/icon.ico（多尺寸）"""
import os
from PIL import Image, ImageDraw, ImageFont

os.makedirs("build", exist_ok=True)
S = 1024

img = Image.new("RGB", (S, S), (0, 0, 0))
d = ImageDraw.Draw(img)

# 温暖的纸色 → 深墨竖向渐变背景
top = (139, 90, 69)     # 赭石 #8a5a45
bot = (74, 60, 47)      # 深墨
for y in range(S):
    t = y / S
    d.line([(0, y), (S, y)], fill=tuple(int(top[i] + (bot[i] - top[i]) * t) for i in range(3)))

# 内层圆角方块（纸色）
m = 96
card = Image.new("RGBA", (S, S), (0, 0, 0, 0))
cd = ImageDraw.Draw(card)
cd.rounded_rectangle([m, m, S - m, S - m], radius=180, fill=(247, 241, 230, 255))
img = Image.alpha_composite(img.convert("RGBA"), card)

# "史" 字
d = ImageDraw.Draw(img)
font = None
for name, path in [
    ("Microsoft YaHei", "C:/Windows/Fonts/msyh.ttc"),
    ("SimSun", "C:/Windows/Fonts/simsun.ttc"),
    ("SimHei", "C:/Windows/Fonts/simhei.ttf"),
]:
    if os.path.exists(path):
        try:
            font = ImageFont.truetype(path, 560)
            break
        except Exception:
            pass

text = "史"
ink = (43, 41, 37, 255)
if font is not None:
    bbox = d.textbbox((0, 0), text, font=font)
    w, hgt = bbox[2] - bbox[0], bbox[3] - bbox[1]
    x = (S - w) / 2 - bbox[0]
    y = (S - hgt) / 2 - bbox[1]
    d.text((x, y), text, font=font, fill=ink)
else:
    # 字体缺失时画一个占位方块
    d.rounded_rectangle([360, 360, 664, 664], radius=40, fill=ink)

# 导出 PNG 256
img.convert("RGB").resize((256, 256), Image.LANCZOS).save("build/icon.png")

# 导出多尺寸 ICO
sizes = [(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]
img.convert("RGB").save("build/icon.ico", format="ICO", sizes=sizes)

print("生成完成：build/icon.png, build/icon.ico")
