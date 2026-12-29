(function () {
  'use strict';
  const BH = window.BH;
  const PI = Math.PI;

  BH.runChecks = function () {
    const results = [];
    const add = (name, pass, lines) => results.push({ name, pass, lines });

    // 1. Weak-field deflection: a ray from infinity (u = 0, u' = 1/b) returns to infinity after pi + delta.
    {
      const lines = []; let ok = true, prev = Infinity;
      for (const b of [100, 200, 400, 800]) {
        const R = BH.gpu.probe(0, 1 / b, 1e9, 1);
        const ratio = ((R.phi - PI) * b) / 4;
        const second = 1 + (15 * PI) / (16 * b);
        ok = ok && R.kind === 0 && Math.abs(ratio - second) < 3e-3 && ratio < prev && ratio > 1;
        prev = ratio;
        lines.push(`GPU  b = ${b} M   δ·b/4M = ${ratio.toFixed(5)}   (with 2nd-order term: ${second.toFixed(5)})`);
      }
      for (const b of [1e3, 1e4, 1e5]) {
        const R = BH.integrate(0, 1 / b, 1, Infinity, Infinity, 0, 0.01, 2000);
        const ratio = ((R.phi - PI) * b) / 4;
        ok = ok && Math.abs(ratio - 1 - (15 * PI) / (16 * b)) < 1e-4;
        lines.push(`f64  b = ${b} M   δ·b/4M = ${ratio.toFixed(6)}   (same integrator, step 0.01)`);
      }
      add('Weak-field deflection approaches 4M/b', ok, lines);
    }

    // 2. Tangential launch at 3M by a static observer there, through the camera-frame mapping.
    {
      const cam = BH.makeCam(60, 0.3, 3, 1, 1, 0);
      const q = BH.rayInit(cam, PI / 2, 0.7);
      const G = BH.gpu.probe(q.u0, q.w0, 2 * PI, 1);
      const J = BH.integrate(q.u0, q.w0, 1, Infinity, 2 * PI, 0);
      const dG = Math.max(Math.abs(1 / G.umin - 3), Math.abs(1 / G.umax - 3));
      const dJ = Math.max(Math.abs(1 / J.umin - 3), Math.abs(1 / J.umax - 3));
      const ok = G.kind === 4 && J.kind === 4 && dG < 2e-3 && dJ < 1e-9 && Math.abs(G.phi - 2 * PI) < 1e-4;
      add('Tangential photon at 3M stays at 3M for a full orbit', ok, [
        `GPU  max |r − 3M| over 2π = ${dG.toExponential(2)} M   (tolerance 2e-3, float32)`,
        `f64  max |r − 3M| over 2π = ${dJ.toExponential(2)} M   (tolerance 1e-9)`,
      ]);
    }

    // 3. Shadow radius measured from a rendered frame, by counting captured pixels.
    {
      const lines = []; let ok = true;
      const size = 768;
      for (const r0 of [8, 20, 46]) {
        const expect = BH.shadowAlpha(r0, 1);
        const cam = BH.makeCam(63, 1.1, r0, 1, 1, 0);
        cam.tanFov = 2.3 * Math.tan(expect);
        const px = BH.gpu.debugFrame(cam, size);
        let n = 0;
        for (let i = 0; i < size * size; i++) { const k = px[i * 4]; if (k === 2 || k === 3) n++; }
        const rpx = Math.sqrt(n / PI);
        const alpha = Math.atan((rpx / (size / 2)) * cam.tanFov);
        const err = Math.sin(alpha) / Math.sin(expect) - 1;
        ok = ok && Math.abs(err) < 2e-3;
        lines.push(`r₀ = ${r0} M   sin α rendered = ${Math.sin(alpha).toFixed(5)}   formula = ${Math.sin(expect).toFixed(5)}   error ${(err * 100).toFixed(3)} %`);
      }
      add('Rendered shadow radius: sin α = (3√3 M/r₀)·√(1 − 2M/r₀)', ok, lines);
    }

    // 4. Face-on redshift: observer on the axis, so L_z = 0 for every ray.
    {
      const size = 768, r0 = 46;
      const cam = BH.makeCam(0, 0, r0, 1, 1, 20);
      const px = BH.gpu.debugFrame(cam, size);
      const sf0 = Math.sqrt(1 - 2 / r0);
      let worst = 0, rmin = Infinity, gAt = 0, count = 0;
      const row = (size / 2) | 0;
      for (let x = 0; x < size; x++) {
        const i = (row * size + x) * 4;
        if (px[i] !== 1 || px[i + 3] !== 0) continue;
        const r = px[i + 1], g = px[i + 2];
        worst = Math.max(worst, Math.abs((g * sf0) / Math.sqrt(1 - 3 / r) - 1));
        if (r < rmin) { rmin = r; gAt = g; }
        count++;
      }
      const gIsco = BH.gFactor(6, 0, r0, 1) * sf0;
      const gInf = BH.gFactor(6, 0, 1e9, 1);
      const ok = count > 50 && worst < 2e-4 && Math.abs(gIsco - Math.SQRT1_2) < 1e-9 && Math.abs(gInf - Math.SQRT1_2) < 1e-6;
      add('Face-on g at the ISCO equals √(1 − 3M/r) = 1/√2', ok, [
        `GPU  ${count} disk pixels on the centre row: max |g·√(1 − 2M/r₀) / √(1 − 3M/r) − 1| = ${worst.toExponential(2)}`,
        `GPU  innermost pixel r = ${rmin.toFixed(3)} M: g·√(1 − 2M/r₀) = ${(gAt * sf0).toFixed(5)}, formula ${Math.sqrt(1 - 3 / rmin).toFixed(5)}`,
        `f64  at r = 6 M: g·√(1 − 2M/r₀) = ${gIsco.toFixed(7)}; distant observer g = ${gInf.toFixed(7)}; 1/√2 = ${Math.SQRT1_2.toFixed(7)}`,
        `     the static observer at r₀ = ${r0} M adds the factor 1/√(1 − 2M/r₀) = ${(1 / sf0).toFixed(5)}, kept in the picture`,
      ]);
    }

    {
      const pk = BH.ptPeak.r;
      add('Page–Thorne flux: zero at 6M, peak near 9.55M', Math.abs(pk - 9.55) < 0.03 && BH.ptFlux(6) === 0, [`f64  flux peak at r = ${pk.toFixed(3)} M`]);
    }

    const el = document.getElementById('checks');
    const all = results.every((r) => r.pass);
    el.hidden = false;
    el.innerHTML = `<h2>Numeric self-tests: ${all ? 'all pass' : 'FAILURES'}</h2>` + results.map((r) =>
      `<div class="chk ${r.pass ? 'pass' : 'fail'}"><b>${r.pass ? 'PASS' : 'FAIL'}</b> ${r.name}<pre>${r.lines.join('\n')}</pre></div>`).join('');
    for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}\n  ${r.lines.join('\n  ')}`);
    window.__bh.checks = { all, results };
  };
})();
