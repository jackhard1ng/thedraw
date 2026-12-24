"""
Apply what we've checked by hand about Kansas City area courses to the list.

scripts/kc_courses.json says which courses within 50 miles are private or
semi-private (members, but anyone can book), which
rows to drop (closed, a driving range, or listed twice) and which names to fix.
build_course_directory.py runs this last, and it can be run on its own:

    python scripts/apply_kc_courses.py

Every other course within 50 miles is marked public. Outside that circle a row
has no seventh value, meaning nobody has checked.
"""
import json
import math
import pathlib

HERE = pathlib.Path(__file__).parent
LIST = HERE.parent / 'public/courses-us.json'


def apply(rows):
    kc = json.loads((HERE / 'kc_courses.json').read_text())
    lat, lng = kc['center']
    squash = math.cos(math.radians(lat))
    known = {r[0] for r in rows} | {r[0] for r in kc['add']}
    for key in ('private', 'semiPrivate', 'rename', 'remove'):
        missing = [i for i in kc[key] if i not in known and key != 'remove']
        assert not missing, f'{key}: ids no longer in the list: {missing}'
    added = {r[0] for r in kc['add']}
    out = []
    for r in [r for r in rows if r[0] not in added] + kc['add']:
        r = r[:6]
        if r[0] in kc['remove']:
            continue
        r[1] = kc['rename'].get(r[0], r[1])
        if 69 * math.hypot(r[4] - lat, (r[5] - lng) * squash) <= kc['miles']:
            r.append(next((a for a in ('private', 'semiPrivate') if r[0] in kc[a]), 'public'))
        out.append(r)
    return sorted(out, key=lambda r: (r[3], r[1]))


def write(rows):
    LIST.write_text('[\n' + ',\n'.join(json.dumps(r, ensure_ascii=False, separators=(',', ':')) for r in rows) + '\n]\n')


if __name__ == '__main__':
    rows = apply(json.loads(LIST.read_text()))
    write(rows)
    near = [r for r in rows if len(r) > 6]
    print(len(rows), 'courses,', len(near), 'near Kansas City,', sum(r[6] == 'private' for r in near), 'private')
