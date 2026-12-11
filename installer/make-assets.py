"""Assets for the custom installer, built from the app's own files.

- Hanken Grotesk at three weights (the app ships it as one variable woff2; WPF needs plain TrueType files)
- the opener caption "THE REDMOON PRODUCTIONS" as an image (WPF has no letter spacing)
- the opener's moon and mountains, copied as they are

Usage: python installer/make-assets.py <out-folder>
"""
import io, os, shutil, sys
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer
from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
UI = os.path.join(HERE, '..', 'ui')
OUT = sys.argv[1]
os.makedirs(os.path.join(OUT, 'fonts'), exist_ok=True)

SRC = os.path.join(UI, 'fonts', 'hanken-grotesk-latin-wght-normal.woff2')
WEIGHTS = {'Regular': 400, 'SemiBold': 600, 'Bold': 700}


def static(weight, style):
    f = TTFont(SRC)
    f.flavor = None
    f = instancer.instantiateVariableFont(f, {'wght': weight})
    name = f['name']
    for rec in list(name.names):   # one family, told apart by weight, so WPF picks the right file
        if rec.nameID in (1, 16): rec.string = 'Hanken Grotesk'
        elif rec.nameID in (2, 17): rec.string = style
        elif rec.nameID == 4: rec.string = f'Hanken Grotesk {style}'
        elif rec.nameID == 6: rec.string = f'HankenGrotesk-{style}'
    f['OS/2'].usWeightClass = weight
    return f


for style, w in WEIGHTS.items():
    static(w, style).save(os.path.join(OUT, 'fonts', f'HankenGrotesk-{style}.ttf'))


def caption(scale=3):
    buf = io.BytesIO(); static(600, 'SemiBold').save(buf); buf.seek(0)
    font = ImageFont.truetype(buf, int(11.5 * scale))
    text, tracking = 'THE REDMOON PRODUCTIONS', 0.42 * 11.5 * scale
    probe = ImageDraw.Draw(Image.new('L', (1, 1)))
    widths = [probe.textlength(c, font=font) for c in text]
    W = int(sum(widths) + tracking * (len(text) - 1)) + 4
    H = int(20 * scale)
    img = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    x = 2
    for c, w in zip(text, widths):
        d.text((x, H / 2), c, font=font, fill=(233, 214, 216, 255), anchor='lm')
        x += w + tracking
    return img


caption().save(os.path.join(OUT, 'caption.png'))
for f in ('op-disc.png', 'op-mountains.png'):
    shutil.copy(os.path.join(UI, 'img', f), os.path.join(OUT, f))
print('ok')
