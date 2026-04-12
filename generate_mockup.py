#!/usr/bin/env python3
"""Generate a PNG mockup of the C2Switcher applet for README."""

import os
from PIL import Image, ImageDraw, ImageFont, ImageFilter

# ── Fonts ──────────────────────────────────────────────────────────────
FONT_REG = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"
FONT_BOLD = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"

def font(size, bold=False):
    return ImageFont.truetype(FONT_BOLD if bold else FONT_REG, size)

# ── Colors (RGBA tuples) ──────────────────────────────────────────────
BG_PANEL    = (48, 48, 48, 255)       # Cinnamon dark panel popup bg
BG_POPUP    = (53, 53, 53, 255)
SEPARATOR   = (255, 255, 255, 25)
TEXT_DIM    = (255, 255, 255, 102)     # 0.4 alpha
TEXT_MED    = (255, 255, 255, 128)     # 0.5 alpha
TEXT_LIGHT  = (255, 255, 255, 179)     # 0.7 alpha
TEXT_BRIGHT = (255, 255, 255, 217)     # 0.85 alpha
TEXT_WHITE  = (255, 255, 255, 230)     # 0.9 alpha
GREEN_DOT   = (139, 195, 74, 255)     # #8BC34A
WARM_ORANGE = (204, 120, 92, 255)     # #CC785C
LIGHT_ORANGE= (230, 154, 123, 255)    # #E69A7B
BAR_BG      = (0, 0, 0, 77)           # 0.3 alpha
BAR_BORDER  = (255, 255, 255, 25)
IND_GREEN_BG= (102, 178, 76, 38)      # green 0.15
IND_GREEN_BD= (102, 178, 76, 77)      # green 0.3
IND_GRAY_BG = (128, 128, 128, 77)     # null indicator
IND_GRAY_BD = (255, 255, 255, 51)
ICON_COLOR  = (255, 255, 255, 179)    # 0.7 alpha

# ── Layout constants ──────────────────────────────────────────────────
W = 440
PAD = 12
CARD_PAD = 8

# ── Mock data ─────────────────────────────────────────────────────────
accounts = [
    {
        "index": 0, "nickname": "Primary",
        "email": "u****@****.com", "active": True,
        "color": WARM_ORANGE,
        "sonnet_usage": 2, "overall_usage": 1,
        "indicators": [
            ("5h", None), ("7d", "1%"), ("Sonnet", "2%"), ("Overuse", "42%"),
        ],
    },
    {
        "index": 1, "nickname": "Secondary",
        "email": "u****@****.com", "active": False,
        "color": LIGHT_ORANGE,
        "sonnet_usage": 3, "overall_usage": 2,
        "indicators": [
            ("2h", "22%"), ("5d", "11%"), ("5d (S)", "3%"), ("Overuse", "67%"),
        ],
    },
]


def rounded_rect(draw, xy, radius, fill=None, outline=None, width=1):
    x0, y0, x1, y1 = xy
    draw.rounded_rectangle(xy, radius=radius, fill=fill, outline=outline, width=width)


def draw_icon_placeholder(draw, x, y, symbol, color=ICON_COLOR):
    """Draw a tiny symbolic icon placeholder."""
    f = font(12, bold=False)
    draw.text((x, y), symbol, fill=color, font=f)


def draw_indicator_box(draw, x, y, label, value, is_rate=False):
    """Draw a single indicator box with label and colored background."""
    box_w, box_h = 46, 34
    label_font = font(9)
    value_font = font(10, bold=True)

    # Determine colors
    if value is None:
        bg, bd = IND_GRAY_BG, IND_GRAY_BD
        val_text = "–"
    else:
        val_num = int(value.replace("%", ""))
        if is_rate:
            if val_num >= 120:
                bg = (204, 76, 51, 51)
                bd = (204, 76, 51, 102)
            elif val_num >= 100:
                bg = (230, 153, 77, 51)
                bd = (230, 153, 77, 102)
            else:
                bg = IND_GREEN_BG
                bd = IND_GREEN_BD
        else:
            if val_num >= 90:
                bg = (204, 76, 51, 51)
                bd = (204, 76, 51, 102)
            elif val_num >= 70:
                bg = (230, 153, 77, 51)
                bd = (230, 153, 77, 102)
            else:
                bg = IND_GREEN_BG
                bd = IND_GREEN_BD
        val_text = value

    # Label
    draw.text((x + 3, y), label, fill=TEXT_MED, font=label_font)

    # Box
    by = y + 13
    rounded_rect(draw, (x, by, x + box_w, by + box_h - 13), radius=4,
                 fill=bg, outline=bd, width=1)

    # Value text centered
    bbox = draw.textbbox((0, 0), val_text, font=value_font)
    tw = bbox[2] - bbox[0]
    draw.text((x + (box_w - tw) // 2, by + 3), val_text, fill=TEXT_BRIGHT, font=value_font)

    return box_w + 4


def draw_arrow(draw, cx, cy, direction, opacity=255):
    """Draw a small up or down arrow triangle."""
    size = 4
    color = (255, 255, 255, int(179 * opacity / 255))
    if direction == "up":
        points = [(cx, cy - size), (cx - size, cy + size), (cx + size, cy + size)]
    else:
        points = [(cx, cy + size), (cx - size, cy - size), (cx + size, cy - size)]
    draw.polygon(points, fill=color)


def main():
    # Calculate height dynamically
    header_h = 36
    sep_h = 1
    bars_section_h = 80
    legend_h = 16
    card_h = 56
    num_accounts = len(accounts)
    total_h = (PAD + header_h + sep_h + PAD//2 + bars_section_h + legend_h +
               sep_h + num_accounts * (card_h + 4) + PAD)

    img = Image.new("RGBA", (W, total_h), BG_POPUP)
    draw = ImageDraw.Draw(img, "RGBA")

    y = PAD

    # ── Header: "Claude Switcher"  [refresh] [star] ───────
    title_font = font(13, bold=True)
    draw.text((PAD, y + 2), "Claude Switcher", fill=TEXT_DIM, font=title_font)

    # Refresh icon (↻)
    btn_x = W - PAD - 24
    draw.text((btn_x - 30, y + 1), "↻", fill=ICON_COLOR, font=font(15))
    # Star icon (★)
    draw.text((btn_x, y), "★", fill=ICON_COLOR, font=font(15))

    y += header_h

    # ── Separator ─────────────────────────────────────────
    draw.line([(PAD, y), (W - PAD, y)], fill=SEPARATOR, width=1)
    y += sep_h + PAD // 2

    # ── Usage bars section ────────────────────────────────
    bar_x = PAD
    bar_w = W - 2 * PAD - 50  # leave room for percentage text
    bar_h = 18

    for bar_label, usage_key in [("Sonnet Usage", "sonnet_usage"), ("Overall Usage (7d)", "overall_usage")]:
        label_font = font(11, bold=True)
        draw.text((bar_x, y), bar_label, fill=TEXT_LIGHT, font=label_font)
        y += 16

        # Bar background
        rounded_rect(draw, (bar_x, y, bar_x + bar_w, y + bar_h), radius=4,
                     fill=BAR_BG, outline=BAR_BORDER, width=1)

        # Segments
        total_usage = sum(a[usage_key] for a in accounts)
        max_possible = len(accounts) * 100
        cum_x = 0
        for acc in accounts:
            usage = acc[usage_key]
            if usage > 0:
                seg_w = max(2, int((usage / max_possible) * bar_w))
                # Draw segment with slight rounding
                sx = bar_x + int((cum_x / max_possible) * bar_w)
                color_with_alpha = acc["color"][:3] + (191,)
                rounded_rect(draw, (sx, y + 1, sx + seg_w, y + bar_h - 1),
                             radius=3, fill=color_with_alpha)
                cum_x += usage

        # Percentage text
        pct = int((total_usage / max_possible) * 100)
        pct_font = font(11, bold=True)
        draw.text((bar_x + bar_w + 8, y + 2), f"{pct}%", fill=TEXT_BRIGHT, font=pct_font)

        y += bar_h + 8

    # ── Legend ─────────────────────────────────────────────
    legend_font = font(10)
    lx = bar_x
    for i, acc in enumerate(accounts):
        # Color swatch
        sw = 8
        draw.rounded_rectangle((lx, y + 2, lx + sw, y + 2 + sw), radius=2, fill=acc["color"])
        lx += sw + 4
        label_text = f"#{acc['index']}"
        if acc["active"]:
            label_text += " ●"
        draw.text((lx, y - 1), label_text, fill=TEXT_LIGHT, font=legend_font)
        bbox = draw.textbbox((0, 0), label_text, font=legend_font)
        lx += bbox[2] - bbox[0] + 12

    y += legend_h + 4

    # ── Separator ─────────────────────────────────────────
    draw.line([(PAD, y), (W - PAD, y)], fill=SEPARATOR, width=1)
    y += sep_h + 4

    # ── Account cards ─────────────────────────────────────
    for i, acc in enumerate(accounts):
        cy = y + 2  # card top

        # Active dot
        dot_x = PAD + 2
        dot_y = cy + 10
        if acc["active"]:
            draw.ellipse((dot_x, dot_y, dot_x + 8, dot_y + 8), fill=GREEN_DOT)

        # Index
        idx_font = font(11, bold=True)
        ix = dot_x + 14
        draw.text((ix, cy + 6), f"#{acc['index']}", fill=TEXT_DIM, font=idx_font)

        # Nickname
        name_font = font(11, bold=True)
        nx = ix + 24
        draw.text((nx, cy + 6), acc["nickname"], fill=TEXT_WHITE, font=name_font)

        # Edit pencil icon
        name_bbox = draw.textbbox((0, 0), acc["nickname"], font=name_font)
        px = nx + name_bbox[2] - name_bbox[0] + 6
        draw.text((px, cy + 7), "✎", fill=TEXT_DIM, font=font(10))

        # Email (blurred)
        email_font = font(10)
        draw.text((nx, cy + 24), acc["email"], fill=TEXT_DIM, font=email_font)

        # Usage indicators (right side)
        ind_x = W - PAD - 46 * 4 - 4 * 3 - 36  # room for arrows + delete
        for label, value in acc["indicators"]:
            is_rate = (label == "Overuse")
            dw = draw_indicator_box(draw, ind_x, cy + 2, label, value, is_rate)
            ind_x += dw

        # Reorder arrows
        arrow_x = ind_x + 6
        arrow_cy_up = cy + 14
        arrow_cy_down = cy + 30
        up_opacity = 0 if i == 0 else 255
        down_opacity = 0 if i == len(accounts) - 1 else 255
        draw_arrow(draw, arrow_x, arrow_cy_up, "up", up_opacity)
        draw_arrow(draw, arrow_x, arrow_cy_down, "down", down_opacity)

        # Delete icon (🗑)
        del_x = arrow_x + 14
        draw.text((del_x, cy + 12), "🗑", fill=TEXT_DIM, font=font(12))

        y += card_h + 4

    # ── Final polish: subtle border around popup ──────────
    draw.rounded_rectangle((0, 0, W - 1, total_h - 1), radius=8,
                           outline=(255, 255, 255, 30), width=1)

    # ── Save ──────────────────────────────────────────────
    # Flatten alpha onto dark background for PNG
    background = Image.new("RGBA", img.size, (40, 40, 40, 255))
    final = Image.alpha_composite(background, img)
    final = final.convert("RGB")

    out_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "applet-preview-classic.png")
    final.save(out_path, "PNG")
    print(f"Saved to {out_path}")


if __name__ == "__main__":
    main()
