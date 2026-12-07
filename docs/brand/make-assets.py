# One-off: turns the lion artwork into every icon and brand asset the Web UI ships.
#   python make-assets.py <source.png> <repoRoot>
# The artwork is red on an off-white ground. Redness becomes alpha, so the result is one exact red plus
# transparency; icons that browsers and launchers expect to be opaque get a white ground.
import os
import sys
from PIL import Image

src, root = sys.argv[1], sys.argv[2]


def load_lion():
    im = Image.open(src).convert("RGB")
    px = im.load()
    out = Image.new("RGBA", im.size, (0, 0, 0, 0))
    op = out.load()
    # The artwork's red (193, 24, 27) over a ground of about (252, 252, 253): R - G is 0 on the ground and 169 on red.
    red = (193, 24, 27)
    for y in range(im.height):
        for x in range(im.width):
            r, g, b = px[x, y]
            a = min(1.0, max(0.0, (r - g) / 169.0))
            if a < 0.02:
                continue
            op[x, y] = (*red, round(a * 255))
    bbox = out.getchannel("A").point(lambda v: 255 if v > 8 else 0).getbbox()
    out = out.crop(bbox)
    side = round(max(out.size) * 1.06)
    square = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    square.paste(out, ((side - out.width) // 2, (side - out.height) // 2))
    return square


lion = load_lion()
print("lion", lion.size)


def save_png(path, size, fraction, opaque):
    canvas = Image.new("RGBA", (size, size), (255, 255, 255, 255) if opaque else (0, 0, 0, 0))
    inner = round(size * fraction)
    mark = lion.resize((inner, inner), Image.LANCZOS)
    canvas.alpha_composite(mark, ((size - inner) // 2, (size - inner) // 2))
    os.makedirs(os.path.dirname(path), exist_ok=True)
    canvas.save(path, optimize=True)


def save_ico(path, size, fraction):
    # An .ico file keeps several sizes of the same picture; Pillow derives each one from a single base image.
    canvas = Image.new("RGBA", (size, size), (255, 255, 255, 255))
    inner = round(size * fraction)
    mark = lion.resize((inner, inner), Image.LANCZOS)
    canvas.alpha_composite(mark, ((size - inner) // 2, (size - inner) // 2))
    sizes = [s for s in (16, 24, 32, 48, 64, 128, 256) if s <= size]
    os.makedirs(os.path.dirname(path), exist_ok=True)
    canvas.save(path, format="ICO", sizes=[(s, s) for s in sizes])


def save_wide(path, fraction):
    old = Image.open(path)
    w, h = old.size
    canvas = Image.new("RGBA", (w, h), (255, 255, 255, 255))
    inner = round(min(w, h) * fraction)
    mark = lion.resize((inner, inner), Image.LANCZOS)
    canvas.alpha_composite(mark, ((w - inner) // 2, (h - inner) // 2))
    canvas.save(path, optimize=True)


# Launcher and browser icons: the manifest lists the same files as "any" and "maskable", so the lion keeps a margin.
for channel in ("dev", "beta", "prod"):
    base = os.path.join(root, "apps/app/icons", channel)
    save_png(os.path.join(base, "icon.png"), 512, 0.78, True)
    save_ico(os.path.join(base, "icon.ico"), 256, 0.9)
    save_png(os.path.join(base, "ios/AppIcon-60x60@3x.png"), 180, 0.9, True)
    save_png(os.path.join(base, "android/mipmap-xxxhdpi/ic_launcher.png"), 192, 0.78, True)

# Static copies in public/ and in the ui package.
for folder in (os.path.join(root, "apps/app/public"), os.path.join(root, "apps/ui/src/assets/favicon")):
    save_ico(os.path.join(folder, "favicon.ico"), 256, 0.9)
    save_ico(os.path.join(folder, "favicon-v3.ico"), 256, 0.9)
    for name in ("favicon-96x96.png", "favicon-96x96-v3.png"):
        save_png(os.path.join(folder, name), 96, 0.94, True)
    for name in ("apple-touch-icon.png", "apple-touch-icon-v3.png"):
        save_png(os.path.join(folder, name), 180, 0.9, True)
    save_png(os.path.join(folder, "web-app-manifest-192x192.png"), 192, 0.78, True)
    save_png(os.path.join(folder, "web-app-manifest-512x512.png"), 512, 0.78, True)
for name in ("social-share.png", "social-share-zen.png"):
    save_wide(os.path.join(root, "apps/app/public", name), 0.8)

# In-app mark (Mark, Splash, Logo, Wordmark): transparent, the interface's own ground shows through.
save_png(os.path.join(root, "apps/ui/src/assets/brand/lion.png"), 256, 1.0, False)
print("done")
