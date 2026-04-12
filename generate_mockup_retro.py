#!/usr/bin/env python3
"""Generate a retro-futurist phosphor-glow mockup of the C2Switcher applet."""

import os
from PIL import Image, ImageDraw, ImageFont, ImageFilter

# ── Fonts ──────────────────────────────────────────────────────────────
FONT_REG = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf"
FONT_BOLD = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
FONT_SANS = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"

def font(size, bold=False, mono=False):
    if mono:
        return ImageFont.truetype(FONT_REG, size)
    return ImageFont.truetype(FONT_BOLD if bold else FONT_SANS, size)

# ── Phosphor palette (matched to icon-spec.svg purples) ──────────────
BG_DEEP     = (28, 24, 66)          # #1C1842 — based on icon bg #26215C
BG_PANEL    = (32, 28, 72)          # Slightly lighter
BG_CARD     = (42, 36, 88)          # Card bg — near icon #3C3489
BG_CARD_ACT = (52, 45, 105)         # Active card — between #3C3489 and #534AB7

PRIMARY     = (127, 119, 221)        # #7F77DD — icon active row
PRIMARY_DIM = (55, 50, 120)          # Dim purple for unfilled segments
PRIMARY_GLOW= (127, 119, 221, 60)   # Glow overlay
PRIMARY_BRD = (83, 74, 183)         # #534AB7 — icon inactive row / borders

AMBER       = (186, 117, 23)        # #BA7517 — icon warn status
AMBER_DIM   = (75, 47, 9)           # Dim amber

RED_ALERT   = (226, 75, 74)         # #E24B4A — icon limit status
RED_DIM     = (90, 30, 30)

GREEN_OK    = (99, 153, 34)         # #639922 — icon ok status
GREEN_DIM   = (40, 61, 14)

TEXT_BRIGHT = (238, 237, 254)        # #EEEDFE — icon brightest text
TEXT_MED    = (175, 169, 236)        # #AFA9EC — icon medium text
TEXT_DIM    = (100, 94, 160)         # Dim purple text
TEXT_LABEL  = (145, 138, 210)        # Label text

SEP_COLOR   = (55, 48, 100)         # Subtle purple separator

# Account colors for bar segments
ACC_BRIGHT  = (127, 119, 221)       # Account 0 — #7F77DD bright purple
ACC_MID     = (83, 74, 183)         # Account 1 — #534AB7 medium purple

# ── Layout ────────────────────────────────────────────────────────────
W = 460
PAD = 14
SEG_COUNT = 40   # Number of segments in each bar
SEG_W = 8        # Width of each segment
SEG_GAP = 2      # Gap between segments
SEG_H = 16       # Height of each segment

# ── Mock data ─────────────────────────────────────────────────────────
accounts = [
    {
        "index": 0, "nickname": "Primary",
        "email": "u****@****.com", "active": True,
        "sonnet_pct": 2, "overall_pct": 1,
        "bar_color": ACC_BRIGHT,
        "indicators": [
            ("5HR", None, False), ("7DAY", "1%", False),
            ("SNNT", "2%", False), ("OVER", "42%", True),
        ],
    },
    {
        "index": 1, "nickname": "Secondary",
        "email": "u****@****.com", "active": False,
        "sonnet_pct": 3, "overall_pct": 2,
        "bar_color": ACC_MID,
        "indicators": [
            ("5HR", "22%", False), ("7DAY", "11%", False),
            ("SNNT", "3%", False), ("OVER", "67%", True),
        ],
    },
]


def draw_glow_rect(img, draw, xy, color, radius=0, glow_radius=4, glow_alpha=30):
    """Draw a rectangle with a subtle outer glow."""
    x0, y0, x1, y1 = xy
    # Draw glow layers
    for i in range(glow_radius, 0, -1):
        alpha = int(glow_alpha * (1 - i / glow_radius))
        glow_color = color[:3] + (alpha,) if len(color) == 3 else color[:3] + (alpha,)
        glow_layer = Image.new("RGBA", img.size, (0, 0, 0, 0))
        glow_draw = ImageDraw.Draw(glow_layer)
        glow_draw.rounded_rectangle(
            (x0 - i, y0 - i, x1 + i, y1 + i),
            radius=radius + i, fill=glow_color
        )
        img = Image.alpha_composite(img, glow_layer)
    # Draw the actual rect
    overlay = Image.new("RGBA", img.size, (0, 0, 0, 0))
    odraw = ImageDraw.Draw(overlay)
    odraw.rounded_rectangle(xy, radius=radius, fill=color if len(color) == 4 else color + (255,))
    img = Image.alpha_composite(img, overlay)
    return img


def draw_segmented_bar(img, draw, x, y, total_segments, filled_pcts, bar_color_list,
                       seg_w=SEG_W, seg_h=SEG_H, seg_gap=SEG_GAP):
    """Draw a segmented bar where unfilled = dim, filled = glowing color."""
    # How many segments each account fills
    filled_counts = []
    for pct in filled_pcts:
        count = max(0, round((pct / 100) * total_segments))
        filled_counts.append(count)

    total_filled = sum(filled_counts)
    seg_x = x

    # Build a color map for each segment
    seg_colors = []
    acc_idx = 0
    remaining = filled_counts[0] if filled_counts else 0
    for s in range(total_filled):
        while remaining <= 0 and acc_idx < len(filled_counts) - 1:
            acc_idx += 1
            remaining = filled_counts[acc_idx]
        seg_colors.append(bar_color_list[acc_idx % len(bar_color_list)])
        remaining -= 1

    for s in range(total_segments):
        if s < len(seg_colors):
            # Filled segment - bright with glow
            color = seg_colors[s]
            # Draw glow behind
            glow = Image.new("RGBA", img.size, (0, 0, 0, 0))
            gd = ImageDraw.Draw(glow)
            gd.rounded_rectangle(
                (seg_x - 1, y - 1, seg_x + seg_w + 1, y + seg_h + 1),
                radius=2, fill=color[:3] + (35,)
            )
            img = Image.alpha_composite(img, glow)
            # Draw segment
            overlay = Image.new("RGBA", img.size, (0, 0, 0, 0))
            od = ImageDraw.Draw(overlay)
            od.rounded_rectangle(
                (seg_x, y, seg_x + seg_w, y + seg_h),
                radius=2, fill=color + (220,)
            )
            img = Image.alpha_composite(img, overlay)
        else:
            # Unfilled segment - dim ghost
            overlay = Image.new("RGBA", img.size, (0, 0, 0, 0))
            od = ImageDraw.Draw(overlay)
            od.rounded_rectangle(
                (seg_x, y, seg_x + seg_w, y + seg_h),
                radius=2, fill=PRIMARY_DIM + (70,)
            )
            img = Image.alpha_composite(img, overlay)

        seg_x += seg_w + seg_gap

    return img


def draw_indicator(img, draw, x, y, label, value, is_rate=False):
    """Draw a retro indicator box."""
    box_w, box_h = 52, 38

    if value is None:
        fill_color = (40, 50, 48, 120)
        border_color = (60, 75, 70, 150)
        val_text = "---"
        val_color = TEXT_DIM
    else:
        val_num = int(value.replace("%", ""))
        if is_rate:
            if val_num >= 120:
                fill_color = RED_DIM + (100,)
                border_color = RED_ALERT + (100,)
                val_color = RED_ALERT
            elif val_num >= 100:
                fill_color = AMBER_DIM + (100,)
                border_color = AMBER + (100,)
                val_color = AMBER
            else:
                fill_color = GREEN_DIM + (80,)
                border_color = GREEN_OK + (80,)
                val_color = GREEN_OK
        else:
            if val_num >= 90:
                fill_color = RED_DIM + (100,)
                border_color = RED_ALERT + (100,)
                val_color = RED_ALERT
            elif val_num >= 70:
                fill_color = AMBER_DIM + (100,)
                border_color = AMBER + (100,)
                val_color = AMBER
            else:
                fill_color = (25, 60, 55, 100)
                border_color = PRIMARY_BRD + (100,)
                val_color = PRIMARY
        val_text = value

    # Label above
    lf = font(8, mono=True)
    draw.text((x + 3, y), label, fill=TEXT_DIM, font=lf)

    # Box
    by = y + 13
    overlay = Image.new("RGBA", img.size, (0, 0, 0, 0))
    od = ImageDraw.Draw(overlay)
    od.rounded_rectangle(
        (x, by, x + box_w, by + box_h - 14),
        radius=3, fill=fill_color, outline=border_color, width=1
    )
    img = Image.alpha_composite(img, overlay)

    # Value text centered
    draw = ImageDraw.Draw(img)
    vf = font(10, bold=True, mono=True)
    bbox = draw.textbbox((0, 0), val_text, font=vf)
    tw = bbox[2] - bbox[0]
    draw.text((x + (box_w - tw) // 2, by + 4), val_text, fill=val_color, font=vf)

    return img, box_w + 5


def draw_scanline_overlay(img, opacity=8):
    """Add subtle horizontal scanlines for CRT feel."""
    overlay = Image.new("RGBA", img.size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay)
    for y in range(0, img.size[1], 3):
        draw.line([(0, y), (img.size[0], y)], fill=(0, 0, 0, opacity))
    return Image.alpha_composite(img, overlay)


def main():
    # Calculate height
    header_h = 34
    bars_h = 100
    legend_h = 20
    card_h = 60
    total_h = PAD + header_h + 1 + 8 + bars_h + legend_h + 1 + len(accounts) * (card_h + 6) + PAD + 4

    img = Image.new("RGBA", (W, total_h), BG_DEEP + (255,))
    draw = ImageDraw.Draw(img)

    y = PAD

    # ── Header ────────────────────────────────────────────
    # Title with phosphor glow effect
    title_font = font(12, bold=True, mono=True)
    title_text = "CLAUDE SWITCHER"

    # Draw glow behind title
    glow_layer = Image.new("RGBA", img.size, (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow_layer)
    gd.text((PAD, y + 2), title_text, fill=PRIMARY[:3] + (30,), font=title_font)
    glow_layer = glow_layer.filter(ImageFilter.GaussianBlur(3))
    img = Image.alpha_composite(img, glow_layer)
    draw = ImageDraw.Draw(img)
    draw.text((PAD, y + 2), title_text, fill=PRIMARY, font=title_font)

    # Buttons (right side) - refresh and star symbols
    btn_font = font(13, bold=True)
    draw.text((W - PAD - 54, y + 1), "↻", fill=PRIMARY, font=btn_font)
    draw.text((W - PAD - 24, y), "★", fill=TEXT_BRIGHT, font=btn_font)

    # Thin decorative line under buttons
    y += header_h

    # ── Separator (dotted line for retro feel) ────────────
    for sx in range(PAD, W - PAD, 4):
        draw.rectangle((sx, y, sx + 1, y), fill=SEP_COLOR)
    y += 1 + 8

    # ── Segmented usage bars ──────────────────────────────
    bar_label_font = font(10, mono=True)
    pct_font = font(10, bold=True, mono=True)

    bar_total_w = SEG_COUNT * (SEG_W + SEG_GAP) - SEG_GAP
    bar_x = PAD

    for bar_label, pct_key in [("SONNET USAGE", "sonnet_pct"), ("OVERALL USAGE [7D]", "overall_pct")]:
        # Label with subtle glow
        draw.text((bar_x, y), bar_label, fill=TEXT_LABEL, font=bar_label_font)
        y += 16

        # Draw segmented bar
        pcts = [a[pct_key] for a in accounts]
        colors = [a["bar_color"] for a in accounts]
        img = draw_segmented_bar(img, draw, bar_x, y, SEG_COUNT, pcts, colors)
        draw = ImageDraw.Draw(img)

        # Percentage readout to the right
        total_pct = sum(pcts) // len(accounts)
        pct_x = bar_x + bar_total_w + 10
        draw.text((pct_x, y + 1), f"{total_pct:>3d}%", fill=PRIMARY, font=pct_font)

        y += SEG_H + 12

    # ── Legend ─────────────────────────────────────────────
    legend_font = font(9, mono=True)
    lx = bar_x
    for i, acc in enumerate(accounts):
        # Color swatch (small glowing square)
        sw = 8
        overlay = Image.new("RGBA", img.size, (0, 0, 0, 0))
        od = ImageDraw.Draw(overlay)
        od.rounded_rectangle((lx, y + 1, lx + sw, y + 1 + sw), radius=2,
                             fill=acc["bar_color"] + (200,))
        img = Image.alpha_composite(img, overlay)
        draw = ImageDraw.Draw(img)
        lx += sw + 5

        label = f"#{acc['index']}"
        if acc["active"]:
            label += " ●"
        draw.text((lx, y - 1), label, fill=TEXT_MED, font=legend_font)
        bbox = draw.textbbox((0, 0), label, font=legend_font)
        lx += bbox[2] - bbox[0] + 16

    y += legend_h + 2

    # ── Separator ─────────────────────────────────────────
    for sx in range(PAD, W - PAD, 4):
        draw.rectangle((sx, y, sx + 1, y), fill=SEP_COLOR)
    y += 1 + 6

    # ── Account cards ─────────────────────────────────────
    for i, acc in enumerate(accounts):
        cy = y

        # Card background with border
        card_bg = BG_CARD_ACT if acc["active"] else BG_CARD
        card_border = PRIMARY_BRD + (60,) if acc["active"] else (45, 58, 55, 40)

        overlay = Image.new("RGBA", img.size, (0, 0, 0, 0))
        od = ImageDraw.Draw(overlay)
        od.rounded_rectangle(
            (PAD - 2, cy, W - PAD + 2, cy + card_h),
            radius=5, fill=card_bg + (200,), outline=card_border, width=1
        )
        # Active card gets a left accent bar
        if acc["active"]:
            od.rounded_rectangle(
                (PAD - 2, cy + 4, PAD + 1, cy + card_h - 4),
                radius=1, fill=PRIMARY + (180,)
            )
        img = Image.alpha_composite(img, overlay)
        draw = ImageDraw.Draw(img)

        # Active dot
        dot_x = PAD + 8
        dot_y = cy + 12
        if acc["active"]:
            # Glow behind dot
            glow = Image.new("RGBA", img.size, (0, 0, 0, 0))
            gd = ImageDraw.Draw(glow)
            gd.ellipse((dot_x - 4, dot_y - 4, dot_x + 12, dot_y + 12),
                       fill=GREEN_OK + (30,))
            glow = glow.filter(ImageFilter.GaussianBlur(3))
            img = Image.alpha_composite(img, glow)
            draw = ImageDraw.Draw(img)
            draw.ellipse((dot_x, dot_y, dot_x + 8, dot_y + 8), fill=GREEN_OK)

        # Index
        idx_font = font(10, mono=True)
        ix = dot_x + 14
        draw.text((ix, cy + 9), f"#{acc['index']}", fill=TEXT_DIM, font=idx_font)

        # Nickname
        name_font = font(11, bold=True)
        nx = ix + 24
        draw.text((nx, cy + 8), acc["nickname"], fill=TEXT_BRIGHT, font=name_font)

        # Edit icon
        nbbox = draw.textbbox((0, 0), acc["nickname"], font=name_font)
        px = nx + nbbox[2] - nbbox[0] + 6
        draw.text((px, cy + 10), "✎", fill=TEXT_DIM, font=font(9))

        # Email
        email_font = font(9, mono=True)
        draw.text((nx, cy + 26), acc["email"], fill=TEXT_DIM, font=email_font)

        # Usage indicators (right side)
        ind_x = W - PAD - 52 * 4 - 5 * 3 - 32
        for label, value, is_rate in acc["indicators"]:
            img, dw = draw_indicator(img, draw, ind_x, cy + 6, label, value, is_rate)
            draw = ImageDraw.Draw(img)
            ind_x += dw

        # Reorder arrows
        arrow_font = font(10, mono=True)
        arrow_x = ind_x + 4
        if i > 0:
            draw.text((arrow_x, cy + 10), "▲", fill=TEXT_DIM, font=arrow_font)
        if i < len(accounts) - 1:
            draw.text((arrow_x, cy + 28), "▼", fill=TEXT_DIM, font=arrow_font)

        # Delete icon
        del_x = arrow_x + 16
        draw.text((del_x, cy + 18), "×", fill=(140, 60, 60), font=font(14, bold=True))

        y += card_h + 6

    # ── Outer border with glow ────────────────────────────
    border_overlay = Image.new("RGBA", img.size, (0, 0, 0, 0))
    bd = ImageDraw.Draw(border_overlay)
    bd.rounded_rectangle((0, 0, W - 1, total_h - 1), radius=8,
                         outline=PRIMARY_BRD + (40,), width=1)
    img = Image.alpha_composite(img, border_overlay)

    # ── Scanline overlay for CRT feel ─────────────────────
    img = draw_scanline_overlay(img, opacity=6)

    # ── Save ──────────────────────────────────────────────
    final = img.convert("RGB")
    out_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "applet-preview-retro.png")
    final.save(out_path, "PNG")
    print(f"Saved to {out_path}")


if __name__ == "__main__":
    main()
