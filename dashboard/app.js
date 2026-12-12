// Token Radar's dashboard, radar-3. Reads window.RADAR (data.js, written by main.ts) and renders
// three lanes over all 758 protocols. The cover self-check refits the model in the browser
// (fit.js) and recomputes every row, verdict, rank interval and value driver.
(function () {
  'use strict';

  var DATA = window.RADAR;
  if (!DATA) return;
  var BOOT = DATA.fit.bootstrap, DRV = DATA.fit.drivers, RF = window.RadarFit;
  var app = document.getElementById('board');
  var WATCH = {};
  DATA.watchlist.forEach(function (s) { WATCH[s] = true; });
  var state = { q: '', category: 'all', chain: 'all', watchOnly: false, lane: 'ranked', verdict: 'all', sort: 'implied', dir: -1, selected: null };

  var liveLane = DATA.lanes.filter(function (l) { return l.lane === 'live-token'; })
    .sort(function (a, b) { return (b.mcap_usd || 0) - (a.mcap_usd || 0) || b.tvl_usd - a.tvl_usd; });
  var asideLane = DATA.lanes.filter(function (l) { return l.lane === 'set-aside'; })
    .map(function (l) { l.model_ev = Math.max(1, Math.round((l.launch_value_usd || 0) * (l.odds_1y || 0))); return l; })
    .sort(function (a, b) { return b.model_ev - a.model_ev || b.tvl_usd - a.tvl_usd; });
  var verdictCounts = { farm: 0, thin: 0, skip: 0 };
  DATA.rows.forEach(function (r) { verdictCounts[r.farm.verdict]++; });

  var usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return usd.format(n);
  }
  function fmtMoney2(n) { return '$' + n.toFixed(2); }
  function fmtPct(n) { return n === null || n === undefined || !isFinite(n) ? 'n/a' : (n > 0 ? '+' : '') + n.toFixed(2) + '%'; }
  function fmtAge(days) {
    if (days === null || days === undefined) return 'unknown';
    return days >= 365 ? (days / 365).toFixed(1) + 'y' : Math.max(0, Math.round(days)) + 'd';
  }
  function fmtOdds(n) { return (n * 100).toFixed(1) + '%'; }

  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (k === 'class') node.className = attrs[k];
        else if (k === 'text') node.textContent = attrs[k];
        else if (k === 'html') node.innerHTML = attrs[k];
        else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), attrs[k]);
        else if (attrs[k] !== null && attrs[k] !== undefined) node.setAttribute(k, attrs[k]);
      });
    }
    for (var i = 2; i < arguments.length; i++) {
      var child = arguments[i];
      if (child === null || child === undefined) continue;
      if (Array.isArray(child)) child.forEach(function (c) { if (c) node.appendChild(c); });
      else if (typeof child === 'string') node.appendChild(document.createTextNode(child));
      else node.appendChild(child);
    }
    return node;
  }

  function subP(t) { return el('p', { class: 'sub', text: t }); }
  function numTd(t, cls) { return el('td', { class: 'num' + (cls ? ' ' + cls : ''), text: t }); }
  var asc = function (a, b) { return a - b; };
  function h2(t) { return el('h2', { text: t }); }
  function subSpan(t) { return el('span', { class: 'sub', text: t }); }
  function eqBlock(rows) {
    return el('div', { class: 'equation' }, rows.map(function (pair) {
      return el('div', null, el('span', { text: pair[0] }), el('b', { class: 'num', text: pair[1] }));
    }));
  }
  function h3(t) { return el('h3', { text: t }); }

  // The farm verdict recomputed from a row's own numbers: lib/farm.ts arithmetic, checked live.
  function farmCheck(row) {
    var A = DATA.farm_assumptions;
    var chain = row.chains && row.chains.length ? row.chains[0] : 'its main chain';
    var farmers = Math.min(A.farmers_max, Math.max(A.farmers_min, Math.round(A.farmers_base * Math.pow(Math.max(row.tvl_usd, 1) / 1e6, A.farmers_exponent))));
    var age = row.age_days;
    var hold = age === null || age === undefined ? 30 : age < 180 ? 60 : age < 365 ? 45 : 30;
    var weeks = Math.floor(hold / 7);
    var gasTx = chain === 'Ethereum' ? A.gas_eth_usd : chain === 'Bitcoin' ? A.gas_btc_usd : A.gas_other_usd;
    var gas = (2 + weeks + 1) * gasTx;
    var hours = A.setup_hours + A.weekly_hours * weeks + A.claim_hours;
    var tiers = A.tiers_usd.map(function (cap) {
      var w = Math.sqrt(cap / A.average_farmer_capital_usd);
      var gross = row.implied_value_usd * A.pool_share * w * A.haircut / farmers;
      var costs = gas + cap * A.capital_rate * hold / 365;
      var net = gross - costs;
      var hourly = net / hours;
      var v = net <= 0 ? 'skip' : hourly >= A.farm_hourly_bar && gross >= A.farm_margin * costs ? 'farm' : 'thin';
      return { cap: cap, gross: gross, costs: costs, net: net, hourly: hourly, v: v };
    });
    var rec = tiers.filter(function (t) { return t.v === 'farm'; })[0] || tiers.filter(function (t) { return t.v === 'thin'; })[0] || tiers[0];
    return { verdict: rec.v, capital_usd: rec.cap, farmers_est: farmers, net_usd: rec.net };
  }

  // The cover self-check: live computations over the shipped data, not claims typed in.
  var selfCheckCache = null;
  function selfCheck() {
    if (selfCheckCache) return selfCheckCache;
    var covered = DATA.watchlist.filter(function (s) { return DATA.rows.some(function (r) { return r.slug === s; }); }).length;
    var accounted = DATA.rows.length + liveLane.length + asideLane.length;
    var refit = RF ? RF.fitAll(DATA.universe) : null;
    var maxDiff = null, valDiff = null;
    if (refit) {
      maxDiff = Math.max(Math.abs(refit.intercept - DATA.fit.intercept), Math.abs(refit.size_coef - DATA.fit.size_coef));
      DATA.fit.odds_weights.forEach(function (w, i) { maxDiff = Math.max(maxDiff, Math.abs(w - refit.odds_weights[i])); });
      valDiff = Math.max(
        Math.abs(refit.validation.valueH1.rmse - DATA.fit.validation.valueH1.rmse),
        Math.abs(refit.validation.valueH2.rmse - DATA.fit.validation.valueH2.rmse),
        Math.abs(refit.validation.oddsH1Auc - DATA.fit.validation.oddsH1Auc),
        Math.abs(refit.validation.oddsH2Auc - DATA.fit.validation.oddsH2Auc)
      );
    }
    var rowMismatch = 0, verdictMismatch = 0, driverMismatch = 0, intervalCovered = 0;
    var D = DRV;
    var ltMed = DATA.rows.map(function (r) { return Math.log10(Math.max(r.tvl_usd, 1)); }).sort(asc)[Math.floor(DATA.rows.length / 2)];
    var loMed = DATA.rows.map(function (r) { return Math.log10(Math.max(r.odds_1y, 1e-9)); }).sort(asc)[Math.floor(DATA.rows.length / 2)];
    var mediansOk = Math.abs(ltMed - D.lt_median) < 1e-9 && Math.abs(loMed - D.logodds_median) < 1e-9;
    DATA.rows.forEach(function (r) {
      if (RF && RF.impliedFrom(DATA.fit, r) !== r.implied_value_usd) rowMismatch++;
      var c = farmCheck(r);
      if (c.verdict !== r.farm.verdict || c.capital_usd !== r.farm.capital_usd || c.farmers_est !== r.farm.farmers_est || Math.abs(c.net_usd - r.farm.net_usd) > 0.02) verdictMismatch++;
      var sx = Math.pow(10, DATA.fit.size_coef * (Math.log10(Math.max(r.tvl_usd, 1)) - D.lt_median));
      var ox = Math.pow(10, Math.log10(Math.max(r.odds_1y, 1e-9)) - D.logodds_median);
      if (Math.abs(sx - r.size_x) > 0.002 || Math.abs(ox - r.odds_x) > 0.002) driverMismatch++;
      if (r.rank >= r.rank_p10 && r.rank <= r.rank_p90) intervalCovered++;
    });
    selfCheckCache = {
      covered: covered, accounted: accounted, maxDiff: maxDiff, valDiff: valDiff,
      rowMismatch: rowMismatch, verdictMismatch: verdictMismatch,
      driverMismatch: driverMismatch, intervalCovered: intervalCovered, mediansOk: mediansOk
    };
    return selfCheckCache;
  }

  var HASH_KEYS = [['q', 'q'], ['p', 'selected'], ['category', 'category'], ['chain', 'chain'], ['v', 'verdict']];
  function readHash() {
    var hash = window.location.hash.replace(/^#/, '');
    if (!hash) return;
    var params = new URLSearchParams(hash);
    HASH_KEYS.forEach(function (k) { if (params.get(k[0])) state[k[1]] = params.get(k[0]); });
    if (params.get('w') === '1') state.watchOnly = true;
    var tab = params.get('tab');
    if (tab === 'live' || tab === 'aside' || tab === 'ranked') state.lane = tab;
    else if (tab === 'pre-token') state.lane = 'ranked';
  }
  function writeHash() {
    var params = new URLSearchParams();
    HASH_KEYS.forEach(function (k) {
      var v = state[k[1]];
      if (v && v !== 'all') params.set(k[0], v);
    });
    if (state.watchOnly) params.set('w', '1');
    if (state.lane !== 'ranked') params.set('tab', state.lane);
    var next = params.toString();
    window.history.replaceState(null, '', next ? '#' + next : window.location.pathname + window.location.search);
  }

  function laneRows() {
    return state.lane === 'ranked' ? DATA.rows : state.lane === 'live' ? liveLane : asideLane;
  }
  function filteredRows() {
    var q = state.q.trim().toLowerCase();
    return laneRows().filter(function (r) {
      if (state.lane === 'ranked' && state.watchOnly && !WATCH[r.slug]) return false;
      if (state.lane === 'ranked' && state.verdict !== 'all' && r.farm.verdict !== state.verdict) return false;
      if (state.category !== 'all' && (r.category || 'Other') !== state.category) return false;
      if (state.chain !== 'all' && (!r.chains || r.chains.indexOf(state.chain) < 0)) return false;
      if (!q) return true;
      var hay = [r.name, r.slug, r.category, (r.chains || []).join(' '), r.reason || ''].join(' ').toLowerCase();
      return hay.indexOf(q) >= 0;
    });
  }
  function sortValue(r, key) {
    if (key === 'name') return r.name.toLowerCase();
    if (key === 'tvl') return r.tvl_usd;
    if (key === 'growth') return r.change_7d === null || r.change_7d === undefined ? -Infinity : r.change_7d;
    if (key === 'age') return r.age_days === null || r.age_days === undefined ? Infinity : r.age_days;
    if (key === 'launch') return r.launch_value_usd || 0;
    if (key === 'odds') return r.odds_1y || 0;
    if (key === 'mcap') return r.mcap_usd || 0;
    if (key === 'verdict') return r.farm ? r.farm.net_hourly_usd : 0;
    return state.lane === 'live' ? r.mcap_usd || 0 : state.lane === 'aside' ? r.model_ev || 0 : r.implied_value_usd;
  }
  function sortedRows(list) {
    return list.slice().sort(function (a, b) {
      var av = sortValue(a, state.sort), bv = sortValue(b, state.sort);
      if (av < bv) return -state.dir;
      if (av > bv) return state.dir;
      return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
    });
  }

  function header() {
    return el('header', { class: 'top' },
      el('div', { class: 'brand' }, el('span', { class: 'mark' }), el('span', { class: 'brand-name', text: 'Token Radar' })),
      el('div', { class: 'top-meta' },
        el('span', { text: 'Snapshot ' + DATA.as_of }),
        el('span', { text: 'DefiLlama protocol index' }),
        el('span', { text: DATA.model_version + ' model' })
      )
    );
  }

  function lede() {
    var totalEv = DATA.rows.reduce(function (s, r) { return s + r.implied_value_usd; }, 0);
    var medianEv = DATA.rows.map(function (r) { return r.implied_value_usd; }).sort(asc)[Math.floor(DATA.rows.length / 2)];
    var v = DATA.fit.validation;
    var facts = [
      ['Watchlist covered', DATA.watchlist_size + ' / ' + DATA.watchlist_size],
      ['Ranked / live / set aside', DATA.board_size + ' / ' + liveLane.length + ' / ' + asideLane.length],
      ['Farm verdicts', verdictCounts.farm + ' farm · ' + verdictCounts.thin + ' thin · ' + verdictCounts.skip + ' skip'],
      ['Total / median implied', fmtUsd(totalEv) + ' / ' + fmtUsd(medianEv)],
      ['Holdout RMSE (5-fold)', v.valueH1.rmse.toFixed(3) + ' vs ' + v.radar2H1.rmse.toFixed(3) + ' before'],
      ['Peers fitted / odds AUC', DATA.fit.peers + ' / ' + v.oddsH1Auc.toFixed(2) + ' · ' + v.oddsH2Auc.toFixed(2)],
      ['Rank intervals (200 refits)', Math.round(BOOT.coverage * 100) + '% covered · median width ' + BOOT.median_width]
    ];
    return el('section', { class: 'lede' },
      el('div', null,
        el('h1', { text: DATA.protocol_total + ' protocols laned, ' + DATA.board_size + ' pre-token ranked by implied value' }),
        el('p', { text: 'The watchlist is the floor: every protocol with at least $' + Math.round(DATA.floor_usd / 1e6) + 'M of TVL and no token on record, plus ' + DATA.early_size + ' early finds below it. Implied value is a fitted launch value times forward launch odds; every rank carries an 80% interval from 200 refits and a costed farm verdict. Live-token protocols sit at the market price; set-aside ones carry their reason and a model price. Nothing is silently dropped.' })
      ),
      el('div', { class: 'facts' }, facts.map(function (pair) {
        return el('div', { class: 'fact' }, el('span', { text: pair[0] }), el('b', { text: pair[1] }));
      }))
    );
  }

  function selfCheckPanel() {
    var c = selfCheck();
    function row(label, result, ok) {
      return el('div', { class: 'check-row' },
        el('span', { class: 'check-mark ' + (ok ? 'ok' : 'bad'), text: ok ? '✓' : '✗' }),
        el('span', { class: 'check-label', text: label }),
        el('b', { class: 'num', text: result })
      );
    }
    var diffText = c.maxDiff === null ? 'fit.js unavailable' : c.maxDiff === 0 ? 'exact match' : 'max diff ' + c.maxDiff.toExponential(1);
    var checks = [
      ['Watchlist coverage', c.covered + ' / ' + DATA.watchlist_size + ' ranked', c.covered === DATA.watchlist_size],
      ['Accounting (ranked + live + set aside)', DATA.board_size + ' + ' + liveLane.length + ' + ' + asideLane.length + ' = ' + c.accounted + ' / ' + DATA.protocol_total, c.accounted === DATA.protocol_total],
      ['Determinism (refit vs shipped fit)', diffText + (c.valDiff !== null ? ', validation ' + (c.valDiff === 0 ? 'exact' : c.valDiff.toExponential(1)) : ''), c.maxDiff !== null && c.maxDiff < 1e-9 && c.valDiff < 1e-9],
      ['Board consistency (rows recompute)', (DATA.rows.length - c.rowMismatch) + ' / ' + DATA.rows.length + ' exact', c.rowMismatch === 0],
      ['Farm audit (verdicts recompute)', (DATA.rows.length - c.verdictMismatch) + ' / ' + DATA.rows.length + ' exact', c.verdictMismatch === 0],
      ['Rank intervals (' + BOOT.reps + ' refits)', c.intervalCovered + ' / ' + DATA.rows.length + ' point ranks inside p10-p90, median width ' + BOOT.median_width, c.intervalCovered === DATA.rows.length],
      ['Value drivers (size x odds vs median row)', (DATA.rows.length - c.driverMismatch) + ' / ' + DATA.rows.length + ' recompute, medians ' + (c.mediansOk ? 'exact' : 'differ'), c.driverMismatch === 0 && c.mediansOk]
    ];
    return el('section', { class: 'panel selfcheck' },
      h2('Cover self-check — recomputed in your browser'),
      el('div', { class: 'check-grid' }, checks.map(function (chk) { return row(chk[0], chk[1], chk[2]); })),
      subP('The refit runs dashboard/fit.js — the fitting code itself — on the shipped universe. Open a row for its arithmetic.')
    );
  }

  function verdictBadge(r) {
    return el('span', { class: 'badge ' + r.farm.verdict, text: r.farm.verdict + ' $' + r.farm.capital_usd });
  }

  function topFive() {
    var top = DATA.rows.slice(0, 5);
    var max = top[0].implied_value_usd || 1;
    return el('section', { class: 'panel top5' },
      h2('Strongest implied values'),
      top.map(function (r) {
        return el('div', { class: 'top5-row' },
          el('span', { class: 'rank', text: String(r.rank) }),
          el('div', { class: 'mid' },
            el('span', { class: 'name', text: r.name + '  ' }),
            verdictBadge(r),
            el('span', { class: 'sub num', text: '  interval ' + r.rank_p10 + '-' + r.rank_p90 + ' · top-10 ' + Math.round(r.top10_share * 100) + '%' }),
            el('div', { class: 'bar', 'aria-hidden': 'true' }, el('i', { style: 'width:' + Math.max(3, Math.round((r.implied_value_usd / max) * 100)) + '%' }))
          ),
          el('span', { class: 'val', text: fmtUsd(r.implied_value_usd) })
        );
      })
    );
  }

  function controls() {
    var lane = laneRows();
    var categories = Array.from(new Set(lane.map(function (r) { return r.category || 'Other'; }))).sort();
    var chains = Array.from(new Set(lane.reduce(function (acc, r) { return acc.concat(r.chains || []); }, []))).sort();
    var search = el('input', { type: 'search', id: 'q', placeholder: 'Search name, category or chain', value: state.q, 'aria-label': 'Search the board' });
    search.addEventListener('input', function () { state.q = search.value; writeHash(); render(); });
    function selectField(id, label, allLabel, values, current, onChange) {
      var sel = el('select', { id: id, 'aria-label': label },
        el('option', { value: 'all', text: allLabel }),
        values.map(function (v) { return el('option', { value: v, text: v, selected: v === current ? 'selected' : null }); })
      );
      sel.addEventListener('change', function () { onChange(sel.value); writeHash(); render(); });
      return el('div', { class: 'field' }, el('label', { for: id, text: label }), sel);
    }
    function laneTab(key, label) {
      return el('button', { type: 'button', 'aria-pressed': state.lane === key ? 'true' : 'false', text: label, onclick: function () { state.lane = key; state.sort = 'implied'; state.dir = -1; writeHash(); render(); } });
    }
    var parts = [
      el('div', { class: 'field' }, el('label', { for: 'q', text: 'Search' }), search),
      selectField('category', 'Category', 'All categories', categories, state.category, function (v) { state.category = v; }),
      selectField('chain', 'Chain', 'All chains', chains, state.chain, function (v) { state.chain = v; }),
      el('div', { class: 'field' }, subSpan('Lane'), el('div', { class: 'tabs' },
        laneTab('ranked', 'Ranked ' + DATA.board_size),
        laneTab('live', 'Live token ' + liveLane.length),
        laneTab('aside', 'Set aside ' + asideLane.length)
      ))
    ];
    if (state.lane === 'ranked') {
      var watchBox = el('input', { type: 'checkbox', id: 'watchonly', checked: state.watchOnly ? 'checked' : null, 'aria-label': 'Watchlist only' });
      watchBox.addEventListener('change', function () { state.watchOnly = watchBox.checked; writeHash(); render(); });
      var verdictSel = el('select', { id: 'verdict', 'aria-label': 'Filter by farm verdict' },
        el('option', { value: 'all', text: 'All verdicts' }),
        ['farm', 'thin', 'skip'].map(function (v) { return el('option', { value: v, text: v + ' (' + verdictCounts[v] + ')', selected: v === state.verdict ? 'selected' : null }); })
      );
      verdictSel.addEventListener('change', function () { state.verdict = verdictSel.value; writeHash(); render(); });
      parts.push(el('label', { class: 'check', for: 'watchonly' }, watchBox, 'Watchlist only'));
      parts.push(el('div', { class: 'field' }, el('label', { for: 'verdict', text: 'Farm verdict' }), verdictSel));
    }
    parts.push(el('span', { class: 'count', text: filteredRows().length + ' rows shown' }));
    return el('div', { class: 'controls' }, parts);
  }

  function sortHeader(key, label) {
    return el('th', { scope: 'col' },
      el('button', { type: 'button', onclick: function () { if (state.sort === key) state.dir = -state.dir; else { state.sort = key; state.dir = -1; } render(); } },
        label,
        state.sort === key ? el('span', { 'aria-hidden': 'true', text: state.dir < 0 ? ' v' : ' ^' }) : null
      )
    );
  }

  function emptyPanel() {
    return el('div', { class: 'panel' }, el('div', { class: 'empty' },
      h2('No protocol matches that filter'),
      el('p', { text: 'Clear the search or pick another category.' }),
      el('button', { class: 'button primary', type: 'button', text: 'Clear filters', onclick: function () { state.q = ''; state.category = 'all'; state.chain = 'all'; state.watchOnly = false; state.verdict = 'all'; writeHash(); render(); } })
    ));
  }

  function nameCell(r, extra) {
    return el('td', null, el('div', { class: 'name' },
      el('b', { text: r.name }),
      subSpan((r.category || 'Other') + ' on ' + (r.chains && r.chains.length ? r.chains.slice(0, 2).join(', ') : 'an unnamed chain') + (extra || ''))
    ));
  }
  function rowEl(r, cells) {
    return el('tr', {
      'data-selected': state.selected === r.slug ? 'true' : 'false',
      tabindex: '0',
      onclick: function () { openDetail(r.slug); },
      onkeydown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetail(r.slug); } }
    }, cells);
  }

  function tablePanel(caption, headers, tbody) {
    return el('div', { class: 'panel' },
      el('div', { class: 'table-wrap' },
        el('table', null,
          el('caption', { class: 'sub', text: caption }),
          el('thead', null, el('tr', null, headers)),
          tbody
        )
      )
    );
  }

  function rankedTable() {
    var list = sortedRows(filteredRows());
    if (list.length === 0) return emptyPanel();
    var max = DATA.rows[0].implied_value_usd || 1;
    var tbody = el('tbody');
    list.forEach(function (r) {
      var growthClass = r.change_7d === null ? '' : r.change_7d >= 0 ? 'pos' : 'neg';
      var badge = WATCH[r.slug]
        ? el('span', { class: 'badge watch', text: 'watchlist' })
        : el('span', { class: 'badge early', text: 'early find' });
      tbody.appendChild(rowEl(r, [
        el('td', null, el('div', { class: 'num', text: String(r.rank) }), el('div', { class: 'sub num', text: r.rank_p10 + '-' + r.rank_p90 })),
        nameCell(r),
        numTd(fmtUsd(r.tvl_usd)),
        numTd(fmtPct(r.change_7d), growthClass),
        numTd(fmtAge(r.age_days)),
        numTd(fmtUsd(r.launch_value_usd)),
        numTd(fmtOdds(r.odds_1y)),
        el('td', null, el('div', { class: 'implied' },
          el('div', { class: 'bar', 'aria-hidden': 'true' }, el('i', { style: 'width:' + Math.max(3, Math.round((r.implied_value_usd / max) * 100)) + '%' })),
          el('span', { class: 'num', text: fmtUsd(r.implied_value_usd) })
        )),
        el('td', null, verdictBadge(r), el('div', { class: 'sub num', text: fmtMoney2(r.farm.net_hourly_usd) + '/h' })),
        el('td', null, badge)
      ]));
    });
    return tablePanel(
      'Ranked lane: pre-token protocols by implied value (launch x odds); the range under each rank is its 80% interval over 200 refits. Select a row for drivers, verdict and plan.',
      [
        sortHeader('implied', 'Rank'), sortHeader('name', 'Protocol'), sortHeader('tvl', 'TVL'),
        sortHeader('growth', '7d'), sortHeader('age', 'Age'), sortHeader('launch', 'Launch value'),
        sortHeader('odds', 'Odds 1y'), sortHeader('implied', 'Implied value'), sortHeader('verdict', 'Farm verdict'),
        el('th', { scope: 'col', text: 'List' })
      ],
      tbody
    );
  }

  function liveTable() {
    var list = sortedRows(filteredRows());
    if (list.length === 0) return emptyPanel();
    var tbody = el('tbody');
    list.forEach(function (r) {
      var ratio = r.mcap_usd && r.tvl_usd ? (r.mcap_usd / r.tvl_usd).toFixed(2) + 'x' : 'n/a';
      tbody.appendChild(rowEl(r, [
        nameCell(r),
        numTd(fmtUsd(r.tvl_usd)),
        numTd(fmtPct(r.change_7d), (r.change_7d !== null && r.change_7d >= 0 ? 'pos' : 'neg')),
        numTd(fmtUsd(r.mcap_usd)),
        numTd(ratio),
        el('td', null, el('span', { class: 'status', text: 'already trades' }))
      ]));
    });
    return tablePanel(
      'Live-token lane: all ' + liveLane.length + ' traded protocols at the market price — the peers the value model fits on; their price is a fact, not a model.',
      [
        sortHeader('name', 'Protocol'), sortHeader('tvl', 'TVL'), sortHeader('growth', '7d'),
        sortHeader('mcap', 'Market cap'), el('th', { scope: 'col', text: 'MCap / TVL' }), el('th', { scope: 'col', text: 'Token' })
      ],
      tbody
    );
  }

  function asideTable() {
    var list = sortedRows(filteredRows());
    if (list.length === 0) return emptyPanel();
    var tbody = el('tbody');
    list.forEach(function (r) {
      tbody.appendChild(rowEl(r, [
        nameCell(r),
        numTd(fmtUsd(r.tvl_usd)),
        el('td', null, subSpan(r.reason)),
        numTd(fmtUsd(r.launch_value_usd)),
        numTd(fmtOdds(r.odds_1y || 0)),
        numTd(fmtUsd(r.model_ev))
      ]));
    });
    return tablePanel(
      'Set-aside lane: pre-token protocols the watchlist rule leaves out, each with its reason and model price — complete accounting, never ranked.',
      [
        sortHeader('name', 'Protocol'), sortHeader('tvl', 'TVL'), el('th', { scope: 'col', text: 'Why set aside' }),
        sortHeader('launch', 'Model launch value'), sortHeader('odds', 'Odds 1y'), sortHeader('implied', 'Model EV')
      ],
      tbody
    );
  }

  function modelPanel() {
    var f = DATA.fit;
    var v = f.validation;
    var A = DATA.farm_assumptions;
    var c = selfCheck();
    function compTable(headers, rows) {
      return el('table', { class: 'comp-table' },
        el('thead', null, el('tr', null, headers.map(function (h) { return el('th', { text: h }); }))),
        el('tbody', null, rows)
      );
    }
    function scoreRow(label, s) {
      return el('tr', null,
        el('td', { text: label }),
        numTd(s.rmse.toFixed(3)),
        numTd(s.medianAbsLog.toFixed(3)),
        numTd(s.spearman.toFixed(3)),
        numTd(String(s.n))
      );
    }
    var fragile = DATA.rows.slice(0, 10).slice().sort(function (a, b) { return a.top10_share - b.top10_share; })[0];
    var termRows = v.terms.map(function (t) {
      return el('tr', null,
        el('td', { text: t.term }),
        numTd(t.h1Before.toFixed(3) + ' -> ' + t.h1After.toFixed(3)),
        numTd(t.h2Before.toFixed(3) + ' -> ' + t.h2After.toFixed(3)),
        el('td', null, el('span', { class: 'badge ' + (t.kept ? 'watch' : 'early'), text: t.kept ? 'kept' : 'dropped' }))
      );
    });
    return el('section', { class: 'panel model' },
      h2('How implied value and farm verdicts are computed'),
      subP('Implied value is an expected value: fitted launch value x forward odds of launching within a year given none so far. Both halves are fitted on the peers record at build time; no name is special-cased. This page refits them with fit.js; coefficients agree ' + (c.maxDiff === 0 ? 'exactly' : 'to ' + (c.maxDiff === null ? 'n/a' : c.maxDiff.toExponential(1))) + '.'),
      el('div', { class: 'formula' },
        'launch value = 10 ^ (' + f.intercept.toFixed(4) + ' + ' + f.size_coef.toFixed(4) + ' x log10(tvl_usd))   |   implied = round(launch value x odds 1y)'
      ),
      subP('The size curve is least squares on the ' + f.peers + ' traded peers. Odds are a logistic fit of P(has token) over all ' + DATA.protocol_total + ' protocols (size, 7-day growth, age, category), read forward: older tokenless protocols carry lower odds than young ones of the same size.'),
      h3('Out-of-sample tests (log10 error on held-out peers)'),
      compTable(['Model', 'RMSE', 'Median |err|', 'Rank corr', 'n'], [
        scoreRow('radar-3, 5-fold', v.valueH1),
        scoreRow('radar-3, walk-forward', v.valueH2),
        scoreRow('radar-2 (previous), 5-fold', v.radar2H1),
        scoreRow('radar-2 (previous), walk-forward', v.radar2H2)
      ]),
      h3('Terms tested, kept only if both holdouts improve by at least 0.5%'),
      compTable(['Candidate term', '5-fold RMSE', 'Walk-forward RMSE', 'Verdict'], termRows),
      subP('Odds AUC ' + v.oddsH1Auc.toFixed(3) + ' in 5-fold, ' + v.oddsH2Auc.toFixed(3) + ' walk-forward, against a ' + (v.oddsBaseRate * 100).toFixed(1) + '% base rate. Walk-forward is the honest weak spot: launch behaviour differs by listing cohort.'),
      h3('Rank intervals and value drivers'),
      subP('Each rank carries an 80% interval from ' + BOOT.reps + ' peer-resampling refits: each resamples all ' + DATA.protocol_total + ' protocols, refits curve and odds (categories fixed), and rescores the board; the seed hashes the ranked slugs, so intervals reproduce byte for byte. Point ranks fall inside for ' + Math.round(BOOT.coverage * 100) + '% of rows (median width ' + BOOT.median_width + '). Weakest top-10 seat: ' + fragile.name + ', rank ' + fragile.rank + ' (interval ' + fragile.rank_p10 + '-' + fragile.rank_p90 + ', top-10 in ' + Math.round(fragile.top10_share * 100) + '% of refits). Drivers split each value against the median row (launch ' + fmtUsd(DRV.median_launch_usd) + ', odds ' + fmtOdds(DRV.median_odds) + '): size x from the curve at its TVL, odds x from its forward odds; the self-check recomputes both per row.'),
      h3('Farm verdict assumptions (stated, the same for every row)'),
      el('div', { class: 'formula' },
        'expected gross = implied x ' + (A.pool_share * 100) + '% pool x sqrt(capital/' + A.average_farmer_capital_usd + ') / farmers x ' + A.haircut + ' haircut   |   farmers = ' + A.farmers_base + ' x (TVL/$1M)^' + A.farmers_exponent + ' (clamped ' + A.farmers_min + '-' + A.farmers_max.toLocaleString('en-US') + ')   |   costs = gas + capital x ' + (A.capital_rate * 100) + '%/yr x hold/365'
      ),
      subP('Points weight grows with sqrt(capital) against an average farmer at $' + A.average_farmer_capital_usd + '; only ' + (A.haircut * 100) + '% of gross counts, the margin the holdout error (median ' + v.valueH2.medianAbsLog.toFixed(2) + ' log10, about ' + 10 ** (v.valueH2.medianAbsLog).toFixed(1) + 'x) demands. Capital costs ' + (A.capital_rate * 100) + '%/yr (' + (A.tbill_rate * 100) + '% T-bills + risk); gas $' + A.gas_eth_usd + '/tx Ethereum, $' + A.gas_btc_usd + ' Bitcoin, $' + A.gas_other_usd.toFixed(2) + ' elsewhere; time ' + A.setup_hours + 'h setup + ' + A.weekly_hours + 'h weekly + ' + A.claim_hours + 'h claim. Farm: net > 0, at least $' + A.farm_hourly_bar + '/hour, gross at least ' + A.farm_margin + 'x costs; thin: positive below that bar; skip: negative at every tier. Each row shows break-even pool share and farmers for stress-testing. Distribution: ' + verdictCounts.farm + ' farm, ' + verdictCounts.thin + ' thin, ' + verdictCounts.skip + ' skip.')
    );
  }

  var dialog = el('dialog', { class: 'detail', id: 'detail', 'aria-labelledby': 'detail-title' });
  dialog.addEventListener('close', function () { state.selected = null; writeHash(); });

  function whyLine(row) {
    var oddsSorted = DATA.rows.map(function (r) { return r.odds_1y; }).sort(asc);
    var medOdds = oddsSorted[Math.floor(oddsSorted.length / 2)] || 0;
    var atMedian = Math.max(1, Math.round(row.launch_value_usd * medOdds));
    var mover = (row.implied_value_usd >= atMedian ? 'its odds lift it' : 'its odds hold it back') +
      ': at the board median odds of ' + fmtOdds(medOdds) + ' it would price at ' + fmtUsd(atMedian) + '.';
    return 'Rank ' + row.rank + ' because ' + fmtUsd(row.tvl_usd) + ' of TVL fits a ' + fmtUsd(row.launch_value_usd) + ' launch value on the peers size curve, and ' + fmtOdds(row.odds_1y) + ' forward odds given ' + fmtAge(row.age_days) + ' with no token; ' + mover + ' Against the median row its size is x' + row.size_x.toFixed(2) + ' and its odds x' + row.odds_x.toFixed(2) + '.';
  }

  function intervalCard(row) {
    var N = DATA.board_size;
    var left = ((row.rank_p10 - 1) / (N - 1)) * 100;
    var width = Math.max(1.5, ((row.rank_p90 - row.rank_p10) / (N - 1)) * 100);
    var mark = ((row.rank - 1) / (N - 1)) * 100;
    var D = DRV;
    var maxLog = Math.max(Math.abs(Math.log10(row.size_x)), Math.abs(Math.log10(row.odds_x)), 0.3);
    function driver(label, x, note) {
      var w = Math.max(4, Math.min(96, 50 + (40 * Math.log10(x)) / maxLog));
      return el('div', { class: 'driver-row' },
        el('span', { text: label }),
        el('div', { class: 'driver-bar', 'aria-hidden': 'true' }, el('i', { class: x >= 1 ? 'up' : 'down', style: 'width:' + w.toFixed(1) + '%' })),
        el('b', { class: 'num', text: 'x' + x.toFixed(2) }),
        subSpan(note)
      );
    }
    return el('section', { class: 'detail-section' },
      h3('Rank interval and what moves the value'),
      el('div', { class: 'interval-track', 'aria-hidden': 'true' },
        el('i', { class: 'interval-seg', style: 'left:' + left.toFixed(1) + '%;width:' + width.toFixed(1) + '%' }),
        el('i', { class: 'interval-mark', style: 'left:' + mark.toFixed(1) + '%' })
      ),
      subP('Rank ' + row.rank + ' of ' + N + ': 80% interval ' + row.rank_p10 + '-' + row.rank_p90 + ' (median ' + row.rank_p50 + ') over ' + BOOT.reps + ' refits; holds a top-10 place in ' + Math.round(row.top10_share * 100) + '% of them. Expected value interval ' + fmtUsd(row.ev_p10_usd) + ' to ' + fmtUsd(row.ev_p90_usd) + '.'),
      driver('Size', row.size_x, 'vs median launch ' + fmtUsd(D.median_launch_usd)),
      driver('Odds', row.odds_x, 'vs median odds ' + fmtOdds(D.median_odds)),
      subP('Drivers are multipliers vs the median row, recomputed in the cover self-check; launch x odds above is the dollar-exact figure.')
    );
  }

  function verdictCard(row) {
    var f = row.farm;
    var A = DATA.farm_assumptions;
    var txs = 2 + Math.floor(f.hold_days / 7) + 1;
    var tierRows = f.tiers.map(function (t) {
      var rec = t.capital_usd === f.capital_usd;
      return el('tr', { class: rec ? 'tier-rec' : '' },
        numTd('$' + t.capital_usd + (rec ? ' (recommended)' : '')),
        numTd(fmtMoney2(t.expected_gross_usd)),
        numTd(fmtMoney2(t.costs_usd)),
        numTd(fmtMoney2(t.net_usd)),
        numTd(fmtMoney2(t.net_hourly_usd) + '/h'),
        el('td', null, el('span', { class: 'badge ' + t.verdict, text: t.verdict }))
      );
    });
    var eqRows = [
      ['Expected gross (EV x ' + (A.pool_share * 100) + '% pool x ' + f.weight.toFixed(2) + ' / ' + f.farmers_est.toLocaleString('en-US') + ' farmers x ' + A.haircut + ')', fmtMoney2(f.expected_gross_usd)],
      ['Gas (' + txs + ' transactions)', fmtMoney2(f.gas_usd)],
      ['Capital cost ($' + f.capital_usd + ' at ' + (A.capital_rate * 100) + '%/yr, ' + f.hold_days + ' days)', fmtMoney2(f.opportunity_cost_usd)],
      ['Time (' + f.time_hours + ' hours)', fmtMoney2(f.net_hourly_usd) + '/h'],
      ['Break-even pool share (assumed ' + (A.pool_share * 100) + '%)', (f.break_even_pool_share * 100).toFixed(2) + '%'],
      ['Break-even farmers (estimated ' + f.farmers_est.toLocaleString('en-US') + ')', f.break_even_farmers.toLocaleString('en-US')]
    ];
    return el('section', { class: 'detail-section' },
      h3('Farm verdict'),
      el('div', { class: 'verdict-head' },
        el('span', { class: 'badge big ' + f.verdict, text: f.verdict }),
        el('span', { class: 'num', text: fmtMoney2(f.net_usd) + ' expected net · ' + fmtMoney2(f.net_hourly_usd) + '/hour at the $' + f.capital_usd + ' tier' })
      ),
      eqBlock(eqRows),
      el('table', { class: 'comp-table tier-table' },
        el('thead', null, el('tr', null, el('th', { text: 'Capital tier' }), el('th', { text: 'Gross' }), el('th', { text: 'Costs' }), el('th', { text: 'Net' }), el('th', { text: 'Net/hour' }), el('th', { text: 'Verdict' }))),
        el('tbody', null, tierRows)
      ),
      subP('Recommended tier: the smallest that farms, else the smallest that nets positive. Assumptions sit under the board; change one and the verdict recomputes.')
    );
  }

  function openDetail(slug) {
    var row = DATA.rows.filter(function (r) { return r.slug === slug; })[0];
    var lane = !row ? DATA.lanes.filter(function (l) { return l.slug === slug; })[0] : null;
    if (!row && !lane) return;
    state.selected = slug;
    writeHash();
    dialog.textContent = '';
    var item = row || lane;
    var headLabel = row
      ? 'Rank ' + row.rank + ' of ' + DATA.board_size + (WATCH[row.slug] ? ' - watchlist' : ' - early find')
      : lane.lane === 'live-token' ? 'Live-token lane - already trades' : 'Set-aside lane - not ranked';
    dialog.appendChild(el('div', { class: 'detail-head' },
      el('div', null,
        el('span', { class: 'brand-name', text: headLabel }),
        el('h2', { id: 'detail-title', text: item.name }),
        subP((item.category || 'Other') + ' on ' + (item.chains && item.chains.length ? item.chains.join(', ') : 'an unnamed chain'))
      ),
      el('button', { class: 'close', type: 'button', 'aria-label': 'Close details', text: 'Close', onclick: function () { dialog.close(); } })
    ));

    if (row) {
      var recomputed = RF ? RF.impliedFrom(DATA.fit, row) : null;
      var eqRows = [
        ['TVL', fmtUsd(row.tvl_usd)],
        ['Launch value (fitted, if it launches)', fmtUsd(row.launch_value_usd)],
        ['Seven-day growth', fmtPct(row.change_7d)],
        ['Age with no token', fmtAge(row.age_days)],
        ['Launch odds, next year', fmtOdds(row.odds_1y)],
        ['Implied value (expected)', fmtUsd(row.implied_value_usd)]
      ];
      dialog.appendChild(el('section', { class: 'detail-section' },
        h3('Implied value: launch value x launch odds'),
        eqBlock(eqRows),
        subP('Model ' + DATA.model_version + ': one function scores every protocol.' + (recomputed !== null ? ' The page recomputes this row as ' + fmtUsd(recomputed) + (recomputed === row.implied_value_usd ? ', matching board.json.' : ', differing from the board: stale data.') : '') + ' An estimate, not a price.'),
        el('div', { class: 'why', text: whyLine(row) })
      ));
      dialog.appendChild(intervalCard(row));
      dialog.appendChild(verdictCard(row));
      dialog.appendChild(el('section', { class: 'detail-section' },
        h3('Dated farm plan'),
        el('ol', { class: 'steps' }, row.farm_steps.map(function (s) {
          var at = s.indexOf(' Cost: ');
          var action = at >= 0 ? s.slice(0, at) : s;
          var tail = at >= 0 ? s.slice(at + 1) : '';
          return el('li', null, el('b', { text: action }), el('span', { class: 'cost', text: tail }));
        }))
      ));
    } else {
      var live = lane.lane === 'live-token';
      var eqRows = live ? [
        ['TVL', fmtUsd(lane.tvl_usd)],
        ['Market cap (fact, not model)', fmtUsd(lane.mcap_usd)],
        ['MCap / TVL', lane.mcap_usd && lane.tvl_usd ? (lane.mcap_usd / lane.tvl_usd).toFixed(2) + 'x' : 'n/a']
      ] : [
        ['Why set aside', lane.reason],
        ['TVL', fmtUsd(lane.tvl_usd)],
        ['Model launch value', fmtUsd(lane.launch_value_usd)],
        ['Launch odds, next year', fmtOdds(lane.odds_1y || 0)],
        ['Model EV if ranked', fmtUsd(lane.model_ev)]
      ];
      dialog.appendChild(el('section', { class: 'detail-section' },
        h3(live ? 'Already trades: the market prices it' : 'Set aside, with a model price'),
        eqBlock(eqRows),
        el('p', { class: 'sub', text: live
          ? 'A peer the launch-value curve fits on: its market cap is ground truth, and nothing is left to farm for.'
          : 'Left out of the ranking by the watchlist rule, but still priced so the accounting over all ' + DATA.protocol_total + ' protocols stays complete and checkable.' })
      ));
    }
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
  }

  function render() {
    app.textContent = '';
    var shell = el('div', { class: 'shell' });
    shell.appendChild(header());
    shell.appendChild(lede());
    shell.appendChild(selfCheckPanel());
    shell.appendChild(topFive());
    shell.appendChild(controls());
    shell.appendChild(state.lane === 'ranked' ? rankedTable() : state.lane === 'live' ? liveTable() : asideTable());
    shell.appendChild(modelPanel());
    app.appendChild(shell);
    app.setAttribute('aria-busy', 'false');
    if (!dialog.isConnected) app.appendChild(dialog);
    if (state.selected) openDetail(state.selected);
  }

  readHash();
  render();
  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && dialog.open) dialog.close();
  });
})();
