"""生成扩展图标：深色圆角底 + 两条字幕横条（上白下青）。"""

from PIL import Image, ImageDraw

SIZES = [16, 32, 48, 128]


def rounded_mask(size, radius):
    mask = Image.new("L", (size, size), 0)
    draw = ImageDraw.Draw(mask)
    draw.rounded_rectangle((0, 0, size - 1, size - 1), radius=radius, fill=255)
    return mask


def make(size):
    scale = 4
    big = size * scale
    img = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    radius = int(big * 0.22)
    draw.rounded_rectangle((0, 0, big - 1, big - 1), radius=radius, fill=(13, 17, 24, 255))

    # 两条字幕：上白（EN）、下青（ZH）
    pad_x = int(big * 0.16)
    bar_h = int(big * 0.145)
    gap = int(big * 0.09)
    top_y = int(big * 0.42)
    bottom_y = top_y + bar_h + gap

    draw.rounded_rectangle(
        (pad_x, top_y, big - pad_x, top_y + bar_h),
        radius=bar_h // 2,
        fill=(240, 246, 252, 255),
    )
    draw.rounded_rectangle(
        (pad_x, bottom_y, big - pad_x, bottom_y + bar_h),
        radius=bar_h // 2,
        fill=(0, 168, 225, 255),
    )

    img = img.resize((size, size), Image.LANCZOS)
    img.putalpha(rounded_mask(size, max(2, int(size * 0.22))))
    return img


def main():
    for size in SIZES:
        make(size).save("icons/icon%d.png" % size)
        print("wrote icons/icon%d.png" % size)


if __name__ == "__main__":
    main()
