"""Marble Mayhem pt-BR + es-MX App Store pages. Env: STEP=status (read-only) or STEP=write.
write: adds/updates the two locales on the EDITABLE app info (name, subtitle) and the EDITABLE version
(description, keywords, promo, what's new, support/marketing URLs). It never submits anything for review."""
import json, os, time, urllib.request, urllib.error
import jwt
KEY_ID, ISSUER, P8 = os.environ['ASC_KEY_ID'], os.environ['ASC_ISSUER_ID'], os.environ['ASC_KEY_P8']
STEP = os.environ.get('STEP', 'status')
EDITABLE = {'PREPARE_FOR_SUBMISSION', 'DEVELOPER_REJECTED', 'REJECTED', 'METADATA_REJECTED', 'INVALID_BINARY'}
HERE = os.path.dirname(os.path.abspath(__file__))
def api(method, path, body=None):
    now = int(time.time())
    t = jwt.encode({'iss': ISSUER, 'iat': now, 'exp': now + 1100, 'aud': 'appstoreconnect-v1'}, P8, algorithm='ES256', headers={'kid': KEY_ID, 'typ': 'JWT'})
    req = urllib.request.Request('https://api.appstoreconnect.apple.com' + path, method=method, data=json.dumps(body).encode() if body is not None else None,
                                 headers={'Authorization': 'Bearer ' + t, 'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(req) as r:
            d = r.read(); return json.loads(d) if d else {}
    except urllib.error.HTTPError as e:
        print('  !', method, path.split('?')[0], e.code, e.read().decode()[:1500]); return None
app = api('GET', '/v1/apps?filter[bundleId]=' + os.environ.get('BUNDLE', 'com.halfgridgames.marblemayhem'))['data'][0]
print('app', app['id'], 'primary', app['attributes'].get('primaryLocale'))
infos = api('GET', f"/v1/apps/{app['id']}/appInfos")['data']
for i in infos:
    print('appInfo', i['id'][:8], i['attributes'].get('appStoreState') or i['attributes'].get('state'))
    for l in api('GET', f"/v1/appInfos/{i['id']}/appInfoLocalizations")['data']:
        a = l['attributes']; print('   ', a['locale'], '|', a.get('name'), '|', a.get('subtitle'), '|', a.get('privacyPolicyUrl'))
vers = api('GET', f"/v1/apps/{app['id']}/appStoreVersions?filter[platform]=IOS&limit=4")['data']
for v in vers:
    print('version', v['attributes']['versionString'], v['attributes']['appStoreState'])
for v in vers[:1]:
    for l in api('GET', f"/v1/appStoreVersions/{v['id']}/appStoreVersionLocalizations")['data']:
        a = l['attributes']
        print('  LOCALE', a['locale']); print('  KEYWORDS', a.get('keywords')); print('  PROMO', a.get('promotionalText'))
        print('  SUPPORT', a.get('supportUrl'), 'MARKETING', a.get('marketingUrl')); print('  WHATSNEW', a.get('whatsNew'))
        print('  DESCRIPTION<<'); print(a.get('description')); print('  >>')
if STEP != 'write': raise SystemExit(0)
T = json.load(open(os.path.join(HERE, os.environ.get('LOCALES', 'mm_locales.json'))))
VER = os.environ['VER']; EN_NOTES = os.environ['EN_NOTES']
ver = next((v for v in vers if v['attributes']['appStoreState'] in EDITABLE), None)
if not ver:
    r = api('POST', '/v1/appStoreVersions', {'data': {'type': 'appStoreVersions', 'attributes': {'platform': 'IOS', 'versionString': VER, 'releaseType': 'AFTER_APPROVAL'},
             'relationships': {'app': {'data': {'type': 'apps', 'id': app['id']}}}}})
    if not r: raise SystemExit(1)
    ver = r['data']; print('  created version', VER)
    infos = api('GET', f"/v1/apps/{app['id']}/appInfos")['data']
info = next((i for i in infos if (i['attributes'].get('appStoreState') or i['attributes'].get('state')) in EDITABLE | {'PREPARE_FOR_SUBMISSION', 'READY_FOR_REVIEW'}), None)
if not info or not ver: print('  no editable app info / version yet - nothing written'); raise SystemExit(1)
have_i = {l['attributes']['locale']: l for l in api('GET', f"/v1/appInfos/{info['id']}/appInfoLocalizations")['data']}
have_v = {l['attributes']['locale']: l for l in api('GET', f"/v1/appStoreVersions/{ver['id']}/appStoreVersionLocalizations")['data']}
en = have_v.get('en-US', {}).get('attributes', {})
for loc, t in T.items():
    ia = {'name': t['name'], 'subtitle': t['subtitle'], 'privacyPolicyUrl': os.environ.get('PRIVACY', 'https://halfgridgames-ai.github.io/marble-mayhem/privacy.html')}
    if loc in have_i: r = api('PATCH', f"/v1/appInfoLocalizations/{have_i[loc]['id']}", {'data': {'type': 'appInfoLocalizations', 'id': have_i[loc]['id'], 'attributes': ia}})
    else: r = api('POST', '/v1/appInfoLocalizations', {'data': {'type': 'appInfoLocalizations', 'attributes': dict(ia, locale=loc), 'relationships': {'appInfo': {'data': {'type': 'appInfos', 'id': info['id']}}}}})
    print(' ', loc, 'name/subtitle', 'ok' if r else 'FAILED')
    have_v = {l['attributes']['locale']: l for l in api('GET', f"/v1/appStoreVersions/{ver['id']}/appStoreVersionLocalizations")['data']}
    va = {'description': t['description'], 'keywords': t['keywords'], 'promotionalText': t['promo'], 'whatsNew': t['whatsNew'],
          'supportUrl': en.get('supportUrl') or 'https://halfgridgames-ai.github.io', 'marketingUrl': en.get('marketingUrl') or 'https://halfgridgames-ai.github.io'}
    if loc in have_v: r = api('PATCH', f"/v1/appStoreVersionLocalizations/{have_v[loc]['id']}", {'data': {'type': 'appStoreVersionLocalizations', 'id': have_v[loc]['id'], 'attributes': va}})
    else: r = api('POST', '/v1/appStoreVersionLocalizations', {'data': {'type': 'appStoreVersionLocalizations', 'attributes': dict(va, locale=loc), 'relationships': {'appStoreVersion': {'data': {'type': 'appStoreVersions', 'id': ver['id']}}}}})
    print(' ', loc, 'page text', 'ok' if r else 'FAILED')
for loc, l in have_v.items():
    if loc == 'en-US':
        r = api('PATCH', f"/v1/appStoreVersionLocalizations/{l['id']}", {'data': {'type': 'appStoreVersionLocalizations', 'id': l['id'], 'attributes': {'whatsNew': EN_NOTES}}})
        print('  en-US whats new', 'ok' if r else 'FAILED')
builds = [b for b in api('GET', f"/v1/builds?filter[app]={app['id']}&filter[preReleaseVersion.version]={VER}&sort=-uploadedDate&limit=4")['data'] if b['attributes']['processingState'] == 'VALID']
if builds:
    b = builds[0]
    if b['attributes'].get('usesNonExemptEncryption') is None:
        api('PATCH', f"/v1/builds/{b['id']}", {'data': {'type': 'builds', 'id': b['id'], 'attributes': {'usesNonExemptEncryption': False}}})
    r = api('PATCH', f"/v1/appStoreVersions/{ver['id']}/relationships/build", {'data': {'type': 'builds', 'id': b['id']}})
    print('  attached build', b['attributes']['version'], 'ok' if r is not None else 'FAILED')
else: print('  no VALID', VER, 'build yet - attach later')
# screenshots: one set per en-US device type (largest iPhone + iPad), files from mm-shots/<locale>/<iphone|ipad>/
import hashlib, glob
SHOTS = os.environ.get('SHOTS_DIR', os.path.join(HERE, 'mm-shots'))
def upload_set(loc_id, dtype, files):
    sets = {s['attributes']['screenshotDisplayType']: s for s in api('GET', f"/v1/appStoreVersionLocalizations/{loc_id}/appScreenshotSets")['data']}
    s = sets.get(dtype)
    if s:
        have = api('GET', f"/v1/appScreenshotSets/{s['id']}/appScreenshots")['data']
        if len(have) >= len(files): print('   ', dtype, 'already has', len(have)); return
        for h in have: api('DELETE', f"/v1/appScreenshots/{h['id']}")
    else:
        s = api('POST', '/v1/appScreenshotSets', {'data': {'type': 'appScreenshotSets', 'attributes': {'screenshotDisplayType': dtype},
                 'relationships': {'appStoreVersionLocalization': {'data': {'type': 'appStoreVersionLocalizations', 'id': loc_id}}}}})['data']
    for f in files:
        data = open(f, 'rb').read()
        r = api('POST', '/v1/appScreenshots', {'data': {'type': 'appScreenshots', 'attributes': {'fileName': os.path.basename(f), 'fileSize': len(data)},
                 'relationships': {'appScreenshotSet': {'data': {'type': 'appScreenshotSets', 'id': s['id']}}}}})
        if not r: print('    reserve FAILED', f); continue
        sid = r['data']['id']
        for op in r['data']['attributes']['uploadOperations']:
            req = urllib.request.Request(op['url'], method=op['method'], data=data[op['offset']:op['offset'] + op['length']],
                                         headers={h['name']: h['value'] for h in op.get('requestHeaders', [])})
            urllib.request.urlopen(req).read()
        r = api('PATCH', f"/v1/appScreenshots/{sid}", {'data': {'type': 'appScreenshots', 'id': sid, 'attributes': {'uploaded': True, 'sourceFileChecksum': hashlib.md5(data).hexdigest()}}})
        print('   ', dtype, os.path.basename(f), 'ok' if r else 'FAILED')
have_v = {l['attributes']['locale']: l for l in api('GET', f"/v1/appStoreVersions/{ver['id']}/appStoreVersionLocalizations")['data']}
en_types = [s['attributes']['screenshotDisplayType'] for s in api('GET', f"/v1/appStoreVersionLocalizations/{have_v['en-US']['id']}/appScreenshotSets")['data']]
print('  en-US screenshot types', en_types)
iph = sorted([t for t in en_types if t.startswith('APP_IPHONE')], key=lambda t: ('67' not in t, '69' not in t))[:1]
ipd = [t for t in en_types if t.startswith('APP_IPAD_PRO_3GEN_129') or t == 'APP_IPAD_PRO_129'][:1]
for loc in T:
    if loc not in have_v: continue
    print('  screenshots', loc)
    for dtype, kind in [(t, 'iphone') for t in iph] + [(t, 'ipad') for t in ipd]:
        upload_set(have_v[loc]['id'], dtype, sorted(glob.glob(os.path.join(SHOTS, loc, kind, '*.jpg'))))
