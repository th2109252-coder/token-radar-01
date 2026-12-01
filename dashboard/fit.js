// Token Radar's fitted model, radar-3, shared by the page: this file is the fitting code itself.
// main.ts fits the same functions at build time (lib/fit.ts); the page loads this file, refits
// from the shipped universe rows, and shows the refit beside the shipped coefficients. When the
// two agree, the board's numbers are the page's numbers: one model run twice, not two alike ones.
//   launch value  log10(mcap) = a + b * log10(tvl), least squares on the protocols that already
//                 trade. Candidate terms (quadratic size, category offsets, growth, age) and a
//                 deterministic noise placebo are each tested under two holdouts and dropped.
//   launch odds   P(has token | size, growth, age, category), logistic regression on all 758
//                 protocols, read forward given no token so far: (F(age+365)-F(age))/(1-F(age)).
// Validation ships in the data and is recomputed here: five-fold cross-validation with slug-hash
// folds, walk-forward from older listings to newer. A term is kept only when it cuts held-out
// log-RMSE by at least 0.5% under both. Implied value = launch value x forward odds.
(function () {
  'use strict';

  // SHA-256 (FIPS 180-4), synchronous: fold and placebo assignments hash the slug, the same
  // hashes the build computes. Constants are the fractional parts of the cube roots (K) and
  // square roots (H) of the first primes, as the standard defines them, generated here.
  var PRIMES = [2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47, 53, 59, 61, 67, 71, 73, 79, 83, 89, 97, 101, 103, 107, 109, 113, 127, 131, 137, 139, 149, 151, 157, 163, 167, 173, 179, 181, 191, 193, 197, 199, 211, 223, 227, 229, 233, 239, 241, 251, 257, 263, 269, 271, 277, 281, 283, 293, 307, 311];
  var frac32 = function (x) { return Math.floor((x - Math.floor(x)) * 4294967296) | 0; };
  var K = PRIMES.map(function (p) { return frac32(Math.cbrt(p)); });
  var H0 = PRIMES.slice(0, 8).map(function (p) { return frac32(Math.sqrt(p)); });
  function sha256hex(str) {
    var bytes = [], i;
    for (i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      if (c < 128) bytes.push(c);
      else if (c < 2048) bytes.push(192 | (c >> 6), 128 | (c & 63));
      else bytes.push(224 | (c >> 12), 128 | ((c >> 6) & 63), 128 | (c & 63));
    }
    var bitLen = bytes.length * 8;
    bytes.push(128);
    while (bytes.length % 64 !== 56) bytes.push(0);
    for (var s = 56; s >= 0; s -= 8) bytes.push(Math.floor(bitLen / Math.pow(2, s)) % 256);
    var H = H0.slice();
    var rotr = function (x, n) { return ((x >>> n) | (x << (32 - n))) | 0; };
    for (var b = 0; b < bytes.length; b += 64) {
      var w = new Array(64), t;
      for (t = 0; t < 16; t++) w[t] = (bytes[b + t * 4] << 24) | (bytes[b + t * 4 + 1] << 16) | (bytes[b + t * 4 + 2] << 8) | bytes[b + t * 4 + 3];
      for (t = 16; t < 64; t++) {
        var s0 = rotr(w[t - 15], 7) ^ rotr(w[t - 15], 18) ^ (w[t - 15] >>> 3);
        var s1 = rotr(w[t - 2], 17) ^ rotr(w[t - 2], 19) ^ (w[t - 2] >>> 10);
        w[t] = (w[t - 16] + s0 + w[t - 7] + s1) | 0;
      }
      var a = H[0], bb = H[1], c2 = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
      for (t = 0; t < 64; t++) {
        var t1 = (h + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[t] + w[t]) | 0;
        var t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & bb) ^ (a & c2) ^ (bb & c2))) | 0;
        h = g; g = f; f = e; e = (d + t1) | 0; d = c2; c2 = bb; bb = a; a = (t1 + t2) | 0;
      }
      H = [(H[0] + a) | 0, (H[1] + bb) | 0, (H[2] + c2) | 0, (H[3] + d) | 0, (H[4] + e) | 0, (H[5] + f) | 0, (H[6] + g) | 0, (H[7] + h) | 0];
    }
    return H.map(function (x) { return ('0000000' + (x >>> 0).toString(16)).slice(-8); }).join('');
  }

  // Universe rows ship compact: [slug, category, tvl, change_7d, mcap, age_days, pre_token].
  function rowsOf(universe) {
    return universe.map(function (u) { return { slug: u[0], cat: u[1] || 'Other', tvl: u[2], g7: u[3], mcap: u[4], age: u[5], pre: u[6] === 1 }; });
  }
  function growthOf(r) { return Math.min(120, Math.max(-60, r.g7 !== null && isFinite(r.g7) ? r.g7 : 0)) / 100; }
  function noiseOf(r) { return parseInt(sha256hex(r.slug).slice(0, 8), 16) / Math.pow(2, 32); }
  function foldOf(slug) { return parseInt(sha256hex('fold:' + slug).slice(0, 8), 16) % 5; }
  function peersOf(rows) { return rows.filter(function (r) { return r.mcap !== null && r.mcap > 0 && r.tvl > 0; }); }

  // Small dense linear algebra, deterministic: Gaussian elimination and ridge regression.
  function solve(A, b) {
    var n = b.length, col, r, c;
    var M = A.map(function (row, i) { return row.concat([b[i]]); });
    for (col = 0; col < n; col++) {
      var piv = col;
      for (r = col + 1; r < n; r++) if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
      var tmp = M[col]; M[col] = M[piv]; M[piv] = tmp;
      var d = M[col][col];
      for (r = 0; r < n; r++) {
        if (r === col) continue;
        var f = M[r][col] / d;
        if (f === 0) continue;
        for (c = col; c <= n; c++) M[r][c] -= f * M[col][c];
      }
    }
    return M.map(function (row, i) { return row[n] / row[i]; });
  }
  function ridge(X, y, lam, penalizeFrom) {
    var d = X[0].length, A = [], b = new Array(d).fill(0), i, j, k;
    for (i = 0; i < d; i++) A.push(new Array(d).fill(0));
    for (i = 0; i < X.length; i++) for (j = 0; j < d; j++) {
      b[j] += X[i][j] * y[i];
      for (k = 0; k < d; k++) A[j][k] += X[i][j] * X[i][k];
    }
    for (j = penalizeFrom; j < d; j++) A[j][j] += lam;
    return solve(A, b);
  }
  function dot(w, x) { var s = 0; for (var i = 0; i < w.length; i++) s += w[i] * x[i]; return s; }
  function categoryCounts(rows, min) {
    var counts = {};
    rows.forEach(function (r) { counts[r.cat] = (counts[r.cat] || 0) + 1; });
    return Object.keys(counts).filter(function (c) { return counts[c] >= min; }).sort();
  }

  // Launch value: the size curve, with candidate terms the validation tests and drops.
  function valueRow(r, terms, cats) {
    var lt = Math.log10(Math.max(r.tvl, 1));
    var row = [1, lt];
    if (terms.indexOf('quad') >= 0) row.push(lt * lt);
    if (terms.indexOf('growth') >= 0) row.push(growthOf(r));
    if (terms.indexOf('age') >= 0) row.push(Math.log1p(r.age === null ? 0 : r.age));
    if (terms.indexOf('noise') >= 0) row.push(noiseOf(r));
    cats.forEach(function (c) { row.push(r.cat === c ? 1 : 0); });
    return row;
  }
  function fitValue(rows, terms) {
    var cats = terms.indexOf('cat') >= 0 ? categoryCounts(rows, 5) : [];
    var nBase = 2 + terms.filter(function (t) { return t !== 'cat'; }).length;
    var w = ridge(rows.map(function (r) { return valueRow(r, terms, cats); }), rows.map(function (r) { return Math.log10(r.mcap); }), 50, nBase);
    return { intercept: w[0], sizeCoef: w[1], terms: terms, weights: w, categories: cats, peers: rows.length };
  }
  function launchValue(fit, r) { return Math.pow(10, dot(fit.weights, valueRow(r, fit.terms, fit.categories))); }

  // Launch odds: logistic P(has token), read forward given no token so far.
  function oddsRow(r, cats, ageOverride) {
    var age = ageOverride !== undefined ? ageOverride : (r.age === null ? 0 : r.age);
    var row = [1, Math.log10(Math.max(r.tvl, 1)), growthOf(r), Math.log1p(age), r.age === null ? 1 : 0];
    cats.forEach(function (c) { row.push(r.cat === c ? 1 : 0); });
    return row;
  }
  function fitLogit(X, y) {
    var d = X[0].length, w = new Array(d).fill(0), iter, i, j, k;
    for (iter = 0; iter < 60; iter++) {
      var g = new Array(d).fill(0), H = [];
      for (i = 0; i < d; i++) H.push(new Array(d).fill(0));
      for (i = 0; i < X.length; i++) {
        var pr = 1 / (1 + Math.exp(-dot(w, X[i]))), diff = pr - y[i], wi = pr * (1 - pr);
        for (j = 0; j < d; j++) {
          g[j] += X[i][j] * diff;
          for (k = 0; k < d; k++) H[j][k] += X[i][j] * wi * X[i][k];
        }
      }
      for (j = 1; j < d; j++) { g[j] += w[j]; H[j][j] += 1; }
      var step = solve(H, g), maxStep = 0;
      for (j = 0; j < d; j++) { w[j] -= step[j]; maxStep = Math.max(maxStep, Math.abs(step[j])); }
      if (maxStep < 1e-8) break;
    }
    return w;
  }
  function fitOdds(rows, cats) {
    var X = rows.map(function (r) { return oddsRow(r, cats); });
    var y = rows.map(function (r) { return r.pre ? 0 : 1; });
    var ages = rows.map(function (r) { return r.age; }).filter(function (a) { return a !== null; }).sort(function (a, b) { return a - b; });
    return { weights: fitLogit(X, y), categories: cats, trained: rows.length, medianAge: ages.length === 0 ? 365 : ages[Math.floor(ages.length / 2)] };
  }
  function tokenShareBy(fit, r, age) { return 1 / (1 + Math.exp(-dot(fit.weights, oddsRow(r, fit.categories, age)))); }
  function forwardOdds(fit, r) {
    var age = r.age === null ? fit.medianAge : r.age;
    var f0 = tokenShareBy(fit, r, age), f1 = tokenShareBy(fit, r, age + 365);
    return f0 >= 1 ? 0 : Math.min(1, Math.max(0, (f1 - f0) / (1 - f0)));
  }

  // Validation: dual holdout scores, the radar-2 baseline, term table, odds AUCs.
  function scoreOf(pred, rows) {
    var le = rows.map(function (r, i) { return Math.log10(Math.max(pred[i], 1e-9)) - Math.log10(r.mcap); });
    var rmse = Math.sqrt(le.reduce(function (s, v) { return s + v * v; }, 0) / le.length);
    var abs = le.map(Math.abs).sort(function (a, b) { return a - b; });
    function rankOf(vals) {
      var r = new Array(vals.length).fill(0);
      vals.map(function (v, i) { return [v, i]; }).sort(function (a, b) { return a[0] - b[0]; })
        .forEach(function (pair, k) { r[pair[1]] = k; });
      return r;
    }
    var rp = rankOf(pred), ry = rankOf(rows.map(function (r) { return r.mcap; }));
    var mp = rp.reduce(function (s, v) { return s + v; }, 0) / rp.length;
    var my = ry.reduce(function (s, v) { return s + v; }, 0) / ry.length;
    var cov = 0, vp = 0, vy = 0, i;
    for (i = 0; i < rp.length; i++) { cov += (rp[i] - mp) * (ry[i] - my); vp += Math.pow(rp[i] - mp, 2); vy += Math.pow(ry[i] - my, 2); }
    return { rmse: rmse, medianAbsLog: abs[Math.floor(abs.length / 2)], spearman: vp > 0 && vy > 0 ? cov / Math.sqrt(vp * vy) : 0, n: rows.length };
  }
  function byAgeDescSlug(a, b) { return b.age - a.age || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0); }
  // Five-fold predictions: fit on four folds, predict the fifth.
  function foldPredict(rows, fitFn, predFn) {
    var pred = {}, f;
    for (f = 0; f < 5; f++) {
      var fit = fitFn(rows.filter(function (r) { return foldOf(r.slug) !== f; }));
      rows.filter(function (r) { return foldOf(r.slug) === f; }).forEach(function (r) { pred[r.slug] = predFn(fit, r); });
    }
    return rows.map(function (r) { return pred[r.slug]; });
  }
  function valueH1(rows, terms) {
    return scoreOf(foldPredict(rows, function (train) { return fitValue(train, terms); }, function (fit, r) { return launchValue(fit, r); }), rows);
  }
  // Walk-forward: fit the oldest 60% of dated rows, predict the newer 40%.
  function walkForward(dated, fitFn, predFn) {
    var rows = dated.slice().sort(byAgeDescSlug);
    var cut = Math.floor(rows.length * 0.6);
    var fit = fitFn(rows.slice(0, cut));
    var test = rows.slice(cut);
    return { test: test, pred: test.map(function (r) { return predFn(fit, r); }) };
  }
  function valueH2(dated, terms) {
    var wf = walkForward(dated, function (train) { return fitValue(train, terms); }, function (fit, r) { return launchValue(fit, r); });
    return scoreOf(wf.pred, wf.test);
  }
  function radar2Predict(train, r) {
    var clamp = function (x) { return Math.min(1.5, Math.max(0.02, x)); };
    var median = function (vals) { var s = vals.slice().sort(function (a, b) { return a - b; }); return s[Math.floor(s.length / 2)]; };
    var global = clamp(median(train.map(function (q) { return q.mcap / q.tvl; })) || 0.25);
    var byCat = {};
    train.forEach(function (q) { (byCat[q.cat] = byCat[q.cat] || []).push(q.mcap / q.tvl); });
    var catRatios = byCat[r.cat];
    var mult = Math.round((catRatios !== undefined && catRatios.length >= 5 ? clamp(median(catRatios)) : global) * 1e4) / 1e4;
    var age = r.age === null ? 365 : r.age;
    var mm = 0.6 + (Math.min(Math.max(age, 0), 1095) / 1095) * 0.4;
    return Math.max(1, r.tvl * mult * (1 + growthOf(r) * 0.5) * mm);
  }
  function radar2H1(rows) {
    return scoreOf(foldPredict(rows, function (train) { return train; }, function (train, r) { return radar2Predict(train, r); }), rows);
  }
  function radar2H2(dated) {
    var wf = walkForward(dated, function (train) { return train; }, function (train, r) { return radar2Predict(train, r); });
    return scoreOf(wf.pred, wf.test);
  }
  function aucOf(scores, y) {
    var r = new Array(scores.length).fill(0);
    scores.map(function (v, i) { return [v, i]; }).sort(function (a, b) { return a[0] - b[0]; })
      .forEach(function (pair, k) { r[pair[1]] = k + 1; });
    var nPos = y.filter(function (v) { return v === 1; }).length;
    var sumPos = r.reduce(function (s, v, i) { return s + (y[i] === 1 ? v : 0); }, 0);
    return (sumPos - (nPos * (nPos + 1)) / 2) / (nPos * (y.length - nPos));
  }
  function oddsH1(rows, cats) {
    var scores = foldPredict(rows, function (train) { return fitOdds(train, cats); }, function (fit, r) {
      return 1 / (1 + Math.exp(-dot(fit.weights, oddsRow(r, cats))));
    });
    return aucOf(scores, rows.map(function (r) { return r.pre ? 0 : 1; }));
  }
  function oddsH2(rows, cats) {
    var wf = walkForward(rows.filter(function (r) { return r.age !== null; }),
      function (train) { return fitOdds(train, cats); },
      function (fit, r) { return 1 / (1 + Math.exp(-dot(fit.weights, oddsRow(r, cats)))); });
    return aucOf(wf.pred, wf.test.map(function (r) { return r.pre ? 0 : 1; }));
  }
  function validate(rows) {
    var peers = peersOf(rows);
    var dated = peers.filter(function (r) { return r.age !== null; });
    var base1 = valueH1(peers, []), base2 = valueH2(dated, []);
    var candidates = [['quadratic size term', ['quad']], ['category offsets', ['cat']], ['growth term', ['growth']], ['age term', ['age']], ['noise placebo', ['noise']]];
    var terms = candidates.map(function (c) {
      var hasAge = c[1].indexOf('age') >= 0;
      var h1 = valueH1(hasAge ? dated : peers, c[1]);
      var h2 = valueH2(dated, c[1]);
      var before1 = hasAge ? valueH1(dated, []) : base1;
      return {
        term: c[0], h1Before: before1.rmse, h1After: h1.rmse, h2Before: base2.rmse, h2After: h2.rmse,
        kept: h1.rmse < before1.rmse * 0.995 && h2.rmse < base2.rmse * 0.995
      };
    });
    var cats = categoryCounts(rows, 15);
    return {
      valueH1: base1, valueH2: base2, radar2H1: radar2H1(peers), radar2H2: radar2H2(dated),
      terms: terms, oddsH1Auc: oddsH1(rows, cats), oddsH2Auc: oddsH2(rows, cats),
      oddsBaseRate: rows.filter(function (r) { return !r.pre; }).length / rows.length,
      peers: peers.length, datedPeers: dated.length
    };
  }

  // The whole fit from shipped universe rows, in the shape data.js carries as DATA.fit.
  function fitAll(universe) {
    var rows = rowsOf(universe);
    var value = fitValue(peersOf(rows), []);
    var odds = fitOdds(rows, categoryCounts(rows, 15));
    return {
      intercept: value.intercept, size_coef: value.sizeCoef, peers: value.peers,
      median_age: odds.medianAge, odds_weights: odds.weights, odds_categories: odds.categories,
      validation: validate(rows)
    };
  }
  // A board row's implied value recomputed from a fit block (shipped or refit).
  function impliedFrom(fit, row) {
    var r = { slug: row.slug, cat: row.category || 'Other', tvl: row.tvl_usd, g7: row.change_7d, mcap: row.mcap_usd, age: row.age_days, pre: true };
    var value = { weights: [fit.intercept, fit.size_coef], terms: [], categories: [] };
    var odds = { weights: fit.odds_weights, categories: fit.odds_categories, medianAge: fit.median_age };
    return Math.max(1, Math.round(launchValue(value, r) * forwardOdds(odds, r)));
  }
  window.RadarFit = { fitAll: fitAll, impliedFrom: impliedFrom, sha256hex: sha256hex };
})();
