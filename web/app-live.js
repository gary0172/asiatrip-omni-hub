/* =============================================================================
 * AsiaTrip Omni Hub — 即時機票模組（僅 Android App）
 * 資料來源：SerpApi（Google 機票），金鑰存在手機端，由原生程式發出請求。
 *
 * - 有金鑰：機票頁改為真實航班時刻、班號與票價；可查回程、比較各訂票網站價格
 * - 無金鑰 / 網頁版：保留原本的示意資料，並清楚標示「非真實資料」
 * - 為節省每月查詢額度：只有按「🔍 立即比價」才會查詢，結果在手機快取 3 小時
 * ============================================================================= */
(function () {
  'use strict';

  var B = window.AndroidBridge;
  var hasBridge = !!(B && B.hasFlightKey);
  var CACHE_PREFIX = 'asiatrip-live-v1:';
  var CACHE_TTL = 3 * 60 * 60 * 1000;
  var CACHE_MAX = 25;
  var CLASS_MAP = { ECONOMY: '1', PREMIUM: '2', BUSINESS: '3' };
  var SIGNUP_URL = 'https://serpapi.com/users/sign_up';
  var AGENCIES = [
    { name: '易遊網', icon: '🟠', url: 'https://flight.eztravel.com.tw/' },
    { name: '雄獅旅遊', icon: '🔴', url: 'https://flight.liontravel.com/' },
    { name: '可樂旅遊', icon: '🟣', url: 'https://www.colatour.com.tw/' },
    { name: '燦星旅遊', icon: '⭐', url: 'https://www.startravel.com.tw/' },
    { name: 'Trip.com', icon: '🔷', url: 'https://tw.trip.com/flights/' }
  ];

  var live = {
    mem: {},          // queryKey -> data
    loading: {},      // queryKey -> Promise
    errors: {},       // queryKey -> message
    expanded: {},     // flightId -> { kind, status, data, msg }
    byId: {}          // flightId -> normalized flight
  };

  function liveEnabled() {
    try { return hasBridge && B.hasFlightKey(); } catch (e) { return false; }
  }

  function placesEnabled() {
    try { return hasBridge && !!B.hasPlacesKey && B.hasPlacesKey(); } catch (e) { return false; }
  }

  function aiConfig() {
    try { return hasBridge && B.aiGetConfig ? JSON.parse(B.aiGetConfig()) || {} : {}; } catch (e) { return {}; }
  }

  function aiEnabled() {
    return !!aiConfig().enabled;
  }

  /** 呼叫本地 AI，回傳文字（去掉推理模型的 <think> 區塊）。 */
  function aiChat(messages, maxTokens) {
    return callNative('aiChat', [JSON.stringify(messages), maxTokens]).catch(function (e) {
      throw new Error(/CERT_UNTRUSTED/.test(e.message) ? '本地 AI 憑證不受信任，請到「⚙️ 設定」重新確認' : e.message);
    }).then(function (body) {
      var d = JSON.parse(body);
      var m = d.choices && d.choices[0] && d.choices[0].message;
      var text = m ? (m.content || '') : '';
      return String(text).replace(/<think>[\s\S]*?<\/think>/g, '').replace(/^[\s\S]*<\/think>/, '').trim();
    });
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function uniq(arr) {
    return arr.filter(function (v, i) { return v && arr.indexOf(v) === i; });
  }

  // ---------------------------------------------------------------- 原生呼叫
  var reqSeq = 0;
  var pending = {};
  window.__flightApiCallback = function (id, ok, body) {
    var p = pending[id];
    if (!p) return;
    delete pending[id];
    if (ok) p.resolve(body); else p.reject(new Error(body));
  };

  function callNative(method, args) {
    return new Promise(function (resolve, reject) {
      var id = 'r' + (++reqSeq);
      pending[id] = { resolve: resolve, reject: reject };
      try {
        B[method].apply(B, [id].concat(args || []));
      } catch (e) {
        delete pending[id];
        reject(e);
      }
    });
  }

  function friendlyError(msg) {
    msg = String(msg || '');
    if (/invalid api key/i.test(msg)) return 'SerpApi 金鑰無效，請到「⚙️ 設定」重新輸入';
    if (/api key not valid|API_KEY_INVALID/i.test(msg)) return 'Google API 金鑰無效，請到「⚙️ 設定」重新輸入';
    if (/RESOURCE_EXHAUSTED|quota/i.test(msg)) return '已達 Google API 配額上限，請明天再試或調整配額';
    if (/blocked|has not been used|PERMISSION_DENIED|not authorized/i.test(msg)) return 'Google 金鑰沒有權限：請確認已啟用 Places API (New) 及 Android 限制設定';
    if (/run out of searches|plan.*limit|searches.*left/i.test(msg)) return '本月 SerpApi 查詢次數已用完';
    if (/timed? ?out|failed to connect|unable to resolve|network/i.test(msg)) return '網路連線失敗，請稍後再試';
    return msg || '查詢失敗';
  }

  // ---------------------------------------------------------------- 快取
  function cacheGet(key) {
    var hit = live.mem[key];
    if (hit && Date.now() - hit.__fetchedAt < CACHE_TTL) return hit;
    try {
      var raw = localStorage.getItem(CACHE_PREFIX + key);
      if (!raw) return null;
      var data = JSON.parse(raw);
      if (Date.now() - data.__fetchedAt < CACHE_TTL) {
        live.mem[key] = data;
        return data;
      }
      localStorage.removeItem(CACHE_PREFIX + key);
    } catch (e) { }
    return null;
  }

  function cacheSet(key, data) {
    live.mem[key] = data;
    try {
      var entries = [];
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (k && k.indexOf(CACHE_PREFIX) === 0) {
          var t = 0;
          try { t = JSON.parse(localStorage.getItem(k)).__fetchedAt || 0; } catch (e) { }
          entries.push({ k: k, t: t });
        }
      }
      entries.sort(function (a, b) { return a.t - b.t; });
      while (entries.length >= CACHE_MAX) localStorage.removeItem(entries.shift().k);
      localStorage.setItem(CACHE_PREFIX + key, JSON.stringify(data));
    } catch (e) { }
  }

  function cacheDrop(key) {
    delete live.mem[key];
    try { localStorage.removeItem(CACHE_PREFIX + key); } catch (e) { }
  }

  /** 查詢（有快取就不花額度）。 */
  function apiSearch(params, force) {
    var key = JSON.stringify(params);
    if (force) cacheDrop(key);
    var cached = cacheGet(key);
    if (cached) return Promise.resolve(cached);
    if (live.loading[key]) return live.loading[key];
    delete live.errors[key];
    var p = callNative(params.kind === 'places' ? 'placesSearch' : 'flightSearch', [key]).then(function (body) {
      var data = JSON.parse(body);
      if (data.error) {
        if (/hasn't returned any results|no results/i.test(data.error)) {
          data = { best_flights: [], other_flights: [], __empty: true };
        } else {
          throw new Error(data.error);
        }
      }
      data.__fetchedAt = Date.now();
      cacheSet(key, data);
      return data;
    }).catch(function (e) {
      live.errors[key] = friendlyError(e.message);
      throw e;
    }).then(function (d) {
      delete live.loading[key];
      return d;
    }, function (e) {
      delete live.loading[key];
      throw e;
    });
    live.loading[key] = p;
    return p;
  }

  // ---------------------------------------------------------------- 查詢參數
  function form() {
    return {
      from: document.getElementById('flight-from').value,
      to: document.getElementById('flight-to').value,
      depart: document.getElementById('flight-depart-date').value,
      ret: document.getElementById('flight-return-date').value,
      cabin: document.getElementById('flight-cabin').value,
      sort: document.getElementById('flight-sort').value
    };
  }

  function baseParams(f) {
    return { currency: 'TWD', hl: 'zh-TW', gl: 'tw', adults: '1', travel_class: CLASS_MAP[f.cabin] || '1' };
  }

  function rtParams(f) {
    var p = baseParams(f);
    p.type = '1';
    p.departure_id = f.from;
    p.arrival_id = f.to;
    p.outbound_date = f.depart;
    p.return_date = f.ret;
    return p;
  }

  function owParams(f, dir) {
    var p = baseParams(f);
    p.type = '2';
    p.departure_id = dir === 'OUTBOUND' ? f.from : f.to;
    p.arrival_id = dir === 'OUTBOUND' ? f.to : f.from;
    p.outbound_date = dir === 'OUTBOUND' ? f.depart : f.ret;
    return p;
  }

  function googleFlightsUrl(p) {
    var q = p.type === '1'
      ? 'Flights from ' + p.departure_id + ' to ' + p.arrival_id + ' on ' + p.outbound_date + ' through ' + p.return_date
      : 'One way flights from ' + p.departure_id + ' to ' + p.arrival_id + ' on ' + p.outbound_date;
    return 'https://www.google.com/travel/flights?hl=zh-TW&curr=TWD&q=' + encodeURIComponent(q);
  }

  // ---------------------------------------------------------------- 資料整理
  function normalize(item, idx, isBest, tag, params) {
    var legs = item.flights || [];
    if (!legs.length) return null;
    var first = legs[0];
    var last = legs[legs.length - 1];
    var dep = (first.departure_airport && first.departure_airport.time) || '';
    var arr = (last.arrival_airport && last.arrival_airport.time) || '';
    var fnos = uniq(legs.map(function (l) { return (l.flight_number || '').trim(); }));
    var code = fnos.length ? fnos[0].split(' ')[0].toUpperCase() : '';
    var depDate = dep.slice(0, 10);
    var arrDate = arr.slice(0, 10);
    var dayDiff = 0;
    if (depDate && arrDate) dayDiff = Math.round((new Date(arrDate) - new Date(depDate)) / 86400000);
    var id = ('lv-' + tag + '-' + fnos.join('_') + '-' + dep).replace(/[^A-Za-z0-9_-]/g, '');

    return {
      id: id,
      tag: tag,
      params: params,
      code: code,
      al: (typeof AIRLINES !== 'undefined' && AIRLINES[code]) || null,
      airlineName: uniq(legs.map(function (l) { return l.airline; })).join(' + '),
      logo: item.airline_logo || first.airline_logo || '',
      flightNo: fnos.join(' / '),
      depDate: depDate,
      departTime: dep.slice(11, 16),
      arriveTime: arr.slice(11, 16),
      dayDiff: dayDiff,
      fromId: first.departure_airport ? first.departure_airport.id : '',
      toId: last.arrival_airport ? last.arrival_airport.id : '',
      durationMin: item.total_duration || legs.reduce(function (s, l) { return s + (l.duration || 0); }, 0),
      stops: legs.length - 1,
      via: (item.layovers || []).map(function (l) { return l.id || l.name; }),
      price: typeof item.price === 'number' ? item.price : null,
      isBest: isBest,
      departureToken: item.departure_token || '',
      bookingToken: item.booking_token || '',
      notes: uniq([].concat(first.extensions || []).concat(item.extensions || [])).slice(0, 3)
    };
  }

  function flightsFrom(data, tag, params) {
    var list = [];
    (data.best_flights || []).forEach(function (it, i) {
      var f = normalize(it, i, true, tag, params);
      if (f) list.push(f);
    });
    (data.other_flights || []).forEach(function (it, i) {
      var f = normalize(it, i + 100, false, tag, params);
      if (f) list.push(f);
    });
    var seen = {};
    return list.filter(function (f) {
      if (seen[f.id]) return false;
      seen[f.id] = true;
      return true;
    });
  }

  function filterAndSort(list, sortBy) {
    var out = list.filter(function (f) {
      if (state.natFilter !== 'ALL' && !(f.al && f.al.nat === state.natFilter)) return false;
      if (state.typeFilter !== 'ALL' && !(f.al && f.al.type === state.typeFilter)) return false;
      return true;
    });
    var priceOf = function (f) { return f.price == null ? Infinity : f.price; };
    out.sort(function (a, b) {
      if (sortBy === 'duration') return a.durationMin - b.durationMin;
      if (sortBy === 'depart') return a.departTime.localeCompare(b.departTime);
      if (sortBy === 'airline') return a.airlineName.localeCompare(b.airlineName, 'zh-Hant');
      return priceOf(a) - priceOf(b);
    });
    return out;
  }

  function parseBooking(data) {
    var opts = (data.booking_options || []).map(function (o) {
      if (o.together) {
        var t = o.together;
        return {
          name: t.book_with || '訂票網站', price: t.price, airline: !!t.airline,
          title: t.option_title || '', req: t.booking_request || null, phone: t.booking_phone || ''
        };
      }
      if (o.separate_tickets && (o.departing || o.returning)) {
        var d = o.departing || {}, r = o.returning || {};
        return {
          name: (d.book_with || '?') + ' ＋ ' + (r.book_with || '?'),
          price: (d.price || 0) + (r.price || 0), airline: false, separate: true,
          title: '去回程分開購買', req: d.booking_request || null, req2: r.booking_request || null
        };
      }
      return null;
    }).filter(function (o) { return o && typeof o.price === 'number'; });
    opts.sort(function (a, b) { return a.price - b.price; });
    return opts;
  }

  // ---------------------------------------------------------------- 卡片
  function stopsText(f) {
    if (f.stops === 0) return '直飛';
    return '轉機 ' + f.stops + ' 次' + (f.via.length ? '（經 ' + esc(f.via.join('、')) + '）' : '');
  }

  function logoHTML(f, size) {
    if (f.logo) {
      return '<img src="' + esc(f.logo) + '" alt="" class="' + size + ' rounded-md bg-white object-contain p-0.5 shrink-0" loading="lazy" />';
    }
    return '<span class="px-2 py-0.5 rounded-lg text-xs font-extrabold text-white bg-slate-600">' + esc(f.code) + '</span>';
  }

  function badges(f, minPrice) {
    var h = '';
    if (f.al) {
      h += '<span class="text-[0.6875rem] font-bold px-2 py-0.5 rounded-full border ' + (NAT_BADGE_STYLE[f.al.nat] || '') + '">' + f.al.natLabel + '</span>';
      h += '<span class="text-[0.6875rem] font-bold px-2 py-0.5 rounded-full t-subtle border t-text-secondary">' + f.al.typeLabel + '</span>';
    }
    if (f.isBest) h += '<span class="text-[0.6875rem] font-bold px-2 py-0.5 rounded-full t-accent-soft border">⭐ Google 推薦</span>';
    if (f.price != null && f.price === minPrice) h += '<span class="text-[0.6875rem] font-extrabold px-2.5 py-0.5 rounded-full t-emerald-soft border">🔥 最低價</span>';
    return h;
  }

  function isSaved(id) {
    return state.watchlist.flights.some(function (x) { return x.id === id; });
  }

  function cardHTML(f, minPrice, priceLabel) {
    live.byId[f.id] = f;
    var saved = isSaved(f.id);
    var exp = live.expanded[f.id];
    var plus = f.dayDiff > 0 ? '<sup class="text-[0.625rem] text-rose-500 font-bold ml-0.5">+' + f.dayDiff + '</sup>' : '';
    var btn = 'px-3.5 py-2 rounded-xl text-xs font-bold transition flex items-center justify-center gap-1.5 cursor-pointer ';

    var actions = '';
    actions += '<button onclick="__live.toggleSave(\'' + f.id + '\')" class="' + btn +
      (saved ? 'bg-amber-500/20 text-amber-500 border border-amber-500/40' : 't-subtle border t-text-secondary') + '">' +
      (saved ? '⭐ 已加入預算' : '⭐ 加入收藏') + '</button>';
    if (f.departureToken) {
      actions += '<button onclick="__live.expand(\'' + f.id + '\',\'returns\')" class="' + btn + 'bg-teal-600 text-white">🛬 選擇回程並比價</button>';
    }
    if (f.bookingToken) {
      actions += '<button onclick="__live.expand(\'' + f.id + '\',\'booking\')" class="' + btn + 'bg-indigo-600 text-white">💰 比較訂票網站價格</button>';
    }
    if (f.al && f.al.url) {
      actions += '<a href="' + esc(f.al.url) + '" target="_blank" rel="noopener noreferrer" class="' + btn + 't-subtle border t-text-secondary">航空官網 ↗</a>';
    }

    return '' +
      '<div class="t-card rounded-3xl border p-5 space-y-4">' +
        '<div class="flex flex-col lg:flex-row lg:items-center justify-between gap-5">' +
          '<div class="flex-1 min-w-0 space-y-3">' +
            '<div class="flex flex-wrap items-center gap-2">' + logoHTML(f, 'w-7 h-7') +
              '<span class="text-sm font-extrabold t-text-primary">' + esc(f.airlineName) + '</span>' +
              '<span class="text-xs font-semibold t-text-muted">' + esc(f.flightNo) + '</span>' + badges(f, minPrice) +
            '</div>' +
            '<div class="flex items-center gap-4 sm:gap-6">' +
              '<div><div class="text-xl sm:text-2xl font-extrabold t-text-primary">' + esc(f.departTime) + '</div>' +
                '<div class="text-xs font-bold t-text-muted">' + esc(f.fromId) + '</div></div>' +
              '<div class="flex-1 flex flex-col items-center max-w-[12rem]">' +
                '<span class="text-[0.6875rem] font-semibold t-text-muted mb-1 text-center">' + formatDuration(f.durationMin) + ' · ' + stopsText(f) + '</span>' +
                '<div class="w-full flex items-center gap-1"><div class="w-2 h-2 rounded-full bg-indigo-500"></div>' +
                  '<div class="flex-1 h-0.5 t-subtle relative"><span class="absolute left-1/2 -translate-x-1/2 -top-2.5 text-xs">✈️</span></div>' +
                  '<div class="w-2 h-2 rounded-full bg-teal-500"></div></div>' +
                '<span class="text-[0.625rem] t-text-muted mt-1">' + esc(formatShortDate(f.depDate)) + '</span>' +
              '</div>' +
              '<div class="text-right"><div class="text-xl sm:text-2xl font-extrabold t-text-primary">' + esc(f.arriveTime) + plus + '</div>' +
                '<div class="text-xs font-bold t-text-muted">' + esc(f.toId) + '</div></div>' +
            '</div>' +
            (f.notes.length ? '<div class="text-xs font-medium t-text-secondary">ℹ️ ' + esc(f.notes.join(' · ')) + '</div>' : '') +
            (f.al ? '<div class="text-xs font-medium t-text-secondary">🧳 ' + esc(f.al.baggage) + '（參考）</div>' : '') +
          '</div>' +
          '<div class="lg:w-60 lg:border-l t-border lg:pl-5 flex flex-col items-stretch lg:items-end gap-3 pt-3 lg:pt-0 border-t lg:border-t-0 shrink-0">' +
            '<div class="text-left lg:text-right">' +
              '<div class="text-[0.6875rem] font-semibold t-text-muted">' + priceLabel + '</div>' +
              '<div class="text-2xl font-extrabold text-indigo-500">' + (f.price != null ? formatTWD(f.price) : '價格請洽訂票網站') + '</div>' +
            '</div>' +
            '<div class="grid grid-cols-2 lg:grid-cols-1 gap-2 w-full">' + actions + '</div>' +
          '</div>' +
        '</div>' +
        (exp ? expansionHTML(f, exp) : '') +
      '</div>';
  }

  function spinner(text) {
    return '<div class="flex items-center gap-2 text-xs font-bold t-text-muted py-3">' +
      '<span class="inline-block w-4 h-4 border-2 border-indigo-500 border-t-transparent rounded-full animate-spin"></span>' +
      esc(text) + '</div>';
  }

  function expansionHTML(f, exp) {
    var head = '<div class="flex items-center justify-between gap-2"><h4 class="text-sm font-extrabold t-text-primary">' +
      (exp.kind === 'returns' ? '🛬 選擇回程航班（價格為來回總價）' : '💰 訂票網站價格排行') +
      '</h4><button onclick="__live.collapse(\'' + f.id + '\')" class="text-xs font-bold t-text-muted px-2 py-1">收合 ✕</button></div>';
    var body;
    if (exp.status === 'loading') body = spinner(exp.kind === 'returns' ? '正在查詢回程航班…' : '正在查詢各訂票網站價格…');
    else if (exp.status === 'error') body = '<p class="text-xs font-bold text-rose-500 py-2">⚠️ ' + esc(exp.msg) + '</p>';
    else if (exp.kind === 'returns') body = returnsHTML(f, exp.data);
    else body = bookingHTML(exp.data, f.params);
    return '<div class="pt-4 border-t t-border space-y-3">' + head + body + '</div>';
  }

  function returnsHTML(outbound, data) {
    var list = flightsFrom(data, 'ret', outbound.params);
    if (!list.length) return '<p class="text-xs t-text-muted py-2">找不到回程航班，請改用單程模式查詢。</p>';
    list.sort(function (a, b) { return (a.price == null ? Infinity : a.price) - (b.price == null ? Infinity : b.price); });
    return '<div class="space-y-2">' + list.map(function (r) {
      live.byId[r.id] = r;
      r.outbound = outbound;
      var exp = live.expanded[r.id];
      var plus = r.dayDiff > 0 ? '<sup class="text-rose-500 font-bold">+' + r.dayDiff + '</sup>' : '';
      return '<div class="rounded-2xl t-subtle border p-3 space-y-2">' +
        '<div class="flex flex-wrap items-center justify-between gap-2">' +
          '<div class="flex items-center gap-2 min-w-0">' + logoHTML(r, 'w-6 h-6') +
            '<div class="min-w-0"><div class="text-sm font-extrabold t-text-primary truncate">' + esc(r.departTime) + ' → ' + esc(r.arriveTime) + plus +
            ' <span class="text-xs font-semibold t-text-muted">' + esc(r.airlineName) + ' ' + esc(r.flightNo) + '</span></div>' +
            '<div class="text-[0.6875rem] t-text-muted">' + formatDuration(r.durationMin) + ' · ' + stopsText(r) + '</div></div>' +
          '</div>' +
          '<div class="flex items-center gap-2 ml-auto">' +
            '<span class="text-base font-extrabold text-indigo-500">' + (r.price != null ? formatTWD(r.price) : '—') + '</span>' +
            (r.bookingToken ? '<button onclick="__live.expand(\'' + r.id + '\',\'booking\')" class="px-3 py-1.5 rounded-xl text-xs font-bold bg-indigo-600 text-white">💰 比價</button>' : '') +
          '</div>' +
        '</div>' +
        (exp ? expansionHTML(r, exp) : '') +
      '</div>';
    }).join('') + '</div>';
  }

  function bookingHTML(data, params) {
    var opts = parseBooking(data);
    var html = '';
    if (!opts.length) {
      html += '<p class="text-xs t-text-muted py-1">Google 機票未提供此航班的訂票網站報價。</p>';
    } else {
      var min = opts[0].price;
      html += '<ol class="space-y-2">' + opts.map(function (o, i) {
        var idx = live.bookingSeq++;
        live.bookingOpts[idx] = { o: o, params: params };
        var diff = o.price - min;
        return '<li class="flex items-center justify-between gap-3 rounded-2xl t-subtle border px-3 py-2.5">' +
          '<div class="flex items-center gap-2 min-w-0">' +
            '<span class="w-6 h-6 rounded-full flex items-center justify-center text-[0.6875rem] font-extrabold shrink-0 ' +
              (i === 0 ? 'bg-emerald-500 text-white' : 't-card border t-text-secondary') + '">' + (i + 1) + '</span>' +
            '<div class="min-w-0"><div class="text-sm font-extrabold t-text-primary truncate">' + esc(o.name) +
              (o.airline ? ' <span class="text-[0.625rem] font-bold px-1.5 py-0.5 rounded-full t-accent-soft border align-middle">航空官網</span>' : '') +
              (i === 0 ? ' <span class="text-[0.625rem] font-bold px-1.5 py-0.5 rounded-full t-emerald-soft border align-middle">🏆 最低價</span>' : '') +
            '</div>' +
            (o.title || o.phone ? '<div class="text-[0.6875rem] t-text-muted truncate">' + esc(o.title || ('電話訂購 ' + o.phone)) + '</div>' : '') +
            '</div>' +
          '</div>' +
          '<div class="flex items-center gap-2 shrink-0">' +
            '<div class="text-right"><div class="text-sm font-extrabold text-indigo-500">' + formatTWD(o.price) + '</div>' +
              (diff > 0 ? '<div class="text-[0.625rem] font-bold text-rose-500">+' + Math.round(diff).toLocaleString('zh-TW') + '</div>' : '') +
            '</div>' +
            (o.separate
              ? '<button onclick="__live.book(' + idx + ',1)" class="px-2.5 py-1.5 rounded-xl text-xs font-bold bg-indigo-600 text-white">去程 ↗</button>' +
                '<button onclick="__live.book(' + idx + ',2)" class="px-2.5 py-1.5 rounded-xl text-xs font-bold bg-teal-600 text-white">回程 ↗</button>'
              : '<button onclick="__live.book(' + idx + ',1)" class="px-3 py-1.5 rounded-xl text-xs font-bold bg-indigo-600 text-white">前往 ↗</button>') +
          '</div>' +
        '</li>';
      }).join('') + '</ol>';
    }
    html += '<div class="space-y-1.5 pt-1">' +
      '<p class="text-[0.6875rem] font-bold t-text-muted">🇹🇼 台灣旅行社（Google 機票未提供報價，點擊前往自行查詢）</p>' +
      '<div class="flex flex-wrap gap-2">' + AGENCIES.map(function (a) {
        return '<a href="' + a.url + '" target="_blank" rel="noopener noreferrer" class="px-3 py-1.5 rounded-xl text-xs font-bold t-card border t-text-secondary">' +
          a.icon + ' ' + a.name + ' ↗</a>';
      }).join('') + '</div></div>';
    return html;
  }

  // ---------------------------------------------------------------- 互動
  live.bookingSeq = 0;
  live.bookingOpts = {};

  var api = {
    toggleSave: function (id) {
      var idx = state.watchlist.flights.findIndex(function (x) { return x.id === id; });
      var f = live.byId[id];
      if (idx >= 0) {
        var removed = state.watchlist.flights.splice(idx, 1)[0];
        showToast('已從收藏移除 ' + removed.airlineName + ' ' + removed.flightNo);
      } else if (f) {
        var p = f.params;
        var isRt = p.type === '1';
        state.watchlist.flights.push({
          id: f.id,
          route: p.departure_id + (isRt ? ' ⇄ ' : ' → ') + p.arrival_id + ' (' + formatShortDate(f.depDate) + ')',
          airlineName: f.airlineName,
          flightNo: f.flightNo,
          price: f.price || 0,
          timeStr: f.departTime + '-' + f.arriveTime,
          tripType: isRt ? 'ROUNDTRIP' : (f.tag === 'in' ? 'ONEWAY_IN' : 'ONEWAY_OUT'),
          tripLabel: isRt ? '來回機票' : (f.tag === 'in' ? '單程回程' : '單程去程')
        });
        showToast('已將 ' + f.airlineName + ' ' + f.flightNo + ' 加入預算');
      }
      updateBadges();
      renderFlights();
      if (state.activeTab === 'budget') renderWatchlistAndBudget();
    },

    expand: function (id, kind) {
      var f = live.byId[id];
      if (!f) return;
      var cur = live.expanded[id];
      if (cur && cur.kind === kind && cur.status !== 'error') { delete live.expanded[id]; renderFlights(); return; }
      var params = Object.assign({}, f.params);
      if (kind === 'returns') {
        params.departure_token = f.departureToken;
      } else {
        params = { currency: 'TWD', hl: 'zh-TW', gl: 'tw', booking_token: f.bookingToken,
                   departure_id: f.params.departure_id, arrival_id: f.params.arrival_id,
                   outbound_date: f.params.outbound_date, type: f.params.type };
        if (f.params.return_date) params.return_date = f.params.return_date;
      }
      var exp = { kind: kind, status: 'loading' };
      live.expanded[id] = exp;
      renderFlights();
      apiSearch(params).then(function (data) {
        exp.status = 'done';
        exp.data = data;
      }).catch(function (e) {
        exp.status = 'error';
        exp.msg = friendlyError(e.message);
      }).then(function () { if (live.expanded[id] === exp) renderFlights(); });
    },

    collapse: function (id) {
      delete live.expanded[id];
      renderFlights();
    },

    book: function (idx, which) {
      var entry = live.bookingOpts[idx];
      if (!entry) return;
      var req = which === 2 ? entry.o.req2 : entry.o.req;
      var fallback = googleFlightsUrl(entry.params);
      showToast('正在開啟 ' + entry.o.name + '…');
      B.openBooking(req && req.url ? req.url : '', req && req.post_data ? req.post_data : '', fallback);
    },

    search: function (force) {
      var f = form();
      if (state.tripMode === 'roundtrip' && f.ret <= f.depart) {
        showToast('回程日期需晚於去程日期');
        return;
      }
      var jobs = [];
      if (state.tripMode === 'roundtrip') {
        jobs.push(rtParams(f));
      } else {
        if (state.onewayView !== 'INBOUND') jobs.push(owParams(f, 'OUTBOUND'));
        if (state.onewayView !== 'OUTBOUND') jobs.push(owParams(f, 'INBOUND'));
      }
      live.expanded = {};
      var fresh = jobs.filter(function (p) { return force || !cacheGet(JSON.stringify(p)); }).length;
      var all = jobs.map(function (p) { return apiSearch(p, force).catch(function () { return null; }); });
      renderPriceTrendChart();
      renderFlights();
      Promise.all(all).then(function (res) {
        renderPriceTrendChart();
        renderFlights();
        if (res.every(function (r) { return r; })) {
          showToast(fresh ? '已取得 Google 機票即時航班 ✈️' : '已顯示 3 小時內的查詢結果（未使用額度）');
        }
        refreshQuota();
      });
    },

    goSettings: function () { switchTab('settings'); },

    googleUrl: function () {
      var f = form();
      return googleFlightsUrl(state.tripMode === 'roundtrip' ? rtParams(f) : owParams(f, 'OUTBOUND'));
    }
  };
  window.__live = api;

  // ---------------------------------------------------------------- 機票列表
  function promptCard(text) {
    return '<div class="t-card rounded-3xl border p-8 text-center space-y-3">' +
      '<div class="text-4xl">🔍</div>' +
      '<p class="font-bold t-text-primary">' + text + '</p>' +
      '<p class="text-xs t-text-muted">每次查詢會使用 1 次 SerpApi 額度；3 小時內相同條件不會重複計算</p>' +
      '<button onclick="__live.search(false)" class="px-5 py-2.5 rounded-xl bg-indigo-600 text-white text-sm font-extrabold">🔍 查詢即時航班</button>' +
      '</div>';
  }

  function sourceBar(datas) {
    var t = Math.min.apply(null, datas.map(function (d) { return d.__fetchedAt; }));
    var time = new Date(t);
    var hh = ('0' + time.getHours()).slice(-2) + ':' + ('0' + time.getMinutes()).slice(-2);
    return '<div class="flex flex-wrap items-center justify-between gap-2 rounded-2xl t-emerald-soft border px-4 py-2.5 text-xs font-bold">' +
      '<span>✅ Google 機票即時資料 · 查詢時間 ' + hh + '</span>' +
      '<span class="flex items-center gap-3">' +
        '<a href="' + esc(api.googleUrl()) + '" target="_blank" rel="noopener noreferrer" class="underline">在 Google 機票查看 ↗</a>' +
        '<button onclick="__live.search(true)" class="underline">🔄 重新查詢</button>' +
      '</span></div>';
  }

  function sectionHTML(params, tag, title, badgeClass, badgeText, priceLabel) {
    var key = JSON.stringify(params);
    var data = cacheGet(key);
    var head = title ? '<div class="flex flex-wrap items-center justify-between gap-2 px-1">' +
      '<h4 class="text-sm sm:text-base font-extrabold t-text-primary flex items-center gap-2">' +
      '<span class="px-2.5 py-0.5 rounded-lg ' + badgeClass + ' text-white text-xs">' + badgeText + '</span><span>' + title + '</span></h4></div>' : '';
    if (live.loading[key]) return { html: head + '<div class="t-card rounded-3xl border p-6">' + spinner('正在向 Google 機票查詢即時航班…') + '</div>', count: 0 };
    if (!data) {
      if (live.errors[key]) {
        return { html: head + '<div class="t-card rounded-3xl border p-6 space-y-3 text-center"><p class="font-bold text-rose-500">⚠️ ' + esc(live.errors[key]) + '</p>' +
          '<button onclick="__live.search(false)" class="px-4 py-2 rounded-xl bg-indigo-600 text-white text-xs font-bold">再試一次</button></div>', count: 0 };
      }
      return { html: head + promptCard('條件已設定，按下方按鈕查詢 Google 機票即時航班'), count: 0, needSearch: true };
    }
    var list = filterAndSort(flightsFrom(data, tag, params), form().sort);
    if (!list.length) {
      return { html: head + '<div class="t-card rounded-3xl border p-8 text-center space-y-2"><div class="text-4xl">🛫</div>' +
        '<p class="font-bold t-text-primary">' + (data.__empty ? 'Google 機票查無此日期的航班' : '目前篩選條件下沒有符合的航班') + '</p>' +
        '<p class="text-xs t-text-muted">請調整日期、艙等或國籍／類型篩選</p></div>', count: 0, data: data };
    }
    var prices = list.map(function (f) { return f.price; }).filter(function (p) { return p != null; });
    var min = prices.length ? Math.min.apply(null, prices) : null;
    return {
      html: head + '<div class="space-y-3">' + list.map(function (f) { return cardHTML(f, min, priceLabel); }).join('') + '</div>',
      count: list.length, data: data
    };
  }

  function renderLiveFlights() {
    var f = form();
    var dest = DEST_INFO[f.to] || {};
    var cabin = CABIN_MULTIPLIER[f.cabin] || { label: '' };
    var container = document.getElementById('flight-results-container');
    var unitHint = document.getElementById('flight-price-unit-hint');
    var countEl = document.getElementById('flight-result-count');
    var excl = document.getElementById('exclusive-route-badge');
    if (excl) excl.classList.add('hidden');
    live.byId = {};
    live.bookingOpts = {};
    live.bookingSeq = 0;

    var sections = [];
    if (state.tripMode === 'roundtrip') {
      if (unitHint) unitHint.textContent = 'Google 機票即時價格：單人含稅來回總價 (TWD)';
      sections.push(sectionHTML(rtParams(f), 'rt', '', '', '', '來回總價 / 人（含稅）'));
      var c = sections[0].count;
      if (countEl) countEl.textContent = c ? '找到 ' + c + ' 筆去程選擇 (' + f.from + ' ⇄ ' + f.to + ' ' + (dest.name || '') + ' · ' + cabin.label + ')' : '即時航班 (' + f.from + ' ⇄ ' + f.to + ' ' + (dest.name || '') + ')';
    } else {
      if (unitHint) unitHint.textContent = 'Google 機票即時價格：單人含稅單程 (TWD)，可自由混搭';
      if (state.onewayView !== 'INBOUND') {
        sections.push(sectionHTML(owParams(f, 'OUTBOUND'), 'out', '🛫 去程（' + f.from + ' → ' + f.to + ' ' + (dest.name || '') + ' · ' + f.depart + '）', 'bg-indigo-600', '去程', '單程 / 人（含稅）'));
      }
      if (state.onewayView !== 'OUTBOUND') {
        sections.push(sectionHTML(owParams(f, 'INBOUND'), 'in', '🛬 回程（' + f.to + ' ' + (dest.name || '') + ' → ' + f.from + ' · ' + f.ret + '）', 'bg-teal-600', '回程', '單程 / 人（含稅）'));
      }
      var total = sections.reduce(function (s, x) { return s + x.count; }, 0);
      if (countEl) countEl.textContent = total ? '單程自由混搭：共 ' + total + ' 筆即時航班 (' + cabin.label + ')' : '單程即時航班 (' + cabin.label + ')';
    }

    // 兩段都沒查過時只顯示一個查詢按鈕
    if (sections.length > 1 && sections.every(function (s) { return s.needSearch; })) {
      container.innerHTML = promptCard('按下方按鈕同時查詢去程與回程（使用 2 次額度）');
      return;
    }
    var datas = sections.map(function (s) { return s.data; }).filter(Boolean);
    container.innerHTML = (datas.length ? sourceBar(datas) : '') +
      sections.map(function (s, i) { return '<div class="space-y-3 ' + (i ? 'pt-4 border-t t-border' : '') + '">' + s.html + '</div>'; }).join('');
  }

  // ---------------------------------------------------------------- 價格分析（取代示意的 7 日趨勢）
  function renderLiveInsights() {
    var f = form();
    var params = state.tripMode === 'roundtrip' ? rtParams(f)
      : owParams(f, state.trendDirection === 'INBOUND' ? 'INBOUND' : 'OUTBOUND');
    var data = cacheGet(JSON.stringify(params));
    var title = document.getElementById('trend-chart-title');
    var label = document.getElementById('trend-route-label');
    var sub = document.getElementById('trend-chart-subtitle');
    var hint = document.getElementById('trend-cheapest-hint');
    var chart = document.getElementById('price-trend-chart');
    var dirToggle = document.getElementById('trend-dir-toggle');
    if (dirToggle) {
      var b1 = document.getElementById('trend-dir-outbound');
      var b2 = document.getElementById('trend-dir-inbound');
      if (b1) b1.textContent = '🛫 去程價格';
      if (b2) b2.textContent = '🛬 回程價格';
    }
    if (title) title.textContent = '📊 Google 機票價格分析';
    if (label) label.textContent = params.departure_id + (params.type === '1' ? ' ⇄ ' : ' → ') + params.arrival_id;
    var pi = data && data.price_insights;
    if (!pi) {
      if (sub) sub.textContent = data ? 'Google 機票未提供此航線的價格分析' : '查詢即時航班後，這裡會顯示目前票價是偏高還是偏低';
      if (hint) hint.textContent = '';
      if (chart) chart.innerHTML = '<div class="col-span-7 self-center text-center text-xs t-text-muted">尚無價格分析資料</div>';
      return;
    }
    var levelMap = { low: '偏低 👍', typical: '一般', high: '偏高' };
    var range = pi.typical_price_range || [];
    if (sub) {
      sub.textContent = '目前價格' + (levelMap[pi.price_level] || '') +
        (range.length === 2 ? '，一般價格區間 ' + formatTWD(range[0]) + ' – ' + formatTWD(range[1]) : '');
    }
    if (hint) hint.textContent = pi.lowest_price ? '目前最低 ' + formatTWD(pi.lowest_price) : '';
    var hist = (pi.price_history || []).filter(function (h) { return h && h.length === 2; });
    if (!chart) return;
    if (hist.length < 2) {
      chart.innerHTML = '<div class="col-span-7 self-center text-center text-xs t-text-muted">Google 機票未提供歷史價格</div>';
      return;
    }
    var pts = [];
    for (var i = 0; i < 7; i++) pts.push(hist[Math.round(i * (hist.length - 1) / 6)]);
    var vals = pts.map(function (p) { return p[1]; });
    var max = Math.max.apply(null, vals), mn = Math.min.apply(null, vals);
    chart.innerHTML = pts.map(function (p, i) {
      var h = max === mn ? 70 : 25 + 70 * (p[1] - mn) / (max - mn);
      var d = new Date(p[0] * 1000);
      var lbl = i === 6 ? '最新' : (d.getMonth() + 1) + '/' + d.getDate();
      var isLow = p[1] === mn;
      return '<div class="flex flex-col items-center justify-end h-full gap-1">' +
        '<span class="text-[0.5625rem] sm:text-[0.625rem] font-bold ' + (isLow ? 'text-emerald-500' : 't-text-muted') + '">' + Math.round(p[1] / 100) / 10 + 'k</span>' +
        '<div class="w-full max-w-[2.75rem] rounded-t-xl ' + (i === 6 ? 'bg-indigo-500' : isLow ? 'bg-emerald-500' : 't-bar') + '" style="height:' + h + '%;' + (i === 6 || isLow ? '' : 'background:var(--bar-default)') + '"></div>' +
        '<span class="text-[0.625rem] font-bold t-text-muted">' + lbl + '</span></div>';
    }).join('');
    if (sub) sub.textContent += '（長條為近期價格走勢）';
  }

  // ---------------------------------------------------------------- 示意資料標示
  function demoBanner() {
    var container = document.getElementById('flight-results-container');
    if (!container) return;
    var msg = hasBridge
      ? '目前為<b>示意資料</b>（航班時刻、班號與票價皆非真實）。到「⚙️ 設定」填入免費的 SerpApi 金鑰，即可顯示 Google 機票的即時航班與票價。'
      : '目前為<b>示意資料</b>（航班時刻、班號與票價皆非真實），即時機票僅在 Android App 中提供。';
    var div = document.createElement('div');
    div.className = 'rounded-2xl border px-4 py-3 text-xs font-semibold bg-amber-500/10 border-amber-500/40 text-amber-600 flex flex-wrap items-center justify-between gap-2';
    div.innerHTML = '<span>⚠️ ' + msg + '</span>' +
      (hasBridge ? '<button onclick="__live.goSettings()" class="px-3 py-1.5 rounded-xl bg-amber-500 text-white font-bold">前往設定</button>' : '');
    container.insertBefore(div, container.firstChild);
    var unitHint = document.getElementById('flight-price-unit-hint');
    if (unitHint && unitHint.textContent.indexOf('示意') < 0) unitHint.textContent = '（示意）' + unitHint.textContent;
  }

  // ---------------------------------------------------------------- 覆寫原本的函式
  var orig = {
    renderFlights: renderFlights,
    renderPriceTrendChart: renderPriceTrendChart,
    triggerFlightSearch: triggerFlightSearch
  };

  renderFlights = function () {
    if (!liveEnabled()) { orig.renderFlights(); demoBanner(); return; }
    renderLiveFlights();
  };
  renderPriceTrendChart = function () {
    if (!liveEnabled()) { orig.renderPriceTrendChart(); return; }
    renderLiveInsights();
  };
  triggerFlightSearch = function () {
    if (!liveEnabled()) { orig.triggerFlightSearch(); return; }
    api.search(false);
  };

  // ---------------------------------------------------------------- 設定頁
  function setText(id, text) {
    var el = document.getElementById(id);
    if (el) el.textContent = text;
  }

  function refreshQuota() {
    if (!liveEnabled()) { setText('flight-quota', ''); return; }
    callNative('flightAccount').then(function (body) {
      var a = JSON.parse(body);
      if (a.error) throw new Error(a.error);
      var left = a.total_searches_left != null ? a.total_searches_left : a.plan_searches_left;
      var month = a.searches_per_month;
      setText('flight-quota', left != null ? '本月剩餘查詢次數：' + left + (month ? ' / ' + month : '') + ' 次' : '');
    }).catch(function (e) {
      setText('flight-quota', '⚠️ ' + friendlyError(e.message));
    });
  }

  function renderKeyStatus() {
    var on = liveEnabled();
    setText('flight-key-status', on ? '✅ 已設定（' + B.getFlightKeyHint() + '）' : '尚未設定，目前顯示示意資料');
    var clr = document.getElementById('flight-key-clear');
    if (clr) clr.classList.toggle('hidden', !on);
  }

  function initSettings() {
    var input = document.getElementById('flight-key-input');
    var save = document.getElementById('flight-key-save');
    var clear = document.getElementById('flight-key-clear');
    if (!input || !save) return;
    if (!hasBridge) {
      setText('flight-key-status', '即時機票僅在 Android App 中提供');
      input.disabled = true;
      save.disabled = true;
      return;
    }
    renderKeyStatus();
    refreshQuota();
    save.onclick = function () {
      var k = input.value.trim();
      if (k.length < 20) { showToast('請貼上完整的 SerpApi API Key'); return; }
      B.setFlightKey(k);
      input.value = '';
      setText('flight-quota', '驗證金鑰中…');
      callNative('flightAccount').then(function (body) {
        var a = JSON.parse(body);
        if (a.error) throw new Error(a.error);
        showToast('已儲存 SerpApi 金鑰，機票頁改為即時資料 ✈️');
        renderKeyStatus();
        refreshQuota();
        renderPriceTrendChart();
        renderFlights();
        renderHotels();
        if (gh.mode === 'google') ghRender();
      }).catch(function (e) {
        if (/invalid api key/i.test(e.message)) B.setFlightKey('');
        renderKeyStatus();
        setText('flight-quota', '⚠️ ' + friendlyError(e.message));
      });
    };
    if (clear) {
      clear.onclick = function () {
        B.setFlightKey('');
        showToast('已清除 SerpApi 金鑰，機票頁改回示意資料');
        renderKeyStatus();
        setText('flight-quota', '');
        renderPriceTrendChart();
        renderFlights();
        renderHotels();
        if (gh.mode === 'google') ghRender();
      };
    }
  }

  // ==========================================================================
  // 飯店：Google 即時評分與各訂房網站房價
  // ==========================================================================
  var HOTEL_TTL = 6 * 60 * 60 * 1000;
  var hotelState = { loading: {}, errors: {} };

  function hotelById(id) {
    return HOTELS_DATA.find(function (h) { return h.id === id; });
  }

  /** 名稱中括號內的英文名較容易讓 Google 精準對應到同一間飯店。 */
  function hotelQuery(h) {
    var m = h.name.match(/[（(]([^）)]+)[）)]/);
    return m ? m[1] + ' ' + h.city : h.name;
  }

  function hotelParams(h) {
    var ci = document.getElementById('hotel-checkin');
    var co = document.getElementById('hotel-checkout');
    return {
      engine: 'google_hotels', q: hotelQuery(h), currency: 'TWD', hl: 'zh-TW', gl: 'tw', adults: '2',
      check_in_date: ci ? ci.value : '', check_out_date: co ? co.value : ''
    };
  }

  function hotelCached(h) {
    var d = cacheGet(JSON.stringify(hotelParams(h)));
    return d && Date.now() - d.__fetchedAt < HOTEL_TTL ? d : null;
  }

  /** 取出最符合的飯店：查詢直接命中時回傳單一飯店，否則取 properties 第一筆。 */
  function pickProperty(data) {
    if (!data) return null;
    if (data.name && (data.overall_rating != null || data.prices)) return data;
    var list = (data.properties || []).filter(function (p) { return p.type !== 'vacation rental'; });
    return list[0] || (data.properties || [])[0] || null;
  }

  function hotelPrices(p) {
    var seen = {};
    return [].concat(p.featured_prices || [], p.prices || []).map(function (x) {
      var rate = x.rate_per_night && x.rate_per_night.extracted_lowest;
      return { source: x.source, logo: x.logo, link: x.link, official: !!x.official, price: rate };
    }).filter(function (x) {
      if (!x.source || typeof x.price !== 'number' || seen[x.source]) return false;
      seen[x.source] = true;
      return true;
    }).sort(function (a, b) { return a.price - b.price; });
  }

  function hotelStripHTML(h) {
    var key = JSON.stringify(hotelParams(h));
    var btn = '<button onclick="__live.hotel(\'' + h.id + '\')" class="px-3 py-1.5 rounded-xl text-xs font-bold bg-indigo-600 text-white">';
    if (hotelState.loading[key]) return '<div class="rounded-2xl t-subtle border px-4 py-2 mb-3">' + spinner('正在查詢 Google 飯店資訊…') + '</div>';
    if (!liveEnabled()) {
      return '<div class="rounded-2xl border px-4 py-2.5 mb-3 text-xs font-semibold bg-amber-500/10 border-amber-500/40 text-amber-600">' +
        '⚠️ 下方評分與 6 大通路價格為<b>參考示意</b>，非即時資料。' +
        (hasBridge ? '到「⚙️ 設定」填入 SerpApi 金鑰後，可取得 Google 即時評分與房價。' : '') + '</div>';
    }
    var data = hotelCached(h);
    if (!data) {
      return '<div class="flex flex-wrap items-center justify-between gap-2 rounded-2xl t-subtle border px-4 py-2.5 mb-3">' +
        '<span class="text-xs font-semibold t-text-muted">' +
          (hotelState.errors[key] ? '<span class="text-rose-500 font-bold">⚠️ ' + esc(hotelState.errors[key]) + '</span>' : '下方評分與價格為參考示意，可查詢 Google 即時資料（使用 1 次額度）') +
        '</span>' + btn + '🔄 取得 Google 即時評分與房價</button></div>';
    }
    var p = pickProperty(data);
    if (!p) {
      return '<div class="rounded-2xl t-subtle border px-4 py-2.5 mb-3 text-xs t-text-muted">Google 飯店找不到這間飯店的資料</div>';
    }
    var prices = hotelPrices(p);
    var nights = 1;
    var ci = document.getElementById('hotel-checkin'), co = document.getElementById('hotel-checkout');
    if (ci && co && ci.value && co.value) nights = Math.max(1, Math.round((new Date(co.value) - new Date(ci.value)) / 86400000));
    var min = prices.length ? prices[0].price : null;
    var html = '<div class="rounded-2xl t-emerald-soft border p-3 sm:p-4 mb-3 space-y-3">' +
      '<div class="flex flex-wrap items-center justify-between gap-2">' +
        '<div class="text-xs font-bold">✅ Google 即時資料 · 對應飯店：' + esc(p.name || '') + '</div>' +
        '<div class="flex items-center gap-2 text-xs font-extrabold">' +
          (p.overall_rating != null ? '<span class="px-2 py-0.5 rounded-md bg-amber-400 text-slate-900">Google ' + Number(p.overall_rating).toFixed(1) + ' ★</span>' : '') +
          (p.reviews ? '<span class="t-text-secondary">' + Number(p.reviews).toLocaleString('zh-TW') + ' 則評論</span>' : '') +
        '</div>' +
      '</div>';
    if (prices.length) {
      html += '<div class="text-[0.6875rem] font-bold t-text-muted">Google 列出的訂房網站房價（每晚，2 位成人，' + nights + ' 晚）</div>' +
        '<div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">' + prices.slice(0, 9).map(function (x, i) {
          var diff = x.price - min;
          return '<div class="rounded-xl t-card border px-3 py-2 flex items-center justify-between gap-2">' +
            '<div class="min-w-0 flex items-center gap-2">' +
              (x.logo ? '<img src="' + esc(x.logo) + '" alt="" class="w-5 h-5 rounded bg-white object-contain shrink-0" loading="lazy" />' : '') +
              '<div class="min-w-0"><div class="text-xs font-extrabold t-text-primary truncate">' + esc(x.source) +
                (x.official ? ' <span class="text-[0.5625rem] px-1 py-0.5 rounded t-accent-soft border">官網</span>' : '') +
                (i === 0 ? ' <span class="text-[0.5625rem] px-1 py-0.5 rounded bg-emerald-500 text-white">🏆 最低</span>' : '') + '</div>' +
              '<div class="text-xs font-extrabold text-indigo-500">' + formatTWD(x.price) +
                (diff > 0 ? ' <span class="text-[0.625rem] font-semibold t-text-muted">+' + Math.round(diff).toLocaleString('zh-TW') + '</span>' : '') + '</div></div>' +
            '</div>' +
            (x.link ? '<a href="' + esc(x.link) + '" target="_blank" rel="noopener noreferrer" class="shrink-0 px-2 py-1 rounded-lg text-[0.6875rem] font-bold bg-indigo-600 text-white">前往 ↗</a>' : '') +
          '</div>';
        }).join('') + '</div>';
    } else {
      html += '<div class="text-xs t-text-muted">Google 未提供此日期的房價</div>';
    }
    html += '<div class="flex justify-end"><button onclick="__live.hotel(\'' + h.id + '\', true)" class="text-[0.6875rem] font-bold underline t-text-secondary">🔄 重新查詢</button></div></div>';
    return html;
  }

  function decorateHotels() {
    document.querySelectorAll('[data-live-hotel]').forEach(function (el) {
      var h = hotelById(el.getAttribute('data-live-hotel'));
      if (h) el.innerHTML = hotelStripHTML(h);
    });
    document.querySelectorAll('[data-hotel-rating]').forEach(function (el) {
      var h = hotelById(el.getAttribute('data-hotel-rating'));
      if (!h) return;
      var p = liveEnabled() ? pickProperty(hotelCached(h)) : null;
      el.textContent = p && p.overall_rating != null
        ? 'Google ' + Number(p.overall_rating).toFixed(1) + ' ★'
        : '參考評分 ' + h.rating;
    });
  }

  api.hotel = function (id, force) {
    var h = hotelById(id);
    if (!h || !liveEnabled()) return;
    var params = hotelParams(h);
    var key = JSON.stringify(params);
    if (!params.check_in_date || !params.check_out_date) { showToast('請先選擇入住與退房日期'); return; }
    if (force) cacheDrop(key);
    delete hotelState.errors[key];
    hotelState.loading[key] = true;
    decorateHotels();
    apiSearch(params).then(function () {
      showToast('已取得 ' + h.name + ' 的 Google 即時資料');
    }).catch(function (e) {
      hotelState.errors[key] = friendlyError(e.message);
    }).then(function () {
      delete hotelState.loading[key];
      delete live.errors[key];
      decorateHotels();
      refreshQuota();
    });
  };

  var origRenderHotels = renderHotels;
  renderHotels = function () {
    origRenderHotels();
    decorateHotels();
  };

  // ==========================================================================
  // 飯店：Google 全區搜尋模式（列出整個地區的飯店，可依評分、星級、評論數篩選）
  // ==========================================================================
  var CITY_QUERY = {
    '札幌／函館': '札幌', '仙台／東北': '仙台', '四國／中國': '高松', '九州其他': '熊本',
    '北陸': '金澤', '釜山／濟州': '釜山', '台灣': '台北', '其他亞洲': '曼谷'
  };
  var GH_MODE_KEY = 'asiatrip-hotel-mode';
  var gh = {
    mode: 'curated',
    minReviews: 0,
    loadingMore: false,
    loadingFirst: false,
    error: '',
    expanded: {},   // propertyKey -> { status, data, msg }
    byKey: {},
    aiFailed: {},   // 本次開啟 App 時 AI 解讀失敗的文字
    aiPicks: null,  // { status, need, items:[{key, name, reason}], msg }
    loadingText: ''
  };
  try { gh.mode = localStorage.getItem(GH_MODE_KEY) === 'google' ? 'google' : 'curated'; } catch (e) { }

  function ghVal(id) {
    var el = document.getElementById(id);
    return el ? el.value : '';
  }

  function ghArea() {
    var typed = ghVal('gh-area').trim();
    if (typed) return aiAreaMap()[typed] || typed;
    var city = ghVal('hotel-city');
    if (!city || city === 'ALL') return '';
    return CITY_QUERY[city] || city;
  }

  var RATING_MIN = { '7': 3.5, '8': 4, '9': 4.5 };
  var AI_AREA_KEY = 'asiatrip-ai-area';

  /** 資料來源：places（Google 地點 API）/ serp（SerpApi）/ need-serp / none。 */
  function ghSource() {
    var needSerp = !!ghVal('gh-class') || ghVal('gh-sort') === '3';
    if (placesEnabled() && !needSerp) return 'places';
    if (liveEnabled()) return 'serp';
    return placesEnabled() ? 'need-serp' : 'none';
  }

  function aiAreaMap() {
    try { return JSON.parse(localStorage.getItem(AI_AREA_KEY) || '{}') || {}; } catch (e) { return {}; }
  }

  /** 像「沖繩海邊適合親子」這種描述才交給 AI 解讀；單純地名直接搜尋。 */
  function ghNeedsAi(t) {
    return t.length > 6 || /[\s，,、。]|適合|附近|靠近|海邊|海景|親子|便宜|溫泉|安靜|方便/.test(t);
  }

  function ghNextToken(d) {
    return (d && ((d.serpapi_pagination && d.serpapi_pagination.next_page_token) || d.nextPageToken)) || '';
  }

  function ghWithToken(base, tok) {
    return Object.assign({}, base, base.kind === 'places' ? { pageToken: tok } : { next_page_token: tok });
  }

  function ghBaseParams() {
    if (ghSource() === 'places') {
      var q = { kind: 'places', textQuery: ghArea() + ' 飯店' };
      var r = RATING_MIN[ghVal('gh-rating')];
      if (r) q.minRating = r;
      return q;
    }
    var p = {
      engine: 'google_hotels', q: ghArea() + ' 飯店', currency: 'TWD', hl: 'zh-TW', gl: 'tw', adults: '2',
      check_in_date: ghVal('hotel-checkin'), check_out_date: ghVal('hotel-checkout')
    };
    var sort = ghVal('gh-sort');
    var rating = ghVal('gh-rating');
    var cls = ghVal('gh-class');
    if (sort) p.sort_by = sort;
    if (rating) p.rating = rating;
    if (cls) p.hotel_class = cls;
    return p;
  }

  /** 依快取串起已載入的每一頁。 */
  function ghPages(base) {
    var pages = [];
    var params = base;
    for (var i = 0; i < 30; i++) {
      var d = cacheGet(JSON.stringify(params));
      if (!d) break;
      pages.push(d);
      var tok = ghNextToken(d);
      if (!tok) break;
      params = ghWithToken(base, tok);
    }
    return pages;
  }

  function ghNextParams(base, pages) {
    var tok = ghNextToken(pages[pages.length - 1]);
    return tok ? ghWithToken(base, tok) : null;
  }

  function ghProps(pages) {
    var seen = {};
    var out = [];
    pages.forEach(function (d) {
      (d.properties || (d.places || []).map(placeToProp)).forEach(function (p) {
        var k = p.property_token || p.place_id || p.name;
        if (!k || seen[k]) return;
        seen[k] = true;
        p.__key = String(k).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 60) || ('p' + out.length);
        out.push(p);
      });
    });
    return out;
  }

  function placeToProp(x) {
    return {
      __src: 'places', name: (x.displayName && x.displayName.text) || '', place_id: x.id,
      overall_rating: x.rating, reviews: x.userRatingCount, address: x.formattedAddress, maps: x.googleMapsUri
    };
  }

  /** 已載入的飯店 → 評論數篩選 → 排序（Google 地點 API 沒有排序參數，在手機上排）。 */
  function ghList(pages, base) {
    var list = ghProps(pages).filter(function (p) { return !gh.minReviews || (p.reviews || 0) >= gh.minReviews; });
    if (base.kind === 'places') {
      var sort = ghVal('gh-sort');
      if (sort === '13') list.sort(function (a, b) { return (b.reviews || 0) - (a.reviews || 0); });
      if (sort === '8') list.sort(function (a, b) { return (b.overall_rating || 0) - (a.overall_rating || 0) || (b.reviews || 0) - (a.reviews || 0); });
    }
    return list;
  }

  function nightsCount() {
    var ci = ghVal('hotel-checkin'), co = ghVal('hotel-checkout');
    if (!ci || !co) return 1;
    return Math.max(1, Math.round((new Date(co) - new Date(ci)) / 86400000));
  }

  function ghCardHTML(p) {
    gh.byKey[p.__key] = p;
    var img = p.images && p.images[0] && (p.images[0].thumbnail || p.images[0].original_image);
    var stars = p.extracted_hotel_class || (typeof p.hotel_class === 'number' ? p.hotel_class : 0);
    var price = p.rate_per_night && p.rate_per_night.extracted_lowest;
    var saveId = 'gh-' + p.__key;
    var saved = state.watchlist.hotels.some(function (x) { return x.id === saveId; });
    var amen = (p.amenities || []).slice(0, 4);
    var maps = p.maps || 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(p.name + ' ' + ghArea());
    var pickIdx = gh.aiPicks && gh.aiPicks.items ? gh.aiPicks.items.findIndex(function (x) { return x.key === p.__key; }) : -1;
    var exp = gh.expanded[p.__key];
    var btn = 'px-3 py-2 rounded-xl text-xs font-bold transition flex items-center justify-center gap-1 ';
    return '<div id="gh-card-' + p.__key + '" class="t-card rounded-3xl border overflow-hidden' + (pickIdx >= 0 ? ' ring-2 ring-indigo-500' : '') + '">' +
      '<div class="flex gap-3 p-3 sm:p-4">' +
        (img ? '<img src="' + esc(img) + '" alt="" loading="lazy" class="w-24 h-24 sm:w-32 sm:h-28 rounded-2xl object-cover shrink-0 bg-slate-200" />'
             : '<div class="w-24 h-24 sm:w-32 sm:h-28 rounded-2xl t-subtle border flex items-center justify-center text-3xl shrink-0">🏨</div>') +
        '<div class="min-w-0 flex-1 space-y-1.5">' +
          (pickIdx >= 0 ? '<span class="inline-block px-2 py-0.5 rounded-md bg-indigo-600 text-white text-[0.625rem] font-extrabold">🤖 AI 推薦 #' + (pickIdx + 1) + '</span>' : '') +
          '<h4 class="text-sm sm:text-base font-extrabold t-text-primary leading-snug">' + esc(p.name) + '</h4>' +
          '<div class="flex flex-wrap items-center gap-1.5 text-[0.6875rem] font-bold">' +
            (p.overall_rating != null ? '<span class="px-2 py-0.5 rounded-md bg-amber-400 text-slate-900">Google ' + Number(p.overall_rating).toFixed(1) + ' ★</span>' : '') +
            (p.reviews ? '<span class="t-text-secondary">' + Number(p.reviews).toLocaleString('zh-TW') + ' 則評論</span>' : '<span class="t-text-muted">尚無評論數</span>') +
            (stars ? '<span class="px-1.5 py-0.5 rounded-md t-subtle border t-text-secondary">' + stars + ' 星級</span>' : '') +
          '</div>' +
          (p.address ? '<div class="text-[0.6875rem] t-text-muted line-clamp-2">📍 ' + esc(p.address) + '</div>' : '') +
          (amen.length ? '<div class="text-[0.6875rem] t-text-muted truncate">' + esc(amen.join(' · ')) + '</div>' : '') +
          '<div class="flex items-end justify-between gap-2 pt-1">' +
            (p.__src === 'places'
              ? '<div class="text-[0.6875rem] font-semibold t-text-muted">按「💰 比價」查詢各網站房價</div>'
              : '<div><div class="text-[0.625rem] font-semibold t-text-muted">每晚最低（2 位成人）</div>' +
                '<div class="text-lg font-extrabold text-indigo-500">' + (typeof price === 'number' ? formatTWD(price) : '—') + '</div></div>') +
          '</div>' +
        '</div>' +
      '</div>' +
      '<div class="grid grid-cols-3 gap-2 px-3 sm:px-4 pb-3 sm:pb-4">' +
        '<button onclick="__live.ghPrices(\'' + p.__key + '\')" class="' + btn + 'bg-indigo-600 text-white">💰 比價</button>' +
        '<a href="' + esc(maps) + '" target="_blank" rel="noopener noreferrer" class="' + btn + 't-subtle border t-text-secondary">📍 地圖</a>' +
        '<button onclick="__live.ghSave(\'' + p.__key + '\')" class="' + btn +
          (saved ? 'bg-amber-500/20 text-amber-500 border border-amber-500/40">⭐ 已收藏' : 't-subtle border t-text-secondary">⭐ 收藏') + '</button>' +
      '</div>' +
      (exp ? '<div class="px-3 sm:px-4 pb-4">' + ghPricesHTML(p, exp) + '</div>' : '') +
    '</div>';
  }

  function ghPricesHTML(p, exp) {
    if (exp.status === 'loading') return spinner('正在查詢各訂房網站房價…');
    if (exp.status === 'error') return '<p class="text-xs font-bold text-rose-500">⚠️ ' + esc(exp.msg) + '</p>';
    var src = exp.data || p;
    var prices = hotelPrices(src);
    var low = src.rate_per_night && src.rate_per_night.extracted_lowest;
    if (!prices.length && typeof low === 'number') prices = [{ source: 'Google 飯店最低價', price: low, link: src.link }];
    var matched = exp.matched && exp.matched !== p.name
      ? '<div class="text-[0.6875rem] t-text-muted">Google 飯店對應：' + esc(exp.matched) + '</div>' : '';
    if (exp.notFound) return '<p class="text-xs t-text-muted">Google 飯店找不到這間飯店的房價</p>';
    if (!prices.length) return matched + '<p class="text-xs t-text-muted">Google 未提供此日期的訂房網站房價</p>';
    var min = prices[0].price;
    return '<div class="rounded-2xl t-subtle border p-3 space-y-2">' + matched +
      '<div class="text-[0.6875rem] font-bold t-text-muted">訂房網站房價排行（每晚，' + nightsCount() + ' 晚）</div>' +
      prices.slice(0, 10).map(function (x, i) {
        var diff = x.price - min;
        return '<div class="flex items-center justify-between gap-2 rounded-xl t-card border px-3 py-2">' +
          '<div class="flex items-center gap-2 min-w-0">' +
            '<span class="w-5 h-5 rounded-full flex items-center justify-center text-[0.625rem] font-extrabold shrink-0 ' +
              (i === 0 ? 'bg-emerald-500 text-white' : 't-subtle border t-text-secondary') + '">' + (i + 1) + '</span>' +
            (x.logo ? '<img src="' + esc(x.logo) + '" alt="" class="w-5 h-5 rounded bg-white object-contain shrink-0" loading="lazy" />' : '') +
            '<span class="text-xs font-extrabold t-text-primary truncate">' + esc(x.source) + '</span>' +
            (x.official ? '<span class="text-[0.5625rem] px-1 py-0.5 rounded t-accent-soft border shrink-0">官網</span>' : '') +
          '</div>' +
          '<div class="flex items-center gap-2 shrink-0">' +
            '<span class="text-xs font-extrabold text-indigo-500">' + formatTWD(x.price) + '</span>' +
            (diff > 0 ? '<span class="text-[0.625rem] font-semibold text-rose-500">+' + Math.round(diff).toLocaleString('zh-TW') + '</span>' : '') +
            (x.link ? '<a href="' + esc(x.link) + '" target="_blank" rel="noopener noreferrer" class="px-2 py-1 rounded-lg text-[0.6875rem] font-bold bg-indigo-600 text-white">前往 ↗</a>' : '') +
          '</div></div>';
      }).join('') + '</div>';
  }

  function ghRender() {
    var box = document.getElementById('gh-results');
    if (!box) return;
    gh.byKey = {};
    ghUpdateSrc();
    var src = ghSource();
    if (src === 'none' || src === 'need-serp') {
      box.innerHTML = '<div class="t-card rounded-3xl border p-8 text-center space-y-3"><div class="text-4xl">🔑</div>' +
        '<p class="font-bold t-text-primary">' + (src === 'none'
          ? 'Google 全區搜尋需要 Google 地點 API 或 SerpApi 金鑰'
          : '飯店星級篩選與「最低價」排序需要 SerpApi 金鑰；改回「不限」或其他排序即可用 Google 地點 API') + '</p>' +
        (hasBridge ? '<button onclick="__live.goSettings()" class="px-4 py-2 rounded-xl bg-indigo-600 text-white text-sm font-bold">前往設定</button>'
                   : '<p class="text-xs t-text-muted">此功能僅在 Android App 中提供</p>') + '</div>';
      return;
    }
    var base = ghBaseParams();
    var pages = ghArea() ? ghPages(base) : [];
    if (!pages.length) {
      var msg = gh.loadingFirst ? spinner(gh.loadingText || '正在搜尋飯店…')
        : (gh.error ? '<p class="font-bold text-rose-500">⚠️ ' + esc(gh.error) + '</p>' : '');
      box.innerHTML = '<div class="t-card rounded-3xl border p-8 text-center space-y-3">' +
        (msg || '<div class="text-4xl">🔍</div><p class="font-bold t-text-primary">' +
          (ghArea() ? '按「搜尋 Google 飯店」列出「' + esc(ghArea()) + '」的飯店' : '請在上方選擇城市，或輸入地區名稱') + '</p>' +
          '<p class="text-xs t-text-muted">' + (src === 'places' ? '使用 Google 地點 API 免費額度，每次約 20 間' : '使用 SerpApi，每次約 20 間、1 次額度') + '；評論數篩選不耗額度</p>') +
        '</div>';
      return;
    }
    var all = ghProps(pages);
    var list = ghList(pages, base);
    var isPlaces = base.kind === 'places';
    var next = ghNextParams(base, pages);
    var fetched = new Date(Math.min.apply(null, pages.map(function (d) { return d.__fetchedAt; })));
    var hh = ('0' + fetched.getHours()).slice(-2) + ':' + ('0' + fetched.getMinutes()).slice(-2);
    box.innerHTML =
      '<div class="flex flex-wrap items-center justify-between gap-2 rounded-2xl t-emerald-soft border px-4 py-2.5 text-xs font-bold">' +
        '<span>✅ ' + (isPlaces ? 'Google 地點' : 'Google 飯店（SerpApi）') + ' · 「' + esc(ghArea()) + '」顯示 ' + list.length + ' / 已載入 ' + all.length + ' 間 · ' + hh + '</span>' +
        '<button onclick="__live.ghSearch(true)" class="underline">🔄 重新搜尋</button>' +
      '</div>' +
      ghPicksHTML() +
      (list.length
        ? '<div class="grid grid-cols-1 md:grid-cols-2 gap-4">' + list.map(ghCardHTML).join('') + '</div>'
        : '<div class="t-card rounded-3xl border p-8 text-center text-sm t-text-muted">已載入的飯店中沒有符合評論數條件的，可放寬條件或載入更多</div>') +
      (next
        ? '<button onclick="__live.ghMore()" class="w-full py-3 rounded-2xl t-card border text-sm font-extrabold text-indigo-500"' + (gh.loadingMore ? ' disabled' : '') + '>' +
            (gh.loadingMore ? '載入中…' : '⬇️ 載入更多飯店（約 20 間，' + (isPlaces ? 'Google 地點免費額度' : '使用 1 次 SerpApi 額度') + '）') + '</button>'
        : '<p class="text-center text-xs t-text-muted py-2">已載入全部搜尋結果' + (isPlaces ? '（Google 地點最多 60 間）' : '') + '</p>') +
      (isPlaces ? '<p class="text-center text-[0.625rem] t-text-muted">資料來源：Google Maps</p>' : '');
  }

  api.ghSearch = function (force) {
    var src = ghSource();
    if (src === 'none' || src === 'need-serp') { ghRender(); return; }
    if (!ghArea()) { showToast('請先選擇城市或輸入地區'); return; }
    // 描述式的地區先交給本地 AI 解讀成搜尋關鍵字（結果存在手機，下次不再問）
    var typed = ghVal('gh-area').trim();
    if (typed && aiEnabled() && ghNeedsAi(typed) && !aiAreaMap()[typed] && !gh.aiFailed[typed]) {
      gh.loadingFirst = true;
      gh.loadingText = '🤖 本地 AI 正在解讀「' + typed + '」…';
      ghRender();
      aiChat([
        { role: 'system', content: '你是旅遊住宿搜尋助手。使用者會描述想住的地方或需求，請轉成在 Google 地圖搜尋飯店用的簡短關鍵字：以地名為主，可加一兩個特色詞（例如：恩納村 海景）。不要加「飯店」。只輸出 JSON：{"query":"關鍵字"}' },
        { role: 'user', content: typed }
      ], 512).then(function (text) {
        var q = '';
        var m = text.match(/\{[\s\S]*\}/);
        try { q = m ? String(JSON.parse(m[0]).query || '') : ''; } catch (e) { }
        if (!q) q = text.split('\n')[0];
        q = q.replace(/["「」{}]/g, '').replace(/飯店|酒店|住宿/g, '').trim().slice(0, 40);
        if (!q) throw new Error('AI 沒有回傳關鍵字');
        var map = aiAreaMap();
        map[typed] = q;
        var keys = Object.keys(map);
        if (keys.length > 50) delete map[keys[0]];
        try { localStorage.setItem(AI_AREA_KEY, JSON.stringify(map)); } catch (e) { }
      }).catch(function (e) {
        gh.aiFailed[typed] = true;
        showToast('本地 AI 無法使用，改用原文搜尋（' + e.message + '）');
      }).then(function () {
        gh.loadingFirst = false;
        gh.loadingText = '';
        api.ghSearch(force);
      });
      return;
    }
    var base = ghBaseParams();
    if (base.kind !== 'places' && (!base.check_in_date || !base.check_out_date)) { showToast('請先選擇入住與退房日期'); return; }
    gh.aiPicks = null;
    if (force) {
      var pg = ghPages(base);
      var params = base;
      pg.forEach(function (d) {
        cacheDrop(JSON.stringify(params));
        var tok = ghNextToken(d);
        if (tok) params = ghWithToken(base, tok);
      });
    }
    var wasCached = !!cacheGet(JSON.stringify(base));
    gh.error = '';
    gh.loadingFirst = true;
    gh.expanded = {};
    ghRender();
    apiSearch(base).then(function () {
      showToast(wasCached ? '已顯示 3 小時內的搜尋結果（未使用額度）' : '已取得飯店搜尋結果 🏨');
    }).catch(function (e) {
      gh.error = friendlyError(e.message);
    }).then(function () {
      gh.loadingFirst = false;
      ghRender();
      refreshQuota();
    });
  };

  api.ghMore = function () {
    var base = ghBaseParams();
    var next = ghNextParams(base, ghPages(base));
    if (!next || gh.loadingMore) return;
    gh.loadingMore = true;
    ghRender();
    apiSearch(next).catch(function (e) {
      showToast(friendlyError(e.message));
    }).then(function () {
      gh.loadingMore = false;
      ghRender();
      refreshQuota();
    });
  };

  api.ghPrices = function (key) {
    var p = gh.byKey[key];
    if (!p) return;
    if (gh.expanded[key]) { delete gh.expanded[key]; ghRender(); return; }
    // 來自 Google 地點 API 的飯店：用名稱向 SerpApi 查房價（1 次額度，3 小時內不重複計算）
    if (p.__src === 'places') {
      if (!liveEnabled()) { showToast('查房價需要 SerpApi 金鑰，請到「⚙️ 設定」填入'); return; }
      var ci = ghVal('hotel-checkin'), co = ghVal('hotel-checkout');
      if (!ci || !co) { showToast('請先選擇入住與退房日期'); return; }
      var pe = { status: 'loading' };
      gh.expanded[key] = pe;
      ghRender();
      apiSearch({
        engine: 'google_hotels', q: p.name, currency: 'TWD', hl: 'zh-TW', gl: 'tw', adults: '2',
        check_in_date: ci, check_out_date: co
      }).then(function (d) {
        var pr = pickProperty(d);
        pe.status = 'done';
        pe.data = pr || {};
        pe.notFound = !pr;
        pe.matched = pr && pr.name;
      }).catch(function (e) {
        pe.status = 'error';
        pe.msg = friendlyError(e.message);
      }).then(function () {
        if (gh.expanded[key] === pe) ghRender();
        refreshQuota();
      });
      return;
    }
    // 搜尋結果本身已含各網站房價時直接顯示，不再花額度
    if (hotelPrices(p).length > 1 || !p.property_token) {
      gh.expanded[key] = { status: 'done', data: null };
      ghRender();
      return;
    }
    var exp = { status: 'loading' };
    gh.expanded[key] = exp;
    ghRender();
    apiSearch({
      engine: 'google_hotels', property_token: p.property_token, q: p.name, currency: 'TWD', hl: 'zh-TW', gl: 'tw', adults: '2',
      check_in_date: ghVal('hotel-checkin'), check_out_date: ghVal('hotel-checkout')
    }).then(function (d) {
      exp.status = 'done';
      exp.data = d;
    }).catch(function (e) {
      exp.status = 'error';
      exp.msg = friendlyError(e.message);
    }).then(function () {
      if (gh.expanded[key] === exp) ghRender();
      refreshQuota();
    });
  };

  api.ghSave = function (key) {
    var p = gh.byKey[key];
    if (!p) return;
    var id = 'gh-' + key;
    var idx = state.watchlist.hotels.findIndex(function (x) { return x.id === id; });
    if (idx >= 0) {
      state.watchlist.hotels.splice(idx, 1);
      showToast('已從收藏移除 ' + p.name);
    } else {
      var ex = gh.expanded[key] && gh.expanded[key].data;
      var prices = hotelPrices(ex || p);
      var low = (ex || p).rate_per_night && (ex || p).rate_per_night.extracted_lowest;
      state.watchlist.hotels.push({
        id: id, name: p.name, city: ghArea(),
        lowestPrice: typeof low === 'number' ? low : (prices[0] ? prices[0].price : 0),
        sourceLabel: prices[0] ? prices[0].source : (p.__src === 'places' ? 'Google 地點（尚未查價）' : 'Google 飯店')
      });
      showToast('已將 ' + p.name + ' 加入收藏與預算');
    }
    updateBadges();
    ghRender();
    if (state.activeTab === 'budget') renderWatchlistAndBudget();
  };

  function ghPicksHTML() {
    var a = gh.aiPicks;
    if (!a) return '';
    if (a.status === 'loading') return '<div class="t-card rounded-3xl border p-4">' + spinner('🤖 本地 AI 正在依「' + esc(a.need) + '」挑選…') + '</div>';
    if (a.status === 'error') return '<div class="t-card rounded-3xl border p-4 text-xs font-bold text-rose-500">⚠️ AI 挑選失敗：' + esc(a.msg) + '</div>';
    if (!a.items.length) return '<div class="t-card rounded-3xl border p-4 text-xs t-text-muted">🤖 AI 沒有找到符合「' + esc(a.need) + '」的飯店</div>';
    return '<div class="rounded-3xl border border-indigo-500/40 bg-indigo-500/5 p-4 space-y-2">' +
      '<div class="flex items-center justify-between gap-2"><div class="text-sm font-extrabold t-text-primary">🤖 AI 推薦（依「' + esc(a.need) + '」）</div>' +
        '<button onclick="__live.ghAiClear()" class="text-[0.6875rem] font-bold underline t-text-secondary">清除</button></div>' +
      a.items.map(function (x, i) {
        return '<button onclick="__live.ghGoto(\'' + x.key + '\')" class="w-full text-left rounded-2xl t-card border px-3 py-2 flex gap-2 items-start">' +
          '<span class="w-5 h-5 rounded-full bg-indigo-600 text-white text-[0.625rem] font-extrabold flex items-center justify-center shrink-0 mt-0.5">' + (i + 1) + '</span>' +
          '<span class="min-w-0"><span class="block text-xs font-extrabold t-text-primary">' + esc(x.name) + '</span>' +
          '<span class="block text-[0.6875rem] t-text-secondary">' + esc(x.reason) + '</span></span></button>';
      }).join('') +
      '<p class="text-[0.625rem] t-text-muted">AI 只依已載入飯店的名稱、地址、評分、評論數判斷；價格請按各飯店的「💰 比價」。</p>' +
    '</div>';
  }

  api.ghAiPick = function () {
    var needEl = document.getElementById('gh-ai-need');
    var need = needEl ? needEl.value.trim() : '';
    if (!need) { showToast('請先輸入你的需求'); return; }
    var base = ghBaseParams();
    var pages = ghArea() ? ghPages(base) : [];
    var list = pages.length ? ghList(pages, base).slice(0, 60) : [];
    if (!list.length) { showToast('請先搜尋飯店，AI 會從結果中挑選'); return; }
    var lines = list.map(function (p, i) {
      var low = p.rate_per_night && p.rate_per_night.extracted_lowest;
      return (i + 1) + '. ' + p.name + ' | 評分 ' + (p.overall_rating != null ? p.overall_rating : '-') + ' | 評論 ' + (p.reviews || 0) +
        (p.address ? ' | ' + p.address : '') + (typeof low === 'number' ? ' | 每晚約 NT$' + low : '');
    }).join('\n');
    var picks = { status: 'loading', need: need, items: [] };
    gh.aiPicks = picks;
    ghRender();
    aiChat([
      { role: 'system', content: '你是飯店推薦助手。只能從使用者提供的清單中挑選，不可編造飯店、評分或價格。依需求挑出最多 5 間，由最推薦排起。只輸出 JSON 陣列：[{"n":清單編號,"reason":"20 字內的繁體中文理由"}]' },
      { role: 'user', content: '需求：' + need + '\n地區：' + ghArea() + '\n清單：\n' + lines }
    ], 1500).then(function (text) {
      var m = text.match(/\[[\s\S]*\]/);
      if (!m) throw new Error('AI 回覆格式不正確');
      var seen = {};
      picks.items = JSON.parse(m[0]).map(function (x) {
        var n = parseInt(x && x.n, 10);
        var p = list[n - 1];
        if (!p || seen[n]) return null;
        seen[n] = true;
        return { key: p.__key, name: p.name, reason: String(x.reason || '').slice(0, 60) };
      }).filter(Boolean).slice(0, 5);
      picks.status = 'done';
    }).catch(function (e) {
      picks.status = 'error';
      picks.msg = e.message || 'AI 無回應';
    }).then(function () {
      if (gh.aiPicks === picks) ghRender();
    });
  };

  api.ghAiClear = function () { gh.aiPicks = null; ghRender(); };

  api.ghGoto = function (key) {
    var el = document.getElementById('gh-card-' + key);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  /** 依目前條件顯示會用哪個資料來源、AI 解讀結果與 AI 挑選區塊。 */
  function ghUpdateSrc() {
    var src = ghSource();
    var btn = document.getElementById('gh-search-btn');
    if (btn) btn.textContent = src === 'places' ? '🔍 搜尋飯店（Google 地點 API・免費額度）'
      : src === 'serp' ? '🔍 搜尋 Google 飯店（SerpApi 1 次額度）' : '🔍 搜尋飯店';
    var note = document.getElementById('gh-src-note');
    if (note) {
      note.textContent = src === 'places'
        ? '資料來源：Google 地點 API。評分在 Google 篩選，評論數與排序在手機上處理；房價按「💰 比價」才查（SerpApi）。'
        : src === 'serp'
          ? '資料來源：SerpApi。評分、星級、排序由 Google 篩選（換條件需重新搜尋）；評論數在手機上篩選，不耗額度。'
          : '';
    }
    var typed = ghVal('gh-area').trim();
    var mapped = typed && aiAreaMap()[typed];
    var an = document.getElementById('gh-ai-note');
    if (an) {
      an.textContent = mapped && mapped !== typed ? '🤖 AI 解讀為：「' + mapped + '」（不準的話可改寫上方文字）' : '';
      an.classList.toggle('hidden', !an.textContent);
    }
    var box = document.getElementById('gh-ai-box');
    if (box) box.classList.toggle('hidden', !aiEnabled());
  }

  api.ghMode = function (mode) {
    gh.mode = mode === 'google' ? 'google' : 'curated';
    try { localStorage.setItem(GH_MODE_KEY, gh.mode); } catch (e) { }
    ghApplyMode();
  };

  function ghApplyMode() {
    var g = gh.mode === 'google';
    ghUpdateSrc();
    var on = 'flex-1 px-4 py-2.5 rounded-xl text-sm font-extrabold transition bg-indigo-600 text-white shadow-sm';
    var off = 'flex-1 px-4 py-2.5 rounded-xl text-sm font-extrabold transition t-text-secondary';
    var b1 = document.getElementById('gh-mode-curated'), b2 = document.getElementById('gh-mode-google');
    if (b1) b1.className = g ? off : on;
    if (b2) b2.className = g ? on : off;
    document.querySelectorAll('[data-curated-only]').forEach(function (el) { el.classList.toggle('hidden', g); });
    var panel = document.getElementById('gh-panel');
    if (panel) panel.classList.toggle('hidden', !g);
    if (g) ghRender();
  }

  function ghSelect(id, label, options) {
    return '<div><label for="' + id + '" class="block text-xs font-bold t-text-muted uppercase tracking-wider mb-1.5">' + label + '</label>' +
      '<select id="' + id + '" class="t-input w-full rounded-xl border px-3 py-2.5 text-sm font-semibold outline-none">' +
      options.map(function (o) { return '<option value="' + o[0] + '">' + o[1] + '</option>'; }).join('') + '</select></div>';
  }

  function ghInitUI() {
    var section = document.getElementById('tab-hotels');
    var filterCard = document.getElementById('hotel-city') && document.getElementById('hotel-city').closest('.t-card');
    var results = document.getElementById('hotel-results-container');
    if (!section || !filterCard || !results) return;

    // 精選模式專用的元素：關鍵字、排序、住宿類型、精選結果
    var kw = document.getElementById('hotel-search');
    var sort = document.getElementById('hotel-sort');
    var chips = document.querySelector('.hotel-cat-chip');
    [kw && kw.parentElement, sort && sort.parentElement, chips && chips.parentElement, results.parentElement].forEach(function (el) {
      if (el) el.setAttribute('data-curated-only', '');
    });

    var toggle = document.createElement('div');
    toggle.className = 'flex p-1 rounded-2xl t-subtle border gap-1';
    toggle.innerHTML =
      '<button id="gh-mode-curated" onclick="__live.ghMode(\'curated\')">⭐ 精選推薦</button>' +
      '<button id="gh-mode-google" onclick="__live.ghMode(\'google\')">🔍 Google 全區搜尋</button>';
    section.insertBefore(toggle, filterCard);

    var panel = document.createElement('div');
    panel.id = 'gh-panel';
    panel.className = 'space-y-4 hidden';
    panel.innerHTML =
      '<div class="t-card rounded-3xl border p-5 sm:p-6 space-y-4">' +
        '<div><label for="gh-area" class="block text-xs font-bold t-text-muted uppercase tracking-wider mb-1.5">指定地區（選填）</label>' +
          '<input id="gh-area" type="text" placeholder="例如：恩納村、石垣島；有本地 AI 時也可描述「沖繩海邊適合親子」" class="t-input w-full rounded-xl border px-3.5 py-2.5 text-sm font-semibold outline-none" />' +
          '<p id="gh-ai-note" class="hidden mt-1.5 text-[0.6875rem] font-bold text-indigo-500"></p></div>' +
        '<div class="grid grid-cols-1 sm:grid-cols-3 gap-3">' +
          ghSelect('gh-sort', '排序', [['13', '最多評論'], ['3', '最低價'], ['8', '最高評分'], ['', 'Google 相關度']]) +
          ghSelect('gh-rating', 'Google 評分', [['', '不限'], ['7', '3.5 以上'], ['8', '4.0 以上'], ['9', '4.5 以上']]) +
          ghSelect('gh-class', '飯店星級', [['', '不限'], ['3,4,5', '三星以上'], ['4,5', '四星以上'], ['5', '五星']]) +
        '</div>' +
        '<div class="flex items-center gap-2 overflow-x-auto no-scrollbar">' +
          '<span class="text-xs font-bold t-text-muted shrink-0">評論數：</span>' +
          [[0, '不限'], [300, '300 以上'], [500, '500 以上'], [1000, '1000 以上']].map(function (r) {
            return '<button data-ghrev="' + r[0] + '" class="gh-rev-chip shrink-0 px-3.5 py-1.5 rounded-full text-xs font-bold transition cursor-pointer">' + r[1] + '</button>';
          }).join('') +
        '</div>' +
        '<button id="gh-search-btn" onclick="__live.ghSearch(false)" class="w-full py-3 rounded-2xl bg-indigo-600 text-white text-sm font-extrabold">🔍 搜尋飯店</button>' +
        '<p class="text-[0.6875rem] t-text-muted"><span id="gh-src-note"></span> 相同條件 3 小時內不重複計算。</p>' +
        '<div id="gh-ai-box" class="hidden rounded-2xl t-subtle border p-3 space-y-2">' +
          '<div class="text-xs font-extrabold t-text-primary">🤖 AI 幫我挑（本地 AI，不耗 Google／SerpApi 額度）</div>' +
          '<div class="flex gap-2"><input id="gh-ai-need" type="text" placeholder="例如：近海灘、適合帶小孩、評價穩定" class="t-input flex-1 min-w-0 rounded-xl border px-3 py-2 text-sm font-semibold outline-none" />' +
          '<button onclick="__live.ghAiPick()" class="shrink-0 px-4 py-2 rounded-xl bg-indigo-600 text-white text-sm font-extrabold">挑選</button></div>' +
        '</div>' +
      '</div>' +
      '<div id="gh-results" class="space-y-4"></div>';
    section.appendChild(panel);

    function paintRevChips() {
      document.querySelectorAll('.gh-rev-chip').forEach(function (c) {
        var active = Number(c.dataset.ghrev) === gh.minReviews;
        c.className = 'gh-rev-chip shrink-0 px-3.5 py-1.5 rounded-full text-xs font-bold transition cursor-pointer ' +
          (active ? 'bg-teal-600 text-white shadow-sm' : 't-chip-inactive');
      });
    }
    panel.addEventListener('click', function (e) {
      var c = e.target.closest && e.target.closest('.gh-rev-chip');
      if (!c) return;
      var v = Number(c.dataset.ghrev);
      gh.minReviews = gh.minReviews === v ? 0 : v;   // 再按一次＝不限
      paintRevChips();
      ghRender();
    });
    paintRevChips();

    // 條件變更：有快取就直接顯示，沒有就提示按搜尋（不自動花額度）
    ['gh-sort', 'gh-rating', 'gh-class', 'hotel-city', 'hotel-checkin', 'hotel-checkout'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.addEventListener('change', function () { gh.error = ''; gh.expanded = {}; gh.aiPicks = null; if (gh.mode === 'google') ghRender(); });
    });
    var area = document.getElementById('gh-area');
    if (area) {
      area.addEventListener('input', function () { gh.error = ''; gh.aiPicks = null; if (gh.mode === 'google') ghRender(); });
      area.addEventListener('keydown', function (e) { if (e.key === 'Enter') { area.blur(); api.ghSearch(false); } });
    }
    ghApplyMode();
  }

  window.addEventListener('DOMContentLoaded', ghInitUI);

  // ==========================================================================
  // 篩選按鈕：再按一次已選取的項目＝取消篩選（回到「全部」）
  // ==========================================================================
  var TOGGLE_GROUPS = [
    { cls: 'hotel-cat-chip', attr: 'hcat', current: function () { return state.hotelCatFilter; } },
    { cls: 'nat-chip', attr: 'nat', current: function () { return state.natFilter; } },
    { cls: 'type-chip', attr: 'type', current: function () { return state.typeFilter; } }
  ];
  document.addEventListener('click', function (e) {
    var target = e.target && e.target.closest ? e.target : null;
    if (!target) return;
    for (var i = 0; i < TOGGLE_GROUPS.length; i++) {
      var g = TOGGLE_GROUPS[i];
      var chip = target.closest('.' + g.cls);
      if (!chip) continue;
      var val = chip.dataset[g.attr];
      if (val !== 'ALL' && val === g.current()) {
        var all = document.querySelector('.' + g.cls + '[data-' + g.attr + '="ALL"]');
        if (all) {
          e.stopPropagation();
          e.preventDefault();
          all.click();
        }
      }
      return;
    }
  }, true);

  window.addEventListener('DOMContentLoaded', initSettings);

  function ghRefresh() {
    if (gh.mode === 'google') ghRender(); else ghUpdateSrc();
  }

  function initPlacesSettings() {
    var input = document.getElementById('places-key-input');
    var save = document.getElementById('places-key-save');
    var clear = document.getElementById('places-key-clear');
    if (!input || !save) return;
    function paint() {
      var on = placesEnabled();
      setText('places-key-status', on ? '✅ 已設定（' + B.getPlacesKeyHint() + '）' : '尚未設定');
      if (clear) clear.classList.toggle('hidden', !on);
    }
    if (!hasBridge || !B.hasPlacesKey) {
      setText('places-key-status', '僅在 Android App 中提供');
      input.disabled = save.disabled = true;
      return;
    }
    paint();
    save.onclick = function () {
      var k = input.value.trim();
      if (k.length < 20) { showToast('請貼上完整的 Google API 金鑰'); return; }
      save.disabled = true;
      setText('places-key-msg', '測試金鑰中…（只查地點編號，不計入評分額度）');
      callNative('placesTestSave', [k]).then(function () {
        input.value = '';
        setText('places-key-msg', '✅ 金鑰可用，已儲存');
        showToast('已設定 Google 地點 API，飯店全區搜尋改用免費額度 🗺️');
        paint();
        ghRefresh();
      }).catch(function (e) {
        setText('places-key-msg', '⚠️ ' + friendlyError(e.message));
      }).then(function () { save.disabled = false; });
    };
    if (clear) clear.onclick = function () {
      B.clearPlacesKey();
      setText('places-key-msg', '');
      showToast('已清除 Google 地點 API 金鑰');
      paint();
      ghRefresh();
    };
  }

  function initAiSettings() {
    var url = document.getElementById('ai-url');
    var key = document.getElementById('ai-key');
    var model = document.getElementById('ai-model');
    var load = document.getElementById('ai-load-models');
    var test = document.getElementById('ai-test-save');
    var clear = document.getElementById('ai-clear');
    if (!url || !model || !load || !test) return;
    if (!hasBridge || !B.aiGetConfig) {
      setText('ai-status', '僅在 Android App 中提供');
      [url, key, model, load, test].forEach(function (el) { if (el) el.disabled = true; });
      return;
    }
    var statusEl = document.getElementById('ai-status');
    function paint() {
      var c = aiConfig();
      if (statusEl) {
        statusEl.innerHTML = c.enabled
          ? '<div class="text-emerald-500">● 使用中：' + esc(c.model) + '</div>' +
            '<div class="font-semibold t-text-muted mt-0.5">' + esc(c.url) + (c.hasKey ? '　金鑰 ' + esc(c.keyHint) : '') + (c.pinned ? '　🔒 自簽憑證' : '') + '</div>'
          : '<span class="t-text-secondary">尚未設定・支援 llama.cpp、Ollama、LM Studio、vLLM 等 OpenAI 相容 API</span>';
      }
      if (clear) clear.classList.toggle('hidden', !c.enabled);
      if (c.url && !url.value) url.value = c.url;
      if (c.model && !Array.prototype.some.call(model.options, function (o) { return o.value === c.model; })) {
        model.innerHTML = '<option value="' + esc(c.model) + '">' + esc(c.model) + '</option>';
      }
      if (c.model) model.value = c.model;
    }
    function validUrl() {
      var u = url.value.trim();
      if (!u) return '';
      if (!/^https:\/\//i.test(u)) { setText('ai-msg', '⚠️ 只接受 https:// 開頭的網址'); return ''; }
      return u;
    }
    var certBox = document.getElementById('ai-cert-box');
    function hideCert() {
      if (certBox) { certBox.classList.add('hidden'); certBox.innerHTML = ''; }
    }
    function errText(e) {
      return String((e && e.message) || '沒有回應').replace(/^CERT_UNTRUSTED：/, '');
    }
    /** 自簽憑證：顯示指紋讓使用者和伺服器比對，同意後只信任這一張憑證，再重試。 */
    function certFlow(u, retry) {
      if (!certBox || !B.aiFetchCert) return;
      certBox.classList.remove('hidden');
      certBox.innerHTML = '<div class="font-bold t-text-secondary">讀取伺服器憑證中…</div>';
      callNative('aiFetchCert', [u]).then(function (body) {
        var c = JSON.parse(body);
        var fp = c.sha256.match(/.{2}/g).join(':');
        certBox.innerHTML =
          '<div class="font-extrabold text-amber-600">' + (c.changed
            ? '⚠️ 伺服器憑證和先前信任的不同！除非你剛更換過憑證，否則請不要信任。'
            : '🔐 這台伺服器的憑證不是由公開憑證機構簽發' + (c.selfSigned ? '（自簽憑證）' : '') + '，請確認是你自己的伺服器。') + '</div>' +
          '<div class="t-text-secondary">主機：<b>' + esc(c.host) + '</b>　有效期限至：<b>' + esc(c.notAfter) + '</b></div>' +
          '<div class="t-text-secondary break-all">憑證：' + esc(c.subject) + '</div>' +
          '<div class="t-text-secondary">SHA-256 指紋：</div>' +
          '<div class="font-mono font-bold t-text-primary break-all rounded-lg t-card border px-2 py-1.5">' + fp + '</div>' +
          '<div class="t-text-muted">在伺服器上執行 <span class="font-mono">openssl x509 -in 憑證檔.pem -noout -fingerprint -sha256</span>，結果一致才信任。信任後 App 只接受這一張憑證，憑證更換時會再提醒你。</div>' +
          '<div class="flex gap-2 pt-1">' +
            '<button type="button" id="ai-cert-trust" class="flex-1 px-3 py-2 rounded-xl bg-amber-500 text-white text-sm font-extrabold">指紋一致，信任此憑證</button>' +
            '<button type="button" id="ai-cert-cancel" class="px-3 py-2 rounded-xl t-subtle border t-text-secondary text-sm font-bold">取消</button>' +
          '</div>';
        document.getElementById('ai-cert-cancel').onclick = function () { hideCert(); setText('ai-msg', '已取消，未信任此憑證'); };
        document.getElementById('ai-cert-trust').onclick = function () {
          var err = B.aiTrustCert(u, c.sha256);
          if (err) { setText('ai-msg', '⚠️ ' + err); return; }
          hideCert();
          setText('ai-msg', '🔒 已信任此憑證，重新連線中…');
          retry();
        };
      }).catch(function (e) {
        certBox.innerHTML = '<div class="font-bold text-rose-500">⚠️ 無法讀取伺服器憑證：' + esc(errText(e)) + '</div>';
      });
    }
    // 已套用過的網址與模型（不記金鑰），從網址右側 ▾ 叫出
    var HIST_KEY = 'asiatrip-ai-history';
    var histBtn = document.getElementById('ai-hist-btn');
    var histEl = document.getElementById('ai-hist');
    var preferModel = '';
    function hist() {
      try { return JSON.parse(localStorage.getItem(HIST_KEY) || '[]') || []; } catch (e) { return []; }
    }
    function saveHist(list) {
      try { localStorage.setItem(HIST_KEY, JSON.stringify(list.slice(0, 8))); } catch (e) { }
    }
    function remember() {
      var c = aiConfig();
      if (!c.enabled) return;
      saveHist([{ url: c.url, model: c.model, pinned: !!c.pinned, at: Date.now() }]
        .concat(hist().filter(function (x) { return !(x.url === c.url && x.model === c.model); })));
    }
    function renderHist() {
      var h = hist();
      histEl.innerHTML = h.length ? h.map(function (x, i) {
        return '<li class="flex items-center gap-2 rounded-lg px-2.5 py-2 cursor-pointer hover:bg-indigo-500/10" data-i="' + i + '">' +
          '<div class="flex-1 min-w-0"><div class="text-sm font-bold t-text-primary break-all">' + esc(x.model) + '</div>' +
          '<div class="text-[0.6875rem] t-text-muted break-all">' + esc(x.url) + (x.pinned ? '・自簽憑證' : '') + '</div></div>' +
          '<button type="button" data-del="' + i + '" aria-label="刪除" class="shrink-0 w-8 h-8 rounded-full t-text-muted text-sm">✕</button></li>';
      }).join('') : '<li class="px-2.5 py-2 text-xs t-text-muted">尚無紀錄：測試並套用成功後會自動記住網址與模型</li>';
    }
    if (histBtn && histEl) {
      histBtn.onclick = function () { renderHist(); histEl.classList.toggle('hidden'); };
      histEl.onclick = function (e) {
        var del = e.target.closest('[data-del]');
        var h = hist();
        if (del) { h.splice(Number(del.getAttribute('data-del')), 1); saveHist(h); renderHist(); return; }
        var li = e.target.closest('li[data-i]');
        if (!li) return;
        var x = h[Number(li.getAttribute('data-i'))];
        histEl.classList.add('hidden');
        url.value = x.url;
        preferModel = x.model;
        model.innerHTML = '<option value="' + esc(x.model) + '">' + esc(x.model) + '</option>';
        loadModels(false);
      };
    }
    var lastLoaded = '';
    function loadModels(auto) {
      var u = validUrl();
      if (!u) { if (!auto) setText('ai-msg', '⚠️ 請輸入 https:// 開頭的網址'); return; }
      var sig = u + '|' + key.value;
      if (auto && sig === lastLoaded) return;
      lastLoaded = sig;
      load.disabled = true;
      setText('ai-msg', '讀取模型清單中…');
      hideCert();
      callNative('aiModels', [u, key.value.trim()]).then(function (body) {
        var d = JSON.parse(body);
        var ids = (d.data || d.models || []).map(function (m) { return typeof m === 'string' ? m : (m.id || m.name || m.model); }).filter(Boolean);
        if (!ids.length) throw new Error('伺服器沒有回傳任何模型');
        var cur = preferModel || aiConfig().model;
        model.innerHTML = ids.map(function (id) { return '<option value="' + esc(id) + '">' + esc(id) + '</option>'; }).join('');
        if (ids.indexOf(cur) >= 0) model.value = cur;
        setText('ai-msg', '找到 ' + ids.length + ' 個模型，選好後按「測試並套用」');
      }).catch(function (e) {
        lastLoaded = '';
        if (/CERT_UNTRUSTED/.test(e.message)) {
          setText('ai-msg', '⚠️ 伺服器憑證無法驗證（可能是自簽憑證），請確認下方指紋');
          certFlow(u, function () { loadModels(false); });
        } else {
          setText('ai-msg', '⚠️ ' + errText(e));
        }
      }).then(function () { load.disabled = false; });
    }
    paint();
    load.onclick = function () { loadModels(false); };
    url.addEventListener('change', function () { loadModels(true); });
    key.addEventListener('change', function () { if (url.value.trim()) loadModels(true); });
    test.onclick = function () {
      var u = validUrl();
      if (!u) { setText('ai-msg', '⚠️ 請輸入 https:// 開頭的網址'); return; }
      if (!model.value) { setText('ai-msg', '⚠️ 請先讀取並選擇模型'); return; }
      test.disabled = true;
      setText('ai-msg', '測試中…（只要求回覆幾個字）');
      callNative('aiTestSave', [u, key.value.trim(), model.value]).then(function () {
        key.value = '';
        setText('ai-msg', '✅ 測試成功，已套用 ' + model.value);
        preferModel = '';
        remember();
        showToast('本地 AI 已套用 🤖');
        paint();
        ghRefresh();
      }).catch(function (e) {
        if (/CERT_UNTRUSTED/.test(e.message)) {
          setText('ai-msg', '⚠️ 伺服器憑證無法驗證（可能是自簽憑證），請確認下方指紋');
          certFlow(u, function () { test.onclick(); });
        } else {
          setText('ai-msg', '⚠️ 測試失敗，未套用：' + errText(e));
        }
      }).then(function () { test.disabled = false; });
    };
    if (clear) clear.onclick = function () {
      B.aiClear();
      url.value = '';
      key.value = '';
      model.innerHTML = '<option value="">輸入網址後自動讀取</option>';
      setText('ai-msg', '');
      hideCert();
      showToast('已清除本地 AI 設定');
      paint();
      ghRefresh();
    };
  }

  // ==========================================================================
  // App 更新視窗（底部彈出，跟隨深淺主題；下載與安裝由原生端處理）
  // ==========================================================================
  var upd = { info: null, el: null };

  function notesHTML(text) {
    var lines = String(text || '').split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean);
    if (!lines.length) return '<p class="t-text-muted">（無更新說明）</p>';
    return lines.map(function (l) {
      var bullet = /^[-*•]\s+/.test(l);
      var t = esc(l.replace(/^[-*•]\s+/, '').replace(/^#+\s*/, '')).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
      return bullet ? '<div class="flex gap-1.5"><span>•</span><span>' + t + '</span></div>' : '<p>' + t + '</p>';
    }).join('');
  }

  function closeUpdateSheet() {
    if (upd.el) upd.el.remove();
    upd.el = null;
  }

  function openUpdateSheet(info) {
    closeUpdateSheet();
    upd.info = info;
    var mb = info.size > 0 ? (info.size / 1048576).toFixed(1) + ' MB' : '';
    var wrap = document.createElement('div');
    wrap.className = 'fixed inset-0 z-[80] flex items-end sm:items-center justify-center';
    wrap.innerHTML =
      '<div data-upd-close class="absolute inset-0 bg-black/50"></div>' +
      '<div class="t-card relative w-full sm:max-w-lg border rounded-t-3xl sm:rounded-3xl p-5 pb-6 space-y-3 shadow-2xl max-h-[88vh] overflow-y-auto">' +
        '<div class="w-10 h-1.5 rounded-full t-subtle border mx-auto sm:hidden"></div>' +
        '<div><h3 class="text-lg font-extrabold t-text-primary">🎉 發現新版本 ' + esc(info.tag) + '</h3>' +
          '<div class="text-xs t-text-muted mt-0.5">目前 ' + esc(info.current) + (mb ? '・下載 ' + mb : '') + '</div></div>' +
        '<div class="rounded-2xl t-subtle border p-3 text-sm t-text-secondary space-y-1 max-h-[38vh] overflow-y-auto break-words">' + notesHTML(info.notes) + '</div>' +
        '<div id="upd-prog" class="space-y-2"></div>' +
        '<button type="button" id="upd-go" class="w-full py-3 rounded-2xl bg-indigo-600 text-white text-sm font-extrabold">下載並安裝</button>' +
        '<div class="grid grid-cols-2 gap-2">' +
          '<button type="button" id="upd-later" class="py-2.5 rounded-xl t-subtle border t-text-secondary text-sm font-bold">稍後</button>' +
          '<button type="button" id="upd-skip" class="py-2.5 rounded-xl text-sm font-bold t-text-muted">略過此版本</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(wrap);
    upd.el = wrap;
    wrap.querySelector('[data-upd-close]').onclick = closeUpdateSheet;
    wrap.querySelector('#upd-later').onclick = closeUpdateSheet;
    wrap.querySelector('#upd-skip').onclick = function () {
      if (hasBridge && B.updateSkip) B.updateSkip();
      closeUpdateSheet();
      showToast('已略過 ' + info.tag + '，仍可在設定中手動檢查更新');
    };
    wrap.querySelector('#upd-go').onclick = function () {
      if (hasBridge && B.updateInstall) B.updateInstall();
    };
  }

  /** 原生端事件：available / permission / downloading / progress / done / error / cancelled。 */
  window.__onUpdateEvent = function (ev) {
    if (!ev) return;
    if (ev.state === 'available') { openUpdateSheet(ev); return; }
    if (!upd.el && upd.info) openUpdateSheet(upd.info);
    if (!upd.el) return;
    var prog = upd.el.querySelector('#upd-prog');
    var go = upd.el.querySelector('#upd-go');
    var later = upd.el.querySelector('#upd-later');
    var skip = upd.el.querySelector('#upd-skip');
    function line(cls, text) { return '<div class="rounded-xl border px-3 py-2 text-xs font-bold ' + cls + '">' + esc(text) + '</div>'; }
    function bar(pct) {
      return '<div class="h-2.5 rounded-full t-subtle border overflow-hidden"><div class="h-full bg-indigo-600 transition-all" style="width:' + pct + '%"></div></div>';
    }
    skip.classList.remove('hidden');
    if (ev.state === 'permission') {
      prog.innerHTML = line('bg-amber-500/10 border-amber-500/40 text-amber-600', '請在系統設定允許本 App「安裝未知應用程式」，返回後會自動繼續下載');
    } else if (ev.state === 'downloading' || ev.state === 'progress') {
      var pct = ev.pct || 0;
      prog.innerHTML = bar(pct) + (ev.total ? '<div class="text-[0.6875rem] t-text-muted text-right">' +
        (ev.done / 1048576).toFixed(1) + ' / ' + (ev.total / 1048576).toFixed(1) + ' MB</div>' : '');
      go.disabled = true;
      go.textContent = '下載中 ' + pct + '%';
      later.textContent = '取消下載';
      later.onclick = function () { if (B.updateCancel) B.updateCancel(); };
      skip.classList.add('hidden');
    } else if (ev.state === 'done') {
      prog.innerHTML = bar(100) + line('t-emerald-soft', '下載完成，請在系統視窗按「更新」完成安裝');
      go.disabled = true;
      go.textContent = '等待安裝…';
      later.textContent = '關閉';
      later.onclick = closeUpdateSheet;
    } else if (ev.state === 'error' || ev.state === 'cancelled') {
      prog.innerHTML = line(ev.state === 'error' ? 'border-rose-500/40 bg-rose-500/10 text-rose-500' : 't-subtle t-text-secondary', ev.msg || '已取消');
      go.disabled = false;
      go.textContent = '重試';
      later.textContent = '稍後';
      later.onclick = closeUpdateSheet;
    }
  };

  window.addEventListener('DOMContentLoaded', initPlacesSettings);
  window.addEventListener('DOMContentLoaded', initAiSettings);
})();
