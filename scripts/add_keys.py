#!/usr/bin/env python3
"""Kullanım: python3 scripts/add_keys.py keys.json  — {"key": {"de":..,"en":..,"tr":..,"zh":..,"ar":..,"ru":..,"es":..}}
Sözlük dosyalarının sonuna eksiksiz çeviriyle ekler (tüm 7 dil zorunlu)."""
import json, sys
LANGS=["de","en","tr","zh","ar","ru","es"]  # tw (繁體) wird aus zh via OpenCC s2twp abgeleitet
import opencc
_cc=opencc.OpenCC("s2twp")
data=json.load(open(sys.argv[1]))
for l in LANGS+["tw"]:
    p=f"src/i18n/dict/{l}.ts"; s=open(p).read()
    end="} as const;" if l=="de" else "};"
    i=s.rindex(end)
    add="".join(f'  {json.dumps(k)}: {json.dumps(v[l] if l!='tw' else _cc.convert(v['zh']), ensure_ascii=False)},\n' for k,v in data.items() if f'"{k}":' not in s)
    for k,v in data.items():
        assert set(v)>=set(LANGS), (k, set(LANGS)-set(v))
    open(p,"w").write(s[:i]+add+s[i:])
print("added", len(data))
