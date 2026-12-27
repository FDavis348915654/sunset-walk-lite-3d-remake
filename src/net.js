/* ============================================================================
 * net.js — 同源 WebSocket 联机客户端（协议与 sunset-walk-lite/server.js 完全兼容）
 * 位置约 8Hz 广播 {t:"pos",x,z,y,s,n}；心跳 ping/pong；会话 sid 8s 宽限恢复；
 * 连不上就安静退回单机。
 * ========================================================================== */
export const EMOTES = ["👋", "❤️", "😄", "👍", "😮", "😢", "🙏", "✨"];

export function createNet(hooks = {}) {
  const net = {
    ws: null, id: null,
    sid: Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4),
    me: "散步者" + Math.floor(1000 + Math.random() * 9000),
    peers: new Map(), ok: false,
    sendT: 0, retryT: 1, pingT: 0, lastMsg: 0, quick: false, tries: 0,
    probeSince: 0, probeUntil: 0
  };

  net.start = function () {
    if (!/^https?:/.test(location.protocol) || net.ws) return;
    const q = new URLSearchParams(location.search);
    const room = encodeURIComponent((q.get("room") || "lobby").slice(0, 24));
    const sc = q.get("sharecode");
    const proto = location.protocol === "https:" ? "wss://" : "ws://";
    let ws;
    try {
      ws = new WebSocket(proto + location.host + "/ws?room=" + room + (sc ? "&sharecode=" + encodeURIComponent(sc) : "") + "&sid=" + encodeURIComponent(net.sid));
    } catch (e) { return; }
    net.ws = ws;
    ws.onopen = () => { net.ok = true; net.sendT = 0; net.pingT = 0; net.lastMsg = performance.now(); net.tries = 0; net.probeUntil = 0; };
    ws.onmessage = (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (!m || typeof m !== "object") return;
      net.lastMsg = performance.now();
      if (m.t === "pong") return;
      if (m.t === "welcome") net.id = m.id;
      else if (m.t === "p") {
        if (m.id === net.id) return;
        const old = net.peers.get(m.id);
        if (old) {
          old.tx = m.x; old.tz = m.z;
          if (m.n) old.n = String(m.n).slice(0, 12);
          old.yaw = +m.y || 0; old.s = m.s ? 1 : 0; old.last = performance.now();
        } else {
          net.peers.set(m.id, {
            x: m.x, z: m.z, tx: m.x, tz: m.z, n: String(m.n || "散步者").slice(0, 12), last: performance.now(),
            dirx: 0, dirz: 1, spd: 0, walk: 0, ph: Math.random() * Math.PI * 2, emote: null,
            yaw: +m.y || 0, s: m.s ? 1 : 0, sitV: m.s ? 1 : 0
          });
        }
      } else if (m.t === "emote") {
        const pr = net.peers.get(m.id);
        if (pr) { pr.emote = { e: String(m.e || "").slice(0, 12), t0: performance.now() }; if (hooks.onEmote) hooks.onEmote(m.id, m.e); }
      } else if (m.t === "bye") {
        net.peers.delete(m.id);
        if (hooks.onPeerRemove) hooks.onPeerRemove(m.id);
      }
    };
    // 掉线退避 + 50%~100% 随机抖动，避免多人同时重连撞在一起
    ws.onclose = () => {
      net.ok = false; net.ws = null; net.lastMsg = 0; net.probeUntil = 0; net.tries++;
      const base = net.quick ? 0.35 : Math.min(2.5, 0.5 * Math.pow(1.6, Math.min(net.tries, 6)));
      net.retryT = base * (0.5 + Math.random() * 0.5);
      net.quick = false;
    };
    ws.onerror = () => { try { ws.close(); } catch (e) {} };
  };

  /** 每帧：连接维护 + 对端插值 + 自己的位置广播（8Hz） */
  net.update = function (dt, cam, sitting) {
    if (!net.ws) {
      net.retryT -= dt; if (net.retryT <= 0) { net.retryT = 6; net.start(); }
    } else if (net.ws.readyState === 1) {
      const tnow = performance.now();
      if (net.probeUntil) {
        if (net.lastMsg > net.probeSince) net.probeUntil = 0;
        else if (tnow > net.probeUntil) { net.probeUntil = 0; net.quick = true; try { net.ws.close(); } catch (e) {} }
      }
      if (net.ws && net.ws.readyState === 1 && net.lastMsg && tnow - net.lastMsg > 14000) { net.quick = true; try { net.ws.close(); } catch (e) {} }
      net.pingT -= dt;
      if (net.pingT <= 0) { net.pingT = 2; try { net.ws.send('{"t":"ping"}'); } catch (e) {} }
      net.sendT -= dt;
      if (net.sendT <= 0) {
        net.sendT = 0.12;
        try {
          net.ws.send(JSON.stringify({ t: "pos", x: Math.round(cam.x), z: Math.round(cam.z), y: Math.round(cam.yaw * 100) / 100, s: sitting ? 1 : 0, n: net.me }));
        } catch (e) {}
      }
      const now = performance.now();
      for (const [id, pr] of net.peers) {
        pr.x += (pr.tx - pr.x) * Math.min(1, dt * 7); pr.z += (pr.tz - pr.z) * Math.min(1, dt * 7);
        if (pr.dirx === undefined) { pr.dirx = 0; pr.dirz = 1; pr.spd = 0; pr.walk = 0; pr.ph = 0; }
        if (pr.sitV === undefined) pr.sitV = pr.s ? 1 : 0;
        pr.sitV += ((pr.s ? 1 : 0) - pr.sitV) * Math.min(1, dt * 7);
        const lx = pr.tx - pr.x, lz = pr.tz - pr.z, lag = Math.hypot(lx, lz), ds = lag * 7;
        pr.spd += (ds - pr.spd) * Math.min(1, dt * 8);
        if (lag > 0.4) { const k = Math.min(1, dt * 8); pr.dirx += (lx / lag - pr.dirx) * k; pr.dirz += (lz / lag - pr.dirz) * k; }
        const moving = !pr.s && pr.spd > 14;
        pr.walk += ((moving ? 1 : 0) - pr.walk) * Math.min(1, dt * 9);
        pr.ph += dt * (moving ? 5.4 + Math.min(1.3, pr.spd * 0.017) : 0.9);   // 与本地步频一致（~1Hz 的舒缓步态）
        if (now - pr.last > 15000) net.peers.delete(id);
      }
    }
  };

  net.kick = function () {
    net.retryT = 0;
    if (net.ws && net.ws.readyState === 1) {
      net.probeSince = performance.now(); net.probeUntil = net.probeSince + 2500;
      try { net.ws.send('{"t":"ping"}'); } catch (e) {}
    }
  };

  net.sendEmote = function (e) {
    if (!e) return;
    if (net.ws && net.ws.readyState === 1) { try { net.ws.send(JSON.stringify({ t: "emote", e })); } catch (err) {} }
  };

  net.leave = function () {
    try { if (net.ws && net.ws.readyState === 1) net.ws.send('{"t":"leave"}'); } catch (e) {}
  };

  addEventListener("online", net.kick);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) net.kick(); });
  addEventListener("pagehide", net.leave);
  return net;
}
