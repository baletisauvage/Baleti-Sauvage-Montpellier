from pathlib import Path
from html.parser import HTMLParser
from urllib.parse import urlsplit,unquote
from collections import Counter
import re, json, sys

base=Path(sys.argv[1]).resolve() if len(sys.argv)>1 else Path(__file__).resolve().parents[1]
refs=[]
def add(f,kind,raw,relative_root=None):
    raw=raw.strip()
    if not raw or raw.startswith(('#','data:','javascript:','mailto:','tel:','blob:','//')) or re.search(r'\$\{|\{\{|^\+',raw): return
    u=urlsplit(raw)
    if u.scheme or u.netloc:
        if u.netloc!='baletisauvage.github.io' or not u.path.startswith('/Baleti-Sauvage-Montpellier/'): return
        path=base / unquote(u.path.removeprefix('/Baleti-Sauvage-Montpellier/'))
    elif u.path.startswith('/api/'): return
    elif u.path.startswith('/'): path=base / unquote(u.path.lstrip('/'))
    else: path=(relative_root or f.parent) / unquote(u.path)
    if path.is_dir(): path=path/'index.html'
    refs.append((str(f.relative_to(base)),kind,raw,str(path.resolve().relative_to(base)) if path.resolve().is_relative_to(base) else str(path.resolve()),path.is_file()))
def css(f,s):
    for m in re.finditer(r'''url\(\s*(['"]?)([^)'"]+)\1\s*\)''',s):
        v=m.group(2).strip()
        if not v.startswith(('+','var(')): add(f,'CSS url',v)
class HTML(HTMLParser):
    def __init__(self,f):
        super().__init__(convert_charrefs=True); self.f=f; self.style=False
    def handle_starttag(self,t,attrs):
        a=dict(attrs)
        for k in ('src','href','poster','action','data'):
            if k in a and a[k] and (k!='data' or t=='object'): add(self.f,t+' '+k,a[k])
        if 'srcset' in a and a['srcset'] and not a['srcset'].startswith('data:'):
            for v in a['srcset'].split(','): add(self.f,t+' srcset',v.strip().split()[0])
        if 'style' in a and a['style']: css(self.f,a['style'])
        if t=='meta' and a.get('property') in ('og:image','og:url','twitter:image') and a.get('content'): add(self.f,'meta '+a['property'],a['content'])
        if t=='style': self.style=True
    def handle_endtag(self,t):
        if t=='style': self.style=False
    def handle_data(self,s):
        if self.style: css(self.f,s)
for f in sorted(base.glob('*.html')): HTML(f).feed(f.read_text())
for f in sorted(base.glob('*.css')): css(f,f.read_text())
for f in sorted(base.glob('*.js'))+sorted((base/'worker').glob('*.js'))+sorted((base/'forum').glob('*.js')):
    for m in re.finditer(r'''(?:\bfrom\s+|\bimport\s+|serviceWorker\.register\s*\()(['"])(\.[^'"]+)\1''',f.read_text()): add(f,'JS import/register',m.group(2))
for item in json.loads((base/'manifest.webmanifest').read_text())['icons']: add(base/'manifest.webmanifest','manifest icon',item['src'])
for folder in ('photos','videos','papiers'):
    f=base/folder/(folder+'.json')
    for item in json.loads(f.read_text()):
        if item.get('fichier'): add(f,'manifest fichier',item['fichier'])
for f in [base/'robots.txt',base/'sitemap.xml']:
    for raw in re.findall(r'(?m)^Disallow:\s*(\S+)|<loc>(.*?)</loc>|^Sitemap:\s*(\S+)',f.read_text()):
        add(f,'SEO',next(v for v in raw if v))
print('Refs:',len(refs),'unique targets:',len(set(r[3] for r in refs)))
print('Kinds:',Counter(r[1] for r in refs))
for r in refs:
    if not r[-1]: print('MISSING',*r[:-1],sep=' | ')
targetset={r[3] for r in refs}
print('Assets sans référence HTML/CSS/manifest/import dans ce relevé (pas une liste à supprimer) :')
for f in sorted((base/'assets').glob('*')):
    if f.is_file() and str(f.relative_to(base)) not in targetset: print(f.relative_to(base))

# Contrôles complémentaires des littéraux locaux dans les scripts et HTML.
literal_pattern = re.compile(r"""(['"])((?:(?:\./)?(?:assets|photos|videos|papiers)/[A-Za-z0-9._/-]+\.(?:jpg|jpeg|webp|png|ico|mp4|pdf|json)|(?:\./)?(?:admin[-\w]*|index|forum|messages|prochain-baleti|worker-test|d1-test)\.html(?:\?v=[A-Za-z0-9_-]+)?|(?:\./)?favicon_[A-Za-z0-9_.-]+))\1""",re.I)
before=len(refs)
for f in sorted(base.glob('*.html'))+sorted(base.glob('*.js'))+sorted((base/'worker').glob('*.js')):
    for match in literal_pattern.finditer(f.read_text()):
        # Les trois chemins de worker/config.js sont des chemins GitHub
        # résolus à la racine du dépôt, pas à côté du module JavaScript.
        repo_manifest=(f==base/'worker/config.js' and match.group(2) in
                       ('photos/photos.json','videos/videos.json','papiers/papiers.json'))
        add(f,'manifest GitHub' if repo_manifest else 'littéral local',match.group(2),base if repo_manifest else None)
print('Littéraux locaux complémentaires (recoupements possibles) :',len(refs)-before)
for r in refs[before:]:
    if not r[-1]: print('MISSING',*r[:-1],sep=' | ')
sys.exit(1 if any(not r[-1] for r in refs) else 0)
