"""
Build public/scorecards-kc.json: pars, hole handicaps and tee ratings for the
Kansas City courses.

    python scripts/build_kc_scorecards.py CACHE_DIR

Tee ratings are the USGA's own, copied by hand into kc_usga_ratings.json from
https://ncrdb.usga.org. The USGA doesn't publish holes, so those come from:

  1. kc_cards.json, cards we looked up one at a time (each names its source).
     Pars have to add up to the USGA's par and yards to a USGA tee.
  2. OpenGolfAPI (https://opengolfapi.org), free to use with credit under the
     Open Database License. kc_scorecard_ids.json says which of their courses is
     which of ours. Downloads are kept in CACHE_DIR.

Anything that doesn't match the USGA is left out and printed. Nine-hole courses
are carded as the same nine twice.
"""
import json
import pathlib
import sys
import time
import urllib.request

HERE = pathlib.Path(__file__).parent
API = 'https://api.opengolfapi.org/v1/courses'
# Their two copies of this card disagree with each other.
CARD_UNSURE = {'gc-7f51081780e6': "Smiley's"}


def fetch(cache: pathlib.Path, og: str, kind: str):
    f = cache / f'{og}.{kind}.json'
    if not f.exists():
        with urllib.request.urlopen(f'{API}/{og}/{kind}', timeout=30) as r:
            f.write_bytes(r.read())
        time.sleep(0.3)
    return json.loads(f.read_text()).get(kind) or []


def card_of(holes, usga):
    """Their card, if it is still the course the USGA rated."""
    holes = sorted(holes, key=lambda h: h['number'])
    pars, hcp = [h['par'] for h in holes], [h['handicap_index'] for h in holes]
    if len(holes) != 18:
        return None, f'{len(holes)} holes listed'
    if sorted(h or 0 for h in hcp) != list(range(1, 19)):
        return None, 'hole handicaps repeat or are missing'
    if any(p not in (3, 4, 5, 6) for p in pars):
        return None, 'a par is missing'
    if usga:
        rated = usga['men'] + usga['women']
        official = sorted({t[4] for t in rated})
        if sum(pars) not in official:
            return None, f'pars add up to {sum(pars)}, the USGA says {official}'
        lengths = [sum(h['yardages'].get(k) or 0 for h in holes) for k in holes[0]['yardages'] or {}]
        gaps = [min(abs(t[1] - y) for t in rated) for y in lengths if y > 3000]
        close = sum(g <= 60 for g in gaps) * 2 >= len(gaps) > 0
        # Combo tees the USGA lists separately don't count against two exact ones.
        if not close and sum(g <= 5 for g in gaps) < 2:
            return None, "its lengths don't match the USGA's tees, so it may be an old card"
    return {'pars': pars, 'hcp': hcp}, None


def looked_up(card, usga):
    pars, hcp, yards = card['pars'], card['hcp'], card['yards']
    assert len(pars) == 18 and sorted(hcp) == list(range(1, 19)), card['name']
    assert sum(pars) in {t[4] for t in usga['men']}, card['name']
    if yards:
        length = sum(yards) * (18 // len(yards))
        assert min(abs(t[1] - length) for t in usga['men']) <= 75, card['name']
    return {'pars': pars, 'hcp': hcp}


def main(cache: pathlib.Path):
    cache.mkdir(parents=True, exist_ok=True)

    def read(name):
        return json.loads((HERE / name).read_text())

    names = {r[0]: r[1] for r in json.loads((HERE.parent / 'public/courses-us.json').read_text()) if len(r) > 6}
    ratings, cards, ids = read('kc_usga_ratings.json'), read('kc_cards.json'), read('kc_scorecard_ids.json')
    out = {}
    for cid, name in names.items():
        usga = ratings['courses'].get(cid)
        card, why = None, 'none found'
        if cid in cards:
            card = looked_up(cards[cid], usga)
        elif cid in CARD_UNSURE:
            why = 'their two copies disagree'
        elif cid in ids:
            card, why = card_of(fetch(cache, ids[cid], 'holes'), usga)
        # Eighteen holes only: a nine or a par 3 course is rated on another scale.
        men, women = ([t for t in usga[k] if t[2] > 50] if usga else [] for k in ('men', 'women'))
        entry = {**(card or {}), **({'tees': men} if men else {}), **({'women': women} if women else {})}
        if entry:
            out[cid] = entry
        if not card:
            print(f'{name}: no scorecard, {why}')
        if not men:
            print(f'{name}: no 18-hole USGA rating')
    lines = ',\n'.join(f'{json.dumps(k)}:{json.dumps(v, separators=(",", ":"))}' for k, v in out.items())
    (HERE.parent / 'public/scorecards-kc.json').write_text(
        f'{{"ratings":"{ratings["source"]}, {ratings["copied"]}",\n'
        '"holes":"OpenGolfAPI, https://opengolfapi.org, and courses\' own cards",'
        '"license":"Open Database License 1.0, https://opendatacommons.org/licenses/odbl/1-0/",\n'
        f'"courses":{{\n{lines}\n}}}}\n'
    )
    print(f"\n{len(out)} courses: {sum('pars' in v for v in out.values())} with a scorecard, {sum('tees' in v for v in out.values())} with tee ratings")


if __name__ == '__main__':
    main(pathlib.Path(sys.argv[1]))
