"""Submit one prepared App Store version for review. Env: BUNDLE, VER. Run only when Boss has asked for that release."""
import json, os, time, urllib.request, urllib.error
import jwt
KEY_ID, ISSUER, P8 = os.environ['ASC_KEY_ID'], os.environ['ASC_ISSUER_ID'], os.environ['ASC_KEY_P8']
BUNDLE, VER = os.environ['BUNDLE'], os.environ['VER']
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
app = api('GET', f'/v1/apps?filter[bundleId]={BUNDLE}')['data'][0]['id']
v = next((x for x in api('GET', f'/v1/apps/{app}/appStoreVersions?filter[platform]=IOS&limit=5')['data'] if x['attributes']['versionString'] == VER), None)
if not v: print('  no version', VER); raise SystemExit(1)
print('  version', VER, v['attributes']['appStoreState'])
if v['attributes']['appStoreState'] != 'PREPARE_FOR_SUBMISSION': raise SystemExit(0)
b = (api('GET', f"/v1/appStoreVersions/{v['id']}/build") or {}).get('data')
if not b: print('  no build attached'); raise SystemExit(1)
subs = [s for s in api('GET', f'/v1/reviewSubmissions?filter[app]={app}&filter[platform]=IOS&limit=10')['data'] if s['attributes']['state'] == 'READY_FOR_REVIEW']
sub = subs[0] if subs else (api('POST', '/v1/reviewSubmissions', {'data': {'type': 'reviewSubmissions', 'attributes': {'platform': 'IOS'},
         'relationships': {'app': {'data': {'type': 'apps', 'id': app}}}}}) or {}).get('data')
if not sub: raise SystemExit(1)
items = api('GET', f"/v1/reviewSubmissions/{sub['id']}/items")['data']
if not any(((it.get('relationships') or {}).get('appStoreVersion') or {}).get('data') for it in items):
    r = api('POST', '/v1/reviewSubmissionItems', {'data': {'type': 'reviewSubmissionItems', 'relationships': {
             'reviewSubmission': {'data': {'type': 'reviewSubmissions', 'id': sub['id']}},
             'appStoreVersion': {'data': {'type': 'appStoreVersions', 'id': v['id']}}}}})
    print('  added version to submission', 'ok' if r else 'FAILED')
    if not r: raise SystemExit(1)
r = api('PATCH', f"/v1/reviewSubmissions/{sub['id']}", {'data': {'type': 'reviewSubmissions', 'id': sub['id'], 'attributes': {'submitted': True}}})
print('  submitted:', r['data']['attributes']['state'] if r else 'FAILED')
time.sleep(4)
print('  version state now', api('GET', f"/v1/appStoreVersions/{v['id']}")['data']['attributes']['appStoreState'])
