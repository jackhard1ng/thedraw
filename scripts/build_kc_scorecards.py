"""
Build public/scorecards-kc.json: pars, hole handicaps and tee ratings for the
Kansas City courses, from OpenGolfAPI (https://opengolfapi.org), which is free to
use with credit under the Open Database License.

    python scripts/build_kc_scorecards.py CACHE_DIR

scripts/kc_scorecard_ids.json says which of their courses is which of ours.
Downloads are kept in CACHE_DIR, so a second run doesn't fetch them again.

Anything that doesn't add up is left out and printed:
  - a card needs 18 holes, every handicap from 1 to 18 once, and pars that add
    up to the par on its tees
  - a tee's rating has to fit its length and the other tees on the course,
    which catches women's ratings listed as men's
  - when the yardages by hole belong to other tees, all the ratings are dropped
"""
import json
import pathlib
import statistics
import sys
import time
import urllib.request

HERE = pathlib.Path(__file__).parent
API = 'https://api.opengolfapi.org/v1/courses'
# Their two copies of these cards disagree with each other.
CARD_UNSURE = {
    'gc-1308bde4c6e3': 'Royal Meadows',
    'gc-7f51081780e6': "Smiley's",
}


def fetch(cache: pathlib.Path, og: str, kind: str):
    f = cache / f'{og}.{kind}.json'
    if not f.exists():
        with urllib.request.urlopen(f'{API}/{og}/{kind}', timeout=30) as r:
            f.write_bytes(r.read())
        time.sleep(0.3)
    return json.loads(f.read_text()).get(kind) or []


def card_of(holes, tee_pars):
    holes = sorted(holes, key=lambda h: h['number'])
    pars, hcp = [h['par'] for h in holes], [h['handicap_index'] for h in holes]
    if len(holes) != 18:
        return None, f'{len(holes)} holes listed'
    if sorted(h or 0 for h in hcp) != list(range(1, 19)):
        return None, 'hole handicaps repeat or are missing'
    if any(p not in (3, 4, 5, 6) for p in pars):
        return None, 'a par is missing'
    if tee_pars and sum(pars) not in tee_pars:
        return None, f'pars add up to {sum(pars)}, the card says {sorted(tee_pars)}'
    return {'pars': pars, 'hcp': hcp}, None


def length_gap(t):
    """How far a rating sits from what its length alone would suggest."""
    return t['course_rating'] - t['yardage'] / 220


def tees_of(tees, holes, gender, dropped):
    rated = [t for t in tees if t['gender'] == gender and t['course_rating'] and t['slope'] and t['yardage'] and t['par'] and t['course_rating'] > 50]
    if not rated:
        return []
    by_name = [(t, [(h['yardages'] or {}).get(t['tee_key'].rsplit('-', 1)[0]) for h in holes]) for t in rated]
    compared = [abs(sum(y) - t['yardage']) > 300 for t, y in by_name if y and all(y)]
    if compared and sum(compared) * 2 > len(compared):
        dropped.append(f'{gender} ratings: the lengths belong to other tees')
        return []
    # Compared with the longer half, which is never a mislabelled forward tee.
    longest = sorted(rated, key=lambda t: -t['yardage'])
    usual = statistics.median(length_gap(t) for t in longest[: (len(longest) + 1) // 2])
    out = []
    for t in longest:
        if abs(length_gap(t) - usual) > 2.2 or not 55 <= t['slope'] <= 155:
            dropped.append(f"{t['tee_name']} {t['course_rating']}/{t['slope']} doesn't fit {t['yardage']} yards")
        elif any(x[2] == t['course_rating'] and x[1] - t['yardage'] > 300 for x in out):
            dropped.append(f"{t['tee_name']} repeats a longer tee's rating")
        else:
            out.append([t['tee_name'], t['yardage'], t['course_rating'], t['slope'], t['par']])
    return out


def main(cache: pathlib.Path):
    cache.mkdir(parents=True, exist_ok=True)
    rows = json.loads((HERE.parent / 'public/courses-us.json').read_text())
    names = {r[0]: r[1] for r in rows}
    out = {}
    for cid, og in json.loads((HERE / 'kc_scorecard_ids.json').read_text()).items():
        if cid not in names:
            print(f'{cid}: not in the course list')
            continue
        holes, tees = fetch(cache, og, 'holes'), fetch(cache, og, 'tees')
        dropped = []
        men, women = (tees_of(tees, holes, g, dropped) for g in ('Male', 'Female'))
        card, why = card_of(holes, {t[4] for t in men or women})
        if cid in CARD_UNSURE:
            card, why = None, 'their two copies disagree'
        if why:
            dropped.append(f'no scorecard: {why}')
        entry = {**(card or {}), **({'tees': men} if men else {}), **({'women': women} if women else {})}
        if entry:
            out[cid] = entry
        if dropped:
            print(f'{names[cid]}: ' + '; '.join(dropped))
    lines = ',\n'.join(f'{json.dumps(k)}:{json.dumps(v, separators=(",", ":"))}' for k, v in out.items())
    (HERE.parent / 'public/scorecards-kc.json').write_text(
        '{"source":"OpenGolfAPI, https://opengolfapi.org","license":"Open Database License 1.0, https://opendatacommons.org/licenses/odbl/1-0/",\n'
        f'"courses":{{\n{lines}\n}}}}\n'
    )
    print(f"\n{len(out)} courses: {sum('pars' in v for v in out.values())} with a scorecard, {sum('tees' in v for v in out.values())} with tee ratings")


if __name__ == '__main__':
    main(pathlib.Path(sys.argv[1]))
