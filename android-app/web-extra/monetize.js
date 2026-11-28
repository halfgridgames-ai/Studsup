// window.Monetize: ads (AdMob) and in-app purchases (Google Play / App Store) for the phone app.
// The game calls these; see SHOP-SPEC.md. On the web, or in a build without the plugins,
// window.Monetize is left undefined so the game hides real-money items and skips ads.
(function () {
  var Cap = window.Capacitor;
  // The app has no @capacitor/core bundle, only the native bridge, which has no registerPlugin():
  // plugins are reached through Capacitor.Plugins (calling registerPlugin threw and left Monetize undefined,
  // so the app had no ads and no paid items).
  if (!Cap || !Cap.isNativePlatform || !Cap.isNativePlatform() || !Cap.Plugins || !Cap.Plugins.AdMob) return;

  // AdMob IDs: the real Studs Up units (Half Grid Games AdMob account), one AdMob app per platform.
  // TEST = true shows test ads everywhere.
  var IDS = {
    android: {
      interstitial: 'ca-app-pub-4390358547833612/1920589232',
      rewarded: 'ca-app-pub-4390358547833612/1321823432'
    },
    ios: {
      interstitial: 'ca-app-pub-4390358547833612/9923715686',
      rewarded: 'ca-app-pub-4390358547833612/6966379851'
    }
  };
  var TEST = false;

  var PRODUCTS = [
    { id: 'coins_1000', consumable: true },
    { id: 'coins_5500', consumable: true },
    { id: 'coins_12000', consumable: true },
    { id: 'coins_30000', consumable: true },
    { id: 'remove_ads', consumable: false },
    { id: 'starter_pack', consumable: false }
  ];
  var MIN_AD_GAP_MS = 3 * 60 * 1000;
  var STATE_KEY = 'studsMonetize';

  var AdMob = Cap.Plugins.AdMob;
  var platform = Cap.getPlatform();
  var ids = IDS[platform] || IDS.android;
  var restoreFns = [];
  var restored = {};
  var store = null;
  var pending = {}; // product id -> {resolve}

  function loadState() {
    try { return JSON.parse(localStorage.getItem(STATE_KEY)) || {}; } catch (e) { return {}; }
  }
  function saveState(s) {
    try { localStorage.setItem(STATE_KEY, JSON.stringify(s)); } catch (e) {}
  }
  function owns(id) {
    if (store) { var p = store.get(id); if (p && p.owned) return true; }
    return !!(loadState().owned || {})[id];
  }
  function markOwned(id) {
    var s = loadState(); s.owned = s.owned || {}; s.owned[id] = true; saveState(s);
  }

  // ---------- Ads ----------
  // privacyOptions: true when Google's consent rules (UK/EU and some US states) need an
  // "Ad privacy choices" button in Settings so players can change their answer.
  var privacyOptions = false;
  // Ads start lazily: a brand-new player sees the consent form (and Apple's tracking prompt) after their first
  // match instead of on top of the splash screen. Players who have finished a match before start them at launch.
  var adsPromise = null;
  function startAds() { if (!adsPromise) { var st = loadState(); if (!st.adsStarted) { st.adsStarted = true; saveState(st); } adsPromise = initAds(); } return adsPromise; }
  async function initAds() {
    try {
      // Family-friendly ads: AdMob serves nothing above a PG (parental guidance) rating.
      await AdMob.initialize({ initializeForTesting: TEST, maxAdContentRating: 'ParentalGuidance' });
      var info = await AdMob.requestConsentInfo();
      if (info.status === 'REQUIRED' && info.isConsentFormAvailable) {
        info = await AdMob.showConsentForm();
      }
      privacyOptions = info.privacyOptionsRequirementStatus === 'REQUIRED';
      // iPhone: Apple's "Allow tracking?" prompt, asked once, after the consent form
      if (platform === 'ios') {
        try {
          var t = await AdMob.trackingAuthorizationStatus();
          if (t.status === 'notDetermined') await AdMob.requestTrackingAuthorization();
        } catch (e) {}
      }
      return info.canRequestAds !== false;
    } catch (e) {
      console.warn('Monetize: ads unavailable', e);
      return false;
    }
  }
  if (loadState().adsStarted || loadState().interstitialCalls) startAds();

  // Ads are loaded ahead of time so they show at once when a match ends or a button is tapped.
  // (Before, an ad was only requested at the moment it was needed, which was slow and rarely happened.)
  var inter = { ready: false, loading: false, tries: 0, timer: 0 };
  var reward = { ready: false, loading: false, tries: 0, timer: 0 };
  function retryLater(slot, fn) {
    // 30 s, 1 min, 2 min, then every 5 min while loads keep failing
    slot.tries++;
    clearTimeout(slot.timer);
    slot.timer = setTimeout(fn, Math.min(5 * 60 * 1000, 30000 * Math.pow(2, slot.tries - 1)));
  }
  function loadInterstitial() {
    if (inter.ready || inter.loading || owns('remove_ads')) return;
    inter.loading = true;
    AdMob.prepareInterstitial({ adId: ids.interstitial, isTesting: TEST, immersiveMode: true }).then(function () {
      inter.loading = false; inter.ready = true; inter.tries = 0;
    }, function (e) {
      inter.loading = false;
      console.warn('Monetize: interstitial did not load', e);
      retryLater(inter, loadInterstitial);
    });
  }
  function loadRewarded() {
    if (reward.ready || reward.loading) return Promise.resolve();
    reward.loading = true;
    return AdMob.prepareRewardVideoAd({ adId: ids.rewarded, isTesting: TEST, immersiveMode: true }).then(function () {
      reward.loading = false; reward.ready = true; reward.tries = 0;
    }, function (e) {
      reward.loading = false;
      console.warn('Monetize: rewarded ad did not load', e);
      retryLater(reward, loadRewarded);
    });
  }
  function preload() {
    startAds().then(function (ok) { if (ok) { loadInterstitial(); loadRewarded(); } });
  }
  if (adsPromise) preload();

  // Waits for the first of several ad events, then removes all of their listeners.
  function firstOf(events) {
    var handles = [];
    var done = false;
    return new Promise(function (resolve) {
      events.forEach(function (ev) {
        AdMob.addListener(ev, function (arg) {
          if (done) return;
          done = true;
          handles.forEach(function (h) { h.remove(); });
          resolve({ event: ev, arg: arg });
        }).then(function (h) { if (done) h.remove(); else handles.push(h); });
      });
    });
  }

  // The game decides WHEN an ad is due (see adDue in index.html); this only enforces Remove Ads,
  // the gap between ads, and shows nothing if no ad has loaded yet (the player is never kept waiting).
  async function showInterstitial() {
    if (owns('remove_ads')) return false;
    var s = loadState();
    if (s.lastAdAt && Date.now() - s.lastAdAt < MIN_AD_GAP_MS) return false;
    if (!(await startAds())) return false;
    if (!inter.ready) { loadInterstitial(); return false; }
    inter.ready = false;
    try {
      var closed = firstOf(['interstitialAdDismissed', 'interstitialAdFailedToShow']);
      await AdMob.showInterstitial();
      var r = await closed;
      if (r.event === 'interstitialAdDismissed') { s = loadState(); s.lastAdAt = Date.now(); saveState(s); }
      return r.event === 'interstitialAdDismissed';
    } catch (e) {
      console.warn('Monetize: interstitial failed', e);
      return false;
    } finally {
      loadInterstitial();
    }
  }

  function rewardedReady() { return reward.ready; }

  async function showRewarded(placement) {
    if (!(await startAds())) return false;
    try {
      // Normally already loaded; if not, load it now (the button shows LOADING meanwhile).
      if (!reward.ready) { await loadRewarded(); if (!reward.ready) return false; }
      reward.ready = false;
      var rewarded = false;
      var h = await AdMob.addListener('onRewardedVideoAdReward', function () { rewarded = true; });
      var closed = firstOf(['onRewardedVideoAdDismissed', 'onRewardedVideoAdFailedToShow']);
      await AdMob.showRewardVideoAd();
      await closed;
      h.remove();
      return rewarded;
    } catch (e) {
      console.warn('Monetize: rewarded ad failed (' + placement + ')', e);
      return false;
    } finally {
      loadRewarded();
    }
  }

  // ---------- Purchases ----------
  var storeReady = new Promise(function (resolve) {
    document.addEventListener('deviceready', async function () {
      try {
        var C = window.CdvPurchase;
        if (!C) return resolve(false);
        store = C.store;
        var plat = platform === 'ios' ? C.Platform.APPLE_APPSTORE : C.Platform.GOOGLE_PLAY;
        store.register(PRODUCTS.map(function (p) {
          return { id: p.id, platform: plat, type: p.consumable ? C.ProductType.CONSUMABLE : C.ProductType.NON_CONSUMABLE };
        }));
        store.when()
          .approved(function (tx) { tx.verify(); })
          .verified(function (receipt) { receipt.finish(); })
          .finished(function (tx) {
            (tx.products || []).forEach(function (p) {
              var cb = pending[p.id];
              if (cb) { delete pending[p.id]; cb({ ok: true, id: p.id }); }
              else if (p.id === 'remove_ads' || p.id === 'starter_pack') restore(p.id);
              if (p.id === 'remove_ads' || p.id === 'starter_pack') markOwned(p.id);
            });
          })
          .productUpdated(function (p) {
            if (p.owned && (p.id === 'remove_ads' || p.id === 'starter_pack')) { markOwned(p.id); restore(p.id); }
          });
        await store.initialize([plat]);
        resolve(true);
      } catch (e) {
        console.warn('Monetize: store unavailable', e);
        resolve(false);
      }
    }, false);
  });

  function restore(id) {
    if (restored[id]) return;
    restored[id] = true;
    restoreFns.forEach(function (fn) { try { fn(id); } catch (e) {} });
  }

  async function products() {
    if (!(await storeReady)) return [];
    return PRODUCTS.map(function (p) {
      var sp = store.get(p.id);
      return sp ? { id: p.id, title: sp.title, price: sp.pricing ? sp.pricing.price : '' } : null;
    }).filter(Boolean);
  }

  async function buy(id) {
    if (!(await storeReady)) return { ok: false, id: id };
    var p = store.get(id);
    var offer = p && p.getOffer();
    if (!offer) return { ok: false, id: id };
    return new Promise(function (resolve) {
      pending[id] = resolve;
      offer.order().then(function (err) {
        if (err) { delete pending[id]; resolve({ ok: false, id: id }); }
      });
    });
  }

  // "Restore purchases" button in the shop (Apple asks for one when an app sells non-consumables).
  // Owned items come back through productUpdated/finished above, which call the game's onRestore.
  async function restorePurchases() {
    if (!(await storeReady)) throw new Error('store unavailable');
    var err = await store.restorePurchases();
    if (err) throw err;
    ['remove_ads', 'starter_pack'].forEach(function (id) {
      var p = store.get(id); if (p && p.owned) { markOwned(id); restore(id); }
    });
  }

  async function showPrivacyOptions() {
    try { await AdMob.showPrivacyOptionsForm(); } catch (e) { console.warn('Monetize: privacy options failed', e); }
  }

  window.Monetize = {
    ready: function () { return storeReady.then(function () {}); },
    startAds: function () { preload(); },
    rewardedReady: rewardedReady,
    privacyOptionsRequired: function () { return privacyOptions; },
    showPrivacyOptions: showPrivacyOptions,
    showInterstitial: showInterstitial,
    showRewarded: showRewarded,
    products: products,
    buy: buy,
    restore: restorePurchases,
    owns: owns,
    onRestore: function (fn) {
      restoreFns.push(fn);
      Object.keys(restored).forEach(function (id) { try { fn(id); } catch (e) {} });
    }
  };
})();
