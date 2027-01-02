"""Build anonymous NS-033B review material using Pillow. Only complete groups are read."""
import csv
import json
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

BASE = Path('output/ns033b')
BLIND = BASE / 'blind'
PRIVATE = BASE / 'reveal'
KEY = json.loads((PRIVATE / 'key.json').read_text('utf8'))['groups']
HEADINGS = ['Плечи', 'Локти', 'Предплечья', 'Запястья', 'Кисти и пальцы',
            'Таз', 'Колени', 'Голени', 'Стопы', 'Длина и взаимное положение',
            'Опора', 'Художественная оценка', 'Сходство позы', 'Публикация', 'Примечание']
FONT = 'C:/Windows/Fonts/segoeui.ttf'
BOLD = 'C:/Windows/Fonts/segoeuib.ttf'
TITLES = {'P1': 'Стойка и жест', 'P2': 'Посадка на подиуме', 'P3': 'Опора на руки'}


def plain(src, dst):
    with Image.open(src) as img:
        assert img.mode == 'RGB' and img.size == (1440, 2176)
        pixels = img.tobytes()
        Image.frombytes('RGB', img.size, pixels).save(dst)
    with Image.open(dst) as check:
        assert not check.info and check.tobytes() == pixels


def sheet(group, paths):
    # All panels use 5/8 scale, without cropping.
    canvas = Image.new('RGB', (4712, 1612), '#11171d')
    draw = ImageDraw.Draw(canvas)

    def label(x, y, s, size, color='#edf2f7', bold=False):
        draw.text((x, y), s, font=ImageFont.truetype(BOLD if bold else FONT, size),
                  fill=color, anchor='lm')

    label(42, 75, TITLES[group['pose']], 58, bold=True)
    label(3930, 75, 'NS-033B    /    ' + group['id'], 47, '#aabac9')
    for i, (src, code) in enumerate(zip(paths, ['Эталон', *'KLMN'])):
        x = 40 + i * 928 + (20 if i else 0)
        with Image.open(src) as photo:
            canvas.paste(photo.resize((900, 1360), Image.Resampling.LANCZOS), (x, 148))
        label(x, 1555, code, 44, '#9fd8cb' if not i else '#edf2f7', True)
    canvas.save(BLIND / 'sheets' / (group['id'] + '.jpg'), quality=96, subsampling=0)


def main():
    for part in ('images', 'poses', 'sheets'):
        (BLIND / part).mkdir(parents=True, exist_ok=True)
    rows = []
    for group in KEY:
        pose = group['pose']
        jobs = group['jobs']
        if not all((PRIVATE / j['name'] / 'result.json').is_file() for j in jobs):
            continue
        ref = BLIND / 'poses' / (pose + '.png')
        plain(PRIVATE / 'poses' / pose / 'mesh.png', ref)
        paths = [ref]
        for j, code in zip(jobs, 'KLMN', strict=True):
            name = j['name']
            assert name == group['id'] + '-' + code
            dest = BLIND / 'images' / (name + '.png')
            if not dest.exists():
                plain(PRIVATE / name / 'original.png', dest)
            rows.append([group['id'], code] + [''] * len(HEADINGS))
            paths.append(dest)
        if not (BLIND / 'sheets' / (group['id'] + '.jpg')).exists():
            sheet(group, paths)
    if len(rows) == 24:
        with (BLIND / 'review.csv').open('x', encoding='utf-8-sig', newline='') as stream:
            writer = csv.writer(stream, delimiter=';')
            writer.writerow(['Группа', 'Кадр', *HEADINGS])
            writer.writerows(rows)
    print(len(rows), 'frames in complete groups')


if __name__ == '__main__':
    main()
