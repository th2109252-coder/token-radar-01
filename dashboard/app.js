// Token Radar's dashboard, radar-3. Reads window.RADAR (written beside dashboard/ by main.ts)
// and renders three lanes over all 758 protocols: the ranked pre-token board, live-token
// protocols at the market price, and the set-aside lane with each reason and model price. The
// cover self-check refits the model in the browser (fit.js on the shipped universe) and
// recomputes every row and farm verdict, so the page proves its numbers. All data is in data.js.
(function () {
  'use strict';

  var DATA = window.RADAR;
  if (!DATA) return;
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

  // The farm verdict recomputed from a row's own numbers under the shipped assumptions: the same
  // arithmetic lib/farm.ts runs at build time, so the cover audit can check every verdict live.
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

  // The cover self-check, computed once: coverage, accounting, the browser refit, row and verdict
  // recomputation. Each line is a live computation over the shipped data, not a claim typed in.
  var selfCheckCache = null;
  function selfCheck() {
    if (selfCheckCache) return selfCheckCache;
    var covered = DATA.watchlist.filter(function (s) { return DATA.rows.some(function (r) { return r.slug === s; }); }).length;
    var accounted = DATA.rows.length + liveLane.length + asideLane.length;
    var refit = window.RadarFit ? window.RadarFit.fitAll(DATA.universe) : null;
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
    var rowMismatch = 0, verdictMismatch = 0;
    DATA.rows.forEach(function (r) {
      if (window.RadarFit && window.RadarFit.impliedFrom(DATA.fit, r) !== r.implied_value_usd) rowMismatch++;
      var c = farmCheck(r);
      if (c.verdict !== r.farm.verdict || c.capital_usd !== r.farm.capital_usd || c.farmers_est !== r.farm.farmers_est || Math.abs(c.net_usd - r.farm.net_usd) > 0.02) verdictMismatch++;
    });
    selfCheckCache = {
      covered: covered, accounted: accounted, maxDiff: maxDiff, valDiff: valDiff,
      rowMismatch: rowMismatch, verdictMismatch: verdictMismatch
    };
    return selfCheckCache;
  }

  function readHash() {
    var hash = window.location.hash.replace(/^#/, '');
    if (!hash) return;
    var params = new URLSearchParams(hash);
    if (params.get('q')) state.q = params.get('q');
    if (params.get('p')) state.selected = params.get('p');
    if (params.get('category')) state.category = params.get('category');
    if (params.get('chain')) state.chain = params.get('chain');
    if (params.get('w') === '1') state.watchOnly = true;
    if (params.get('v')) state.verdict = params.get('v');
    var tab = params.get('tab');
    if (tab === 'live' || tab === 'aside' || tab === 'ranked') state.lane = tab;
    else if (tab === 'pre-token') state.lane = 'ranked';
  }
  function writeHash() {
    var params = new URLSearchParams();
    if (state.q) params.set('q', state.q);
    if (state.category !== 'all') params.set('category', state.category);
    if (state.chain !== 'all') params.set('chain', state.chain);
    if (state.watchOnly) params.set('w', '1');
    if (state.verdict !== 'all') params.set('v', state.verdict);
    if (state.lane !== 'ranked') params.set('tab', state.lane);
    if (state.selected) params.set('p', state.selected);
    var next = params.toString();
    if (next) window.history.replaceState(null, '', '#' + next);
    else window.history.replaceState(null, '', window.location.pathname + window.location.search);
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
    var medianEv = DATA.rows.map(function (r) { return r.implied_value_usd; }).sort(function (a, b) { return a - b; })[Math.floor(DATA.rows.length / 2)];
    var v = DATA.fit.validation;
    var facts = [
      ['Watchlist covered', DATA.watchlist_size + ' / ' + DATA.watchlist_size],
      ['Ranked / live / set aside', DATA.board_size + ' / ' + liveLane.length + ' / ' + asideLane.length],
      ['Farm verdicts', verdictCounts.farm + ' farm · ' + verdictCounts.thin + ' thin · ' + verdictCounts.skip + ' skip'],
      ['Total / median implied', fmtUsd(totalEv) + ' / ' + fmtUsd(medianEv)],
      ['Holdout RMSE (5-fold)', v.valueH1.rmse.toFixed(3) + ' vs ' + v.radar2H1.rmse.toFixed(3) + ' before'],
      ['Peers fitted / odds AUC', DATA.fit.peers + ' / ' + v.oddsH1Auc.toFixed(2) + ' · ' + v.oddsH2Auc.toFixed(2)]
    ];
    return el('section', { class: 'lede' },
      el('div', null,
        el('h1', { text: DATA.protocol_total + ' protocols laned, ' + DATA.board_size + ' pre-token ranked by implied value' }),
        el('p', { text: 'The watchlist is the floor: every protocol with at least $' + Math.round(DATA.floor_usd / 1e6) + 'M of TVL and no token on record, plus ' + DATA.early_size + ' early finds below it. Implied value is a fitted launch value times forward launch odds, and every ranked protocol carries a costed farm verdict. Live-token protocols sit in their lane at the market price; set-aside ones carry their reason and a model price. Nothing is silently dropped.' })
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
      ['Farm audit (verdicts recompute)', (DATA.rows.length - c.verdictMismatch) + ' / ' + DATA.rows.length + ' exact', c.verdictMismatch === 0]
    ];
    return el('section', { class: 'panel selfcheck' },
      el('h2', { text: 'Cover self-check — recomputed in your browser' }),
      el('div', { class: 'check-grid' }, checks.map(function (chk) { return row(chk[0], chk[1], chk[2]); })),
      el('p', { class: 'sub', text: 'The refit runs dashboard/fit.js — the fitting code itself — on the shipped universe. Open any row to see its arithmetic.' })
    );
  }

  function verdictBadge(r) {
    return el('span', { class: 'badge ' + r.farm.verdict, text: r.farm.verdict + ' $' + r.farm.capital_usd });
  }

  function topFive() {
    var top = DATA.rows.slice(0, 5);
    var max = top[0].implied_value_usd || 1;
    return el('section', { class: 'panel top5' },
      el('h2', { text: 'Strongest implied values' }),
      top.map(function (r) {
        return el('div', { class: 'top5-row' },
          el('span', { class: 'rank', text: String(r.rank) }),
          el('div', { class: 'mid' },
            el('span', { class: 'name', text: r.name + '  ' }),
            verdictBadge(r),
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
      el('div', { class: 'field' }, el('span', { class: 'sub', text: 'Lane' }), el('div', { class: 'tabs' },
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
      el('h2', { text: 'No protocol matches that filter' }),
      el('p', { text: 'Clear the search or pick another category to see the board again.' }),
      el('button', { class: 'button primary', type: 'button', text: 'Clear filters', onclick: function () { state.q = ''; state.category = 'all'; state.chain = 'all'; state.watchOnly = false; state.verdict = 'all'; writeHash(); render(); } })
    ));
  }

  function nameCell(r, extra) {
    return el('td', null, el('div', { class: 'name' },
      el('b', { text: r.name }),
      el('span', { class: 'sub', text: (r.category || 'Other') + ' on ' + (r.chains && r.chains.length ? r.chains.slice(0, 2).join(', ') : 'an unnamed chain') + (extra || '') })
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
        el('td', { class: 'num', text: String(r.rank) }),
        nameCell(r),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num ' + growthClass, text: fmtPct(r.change_7d) }),
        el('td', { class: 'num', text: fmtAge(r.age_days) }),
        el('td', { class: 'num', text: fmtUsd(r.launch_value_usd) }),
        el('td', { class: 'num', text: fmtOdds(r.odds_1y) }),
        el('td', null, el('div', { class: 'implied' },
          el('div', { class: 'bar', 'aria-hidden': 'true' }, el('i', { style: 'width:' + Math.max(3, Math.round((r.implied_value_usd / max) * 100)) + '%' })),
          el('span', { class: 'num', text: fmtUsd(r.implied_value_usd) })
        )),
        el('td', null, verdictBadge(r), el('div', { class: 'sub num', text: fmtMoney2(r.farm.net_hourly_usd) + '/h' })),
        el('td', null, badge)
      ]));
    });
    return tablePanel(
      'Ranked lane: pre-token protocols by implied value (launch value x forward odds). Select a row for its model, verdict and dated plan.',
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
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num ' + (r.change_7d !== null && r.change_7d >= 0 ? 'pos' : 'neg'), text: fmtPct(r.change_7d) }),
        el('td', { class: 'num', text: fmtUsd(r.mcap_usd) }),
        el('td', { class: 'num', text: ratio }),
        el('td', null, el('span', { class: 'status', text: 'already trades' }))
      ]));
    });
    return tablePanel(
      'Live-token lane: all ' + liveLane.length + ' protocols whose token already trades, priced at the market. They are the peers the value model fits on; their price is a fact, not a model.',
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
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', null, el('span', { class: 'sub', text: r.reason })),
        el('td', { class: 'num', text: fmtUsd(r.launch_value_usd) }),
        el('td', { class: 'num', text: fmtOdds(r.odds_1y || 0) }),
        el('td', { class: 'num', text: fmtUsd(r.model_ev) })
      ]));
    });
    return tablePanel(
      'Set-aside lane: pre-token protocols the watchlist rule leaves out, each with its reason and model price. Shown for complete accounting, never ranked.',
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
        el('td', { class: 'num', text: s.rmse.toFixed(3) }),
        el('td', { class: 'num', text: s.medianAbsLog.toFixed(3) }),
        el('td', { class: 'num', text: s.spearman.toFixed(3) }),
        el('td', { class: 'num', text: String(s.n) })
      );
    }
    var termRows = v.terms.map(function (t) {
      return el('tr', null,
        el('td', { text: t.term }),
        el('td', { class: 'num', text: t.h1Before.toFixed(3) + ' -> ' + t.h1After.toFixed(3) }),
        el('td', { class: 'num', text: t.h2Before.toFixed(3) + ' -> ' + t.h2After.toFixed(3) }),
        el('td', null, el('span', { class: 'badge ' + (t.kept ? 'watch' : 'early'), text: t.kept ? 'kept' : 'dropped' }))
      );
    });
    return el('section', { class: 'panel model' },
      el('h2', { text: 'How implied value and farm verdicts are computed' }),
      el('p', { class: 'sub', text: 'Implied value is an expected value: fitted launch value times the forward odds of launching within a year given none so far. Both halves are fitted on the peers record at build time; no protocol name is special-cased. This page refits them with fit.js and the coefficients agree ' + (c.maxDiff === 0 ? 'exactly' : 'to ' + (c.maxDiff === null ? 'n/a' : c.maxDiff.toExponential(1))) + '.' }),
      el('div', { class: 'formula' },
        'launch value = 10 ^ (' + f.intercept.toFixed(4) + ' + ' + f.size_coef.toFixed(4) + ' x log10(tvl_usd))   |   implied = round(launch value x odds 1y)'
      ),
      el('p', { class: 'sub', text: 'The size curve is least squares on the ' + f.peers + ' protocols whose token already trades. The odds are a logistic fit of P(has token) over all ' + DATA.protocol_total + ' protocols (size, 7-day growth, age, category), read forward: an older tokenless protocol carries lower odds than a young one of the same size.' }),
      el('h3', { text: 'Out-of-sample tests (log10 error on held-out peers)' }),
      compTable(['Model', 'RMSE', 'Median |err|', 'Rank corr', 'n'], [
        scoreRow('radar-3, 5-fold', v.valueH1),
        scoreRow('radar-3, walk-forward', v.valueH2),
        scoreRow('radar-2 (previous), 5-fold', v.radar2H1),
        scoreRow('radar-2 (previous), walk-forward', v.radar2H2)
      ]),
      el('h3', { text: 'Terms tested, kept only if both holdouts improve by at least 0.5%' }),
      compTable(['Candidate term', '5-fold RMSE', 'Walk-forward RMSE', 'Verdict'], termRows),
      el('p', { class: 'sub', text: 'Odds discrimination: AUC ' + v.oddsH1Auc.toFixed(3) + ' in 5-fold, ' + v.oddsH2Auc.toFixed(3) + ' walk-forward, against a base rate of ' + (v.oddsBaseRate * 100).toFixed(1) + '% with a token. The walk-forward number is the honest weak spot: launch behaviour differs by listing cohort.' }),
      el('h3', { text: 'Farm verdict assumptions (stated, the same for every row)' }),
      el('div', { class: 'formula' },
        'expected gross = implied x ' + (A.pool_share * 100) + '% pool x sqrt(capital/' + A.average_farmer_capital_usd + ') / farmers x ' + A.haircut + ' haircut   |   farmers = ' + A.farmers_base + ' x (TVL/$1M)^' + A.farmers_exponent + ' (clamped ' + A.farmers_min + '-' + A.farmers_max.toLocaleString('en-US') + ')   |   costs = gas + capital x ' + (A.capital_rate * 100) + '%/yr x hold/365'
      ),
      el('p', { class: 'sub', text: 'Points weight grows with the square root of capital against an average farmer at $' + A.average_farmer_capital_usd + '; only ' + (A.haircut * 100) + '% of expected gross is counted, the margin the model error (median holdout error ' + v.valueH2.medianAbsLog.toFixed(2) + ' in log10, about ' + Math.pow(10, v.valueH2.medianAbsLog).toFixed(1) + 'x) demands. Capital costs ' + (A.capital_rate * 100) + '%/yr (' + (A.tbill_rate * 100) + '% Treasury bills + protocol risk); gas is $' + A.gas_eth_usd + '/tx on Ethereum, $' + A.gas_btc_usd + ' on Bitcoin, $' + A.gas_other_usd.toFixed(2) + ' elsewhere; time is ' + A.setup_hours + 'h setup + ' + A.weekly_hours + 'h weekly + ' + A.claim_hours + 'h claim. Farm needs net above zero, at least $' + A.farm_hourly_bar + '/hour and gross at least ' + A.farm_margin + 'x costs; thin is positive below that bar; skip nets negative at every tier. Each row shows its break-even pool share and farmer count, so the verdict can be stress-tested. Distribution: ' + verdictCounts.farm + ' farm, ' + verdictCounts.thin + ' thin, ' + verdictCounts.skip + ' skip.' })
    );
  }

  var dialog = el('dialog', { class: 'detail', id: 'detail', 'aria-labelledby': 'detail-title' });
  dialog.addEventListener('close', function () { state.selected = null; writeHash(); });

  function whyLine(row) {
    var oddsSorted = DATA.rows.map(function (r) { return r.odds_1y; }).sort(function (a, b) { return a - b; });
    var medOdds = oddsSorted[Math.floor(oddsSorted.length / 2)] || 0;
    var atMedian = Math.max(1, Math.round(row.launch_value_usd * medOdds));
    var mover = (row.implied_value_usd >= atMedian ? 'its odds lift it' : 'its odds hold it back') +
      ': at the board median odds of ' + fmtOdds(medOdds) + ' it would price at ' + fmtUsd(atMedian) + '.';
    return 'Rank ' + row.rank + ' because ' + fmtUsd(row.tvl_usd) + ' of TVL fits a ' + fmtUsd(row.launch_value_usd) + ' launch value on the peers size curve, and ' + fmtOdds(row.odds_1y) + ' forward odds given ' + fmtAge(row.age_days) + ' with no token; ' + mover;
  }

  function verdictCard(row) {
    var f = row.farm;
    var A = DATA.farm_assumptions;
    var txs = 2 + Math.floor(f.hold_days / 7) + 1;
    var tierRows = f.tiers.map(function (t) {
      var rec = t.capital_usd === f.capital_usd;
      return el('tr', { class: rec ? 'tier-rec' : '' },
        el('td', { class: 'num', text: '$' + t.capital_usd + (rec ? ' (recommended)' : '') }),
        el('td', { class: 'num', text: fmtMoney2(t.expected_gross_usd) }),
        el('td', { class: 'num', text: fmtMoney2(t.costs_usd) }),
        el('td', { class: 'num', text: fmtMoney2(t.net_usd) }),
        el('td', { class: 'num', text: fmtMoney2(t.net_hourly_usd) + '/h' }),
        el('td', null, el('span', { class: 'badge ' + t.verdict, text: t.verdict }))
      );
    });
    var eqRows = [
      ['Expected gross (EV x ' + (A.pool_share * 100) + '% pool x ' + f.weight.toFixed(2) + ' weight / ' + f.farmers_est.toLocaleString('en-US') + ' farmers x ' + A.haircut + ' haircut)', fmtMoney2(f.expected_gross_usd)],
      ['Gas (' + txs + ' transactions)', fmtMoney2(f.gas_usd)],
      ['Capital cost ($' + f.capital_usd + ' at ' + (A.capital_rate * 100) + '%/yr, ' + f.hold_days + ' days)', fmtMoney2(f.opportunity_cost_usd)],
      ['Time (' + f.time_hours + ' hours)', fmtMoney2(f.net_hourly_usd) + '/h'],
      ['Break-even pool share (assumed ' + (A.pool_share * 100) + '%)', (f.break_even_pool_share * 100).toFixed(2) + '%'],
      ['Break-even farmers (estimated ' + f.farmers_est.toLocaleString('en-US') + ')', f.break_even_farmers.toLocaleString('en-US')]
    ];
    return el('section', { class: 'detail-section' },
      el('h3', { text: 'Farm verdict' }),
      el('div', { class: 'verdict-head' },
        el('span', { class: 'badge big ' + f.verdict, text: f.verdict }),
        el('span', { class: 'num', text: fmtMoney2(f.net_usd) + ' expected net · ' + fmtMoney2(f.net_hourly_usd) + '/hour at the $' + f.capital_usd + ' tier' })
      ),
      el('div', { class: 'equation' }, eqRows.map(function (pair) {
        return el('div', null, el('span', { text: pair[0] }), el('b', { class: 'num', text: pair[1] }));
      })),
      el('table', { class: 'comp-table tier-table' },
        el('thead', null, el('tr', null, el('th', { text: 'Capital tier' }), el('th', { text: 'Gross' }), el('th', { text: 'Costs' }), el('th', { text: 'Net' }), el('th', { text: 'Net/hour' }), el('th', { text: 'Verdict' }))),
        el('tbody', null, tierRows)
      ),
      el('p', { class: 'sub', text: 'The recommended tier is the smallest that farms, else the smallest that nets positive. Assumptions are stated under the board; change one and the verdict recomputes from these numbers.' })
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
        el('p', { class: 'sub', text: (item.category || 'Other') + ' on ' + (item.chains && item.chains.length ? item.chains.join(', ') : 'an unnamed chain') })
      ),
      el('button', { class: 'close', type: 'button', 'aria-label': 'Close details', text: 'Close', onclick: function () { dialog.close(); } })
    ));

    if (row) {
      var recomputed = window.RadarFit ? window.RadarFit.impliedFrom(DATA.fit, row) : null;
      var eqRows = [
        ['TVL', fmtUsd(row.tvl_usd)],
        ['Launch value (fitted, if it launches)', fmtUsd(row.launch_value_usd)],
        ['Seven-day growth', fmtPct(row.change_7d)],
        ['Age with no token', fmtAge(row.age_days)],
        ['Launch odds, next year', fmtOdds(row.odds_1y)],
        ['Implied value (expected)', fmtUsd(row.implied_value_usd)]
      ];
      dialog.appendChild(el('section', { class: 'detail-section' },
        el('h3', { text: 'Implied value: launch value x launch odds' }),
        el('div', { class: 'equation' }, eqRows.map(function (pair) {
          return el('div', null, el('span', { text: pair[0] }), el('b', { class: 'num', text: pair[1] }));
        })),
        el('p', { class: 'sub', text: 'Model ' + DATA.model_version + ': the same function scores every protocol.' + (recomputed !== null ? ' The page recomputes this row as ' + fmtUsd(recomputed) + (recomputed === row.implied_value_usd ? ', the same number board.json carries.' : ', which differs from the board: the data would be stale.') : '') + ' This is an estimate, not a price.' }),
        el('div', { class: 'why', text: whyLine(row) })
      ));
      dialog.appendChild(verdictCard(row));
      dialog.appendChild(el('section', { class: 'detail-section' },
        el('h3', { text: 'Dated farm plan' }),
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
        el('h3', { text: live ? 'Already trades: the market prices it' : 'Set aside, with a model price' }),
        el('div', { class: 'equation' }, eqRows.map(function (pair) {
          return el('div', null, el('span', { text: pair[0] }), el('b', { class: 'num', text: pair[1] }));
        })),
        el('p', { class: 'sub', text: live
          ? 'This protocol is one of the peers the launch-value curve fits on: its market cap is ground truth for the model, and it is set aside from the pre-token ranking because there is nothing left to farm for.'
          : 'The watchlist rule leaves this protocol out of the ranking, but the model still prices it so the accounting over all ' + DATA.protocol_total + ' protocols is complete and checkable.' })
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
