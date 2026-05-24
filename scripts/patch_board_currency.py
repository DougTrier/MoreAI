"""
patch_board_currency.py
Replace all ¥ currency symbols with $ on the More AI Monopoly board image.

Strategy:
  • The board is 1254×1254 px with corner=157 and space≈104 per side.
  • Price labels are gold-yellow (≈R:180+, G:120+, B:0-60) in narrow strips at
    the boundary of each space tile.
  • We scan each expected price band, cluster the bright-yellow pixel runs,
    cover each cluster with the space's local background color, and redraw
    the $ price in the same gold text.
"""

from PIL import Image, ImageDraw, ImageFont
import os, sys

IMG = r'G:\More AI by Trier OS\public\games\monopoly-board.png'

BOARD = 1254
CORNER = 157
SPACE  = (BOARD - 2 * CORNER) / 9   # ≈ 104.44

GOLD_LO = (160, 100, 0)   # lower bound for "gold text" color
GOLD_HI = (255, 220, 80)  # upper bound for "gold text" color

def is_gold(px):
    return (GOLD_LO[0] <= px[0] <= GOLD_HI[0] and
            GOLD_LO[1] <= px[1] <= GOLD_HI[1] and
            GOLD_LO[2] <= px[2] <= GOLD_HI[2])

def space_cx(vis_idx):
    """x-center of visual position vis_idx (0-indexed after the corner) along a horizontal edge."""
    return int(CORNER + vis_idx * SPACE + SPACE / 2)

def space_cy(vis_idx):
    """y-center along a vertical edge (top→bottom)."""
    return int(CORNER + vis_idx * SPACE + SPACE / 2)

# ── Load font ─────────────────────────────────────────────────────────────────
FONT_PATHS = [
    r'C:\Windows\Fonts\arialbd.ttf',   # Arial Bold
    r'C:\Windows\Fonts\arial.ttf',
    r'C:\Windows\Fonts\DejaVuSans-Bold.ttf',
    r'C:\Windows\Fonts\DejaVuSans.ttf',
]
FONT = None
FONT_SIZE = 11
for fp in FONT_PATHS:
    if os.path.exists(fp):
        try:
            FONT = ImageFont.truetype(fp, FONT_SIZE)
            break
        except Exception:
            pass
if FONT is None:
    FONT = ImageFont.load_default()

# ── All buyable spaces  ───────────────────────────────────────────────────────
# (space_index, price, side, visual_position_0indexed_along_side)
#
# Board orientation used here (matches the image):
#   Top-left  corner = Space 0 (GO = "COLLECT + TOKENS")
#   Top row   L→R   = Spaces 1–9
#   Top-right corner = Space 10 (Jail / "RATE LIMITED")
#   Right col top→bot = Spaces 11–19
#   Bottom-right corner = Space 20 (Free Parking / "GO TO SWARM")
#   Bottom row visual L→R = Spaces 29,28,...,21 (decreasing)
#   Bottom-left corner = Space 30 (Go to Jail / "JUST STARTING")
#   Left col  bot→top = Spaces 31–39 (31 nearest Go-to-Jail, 39 nearest GO)
#
BUYABLE = [
    # TOP ROW  (y_price ≈ 140)
    ( 1,  60, 'top', 0),
    ( 3,  60, 'top', 2),
    ( 5, 200, 'top', 4),
    ( 6, 100, 'top', 5),
    ( 8, 100, 'top', 7),
    ( 9, 120, 'top', 8),

    # RIGHT COLUMN  (x_price ≈ BOARD-CORNER+14)
    (11, 140, 'right', 0),
    (12, 150, 'right', 1),
    (13, 140, 'right', 2),
    (14, 160, 'right', 3),
    (15, 200, 'right', 4),
    (16, 180, 'right', 5),
    (18, 180, 'right', 7),
    (19, 200, 'right', 8),

    # BOTTOM ROW visual L→R = spaces 29..21  (y_price ≈ BOARD-CORNER+14)
    (29, 280, 'bottom', 0),
    (28, 150, 'bottom', 1),
    (27, 260, 'bottom', 2),
    (26, 260, 'bottom', 3),
    (25, 200, 'bottom', 4),
    (24, 240, 'bottom', 5),
    (23, 220, 'bottom', 6),
    (21, 220, 'bottom', 8),

    # LEFT COLUMN  (x_price ≈ CORNER-14)
    (31, 300, 'left', 0),
    (32, 300, 'left', 1),
    (34, 320, 'left', 3),
    (35, 200, 'left', 4),
    (37, 350, 'left', 6),
    (39, 400, 'left', 8),
]

def scan_band_for_gold(img, x0, x1, y0, y1):
    """Return a list of (x, y) pixels in the band that are gold-colored."""
    hits = []
    for y in range(y0, y1):
        for x in range(x0, x1):
            px = img.getpixel((x, y))
            if is_gold(px[:3]):
                hits.append((x, y))
    return hits

def cluster_bbox(hits):
    """Bounding box of a set of pixel coords."""
    if not hits:
        return None
    xs = [h[0] for h in hits]
    ys = [h[1] for h in hits]
    return (min(xs), min(ys), max(xs)+1, max(ys)+1)

def sample_bg(img, cx, cy, side, radius=8):
    """
    Sample background color away from the price text.
    We move inward from the board edge to avoid the price area.
    """
    W, H = img.size
    offsets = {
        'top':    (0, +radius * 3),
        'bottom': (0, -radius * 3),
        'right':  (-radius * 3, 0),
        'left':   (+radius * 3, 0),
    }
    dx, dy = offsets[side]
    sx, sy = int(cx + dx), int(cy + dy)
    sx = max(radius, min(W - radius - 1, sx))
    sy = max(radius, min(H - radius - 1, sy))
    r, g, b = 0, 0, 0
    n = 0
    for py in range(sy - radius, sy + radius + 1):
        for px in range(sx - radius, sx + radius + 1):
            c = img.getpixel((px, py))
            r += c[0]; g += c[1]; b += c[2]; n += 1
    return (r // n, g // n, b // n)

def price_band(side, vis_idx):
    """Return (x0, y0, x1, y1, cx, cy) for the narrow scan band around the price label."""
    PAD = 18   # pixels either side of expected center
    if side == 'top':
        cx = space_cx(vis_idx)
        cy = CORNER - 17
        return (cx - PAD, max(0, cy - PAD), cx + PAD, min(BOARD, cy + PAD), cx, cy)
    elif side == 'bottom':
        cx = space_cx(vis_idx)
        cy = BOARD - CORNER + 14
        return (cx - PAD, max(0, cy - PAD), cx + PAD, min(BOARD, cy + PAD), cx, cy)
    elif side == 'right':
        cy = space_cy(vis_idx)
        cx = BOARD - CORNER + 14
        return (max(0, cx - PAD), cy - PAD, min(BOARD, cx + PAD), cy + PAD, cx, cy)
    elif side == 'left':
        cy = space_cy(vis_idx)
        cx = CORNER - 14
        return (max(0, cx - PAD), cy - PAD, min(BOARD, cx + PAD), cy + PAD, cx, cy)

def draw_price(draw, cx, cy, side, price, text_color=(220, 165, 20)):
    """Draw the $ price centered at (cx, cy)."""
    label = f"${price}"
    try:
        bbox = draw.textbbox((0, 0), label, font=FONT)
        tw = bbox[2] - bbox[0]
        th = bbox[3] - bbox[1]
    except Exception:
        tw, th = len(label) * 7, 11

    if side in ('top', 'bottom'):
        tx = cx - tw // 2
        ty = cy - th // 2
    elif side == 'right':
        tx = cx - tw - 2
        ty = cy - th // 2
    else:  # left
        tx = cx + 2
        ty = cy - th // 2

    draw.text((tx, ty), label, fill=text_color, font=FONT)

def main():
    print(f"Loading {IMG}")
    img = Image.open(IMG).convert('RGB')
    draw = ImageDraw.Draw(img)
    W, H = img.size
    print(f"Image size: {W}×{H}")

    patched = 0
    for space_idx, price, side, vis_idx in BUYABLE:
        x0, y0, x1, y1, cx, cy = price_band(side, vis_idx)
        hits = scan_band_for_gold(img, x0, x1, y0, y1)
        if not hits:
            print(f"  Space {space_idx:2d} (${price:4d}, {side:6s} vis={vis_idx}): no gold pixels found — skipping")
            continue

        bbox = cluster_bbox(hits)
        if not bbox:
            continue

        # Expand the cover patch slightly.
        bx0 = max(0,   bbox[0] - 4)
        by0 = max(0,   bbox[1] - 3)
        bx1 = min(W-1, bbox[2] + 4)
        by1 = min(H-1, bbox[3] + 3)

        # Sample background for the cover.
        bg = sample_bg(img, cx, cy, side)

        # Ensure the patch is dark enough (avoid bright accidental samples).
        if sum(bg) > 240:
            bg = (20, 18, 30)

        draw.rectangle([bx0, by0, bx1, by1], fill=bg)
        draw_price(draw, cx, cy, side, price)

        print(f"  Space {space_idx:2d} (${price:4d}, {side:6s} vis={vis_idx}): "
              f"covered {len(hits)} gold px at {bbox}, bg={bg}")
        patched += 1

    print(f"\nPatched {patched}/{len(BUYABLE)} spaces.")
    img.save(IMG)
    print(f"Saved → {IMG}")

if __name__ == '__main__':
    main()
