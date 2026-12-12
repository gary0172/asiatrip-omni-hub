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
    var p = callNative('flightSearch', [key]).then(function (body) {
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
    byKey: {}
  };
  try { gh.mode = localStorage.getItem(GH_MODE_KEY) === 'google' ? 'google' : 'curated'; } catch (e) { }

  function ghVal(id) {
    var el = document.getElementById(id);
    return el ? el.value : '';
  }

  function ghArea() {
    var typed = ghVal('gh-area').trim();
    if (typed) return typed;
    var city = ghVal('hotel-city');
    if (!city || city === 'ALL') return '';
    return CITY_QUERY[city] || city;
  }

  function ghBaseParams() {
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
      var tok = d.serpapi_pagination && d.serpapi_pagination.next_page_token;
      if (!tok) break;
      params = Object.assign({}, base, { next_page_token: tok });
    }
    return pages;
  }

  function ghNextParams(base, pages) {
    var last = pages[pages.length - 1];
    var tok = last && last.serpapi_pagination && last.serpapi_pagination.next_page_token;
    return tok ? Object.assign({}, base, { next_page_token: tok }) : null;
  }

  function ghProps(pages) {
    var seen = {};
    var out = [];
    pages.forEach(function (d) {
      (d.properties || []).forEach(function (p) {
        var k = p.property_token || p.name;
        if (!k || seen[k]) return;
        seen[k] = true;
        p.__key = String(k).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 60) || ('p' + out.length);
        out.push(p);
      });
    });
    return out;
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
    var maps = 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(p.name + ' ' + ghArea());
    var exp = gh.expanded[p.__key];
    var btn = 'px-3 py-2 rounded-xl text-xs font-bold transition flex items-center justify-center gap-1 ';
    return '<div class="t-card rounded-3xl border overflow-hidden">' +
      '<div class="flex gap-3 p-3 sm:p-4">' +
        (img ? '<img src="' + esc(img) + '" alt="" loading="lazy" class="w-24 h-24 sm:w-32 sm:h-28 rounded-2xl object-cover shrink-0 bg-slate-200" />'
             : '<div class="w-24 h-24 sm:w-32 sm:h-28 rounded-2xl t-subtle border flex items-center justify-center text-3xl shrink-0">🏨</div>') +
        '<div class="min-w-0 flex-1 space-y-1.5">' +
          '<h4 class="text-sm sm:text-base font-extrabold t-text-primary leading-snug">' + esc(p.name) + '</h4>' +
          '<div class="flex flex-wrap items-center gap-1.5 text-[0.6875rem] font-bold">' +
            (p.overall_rating != null ? '<span class="px-2 py-0.5 rounded-md bg-amber-400 text-slate-900">Google ' + Number(p.overall_rating).toFixed(1) + ' ★</span>' : '') +
            (p.reviews ? '<span class="t-text-secondary">' + Number(p.reviews).toLocaleString('zh-TW') + ' 則評論</span>' : '<span class="t-text-muted">尚無評論數</span>') +
            (stars ? '<span class="px-1.5 py-0.5 rounded-md t-subtle border t-text-secondary">' + stars + ' 星級</span>' : '') +
          '</div>' +
          (amen.length ? '<div class="text-[0.6875rem] t-text-muted truncate">' + esc(amen.join(' · ')) + '</div>' : '') +
          '<div class="flex items-end justify-between gap-2 pt-1">' +
            '<div><div class="text-[0.625rem] font-semibold t-text-muted">每晚最低（2 位成人）</div>' +
              '<div class="text-lg font-extrabold text-indigo-500">' + (typeof price === 'number' ? formatTWD(price) : '—') + '</div></div>' +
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
    if (!prices.length) return '<p class="text-xs t-text-muted">Google 未提供此日期的訂房網站房價</p>';
    var min = prices[0].price;
    return '<div class="rounded-2xl t-subtle border p-3 space-y-2">' +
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
    if (!liveEnabled()) {
      box.innerHTML = '<div class="t-card rounded-3xl border p-8 text-center space-y-3"><div class="text-4xl">🔑</div>' +
        '<p class="font-bold t-text-primary">Google 全區搜尋需要 SerpApi 金鑰</p>' +
        (hasBridge ? '<button onclick="__live.goSettings()" class="px-4 py-2 rounded-xl bg-indigo-600 text-white text-sm font-bold">前往設定</button>'
                   : '<p class="text-xs t-text-muted">此功能僅在 Android App 中提供</p>') + '</div>';
      return;
    }
    var base = ghBaseParams();
    var pages = ghArea() ? ghPages(base) : [];
    if (!pages.length) {
      var msg = gh.loadingFirst ? spinner('正在搜尋 Google 飯店…')
        : (gh.error ? '<p class="font-bold text-rose-500">⚠️ ' + esc(gh.error) + '</p>' : '');
      box.innerHTML = '<div class="t-card rounded-3xl border p-8 text-center space-y-3">' +
        (msg || '<div class="text-4xl">🔍</div><p class="font-bold t-text-primary">' +
          (ghArea() ? '按「搜尋 Google 飯店」列出「' + esc(ghArea()) + '」的飯店' : '請在上方選擇城市，或輸入地區名稱') + '</p>' +
          '<p class="text-xs t-text-muted">每次搜尋約 20 間、使用 1 次額度；評論數篩選不耗額度</p>') +
        '</div>';
      return;
    }
    var all = ghProps(pages);
    var list = all.filter(function (p) { return !gh.minReviews || (p.reviews || 0) >= gh.minReviews; });
    var next = ghNextParams(base, pages);
    var fetched = new Date(Math.min.apply(null, pages.map(function (d) { return d.__fetchedAt; })));
    var hh = ('0' + fetched.getHours()).slice(-2) + ':' + ('0' + fetched.getMinutes()).slice(-2);
    box.innerHTML =
      '<div class="flex flex-wrap items-center justify-between gap-2 rounded-2xl t-emerald-soft border px-4 py-2.5 text-xs font-bold">' +
        '<span>✅ Google 飯店 · 「' + esc(ghArea()) + '」顯示 ' + list.length + ' / 已載入 ' + all.length + ' 間 · ' + hh + '</span>' +
        '<button onclick="__live.ghSearch(true)" class="underline">🔄 重新搜尋</button>' +
      '</div>' +
      (list.length
        ? '<div class="grid grid-cols-1 md:grid-cols-2 gap-4">' + list.map(ghCardHTML).join('') + '</div>'
        : '<div class="t-card rounded-3xl border p-8 text-center text-sm t-text-muted">已載入的飯店中沒有符合評論數條件的，可放寬條件或載入更多</div>') +
      (next
        ? '<button onclick="__live.ghMore()" class="w-full py-3 rounded-2xl t-card border text-sm font-extrabold text-indigo-500"' + (gh.loadingMore ? ' disabled' : '') + '>' +
            (gh.loadingMore ? '載入中…' : '⬇️ 載入更多飯店（約 20 間，使用 1 次額度）') + '</button>'
        : '<p class="text-center text-xs t-text-muted py-2">已載入全部搜尋結果</p>');
  }

  api.ghSearch = function (force) {
    if (!liveEnabled()) { ghRender(); return; }
    if (!ghArea()) { showToast('請先選擇城市或輸入地區'); return; }
    var base = ghBaseParams();
    if (!base.check_in_date || !base.check_out_date) { showToast('請先選擇入住與退房日期'); return; }
    if (force) {
      var pg = ghPages(base);
      var params = base;
      pg.forEach(function (d) {
        cacheDrop(JSON.stringify(params));
        var tok = d.serpapi_pagination && d.serpapi_pagination.next_page_token;
        if (tok) params = Object.assign({}, base, { next_page_token: tok });
      });
    }
    var wasCached = !!cacheGet(JSON.stringify(base));
    gh.error = '';
    gh.loadingFirst = true;
    gh.expanded = {};
    ghRender();
    apiSearch(base).then(function () {
      showToast(wasCached ? '已顯示 3 小時內的搜尋結果（未使用額度）' : '已取得 Google 飯店搜尋結果 🏨');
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
      var prices = hotelPrices(p);
      var low = p.rate_per_night && p.rate_per_night.extracted_lowest;
      state.watchlist.hotels.push({
        id: id, name: p.name, city: ghArea(),
        lowestPrice: typeof low === 'number' ? low : (prices[0] ? prices[0].price : 0),
        sourceLabel: prices[0] ? prices[0].source : 'Google 飯店'
      });
      showToast('已將 ' + p.name + ' 加入收藏與預算');
    }
    updateBadges();
    ghRender();
    if (state.activeTab === 'budget') renderWatchlistAndBudget();
  };

  api.ghMode = function (mode) {
    gh.mode = mode === 'google' ? 'google' : 'curated';
    try { localStorage.setItem(GH_MODE_KEY, gh.mode); } catch (e) { }
    ghApplyMode();
  };

  function ghApplyMode() {
    var g = gh.mode === 'google';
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
          '<input id="gh-area" type="text" placeholder="例如：恩納村、石垣島、北谷；留空則使用上方城市" class="t-input w-full rounded-xl border px-3.5 py-2.5 text-sm font-semibold outline-none" /></div>' +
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
        '<button onclick="__live.ghSearch(false)" class="w-full py-3 rounded-2xl bg-indigo-600 text-white text-sm font-extrabold">🔍 搜尋 Google 飯店（1 次額度）</button>' +
        '<p class="text-[0.6875rem] t-text-muted">評分、星級、排序由 Google 篩選（換條件需重新搜尋）；評論數在手機上篩選，不耗額度。相同條件 3 小時內不重複計算。</p>' +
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
      if (el) el.addEventListener('change', function () { gh.error = ''; gh.expanded = {}; if (gh.mode === 'google') ghRender(); });
    });
    var area = document.getElementById('gh-area');
    if (area) {
      area.addEventListener('input', function () { gh.error = ''; if (gh.mode === 'google') ghRender(); });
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
})();
