/* سجّل من لينك — كل الحساب على الجهاز */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var els = {
    url: $('url'), paste: $('paste'), info: $('info'), format: $('format'),
    formatRow: $('formatRow'), optM4a: $('optM4a'), start: $('start'), cancel: $('cancel'),
    progressWrap: $('progressWrap'), bar: $('bar'), pct: $('pct'), pctNote: $('pctNote'),
    status: $('status'), result: $('result'), meta: $('meta'), player: $('player'),
    vplayer: $('vplayer'), download: $('download'), pathNote: $('pathNote'),
    folder: $('folder'), folderHint: $('folderHint')
  };

  var state = { buffer: null, blob: null, name: '', kind: 'audio', url: '' };
  var job = null;
  var audioCtx = null;
  var inApp = !!(window.AndroidBridge && window.AndroidBridge.begin);

  function ctx() {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    return audioCtx;
  }
  function tick(ms) { return new Promise(function (r) { setTimeout(r, ms || 0); }); }

  function fmtSize(n) {
    if (n == null || !isFinite(n)) return 'غير معروف';
    if (n < 1024) return n + ' بايت';
    if (n < 1048576) return (n / 1024).toFixed(0) + ' كيلوبايت';
    return (n / 1048576).toFixed(1) + ' ميجا';
  }
  function fmtDur(s) {
    if (s == null || !isFinite(s)) return 'غير معروفة';
    s = Math.round(s);
    var m = Math.floor(s / 60), r = s % 60;
    return m ? (m + ':' + (r < 10 ? '0' : '') + r + ' دقيقة') : (r + ' ثانية');
  }
  function setStatus(t, cls) {
    els.status.textContent = t || '';
    els.status.className = 'status' + (cls ? ' ' + cls : '');
  }
  function setProgress(p, note) {
    if (p == null) { els.progressWrap.classList.add('hidden'); return; }
    els.progressWrap.classList.remove('hidden');
    p = Math.max(0, Math.min(100, p));
    els.bar.style.width = p.toFixed(1) + '%';
    els.pct.textContent = Math.round(p) + '%';
    els.pctNote.textContent = note || '';
  }
  function busy(on) {
    els.start.disabled = on;
    els.start.classList.toggle('hidden', on);
    els.cancel.classList.toggle('hidden', !on);
    els.url.disabled = on;
  }

  /* ---------- الإعدادات: فولدر الحفظ ---------- */
  function folderName() {
    var v = (els.folder.value || '').trim().replace(/[\\/:*?"<>|]/g, '').slice(0, 40);
    return v || 'AudioGrab';
  }
  try {
    var savedFolder = localStorage.getItem('ag_folder');
    if (savedFolder) els.folder.value = savedFolder;
  } catch (e) {}
  els.folder.addEventListener('change', function () {
    var v = folderName();
    els.folder.value = v;
    try { localStorage.setItem('ag_folder', v); } catch (e) {}
    els.folderHint.textContent = 'هيتحفظ في: Download/' + v;
  });
  if (els.folder.value) els.folderHint.textContent = 'هيتحفظ في: Download/' + folderName();

  /* ---------- اسم الملف من اللينك ---------- */
  function nameFromUrl(u, ext) {
    var base = 'audio';
    try {
      var p = new URL(u, location.href).pathname.split('/').pop();
      if (p) base = decodeURIComponent(p).replace(/\.[a-z0-9]{2,5}$/i, '');
    } catch (e) {}
    base = base.replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 60) || 'audio';
    return base + '.' + ext;
  }
  function extFromType(t) {
    t = (t || '').toLowerCase();
    if (t.indexOf('mp4') >= 0) return 'mp4';
    if (t.indexOf('webm') >= 0) return 'webm';
    if (t.indexOf('ogg') >= 0) return 'ogg';
    if (t.indexOf('wav') >= 0) return 'wav';
    if (t.indexOf('mpeg') >= 0) return 'mp3';
    if (t.indexOf('m4a') >= 0 || t.indexOf('aac') >= 0) return 'm4a';
    return 'bin';
  }

  /* ---------- فحص الملف قبل البدء ---------- */
  var probeToken = 0;
  async function probe(u) {
    var out = { type: '', length: null, ok: false, cors: false };
    try {
      var r = await fetch(u, { method: 'HEAD', cache: 'no-store' });
      if (r.ok) {
        out.ok = true; out.cors = true;
        out.type = r.headers.get('content-type') || '';
        var len = r.headers.get('content-length');
        if (len && +len > 0) out.length = +len;
      }
    } catch (e) { /* CORS أو الشبكة */ }
    if (!out.cors && hasNativeFetch()) {
      var np = nativeProbe(u);
      if (np) return np;
    }
    return out;
  }
  function mediaDuration(u, video) {
    return new Promise(function (res) {
      var el = document.createElement(video ? 'video' : 'audio');
      var done = false;
      var t = setTimeout(function () { if (!done) { done = true; res(null); } }, 12000);
      el.preload = 'metadata';
      el.src = u;
      el.addEventListener('loadedmetadata', function () {
        if (done) return; done = true; clearTimeout(t);
        res(isFinite(el.duration) ? el.duration : null);
      });
      el.addEventListener('error', function () {
        if (done) return; done = true; clearTimeout(t); res(null);
      });
    });
  }
  function looksVideo(u, type) {
    if (/^video\//i.test(type || '')) return true;
    return /\.(mp4|webm|mov|mkv|m4v)(\?|#|$)/i.test(u);
  }

  var probeTimer = null;
  els.url.addEventListener('input', function () {
    clearTimeout(probeTimer);
    var u = els.url.value.trim();
    if (!u || !/^https?:\/\//i.test(u)) { els.info.classList.add('hidden'); return; }
    probeTimer = setTimeout(async function () {
      var mine = ++probeToken;
      var p = await probe(u);
      var dur = await mediaDuration(u, looksVideo(u, p.type));
      if (mine !== probeToken) return;
      var isVid = looksVideo(u, p.type);
      var parts = [];
      parts.push('<b>' + (isVid ? 'فيديو' : 'ملف صوتي') + '</b>');
      parts.push('الحجم: <b>' + fmtSize(p.length) + '</b>');
      parts.push('المدة: <b>' + fmtDur(dur) + '</b>');
      if (!p.cors) parts.push(hasNativeFetch() ? 'الموقع مش بيسمح للمتصفح — هنجيب الملف من داخل التطبيق' : 'الموقع مش بيسمح بالوصول المباشر — هنستخدم التسجيل في الوقت الحقيقي');
      els.info.innerHTML = parts.join(' &nbsp;•&nbsp; ');
      els.info.classList.remove('hidden');
      els.formatRow.classList.toggle('hidden', isVid);
    }, 450);
  });


  /* ---------- تنزيل من داخل التطبيق (من غير CORS) ---------- */
  function hasNativeFetch() { return !!(window.NativeFetch && window.NativeFetch.begin); }

  async function nativeFetchBytes(u, j, onProgress) {
    var head = window.NativeFetch.begin(u);
    if (typeof head !== 'string' || head.indexOf('ERR:') === 0) {
      throw new Error('التنزيل من داخل التطبيق فشل: ' + String(head || '').replace('ERR:', ''));
    }
    var bits = head.split('|');
    var total = parseInt(bits[0], 10) || 0;
    var mime = bits[1] || '';
    if (!total) throw new Error('التنزيل رجع صفر بايت');
    var out = new Uint8Array(total);
    var off = 0, CH = 192 * 1024;
    while (off < total) {
      if (j && j.stopped) { try { window.NativeFetch.end(); } catch (e) {} throw new DOMException('stopped', 'AbortError'); }
      var b64 = window.NativeFetch.chunk(off, Math.min(CH, total - off));
      if (!b64) break;
      var bin = atob(b64);
      for (var i = 0; i < bin.length; i++) out[off + i] = bin.charCodeAt(i);
      off += bin.length;
      if (onProgress) onProgress((off / total) * 100, fmtSize(off) + ' من ' + fmtSize(total));
      await tick(0);
    }
    try { window.NativeFetch.end(); } catch (e) {}
    if (off !== total) throw new Error('التنزيل ناقص: ' + fmtSize(off) + ' من ' + fmtSize(total));
    return { ab: out.buffer, type: mime, size: total };
  }

  function nativeProbe(u) {
    try {
      var r = window.NativeFetch.head(u);
      if (typeof r === 'string' && r) {
        var b = r.split('|');
        var n = parseInt(b[0], 10);
        return { type: b[1] || '', length: n > 0 ? n : null, ok: true, cors: false, viaNative: true };
      }
    } catch (e) {}
    return null;
  }

  /* ---------- سحب مع تقدّم ---------- */
  async function fetchBytes(u, j, onProgress) {
    var r = await fetch(u, { signal: j.ac.signal, cache: 'no-store' });
    if (!r.ok) throw new Error('السيرفر رد بـ ' + r.status);
    var total = +(r.headers.get('content-length') || 0);
    var type = r.headers.get('content-type') || '';
    if (!r.body || !r.body.getReader) {
      var ab = await r.arrayBuffer();
      return { ab: ab, type: type, size: ab.byteLength };
    }
    var reader = r.body.getReader();
    var chunks = [], got = 0;
    for (;;) {
      var step = await reader.read();
      if (step.done) break;
      chunks.push(step.value); got += step.value.length;
      if (onProgress) onProgress(total ? (got / total) * 100 : null, fmtSize(got) + (total ? ' من ' + fmtSize(total) : ''));
      if (j.stopped) { try { reader.cancel(); } catch (e) {} throw new DOMException('stopped', 'AbortError'); }
    }
    var all = new Uint8Array(got), off = 0;
    for (var i = 0; i < chunks.length; i++) { all.set(chunks[i], off); off += chunks[i].length; }
    return { ab: all.buffer, type: type, size: got };
  }

  /* ---------- التسجيل في الوقت الحقيقي ---------- */
  function pickRecorderType() {
    var cands = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];
    for (var i = 0; i < cands.length; i++) {
      if (window.MediaRecorder && MediaRecorder.isTypeSupported(cands[i])) return cands[i];
    }
    return '';
  }

  function recordStream(el, stream, j, onProgress) {
    return new Promise(function (resolve, reject) {
      var mtype = pickRecorderType();
      var rec = mtype ? new MediaRecorder(stream, { mimeType: mtype }) : new MediaRecorder(stream);
      var chunks = [];
      j.rec = rec;
      rec.ondataavailable = function (e) { if (e.data && e.data.size) chunks.push(e.data); };
      rec.onerror = function (e) { reject(new Error('فشل التسجيل: ' + (e.error && e.error.name || 'خطأ'))); };
      rec.onstop = function () {
        if (j.stopped) { reject(new DOMException('stopped', 'AbortError')); return; }
        resolve(new Blob(chunks, { type: (rec.mimeType || mtype || 'audio/webm').split(';')[0] }));
      };
      var dur = isFinite(el.duration) ? el.duration : 0;
      el.addEventListener('timeupdate', function () {
        if (dur) onProgress((el.currentTime / dur) * 100, fmtDur(el.currentTime) + ' من ' + fmtDur(dur));
      });
      el.addEventListener('ended', function () { try { rec.stop(); } catch (e) {} });
      rec.start(400);
      el.currentTime = 0;
      el.play().catch(function (e) {
        try { rec.stop(); } catch (x) {}
        reject(new Error('المتصفح رفض التشغيل التلقائي — دوس "ابدأ" تاني'));
      });
    });
  }

  async function realtimeCapture(u, j) {
    // (أ) محاولة التقاط رقمي لو الموقع بيسمح بالـ CORS لكن فك الترميز فشل
    var el = document.createElement('audio');
    el.preload = 'auto';
    el.crossOrigin = 'anonymous';
    el.src = u;
    var ok = await new Promise(function (res) {
      var done = false, t = setTimeout(function () { if (!done) { done = true; res(false); } }, 15000);
      el.addEventListener('loadedmetadata', function () { if (!done) { done = true; clearTimeout(t); res(true); } });
      el.addEventListener('error', function () { if (!done) { done = true; clearTimeout(t); res(false); } });
    });
    if (ok && !j.stopped) {
      setStatus('بنشغّل الملف ونسجّله وهو شغّال (وقت حقيقي، بنفس مدة الملف)...');
      var c = ctx(); if (c.state === 'suspended') { try { await c.resume(); } catch (e) {} }
      var src = c.createMediaElementSource(el);
      var dest = c.createMediaStreamDestination();
      src.connect(dest); src.connect(c.destination);
      var blob = await recordStream(el, dest.stream, j, setProgress);
      var buf = await decode(await blob.arrayBuffer());
      return { buffer: buf, path: 'realtime-digital' };
    }
    // (ب) الموقع قافل الوصول: بنسجّل من السماعة بالميكروفون
    if (j.stopped) throw new DOMException('stopped', 'AbortError');
    setStatus('الموقع مش بيسمح بالوصول للملف، فهنسجّله من السماعة بالميكروفون (بنفس مدة الملف، والجودة أقل)...');
    var el2 = document.createElement('audio');
    el2.preload = 'auto';
    el2.src = u;
    var ok2 = await new Promise(function (res) {
      var done = false, t = setTimeout(function () { if (!done) { done = true; res(false); } }, 15000);
      el2.addEventListener('loadedmetadata', function () { if (!done) { done = true; clearTimeout(t); res(true); } });
      el2.addEventListener('error', function () { if (!done) { done = true; clearTimeout(t); res(false); } });
    });
    if (!ok2) throw new Error('المتصفح مش قادر يفتح اللينك ده — اتأكد إنه لينك ملف مباشر وشغّال.');
    var stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
      });
    } catch (e) {
      throw new Error('محتاج إذن الميكروفون عشان نسجّل من السماعة: ' + (e.name || e.message));
    }
    try {
      var blob2 = await recordStream(el2, stream, j, setProgress);
      var buf2 = await decode(await blob2.arrayBuffer());
      return { buffer: buf2, path: 'realtime-mic' };
    } finally {
      stream.getTracks().forEach(function (t) { t.stop(); });
    }
  }

  /* ---------- فك الترميز ---------- */
  async function decode(ab) {
    var c = ctx();
    return await new Promise(function (res, rej) {
      var p = c.decodeAudioData(ab, res, function (e) { rej(new Error('الملف مش مقروء كصوت: ' + (e && e.message || 'صيغة غير مدعومة'))); });
      if (p && p.then) p.then(res, rej);
    });
  }
  async function toSupportedRate(buffer) {
    var okRates = [8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000];
    if (okRates.indexOf(buffer.sampleRate) >= 0) return buffer;
    var target = 44100;
    var off = new OfflineAudioContext(Math.min(2, buffer.numberOfChannels), Math.ceil(buffer.duration * target), target);
    var s = off.createBufferSource(); s.buffer = buffer; s.connect(off.destination); s.start();
    return await off.startRendering();
  }

  /* ---------- الترميز ---------- */
  function floatTo16(f32) {
    var out = new Int16Array(f32.length);
    for (var i = 0; i < f32.length; i++) {
      var s = Math.max(-1, Math.min(1, f32[i]));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out;
  }

  function encodeWav(buffer) {
    var ch = buffer.numberOfChannels, sr = buffer.sampleRate, len = buffer.length;
    var dataBytes = len * ch * 2;
    var ab = new ArrayBuffer(44 + dataBytes);
    var v = new DataView(ab);
    function str(o, s) { for (var i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); }
    str(0, 'RIFF'); v.setUint32(4, 36 + dataBytes, true); str(8, 'WAVE');
    str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true);
    v.setUint16(22, ch, true); v.setUint32(24, sr, true);
    v.setUint32(28, sr * ch * 2, true); v.setUint16(32, ch * 2, true); v.setUint16(34, 16, true);
    str(36, 'data'); v.setUint32(40, dataBytes, true);
    var chans = [];
    for (var c = 0; c < ch; c++) chans.push(buffer.getChannelData(c));
    var off = 44, i = 0;
    if (ch === 2) {
      var L = chans[0], R = chans[1];
      for (i = 0; i < len; i++) {
        v.setInt16(off, Math.max(-1, Math.min(1, L[i])) * 0x7fff, true); off += 2;
        v.setInt16(off, Math.max(-1, Math.min(1, R[i])) * 0x7fff, true); off += 2;
      }
    } else {
      var M = chans[0];
      for (i = 0; i < len; i++) { v.setInt16(off, Math.max(-1, Math.min(1, M[i])) * 0x7fff, true); off += 2; }
    }
    return new Blob([ab], { type: 'audio/wav' });
  }

  async function encodeMp3(buffer, kbps) {
    buffer = await toSupportedRate(buffer);
    var ch = Math.min(2, buffer.numberOfChannels);
    var enc = new lamejs.Mp3Encoder(ch, buffer.sampleRate, kbps || 192);
    var left = floatTo16(buffer.getChannelData(0));
    var right = ch > 1 ? floatTo16(buffer.getChannelData(1)) : null;
    var block = 1152, out = [], n = buffer.length, count = 0;
    for (var i = 0; i < n; i += block) {
      var l = left.subarray(i, i + block);
      var r = right ? right.subarray(i, i + block) : null;
      var d = ch > 1 ? enc.encodeBuffer(l, r) : enc.encodeBuffer(l);
      if (d.length) out.push(new Uint8Array(d));
      if ((++count % 300) === 0) {
        setProgress((i / n) * 100, 'بنحوّل لـ MP3');
        await tick(0);
        if (job && job.stopped) throw new DOMException('stopped', 'AbortError');
      }
    }
    var tail = enc.flush();
    if (tail.length) out.push(new Uint8Array(tail));
    return new Blob(out, { type: 'audio/mpeg' });
  }

  async function encodeM4a(buffer) {
    var c = ctx();
    var dest = c.createMediaStreamDestination();
    var src = c.createBufferSource();
    src.buffer = buffer;
    src.connect(dest);
    var mtype = MediaRecorder.isTypeSupported('audio/mp4') ? 'audio/mp4' : '';
    var rec = new MediaRecorder(dest.stream, mtype ? { mimeType: mtype, audioBitsPerSecond: 192000 } : { audioBitsPerSecond: 192000 });
    var chunks = [];
    rec.ondataavailable = function (e) { if (e.data && e.data.size) chunks.push(e.data); };
    var done = new Promise(function (res) { rec.onstop = res; });
    rec.start(400);
    src.start();
    var t0 = performance.now();
    await new Promise(function (res) {
      var iv = setInterval(function () {
        var el = (performance.now() - t0) / 1000;
        setProgress(Math.min(99, (el / buffer.duration) * 100), 'M4A بيتسجل في الوقت الحقيقي');
        if (el >= buffer.duration || (job && job.stopped)) { clearInterval(iv); res(); }
      }, 250);
    });
    try { rec.stop(); } catch (e) {}
    await done;
    return new Blob(chunks, { type: 'audio/mp4' });
  }

  /* ---------- الحفظ ---------- */
  function b64(bytes) {
    var s = '', CH = 0x8000;
    for (var i = 0; i < bytes.length; i += CH) {
      s += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
    }
    return btoa(s);
  }
  async function saveToApp(blob, name) {
    var bytes = new Uint8Array(await blob.arrayBuffer());
    var CH = 384 * 1024;
    window.AndroidBridge.begin(name, folderName());
    for (var i = 0; i < bytes.length; i += CH) {
      window.AndroidBridge.chunk(b64(bytes.subarray(i, Math.min(i + CH, bytes.length))));
      if (i % (CH * 4) === 0) await tick(0);
    }
    return window.AndroidBridge.finish();
  }

  /* ---------- التشغيل ---------- */
  function resetResult() {
    state.blob = null;
    els.result.classList.add('hidden');
    els.player.removeAttribute('src');
    els.vplayer.removeAttribute('src');
    if (els.download.dataset.objurl) { URL.revokeObjectURL(els.download.dataset.objurl); delete els.download.dataset.objurl; }
    els.pathNote.textContent = '';
  }

  function showResult(blob, name, kind, extra) {
    state.blob = blob; state.name = name; state.kind = kind;
    els.result.classList.remove('hidden');
    var objurl = URL.createObjectURL(blob);
    els.download.dataset.objurl = objurl;
    els.download.href = objurl;
    els.download.download = name;
    els.download.textContent = 'حمّل الملف (' + fmtSize(blob.size) + ')';
    var chips = [];
    chips.push('<span>الاسم: ' + name + '</span>');
    chips.push('<span>الحجم: ' + fmtSize(blob.size) + '</span>');
    if (extra && extra.duration) chips.push('<span>المدة: ' + fmtDur(extra.duration) + '</span>');
    if (extra && extra.pathLabel) chips.push('<span>' + extra.pathLabel + '</span>');
    els.meta.innerHTML = chips.join('');
    if (kind === 'video') {
      els.vplayer.classList.remove('hidden'); els.player.classList.add('hidden');
      els.vplayer.src = objurl;
    } else {
      els.player.classList.remove('hidden'); els.vplayer.classList.add('hidden');
      els.player.src = objurl;
    }
  }

  els.download.addEventListener('click', async function (ev) {
    if (!inApp || !state.blob) return;
    ev.preventDefault();
    els.download.textContent = 'بيتحفظ...';
    try {
      var res = await saveToApp(state.blob, state.name);
      if (typeof res === 'string' && res.indexOf('ERR:') === 0) throw new Error(res.slice(4));
      els.pathNote.textContent = 'اتحفظ في: ' + res;
      els.download.textContent = 'اتحفظ ✓ (' + fmtSize(state.blob.size) + ')';
      if (window.AndroidBridge.toast) window.AndroidBridge.toast('اتحفظ: ' + state.name);
    } catch (e) {
      els.pathNote.textContent = 'مقدرتش أحفظ: ' + (e.message || e);
      els.download.textContent = 'حمّل الملف (' + fmtSize(state.blob.size) + ')';
    }
  });

  els.cancel.addEventListener('click', function () {
    if (!job) return;
    job.stopped = true;
    try { job.ac.abort(); } catch (e) {}
    try { if (job.rec && job.rec.state !== 'inactive') job.rec.stop(); } catch (e) {}
    setStatus('اتوقف.');
  });

  els.paste.addEventListener('click', async function () {
    try {
      var t = await navigator.clipboard.readText();
      if (t) { els.url.value = t.trim(); els.url.dispatchEvent(new Event('input')); }
    } catch (e) {
      els.url.focus();
      setStatus('الصق اللينك يدويًا في الخانة.');
    }
  });

  function isPlatform(u) {
    var host = '';
    try { host = new URL(u).hostname.replace(/^www\./, '').toLowerCase(); } catch (e) { return false; }
    var bad = ['youtube.com', 'youtu.be', 'm.youtube.com', 'music.youtube.com', 'tiktok.com', 'instagram.com',
      'facebook.com', 'fb.watch', 'twitter.com', 'x.com', 'soundcloud.com', 'spotify.com', 'open.spotify.com',
      'shahid.net', 'anghami.com', 'deezer.com', 'podcasts.apple.com', 'music.apple.com'];
    for (var i = 0; i < bad.length; i++) {
      if (host === bad[i] || host.slice(-(bad[i].length + 1)) === '.' + bad[i]) return true;
    }
    return false;
  }

  els.start.addEventListener('click', async function () {
    var u = els.url.value.trim();
    if (!u) { setStatus('حط اللينك الأول.', 'err'); return; }
    if (!/^https?:\/\//i.test(u)) { setStatus('اللينك لازم يبدأ بـ http أو https.', 'err'); return; }
    if (isPlatform(u)) {
      setStatus('المنصات دي بتحمي ملفاتها ومش بتسمح بتحميل مباشر. هات لينك ملف مباشر (بينتهي بـ mp3/mp4/webm أو من سيرفر ملفات).', 'err');
      return;
    }
    resetResult();
    job = { stopped: false, ac: new AbortController(), rec: null };
    busy(true);
    setStatus('بنجهّز...');
    setProgress(0, '');
    try {
      var p = await probe(u);
      var isVid = looksVideo(u, p.type);
      if (isVid) {
        setStatus('بننزّل الفيديو زي ما هو...');
        var got;
        try {
          got = await fetchBytes(u, job, setProgress);
        } catch (e) {
          if (e.name === 'AbortError' || job.stopped) throw e;
          if (!hasNativeFetch()) throw e;
          got = await nativeFetchBytes(u, job, setProgress);
        }
        if (job.stopped) throw new DOMException('stopped', 'AbortError');
        var vtype = got.type || 'video/mp4';
        var vname = nameFromUrl(u, extFromType(vtype));
        var vblob = new Blob([got.ab], { type: vtype });
        var vdur = await mediaDuration(URL.createObjectURL(vblob), true);
        showResult(vblob, vname, 'video', { duration: vdur, pathLabel: 'تنزيل مباشر' });
        setStatus('خلص. الفيديو جاهز للتحميل.', 'ok');
        setProgress(null);
      } else {
        var path = 'direct';
        var buffer = null;
        setStatus('بنحمّل الملف...');
        try {
          var f = await fetchBytes(u, job, setProgress);
          if (job.stopped) throw new DOMException('stopped', 'AbortError');
          setStatus('بنفك ترميز الصوت...');
          buffer = await decode(f.ab);
        } catch (e) {
          if (e.name === 'AbortError' || job.stopped) throw e;
          buffer = null;
        }
        if (!buffer && hasNativeFetch()) {
          try {
            var nf = await nativeFetchBytes(u, job, setProgress);
            setStatus('بنفك ترميز الصوت...');
            buffer = await decode(nf.ab);
            path = 'native';
          } catch (e2) {
            if (e2.name === 'AbortError' || job.stopped) throw e2;
            buffer = null;
          }
        }
        if (!buffer) {
          var r = await realtimeCapture(u, job);
          buffer = r.buffer;
          path = r.path;
        }
        if (job.stopped) throw new DOMException('stopped', 'AbortError');
        setStatus('بنحوّل الصيغة...');
        setProgress(0, '');
        var fmt = els.format.value;
        var blob, ext;
        if (fmt === 'wav') { blob = encodeWav(buffer); ext = 'wav'; }
        else { blob = await encodeMp3(buffer, 192); ext = 'mp3'; }
        if (job.stopped) throw new DOMException('stopped', 'AbortError');
        var labels = { direct: 'سحب مباشر', native: 'تنزيل من داخل التطبيق', 'realtime-digital': 'تسجيل في الوقت الحقيقي', 'realtime-mic': 'تسجيل من السماعة' };
        showResult(blob, nameFromUrl(u, ext), 'audio', { duration: buffer.duration, pathLabel: labels[path] || path });
        setStatus('خلص. الملف جاهز للتحميل.', 'ok');
        setProgress(null);
      }
    } catch (e) {
      if (e.name === 'AbortError' || (job && job.stopped)) {
        setStatus('اتوقف. مفيش ملف اتحفظ.', '');
      } else {
        setStatus('حصلت مشكلة: ' + (e.message || e), 'err');
      }
      setProgress(null);
    } finally {
      busy(false);
      job = null;
    }
  });

  // M4A/AAC مش متاح: كروم بيسجّل Opus جوه MP4 ومش كل الأجهزة بتقراه، فمش بنعرضه.
  if (els.optM4a) els.optM4a.remove();

  window.__agDebug = { encodeWav: encodeWav, encodeMp3: encodeMp3, encodeM4a: encodeM4a, decode: decode };
})();
