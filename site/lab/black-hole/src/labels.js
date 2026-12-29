(function () {
  'use strict';
  const BH = window.BH;
  const PI = Math.PI;
  const MONO = '"IBM Plex Mono", ui-monospace, Menlo, monospace';

  function visible(cam, alpha, psi, order) {
    const R = BH.traceAngles(cam, alpha, psi);
    return R.kind === 1 && R.order === order;
  }

  // Screen point of the order-n image of disk radius Rd along screen direction psi, or null if hidden.
  function imagePoint(cam, psi, Rd, order, W, H) {
    const a = BH.solveImage(cam, psi, Rd, order);
    if (a === null || !visible(cam, a, psi, order)) return null;
    const p = BH.project(cam, a, psi, W, H);
    p.alpha = a;
    return p;
  }

  function chip(ctx, x, y, text, sub, align, alpha) {
    ctx.font = `300 11px ${MONO}`;
    const w1 = ctx.measureText(text).width;
    ctx.font = `300 10px ${MONO}`;
    const w2 = sub ? ctx.measureText(sub).width : 0;
    const w = Math.max(w1, w2) + 12, h = sub ? 31 : 18;
    const x0 = align === 'left' ? x : align === 'right' ? x - w : x - w / 2;
    const y0 = y - h / 2;
    ctx.fillStyle = `rgba(4,6,10,${0.55 * alpha})`;
    ctx.fillRect(x0, y0, w, h);
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.font = `300 11px ${MONO}`;
    ctx.fillStyle = `rgba(232,236,244,${0.92 * alpha})`;
    ctx.fillText(text, x0 + 6, y0 + 9.5);
    if (sub) {
      ctx.font = `300 10px ${MONO}`;
      ctx.fillStyle = `rgba(170,182,204,${0.85 * alpha})`;
      ctx.fillText(sub, x0 + 6, y0 + 22.5);
    }
  }

  function leader(ctx, p, dir, len, text, sub, alpha) {
    const n = Math.hypot(dir[0], dir[1]);
    const dx = dir[0] / n, dy = dir[1] / n;
    const ex = p[0] + dx * len, ey = p[1] + dy * len;
    ctx.strokeStyle = `rgba(225,232,245,${0.6 * alpha})`;
    ctx.lineWidth = 0.75;
    ctx.beginPath();
    ctx.arc(p[0], p[1], 2.5, 0, 2 * PI);
    ctx.moveTo(p[0] + dx * 4, p[1] + dy * 4);
    ctx.lineTo(ex, ey);
    ctx.stroke();
    const align = Math.abs(dx) < 0.3 ? 'center' : dx > 0 ? 'left' : 'right';
    const off = sub ? 17 : 11;
    chip(ctx, ex + (align === 'left' ? 3 : align === 'right' ? -3 : 0), ey + (align === 'center' ? Math.sign(dy) * off : 0), text, sub, align, alpha);
  }

  BH.drawLabels = function (ctx, cam, W, H, alpha, S) {
    const s = H / 1080;
    const above = cam.inc <= 90;
    const far = above ? PI / 2 : -PI / 2;
    const rel = Math.min(1, Math.max(0, (cam.G - 0.5) / 0.3));
    ctx.save();
    ctx.lineCap = 'round';

    // ISCO: direct image of the circle r = 6M
    ctx.setLineDash([3, 5]);
    ctx.strokeStyle = `rgba(225,232,245,${0.5 * alpha})`;
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    let pen = false, iscoPt = null;
    const NI = 96;
    for (let i = 0; i <= NI; i++) {
      const psi = (i / NI) * 2 * PI;
      const p = imagePoint(cam, psi, 6.03, 0, W, H);
      if (!p) { pen = false; continue; }
      if (pen) ctx.lineTo(p[0], p[1]); else ctx.moveTo(p[0], p[1]);
      pen = true;
      if (i === Math.round(NI * (above ? 0.385 : 0.615))) iscoPt = p;
    }
    ctx.stroke();
    ctx.setLineDash([]);
    if (iscoPt) leader(ctx, iscoPt, [-0.8, above ? -0.6 : 0.6], 118 * s, 'ISCO', 'r = 6 M, inner edge of the disk', alpha);

    // approaching and receding side, from the computed g of the direct image
    const sideR = Math.min(13, cam.rout * 0.8);
    const sides = [];
    for (const psi of [PI, 0]) {
      const p = imagePoint(cam, psi, sideR, 0, W, H);
      if (!p) continue;
      const R = BH.traceAngles(cam, p.alpha, psi);
      sides.push({ p, psi, g: R.g });
    }
    for (const sd of sides) {
      const left = sd.psi === PI;
      const txt = cam.G < 0.02 ? 'Disk, flat space' : sd.g >= 1 ? 'Approaching side' : 'Receding side';
      const sub = cam.G < 0.02 ? 'no shift' : S.shift ? `g = ${sd.g.toFixed(2)}, T × ${sd.g.toFixed(2)}, I × ${Math.pow(sd.g, 4).toFixed(2)}` : `g = ${sd.g.toFixed(2)}, not applied`;
      leader(ctx, sd.p, [left ? -0.55 : 0.55, above ? 0.83 : -0.83], 96 * s, txt, sub, alpha);
    }

    // scale marks in M along the dimmer side of the direct image
    if (sides.length === 2) {
      const dim = sides[0].g <= sides[1].g ? sides[0] : sides[1];
      ctx.font = `300 9.5px ${MONO}`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
      for (const r of [10, 15, 20, 25, 30]) {
        if (r > cam.rout + 0.01) break;
        const p = imagePoint(cam, dim.psi, r === cam.rout ? r - 0.02 : r, 0, W, H);
        if (!p) continue;
        ctx.strokeStyle = `rgba(235,240,250,${0.75 * alpha})`;
        ctx.lineWidth = 0.75;
        ctx.beginPath(); ctx.moveTo(p[0], p[1] - 5); ctx.lineTo(p[0], p[1] + 5); ctx.stroke();
        ctx.fillStyle = `rgba(235,240,250,${0.8 * alpha})`;
        ctx.fillText(r + ' M', p[0], p[1] + (above ? -9 : 17));
      }
    }

    // direct image of the far side
    {
      const p = imagePoint(cam, far, Math.min(12, cam.rout * 0.75), 0, W, H);
      if (p) leader(ctx, p, [0.35, above ? -1 : 1], 74 * s, cam.G > 0.5 ? 'Direct image, far side lifted' : 'Direct image, far side', null, alpha);
    }

    // secondary image: first visible spot, searching from under the shadow round to the top
    if (rel > 0) {
      let found = null;
      const near = -far;
      for (const d of [0, 0.35, -0.35, 0.7, -0.7, 1.1, -1.1, 1.6, -1.6, 2.2, -2.2, PI]) {
        for (const Rd of [8.5, 7, 11, 14]) {
          if (Rd > cam.rout) continue;
          const p = imagePoint(cam, near + d, Rd, 1, W, H);
          if (p) { found = { p, psi: near + d }; break; }
        }
        if (found) break;
      }
      if (found) {
        const flatness = 1 - Math.abs(Math.sin(found.psi));
        const dir = [Math.cos(found.psi) * 0.7 + 0.1, -Math.sin(found.psi) + (above ? 0.9 : -0.9) * flatness];
        leader(ctx, found.p, dir, 82 * s, 'Secondary image', 'underside of the disk, order 1', alpha * rel);
      }
    }

    // photon ring and shadow edge
    const aSh = BH.shadowAlpha(cam.r0, cam.G);
    if (rel > 0) {
      const sf0 = Math.sqrt(1 - (2 * cam.G) / cam.r0);
      const aRing = Math.asin(Math.min(1, (5.222 * cam.G * sf0) / cam.r0));
      for (const psi of [0.62, 2.52, 0.3, 2.84, -0.5]) {
        const R = BH.traceAngles(cam, aRing, psi);
        if (R.kind === 1 && R.order === 0) continue;
        const p = BH.project(cam, aRing, psi, W, H);
        leader(ctx, p, [Math.cos(psi), -Math.sin(psi) - 0.25], 150 * s, 'Photon ring', 'orders ≥ 2, just outside b = 3√3 M', alpha * rel);
        break;
      }
    }
    {
      const psi = above ? 2.25 : -2.25;
      const p = BH.project(cam, aSh, psi, W, H);
      const c = [W / 2, H / 2];
      const txt = cam.G > 0.66 ? 'Shadow edge' : 'Black sphere, r = 2 M';
      const sub = cam.G > 0.66 ? 'b = 3√3 M' : null;
      const R = BH.traceAngles(cam, aSh * 0.6, psi);
      if (!(R.kind === 1)) {
        const dx = c[0] - p[0], dy = c[1] - p[1], n = Math.hypot(dx, dy);
        const ex = p[0] + (dx / n) * n * 0.42, ey = p[1] + (dy / n) * n * 0.42;
        ctx.strokeStyle = `rgba(225,232,245,${0.6 * alpha})`;
        ctx.lineWidth = 0.75;
        ctx.beginPath(); ctx.arc(p[0], p[1], 2.5, 0, 2 * PI); ctx.moveTo(p[0] + (dx / n) * 4, p[1] + (dy / n) * 4); ctx.lineTo(ex, ey); ctx.stroke();
        chip(ctx, ex + 4, ey + (above ? -8 : 8), txt, sub, 'left', alpha);
      }
    }
    ctx.restore();
  };
})();
