from PIL import Image, ImageDraw, ImageOps

from factory_render import inspect_projection, preview, project
from studio import PROFILES, framing, phone_crop, write


def sheet(rows, path, columns=4, size=(330, 410)):
    w, h = size
    out = Image.new(
        "RGB",
        (columns * w + 16, ((len(rows) + columns - 1) // columns) * h + 60),
        "#101318",
    )
    draw = ImageDraw.Draw(out)
    draw.text(
        (22, 16),
        "POSE STUDIO    /    " + path.stem.upper().replace("-", "  "),
        font_size=21,
        fill="#c4d6e5",
    )
    for i, (label, image) in enumerate(rows):
        x = 16 + i % columns * w
        y = 52 + i // columns * h
        im = ImageOps.contain(image, (w - 14, h - 48), Image.Resampling.LANCZOS)
        out.paste(im, (x + (w - 14 - im.width) // 2, y + (h - 48 - im.height) // 2))
        draw.text((x, y + h - 38), label, font_size=15, fill="#dce7f1")
    path.parent.mkdir(exist_ok=True, parents=True)
    out.save(path)


def guides(im, frame):
    w, h = im.size
    result = im.copy()
    draw = ImageDraw.Draw(result, "RGBA")
    rect = phone_crop(im.size, frame["focus"])
    draw.rectangle((0, 0, rect[0], h), fill=(0, 0, 0, 145))
    draw.rectangle((rect[2], 0, w, h), fill=(0, 0, 0, 145))
    draw.rectangle(rect, outline="#75cbce", width=5)
    draw.rectangle((0, 0, w, h * frame["top"]), fill=(98, 190, 205, 28))
    draw.line((0, h * frame["top"], w, h * frame["top"]), fill="#ffcb89", width=5)
    center = (rect[0] + rect[2]) / 2
    draw.text(
        (center, h * 0.162),
        "9:41",
        anchor="mm",
        font_size=round(h * 0.095),
        fill="#f0f3f5",
    )
    return result


def wallpaper_suite(pack, root, get_mesh):
    import time

    root.mkdir(exist_ok=True, parents=True)
    styles = []
    safe = []
    desktop = []
    mobile = []
    comparison = []
    stats = []
    for i, p in enumerate(pack["poses"], 1):
        mesh, joints, _ = get_mesh(i, p)
        v = p["views"][0]
        prefix = f"{i:02}  {p['name']}"
        target = root / f"{i:02}"
        target.mkdir(exist_ok=True)

        clean = root / "clean"
        clean.mkdir(exist_ok=True)
        for tag, size in [
            ("thumb", (120, 168)),
            ("card", (320, 448)),
            ("large", (900, 1000)),
            ("wallpaper", (1440, 2560)),
        ]:
            if i in (4, 8):
                size = size[::-1]
            frame = (
                framing(top=0.25, side=0.105)
                if tag == "wallpaper" and i not in (4, 8)
                else framing()
            )
            preview(mesh, v, size, frame).save(clean / f"{i:02}-{tag}.png")
            if tag == "large" and i in (2, 5):
                preview(mesh, v, size, frame, "lavender").save(
                    clean / f"{i:02}-composition.png"
                )

        def make(profile, frame, name):
            size = PROFILES[profile]["final"]
            t = time.perf_counter()
            im = preview(mesh, v, size, frame)
            im.save(target / (name + ".png"))
            _, z, points = project(mesh, joints, v, size, frame)
            report = inspect_projection(z, points, frame)
            stats.append(
                dict(
                    id=p["id"],
                    profile=profile,
                    frame=frame,
                    report=report,
                    excluded=v["excluded"].get(profile),
                    seconds=time.perf_counter() - t,
                )
            )
            return im

        for style in ("pearl", "lavender", "porcelain"):
            im = preview(
                mesh, v, (640, 420) if i in (4, 8) else (416, 624), framing(), style
            )
            styles.append((f"{i:02}   /   " + style, im))
        portrait = preview(mesh, v, (512, 768), framing())
        frame = framing(top=0.25, side=0.105)
        m = make("mobile", frame, "mobile")
        guide = guides(m, frame)
        guide.save(target / "lock-guides.png")
        narrow = m.crop(phone_crop(m.size))
        narrow.save(target / "phone.png")
        mobile.extend(
            [
                (prefix + "   /   Clean", m),
                (
                    "Clock 25%  /  check" if "mobile" in v["excluded"] else "Clock 25%",
                    guide,
                ),
                ("9:19.5", narrow),
            ]
        )
        if i == 5:
            for top in [0.20, 0.25, 0.30]:
                f = framing(top=top, side=0.105)
                im = (
                    m
                    if top == 0.25
                    else make("mobile", f, "top-" + str(int(top * 100)))
                )
                safe.extend(
                    [
                        (f"Top {top:.0%}", guides(im, f)),
                        ("9:19.5", im.crop(phone_crop(im.size))),
                    ]
                )
        wide = make("desktop-native", framing(), "desktop")
        desktop.append((prefix, wide))
        if i == 5:
            shifts = []
            for shift, caption in [(-0.24, "left"), (0, "center"), (0.24, "right")]:
                im = (
                    wide.copy()
                    if not shift
                    else make("desktop-native", framing(x=shift), "desktop-" + caption)
                )
                draw = ImageDraw.Draw(im, "RGBA")
                start = 0 if shift >= 0 else 2048
                draw.rectangle(
                    (start, 0, start + 512, 1440),
                    fill=(65, 178, 204, 36),
                    outline="#92cdd2",
                    width=3,
                )
                shifts.append((caption + "   /   icon area 20%", im))
            sheet(shifts, root / "desktop-spacing.png", 1, (850, 510))
        comparison.extend(
            [
                (prefix + "   /   2:3", portrait),
                (
                    "9:16   /   "
                    + ("study only" if "mobile" in v["excluded"] else "candidate"),
                    m,
                ),
                ("16:9", wide),
            ]
        )
        print(i, flush=True)
    sheet(comparison, root / "formats.png", 3, (460, 415))
    sheet(styles, root / "materials.png", 3, (380, 410))
    sheet(safe, root / "clock.png", 2, (360, 620))
    sheet(mobile, root / "mobile.png", 3, (350, 535))
    sheet(desktop, root / "desktop.png", 2, (650, 410))
    write(root / "analysis.json", stats)
