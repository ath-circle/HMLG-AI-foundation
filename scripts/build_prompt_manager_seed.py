"""Put the Taxonomy Preference + Marketplace Brandvoice sheets of prompt_hints_merged.xlsx into the
field-prompt-manager prototype as seed data (between the SHEET_DATA markers).

    python scripts/build_prompt_manager_seed.py path/to/prompt_hints_merged.xlsx
"""
import json
import re
import sys
from pathlib import Path

import openpyxl

HTML = Path(__file__).resolve().parent.parent / 'prototypes' / 'field-prompt-manager.html'
START, END = '/*@@SHEET_DATA@@*/', '/*@@END_SHEET_DATA@@*/'
MK = {'Wholesale': 'website-wholesale', 'HomeDepot': 'Home Depot'}
VOICE_KEY = {'audience': 'shopper'}


def split(s):
    return [x.strip() for x in (s or '').split(';') if x.strip()]


def features(cell):
    out = {}
    for line in (cell or '').splitlines():
        m = re.match(r'\s*(P\d)\s*:\s*(.*)', line)
        if m:
            out.setdefault(m.group(1), []).extend(split(m.group(2)))
        elif line.strip():
            out.setdefault('P1', []).extend(split(line))
    return out


def main(xlsx):
    wb = openpyxl.load_workbook(xlsx, read_only=True)
    prefs = []
    for r in list(wb['Taxenomy Preference'].iter_rows(values_only=True))[1:]:
        cat, it, feat, kw = (list(r) + [None] * 4)[:4]
        if not cat:
            continue
        prefs.append({
            'cat': None if cat == 'ALL' else cat,
            'it': None if it in (None, 'ALL') else it,
            'features': features(feat),
            'keywords': split(kw),
        })
    voices = {}
    for r in list(wb['Marketplace Brandvoice'].iter_rows(values_only=True))[1:]:
        mk, text = r[0], r[1]
        if not mk:
            continue
        v = {}
        for line in (text or '').splitlines():
            if ':' not in line:
                continue
            k, val = line.split(':', 1)
            k = k.strip().lower()
            k = VOICE_KEY.get(k, k)
            v[k] = val.strip() if k in ('brand', 'goal') else split(val)
        voices[MK.get(mk, mk)] = v
    js = (f'{START}\nconst PREF_SEED = {json.dumps(prefs, ensure_ascii=False)};\n'
          f'const VOICE_SHEET = {json.dumps(voices, ensure_ascii=False)};\n{END}')
    html = HTML.read_text(encoding='utf-8')
    a, b = html.index(START), html.index(END) + len(END)
    HTML.write_text(html[:a] + js + html[b:], encoding='utf-8')
    print(f'{len(prefs)} preference rows, {len(voices)} brand voices -> {HTML.name}')


if __name__ == '__main__':
    main(sys.argv[1])
