/* Siyawat site behaviour. Vanilla JS, no trackers, no cookies. */
(function () {
  'use strict';
  var doc = document;
  var backendOff = (doc.querySelector('meta[name="siyawat-backend"]') || {}).content === 'off';
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var CONSENT_VERSION = '2026-12-11-v1';
  function $(s, r) { return (r || doc).querySelector(s); }
  function $$(s, r) { return Array.prototype.slice.call((r || doc).querySelectorAll(s)); }
  function relRoot() { // path prefix to site root from the current page, derived from the stylesheet link
    var l = $('link[rel=stylesheet]'); var h = l ? l.getAttribute('href') : 'assets/css/site.css';
    return h.replace(/assets\/css\/site\.css.*$/, '');
  }
  var ROOT = relRoot();
  var STATIC = /index\.html$/.test(location.pathname);
  function route(p) { return ROOT + p + (STATIC && (p === '' || /\/$/.test(p)) ? 'index.html' : ''); }
  if (!$('.sticky-cta')) doc.body.classList.add('no-sticky');
  (function () { var st = $('.sticky-cta'), hero = $('.hero, .page-hero'); if (!st) return; st.classList.add('hide'); function chk() { var past = !hero || hero.getBoundingClientRect().bottom < 0; st.classList.toggle('hide', !past); } chk(); window.addEventListener('scroll', chk, { passive: true }); })();

  // header
  var header = $('.site-header');
  function onScroll() { header.classList.toggle('scrolled', window.scrollY > 8); }
  onScroll(); window.addEventListener('scroll', onScroll, { passive: true });
  var tg = $('.menu-toggle'), mn = $('#mobile-nav');
  if (tg && mn) {
    tg.addEventListener('click', function () {
      var open = tg.getAttribute('aria-expanded') === 'true';
      tg.setAttribute('aria-expanded', String(!open)); tg.setAttribute('aria-label', open ? 'Open menu' : 'Close menu'); mn.hidden = open;
    });
    doc.addEventListener('keydown', function (e) { if (e.key === 'Escape' && tg.getAttribute('aria-expanded') === 'true') { tg.click(); tg.focus(); } });
    window.addEventListener('resize', function () { if (window.innerWidth > 960 && !mn.hidden) { mn.hidden = true; tg.setAttribute('aria-expanded', 'false'); } });
  }

  // helpers
  function err(field, msg) {
    var f = field.closest('.field') || field.parentNode; var p = $('.field-error', f);
    if (p) { p.textContent = msg || ''; p.hidden = !msg; }
    if (msg) field.setAttribute('aria-invalid', 'true'); else field.removeAttribute('aria-invalid');
    if (p && msg) { if (!p.id) p.id = 'e' + Math.random().toString(36).slice(2, 8); field.setAttribute('aria-describedby', p.id); }
  }
  var emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  function status(form, msg, kind) { var s = $('.form-status', form); if (!s) return; s.textContent = msg || ''; s.className = 'form-status' + (kind ? ' ' + kind : ''); }
  function post(url, data) {
    return fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data), credentials: 'same-origin' })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { ok: r.ok, status: r.status, body: j }; }); });
  }
  function disabledNotice(form) {
    status(form, 'This preview is not connected to a server, so nothing was sent. The live build saves submissions to a database.', 'err');
  }

  // newsletter
  $$('form[data-newsletter]').forEach(function (form) {
    $$('input', form).forEach(function (i) { i.addEventListener('input', function () { var s0 = $('.form-status', form); if (s0 && s0.textContent) status(form, ''); }); });
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var email = form.elements.email, nl = form.elements.newsletterConsent, ok = true;
      err(email, ''); status(form, '');
      if (!emailRe.test(email.value.trim())) { err(email, 'Enter a valid work email, for example you@company.com.'); ok = false; }
      if (!nl.checked) { status(form, 'Please tick the first box so we know you want the checklist and newsletter.', 'err'); ok = false; }
      if (!ok) { (email.getAttribute('aria-invalid') ? email : nl).focus(); return; }
      if (backendOff) return disabledNotice(form);
      var btn = $('button[type=submit]', form); btn.disabled = true;
      post('/api/subscribe', { email: email.value.trim(), newsletterConsent: true, marketingConsent: form.elements.marketingConsent.checked, website: form.elements.website.value, consentVersion: CONSENT_VERSION, source: 'newsletter:' + location.pathname })
        .then(function (r) {
          btn.disabled = false;
          if (r.ok) { status(form, 'Check your inbox. We have sent a link to confirm your address. Nothing is sent until you confirm.', 'ok'); form.reset(); }
          else status(form, (r.body && r.body.error) || 'We could not save that. Please try again in a moment.', 'err');
        }).catch(function () { btn.disabled = false; status(form, 'We could not reach the server. Please try again in a moment.', 'err'); });
    });
  });

  // lead form
  var lead = $('form[data-lead]');
  if (lead) {
    var steps = $$('.step', lead), ind = $('[data-step-ind]', lead);
    var qs = new URLSearchParams(location.search);
    function setVal(n, v) { var el = lead.elements[n]; if (el && v) el.value = v; }
    var svc = qs.get('service'); if (svc && $('option[value="' + svc + '"]', lead.elements.service)) lead.elements.service.value = svc;
    setVal('tier', (qs.get('tier') || '').slice(0, 20)); setVal('source', (qs.get('source') || 'direct').slice(0, 60)); setVal('page', document.referrer ? new URL(document.referrer).pathname : '');
    var tm = { now: 'asap', quarter: '3months', explore: 'exploring' }[qs.get('timing')]; if (tm && !lead.elements.timeline.value) lead.elements.timeline.value = tm;
    ['utm_source', 'utm_medium', 'utm_campaign'].forEach(function (k) { setVal(k, (qs.get(k) || '').slice(0, 80)); });
    var cnt = $('[data-count]', lead);
    function upd() { var n = lead.elements.message.value.length; cnt.textContent = n.toLocaleString('en') + ' of 2,500 characters.' + (n < 20 ? ' At least 20 are needed.' : ''); }
    lead.elements.message.addEventListener('input', upd);
    var pre = (qs.get('service') && qs.get('service') !== 'unsure') || qs.get('timing') || qs.get('tier'); if (pre) { var pn = $('[data-prefill-note]', lead); pn.hidden = false; var tn = { basic: 'Basic', standard: 'Standard', advanced: 'Advanced' }[qs.get('tier')]; var sn = lead.elements.service.options[lead.elements.service.selectedIndex]; if (tn && sn && lead.elements.service.value !== 'unsure') pn.textContent = 'We filled in what you chose earlier: ' + sn.textContent + ', ' + tn + ' scope. Change anything that is not right.'; }
    function show(n) { steps.forEach(function (s) { s.hidden = s.getAttribute('data-step') !== String(n); }); ind.textContent = 'STEP ' + n + ' OF 2'; var f = $('input,select,textarea', steps[n - 1]); if (f) f.focus(); }
    $('[data-next]', lead).addEventListener('click', function () {
      var n = lead.elements.name, em = lead.elements.email, sv = lead.elements.service, ok = true;
      err(n, ''); err(em, ''); err(sv, '');
      if (n.value.trim().length < 2) { err(n, 'Enter your name.'); ok = false; }
      if (!emailRe.test(em.value.trim())) { err(em, 'Enter a valid work email, for example you@company.com.'); ok = false; }
      if (!sv.value) { err(sv, 'Choose the closest service, or Not sure yet.'); ok = false; }
      if (!ok) { var first = $('[aria-invalid=true]', lead); if (first) first.focus(); return; }
      show(2);
    });
    $('[data-back]', lead).addEventListener('click', function () { show(1); });
    lead.addEventListener('submit', function (e) {
      e.preventDefault();
      var msg = lead.elements.message, pr = lead.elements.privacyAcknowledged, fe = $('[data-form-error]', lead), ok = true;
      err(msg, ''); fe.hidden = true; status(lead, ''); var rg = lead.elements.region; err(rg, '');
      var ph2 = lead.elements.phone; err(ph2, ''); if (ph2.value.trim() && (!/^\+?[0-9 ()-]{7,20}$/.test(ph2.value.trim()) || ph2.value.replace(/\D/g, '').length < 7)) { err(ph2, 'Enter a phone number with the country code, or leave it empty.'); ok = false; }
      if (!rg.value) { err(rg, 'Choose where you are based.'); ok = false; }
      if (msg.value.trim().length < 20) { err(msg, 'Add a little more detail, at least 20 characters.'); ok = false; }
      if (!pr.checked) { fe.textContent = 'Please tick the privacy box so we can reply to you.'; fe.hidden = false; ok = false; }
      if (!ok) { (rg.getAttribute('aria-invalid') ? rg : msg.getAttribute('aria-invalid') ? msg : pr).focus(); return; }
      if (backendOff) return disabledNotice(lead);
      var btn = $('button[type=submit]', lead); btn.disabled = true; status(lead, 'Sending...');
      var d = {}; $$('input,select,textarea', lead).forEach(function (el) {
        if (!el.name) return; if (el.type === 'checkbox') d[el.name] = el.checked; else if (el.type === 'radio') { if (el.checked) d[el.name] = el.value; } else d[el.name] = el.value;
      });
      post('/api/lead', d).then(function (r) {
        if (r.ok && r.body && r.body.reference) { location.href = route('thank-you/') + '?ref=' + encodeURIComponent(r.body.reference); return; }
        btn.disabled = false;
        status(lead, (r.body && r.body.error) || 'We could not save your enquiry. Your answers are still here. Please try again.', 'err');
      }).catch(function () { btn.disabled = false; status(lead, 'We could not reach the server. Your answers are still here. Please try again in a moment.', 'err'); });
    });
  }
  var refEl = $('[data-ref]');
  if (refEl) { var ref = new URLSearchParams(location.search).get('ref'); if (ref && /^[a-f0-9]{8,32}$/.test(ref)) { refEl.textContent = ref.slice(0, 8).toUpperCase(); $('[data-ref-wrap]').hidden = false; } else { location.replace(route('contact/')); } }

  // finder
  var fd = $('[data-finder]');
  if (fd) {
    var GOALS = [['leads', 'I want more qualified enquiries', 'lead-generation', 'marketing'], ['website', 'People visit my site but do not get in touch', 'websites', 'lead-generation'], ['marketing', 'I need steady marketing and content', 'marketing', 'branding'], ['brand', 'My brand looks inconsistent', 'branding', 'marketing'], ['automation', 'My team repeats the same manual work', 'ai-automation', 'software'], ['software', 'I need a portal, app or internal tool', 'software', 'ai-automation'], ['unsure', 'I am not sure yet', '', '']];
    var NAMES = { 'marketing': 'Marketing', 'lead-generation': 'Lead generation', 'branding': 'Branding', 'websites': 'Websites', 'software': 'Software', 'ai-automation': 'AI and automation' };
    var STAGES = [['none', 'Nothing in place yet'], ['weak', 'Something exists, but it is not working well'], ['manual', 'It works, but it is slow or manual']];
    var TIMING = [['now', 'This month'], ['quarter', 'This quarter'], ['explore', 'I am exploring']];
    var STAGE_TXT = { none: 'You are starting fresh, so we can build it right the first time.', weak: 'Something already exists, so we begin by finding where it loses people.', manual: 'It already works, so we protect what works and remove the slow parts.' };
    var TIME_TXT = { now: 'You want to move this month, so a call is the fastest way to agree a first step.', quarter: 'You have a quarter, which is enough time to scope this properly.', explore: 'You are exploring, so there is no pressure. The pricing page shows indicative scopes.' };
    var FROM = {}; try { FROM = JSON.parse(fd.getAttribute('data-from') || '{}'); } catch (e) {}
    var STAGE_BY = { 'branding': { weak: 'Something exists, so we begin by reviewing what to keep, fix or drop.', manual: 'It already works, so we keep what is consistent and tidy the rest.' }, 'software': { weak: 'Something exists, so we begin by mapping how the work flows today.', manual: 'It already works, so we start by finding the slowest manual steps.' }, 'ai-automation': { weak: 'Something exists, so we begin by mapping how the work flows today.', manual: 'It already works, so we start by finding the slowest manual steps.' } };
    function stageTxt(svc, stg) { return (STAGE_BY[svc] && STAGE_BY[svc][stg]) || STAGE_TXT[stg]; }
    var st = { goal: null, stage: null, time: null }, step = 0;
    function h(tag, cls, txt) { var e = doc.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; }
    function render() {
      fd.innerHTML = '';
      var prog = h('div', 'f-progress'); [0, 1, 2].forEach(function (i) { var s = h('span'); if (i <= Math.min(step, 2)) s.className = 'on'; prog.appendChild(s); }); fd.appendChild(prog);
      if (step < 3) {
        var q = h('div', 'fq'); var data = step === 0 ? GOALS : step === 1 ? STAGES : TIMING;
        var title = step === 0 ? 'What do you want to change?' : step === 1 ? 'Where are you today?' : 'When do you want to start?';
        var hd = h('h3', '', title); hd.setAttribute('tabindex', '-1'); q.appendChild(hd);
        var wrap = h('div', 'opts'); wrap.setAttribute('role', 'group'); wrap.setAttribute('aria-label', title);
        data.forEach(function (o) { var b = h('button', 'opt-btn'); b.type = 'button'; b.textContent = o[1]; b.addEventListener('click', function () { if (step === 0) st.goal = o; else if (step === 1) st.stage = o[0]; else st.time = o[0]; step++; render(); var t = $('h3', fd); if (t) t.focus(); }); wrap.appendChild(b); });
        q.appendChild(wrap); fd.appendChild(q);
        if (step > 0) { var bk = h('button', 'f-back', 'Back'); bk.type = 'button'; bk.addEventListener('click', function () { step--; render(); }); fd.appendChild(bk); }
      } else {
        var g = st.goal, r = h('div', 'f-result'); r.appendChild(h('p', 'label', 'Suggested starting point'));
        var title2, why, url, alt = null;
        if (g[2]) {
          title2 = NAMES[g[2]]; why = stageTxt(g[2], st.stage) + ' ' + TIME_TXT[st.time];
          url = route('services/' + g[2] + '/'); alt = g[3];
        } else { title2 = 'A short conversation'; why = 'Not sure is a fine place to start. Tell us what is happening and we will suggest what to look at first. ' + TIME_TXT[st.time]; }
        var hh = h('h3', '', title2); hh.setAttribute('tabindex', '-1'); r.appendChild(hh); r.appendChild(h('p', '', why));
        if (g[2] && FROM[g[2]]) r.appendChild(h('p', 'data', FROM[g[2]].toUpperCase() + '. INDICATIVE, CONFIRMED IN A WRITTEN PROPOSAL.'));
        var nx = h('ol', 'f-next'); ['You send a short brief, in two steps.', 'We reply by email with a suggested time or a written proposal.', 'You decide. Nothing starts without your written approval.'].forEach(function (t) { nx.appendChild(h('li', '', t)); });
        r.appendChild(h('p', 'label', 'What happens next')); r.appendChild(nx);
        var row = h('div', 'btn-row');
        var q2 = '?source=finder&timing=' + st.time + '&stage=' + st.stage + (g[2] ? '&service=' + g[2] : '&service=unsure');
        var a1 = h('a', 'btn btn-primary', 'Book a Call'); a1.href = route('book/') + q2; row.appendChild(a1);
        if (url) { var a2 = h('a', 'tlink', 'Read about ' + (title2.indexOf('AI') === 0 ? title2 : title2.toLowerCase())); a2.href = url; row.appendChild(a2); }
        r.appendChild(row);
        if (alt) { var p = h('p', 'micro alt'); p.appendChild(doc.createTextNode('Also worth a look: ')); var a3 = h('a', '', NAMES[alt]); a3.href = route('services/' + alt + '/'); p.appendChild(a3); p.appendChild(doc.createTextNode('.')); r.appendChild(p); }
        var rs = h('button', 'f-back', 'Start again'); rs.type = 'button'; rs.addEventListener('click', function () { st = { goal: null, stage: null, time: null }; step = 0; render(); });
        r.appendChild(rs); fd.appendChild(r);
      }
    }
    render();
  }


  // booking
  var bk = $('[data-book]');
  if (bk) {
    var qb = new URLSearchParams(location.search), resId = qb.get('reschedule'), resTok = qb.get('t');
    var userTz = ''; try { userTz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) {}
    var dubaiTz = 'Asia/Dubai', sel = null, days = [], dayIdx = 0, info = null;
    function fmtTz(iso, tz, o) { try { return new Intl.DateTimeFormat('en-GB', Object.assign({ timeZone: tz || undefined }, o)).format(new Date(iso)); } catch (e) { return new Date(iso).toString(); } }
    function dayKey(iso) { return fmtTz(iso, userTz, { year: 'numeric', month: '2-digit', day: '2-digit' }); }
    function tHM(iso, tz) { return fmtTz(iso, tz, { hour: '2-digit', minute: '2-digit', hour12: false }); }
    function el(tag, cls, txt) { var e = doc.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; }
    function group(api) { var flat = []; api.days.forEach(function (d) { d.slots.forEach(function (s) { flat.push(s); }); }); flat.sort(); var m = {}, out = []; flat.forEach(function (s) { var k = dayKey(s); if (!m[k]) { m[k] = { key: k, iso: s, slots: [] }; out.push(m[k]); } m[k].slots.push(s); }); return out; }
    function load() {
      bk.innerHTML = ''; bk.appendChild(el('p', 'micro', 'Loading available times...'));
      if (backendOff) { bk.innerHTML = ''; bk.appendChild(el('p', 'form-status err', 'This preview is not connected to a server, so times cannot load and nothing is booked. The live build shows real availability.')); return; }
      fetch('/api/slots?days=28', { credentials: 'same-origin' }).then(function (r) { return r.json(); }).then(function (api) { info = api; days = group(api); dayIdx = 0; sel = null; draw(); })
        .catch(function () { bk.innerHTML = ''; bk.appendChild(el('p', 'form-status err', 'We could not load the available times. Please refresh, or send a written brief instead.')); });
    }
    function closed() { bk.innerHTML = ''; var p = el('p', 'form-status err', 'Online booking is not open yet. Please send a written brief and we will reply within 24 hours.'); bk.appendChild(p); var a = el('a', 'btn btn-primary', 'Send a brief'); a.href = route('contact/'); bk.appendChild(a); }
    function draw(msg, keep) {
      var focusKey = keep || null; var live = $('[data-book-live]', bk); bk.innerHTML = ''; if (live) bk.appendChild(live);
      if (!info.open) return closed();
      if (!days.length) { bk.appendChild(el('p', 'form-status err', 'There are no free times in the next four weeks. Please send a written brief and we will reply within 24 hours.')); var a0 = el('a', 'btn btn-primary', 'Send a brief'); a0.href = route('contact/'); bk.appendChild(a0); return; }
      if (msg) { var m = el('p', 'form-status err', msg); m.setAttribute('role', 'alert'); bk.appendChild(m); }
      var h = el('h2', 'h3', resId ? 'choose a new time.' : '1. choose a time.'); bk.appendChild(h);
      var tzName = ''; try { var tp = new Intl.DateTimeFormat('en-GB', { timeZone: userTz, timeZoneName: 'long' }).formatToParts(new Date()).filter(function (x) { return x.type === 'timeZoneName'; })[0]; tzName = tp ? tp.value : ''; } catch (e) {}
      var tzline = userTz && userTz !== dubaiTz ? 'Times are shown in your time zone' + (tzName ? ' (' + tzName + ')' : '') + '. Dubai time is shown under each time.' : 'Times are shown in Dubai time (GST, UTC+4).';
      bk.appendChild(el('p', 'micro', tzline));
      var dl = el('div', 'slot-days'); dl.setAttribute('role', 'group'); dl.setAttribute('aria-label', 'Choose a day');
      days.forEach(function (d, i) { var b = el('button', 'chip' + (i === dayIdx ? ' is-on' : ''), fmtTz(d.iso, userTz, { weekday: 'short', day: 'numeric', month: 'short' })); b.type = 'button'; b.setAttribute('aria-pressed', String(i === dayIdx)); b.addEventListener('click', function () { dayIdx = i; sel = null; draw(null, 'day' + i); }); dl.appendChild(b); });
      bk.appendChild(dl);
      if (focusKey && focusKey.indexOf('day') === 0) { var fb = dl.children[Number(focusKey.slice(3))]; if (fb) fb.focus({ preventScroll: true }); }
      var cue = function () { dl.classList.toggle('more', dl.scrollLeft + dl.clientWidth < dl.scrollWidth - 4); }; dl.addEventListener('scroll', cue); setTimeout(cue, 0);
      var on = $('.chip.is-on', dl); if (on && on.scrollIntoView && dayIdx > 2) dl.scrollLeft = Math.max(0, on.offsetLeft - 24);
      var grid = el('div', 'slot-grid'); grid.setAttribute('role', 'group'); grid.setAttribute('aria-label', 'Choose a time');
      days[dayIdx].slots.forEach(function (s) {
        var b = el('button', 'slot' + (sel === s ? ' is-on' : ''), tHM(s, userTz)); b.type = 'button'; b.setAttribute('aria-pressed', String(sel === s)); b.setAttribute('data-slot', s);
        if (userTz && userTz !== dubaiTz) b.appendChild(el('span', 'slot-sub', tHM(s, dubaiTz) + ' Dubai'));
        b.addEventListener('click', function () { sel = s; draw(null, 'slot'); var f = $('[data-book-form]', bk) || $('[data-confirm]', bk); if (f) f.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' }); }); grid.appendChild(b); });
      bk.appendChild(grid);
      if (!sel) { bk.appendChild(el('p', 'micro', 'Choose a time to continue.')); return; }
      var lv = $('[data-book-live]', bk); if (lv && sel) lv.textContent = fmtTz(sel, userTz, { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', hour12: false }) + ' selected. Your details form is below.';
      resId ? confirmMove() : form();
      if (focusKey === 'slot') { var hd = $('[data-book-form] h2, [data-confirm] h2', bk); if (hd) { hd.setAttribute('tabindex', '-1'); hd.focus({ preventScroll: true }); } }
    }
    function confirmMove() {
      var box = el('div', 'form-card'); box.setAttribute('data-confirm', '');
      box.appendChild(el('h2', 'h3', 'new time: ' + fmtTz(sel, userTz, { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', hour12: false })));
      var b = el('button', 'btn btn-primary', 'Confirm the new time'); b.type = 'button';
      var st = el('p', 'form-status'); st.setAttribute('role', 'status');
      b.addEventListener('click', function () { b.disabled = true; st.textContent = 'Saving...';
        post('/api/book/reschedule', { id: resId, token: resTok, slot: sel }).then(function (r) {
          if (r.ok) { location.href = route('book/confirmed/') + '?id=' + encodeURIComponent(resId) + '&t=' + encodeURIComponent(resTok) + '&moved=1'; return; }
          b.disabled = false; st.textContent = ''; if (r.body && r.body.slotTaken) { load2((r.body.error || 'That time was just taken.')); } else { st.textContent = (r.body && r.body.error) || 'We could not change the time.'; st.className = 'form-status err'; }
        }).catch(function () { b.disabled = false; st.textContent = 'We could not reach the server. Please try again.'; st.className = 'form-status err'; }); });
      box.appendChild(b); box.appendChild(st); bk.appendChild(box);
    }
    function load2(msg) { fetch('/api/slots?days=28').then(function (r) { return r.json(); }).then(function (api) { info = api; days = group(api); dayIdx = 0; sel = null; draw(msg + ' Please pick another time.'); }); }
    function field(id, label, type, extra) { var w = el('div', 'field'), l = el('label', null, label); l.setAttribute('for', id); var i = el('input'); i.id = id; i.name = id.replace('bk-', ''); i.type = type || 'text'; if (extra) Object.keys(extra).forEach(function (k) { i.setAttribute(k, extra[k]); }); w.appendChild(l); w.appendChild(i); var e = el('p', 'field-error'); e.setAttribute('role', 'alert'); e.hidden = true; w.appendChild(e); return w; }
    function form() {
      var f = el('form', 'form-card lead-form'); f.setAttribute('data-book-form', ''); f.noValidate = true;
      f.appendChild(el('h2', 'h3', '2. your details.'));
      f.appendChild(el('p', 'data', fmtTz(sel, userTz, { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', hour12: false }).toUpperCase()));
      f.appendChild(field('bk-name', 'Your name', 'text', { autocomplete: 'name', required: '', maxlength: '120' }));
      f.appendChild(field('bk-email', 'Work email', 'email', { autocomplete: 'email', required: '', maxlength: '254' }));
      var how = el('fieldset', 'field'); how.appendChild(el('legend', null, 'How should we speak?'));
      (info.channels || []).forEach(function (c, i) { var l = el('label', 'check'); var r = el('input'); r.type = 'radio'; r.name = 'channel'; r.value = c.key; if (i === 0) r.checked = true; l.appendChild(r); l.appendChild(el('span', null, c.label === 'Phone call' ? 'Phone call: we call you' : c.label === 'Video call' ? 'Video call: we send a link' : c.label)); how.appendChild(l); });
      f.appendChild(how);
      var ph = field('bk-phone', 'Phone number (with country code)', 'tel', { autocomplete: 'tel', maxlength: '40', placeholder: '+971 50 000 0000' }); f.appendChild(ph);
      var sw = el('div', 'field'), sl = el('label', null, 'What would you like to talk about?'); sl.setAttribute('for', 'bk-service'); var ss = el('select'); ss.id = 'bk-service'; ss.name = 'service';
      [['unsure', 'Not sure yet'], ['marketing', 'Marketing'], ['lead-generation', 'Lead generation'], ['branding', 'Branding'], ['websites', 'Websites'], ['software', 'Software'], ['ai-automation', 'AI and automation']].forEach(function (o) { var op = el('option', null, o[1]); op.value = o[0]; ss.appendChild(op); });
      if (qb.get('service')) ss.value = qb.get('service'); if (!ss.value) ss.value = 'unsure';
      sw.appendChild(sl); sw.appendChild(ss); f.appendChild(sw);
      var nw = el('div', 'field'), nl = el('label', null, 'Anything we should know? '); nl.setAttribute('for', 'bk-note'); nl.appendChild(el('span', 'opt', 'optional')); var nt = el('textarea'); nt.id = 'bk-note'; nt.name = 'note'; nt.rows = 3; nt.maxLength = 1000; nw.appendChild(nl); nw.appendChild(nt); var nc = el('p', 'micro', '0 of 1,000 characters.'); nt.addEventListener('input', function () { nc.textContent = nt.value.length.toLocaleString('en') + ' of 1,000 characters.'; }); nw.appendChild(nc); f.appendChild(nw);
      var hp = el('div', 'hp'); hp.setAttribute('aria-hidden', 'true'); var hl = el('label', null, 'Leave this field empty'); var hi = el('input'); hi.type = 'text'; hi.name = 'website'; hi.tabIndex = -1; hi.autocomplete = 'off'; hl.appendChild(hi); hp.appendChild(hl); f.appendChild(hp);
      var pl = el('label', 'check'), pc = el('input'); pc.type = 'checkbox'; pc.name = 'privacyAcknowledged'; var psp = el('span', null, 'I have read the '); var pa = el('a', null, 'privacy notice'); pa.href = route('legal/privacy/'); psp.appendChild(pa); psp.appendChild(doc.createTextNode(' and agree that Siyawat Consultancy may use these details to arrange and run this call.')); pl.appendChild(pc); pl.appendChild(psp); f.appendChild(pl);
      var fe = el('p', 'field-error'); fe.setAttribute('role', 'alert'); fe.hidden = true; fe.setAttribute('data-form-error', ''); f.appendChild(fe);
      var sb = el('button', 'btn btn-primary', 'Confirm my call'); sb.type = 'submit'; f.appendChild(sb);
      var st = el('p', 'form-status'); st.setAttribute('role', 'status'); st.setAttribute('aria-live', 'polite'); f.appendChild(st);
      function needPhone() { var c = f.elements.channel; var v = c && (c.value || (c.length ? '' : '')); var ch = $$('input[name=channel]', f).filter(function (x) { return x.checked; })[0]; return ch && (ch.value === 'phone' || ch.value === 'whatsapp'); }
      function togglePhone() { ph.hidden = !needPhone(); } $$('input[name=channel]', f).forEach(function (r) { r.addEventListener('change', togglePhone); }); togglePhone();
      f.addEventListener('submit', function (e) {
        e.preventDefault(); var ok = true, name = f.elements.name, email = f.elements.email, phone = f.elements.phone; [name, email, phone].forEach(function (x) { err(x, ''); }); fe.hidden = true; st.textContent = '';
        if (name.value.trim().length < 2) { err(name, 'Enter your name.'); ok = false; }
        if (!emailRe.test(email.value.trim())) { err(email, 'Enter a valid email address.'); ok = false; }
        if (needPhone() && (!/^\+?[0-9 ()-]{7,20}$/.test(phone.value.trim()) || phone.value.replace(/\D/g, '').length < 7)) { err(phone, 'Enter the number we should call, with the country code.'); ok = false; }
        if (!pc.checked) { fe.textContent = 'Please tick the privacy box so we can arrange the call.'; fe.hidden = false; ok = false; }
        if (!ok) { var bad = $('[aria-invalid=true]', f); (bad || pc).focus(); return; }
        var ch = $$('input[name=channel]', f).filter(function (x) { return x.checked; })[0].value;
        var d = { name: name.value.trim(), email: email.value.trim(), phone: needPhone() ? phone.value.trim() : '', channel: ch, service: ss.value, note: nt.value.trim(), slot: sel, tz: userTz, website: hi.value, privacyAcknowledged: true, source: qb.get('source') || 'book', utm_source: qb.get('utm_source') || '', utm_medium: qb.get('utm_medium') || '', utm_campaign: qb.get('utm_campaign') || '' };
        sb.disabled = true; st.textContent = 'Booking your call...';
        post('/api/book', d).then(function (r) {
          if (r.ok && r.body && r.body.id) { location.href = route('book/confirmed/') + '?id=' + encodeURIComponent(r.body.id) + '&t=' + encodeURIComponent(r.body.token); return; }
          sb.disabled = false; st.textContent = '';
          if (r.body && r.body.slotTaken) return load2(r.body.error.replace(' Please pick another time.', ''));
          st.textContent = (r.body && r.body.error) || 'We could not book your call. Your answers are still here. Please try again.'; st.className = 'form-status err';
        }).catch(function () { sb.disabled = false; st.textContent = 'We could not reach the server. Your answers are still here. Please try again.'; st.className = 'form-status err'; });
      });
      bk.appendChild(f);
    }
    if (resId && !/^[a-f0-9]{32}$/.test(resId)) resId = null;
    load();
  }
  var dn = $('[data-done]');
  if (dn) {
    var qd = new URLSearchParams(location.search), did = qd.get('id'), dt = qd.get('t');
    if (!did || !dt || backendOff) { location.replace(route('book/')); }
    else fetch('/api/booking?id=' + encodeURIComponent(did) + '&token=' + encodeURIComponent(dt)).then(function (r) { if (!r.ok) throw 0; return r.json(); }).then(function (j) {
      var b = j.booking; dn.innerHTML = '';
      $('[data-done-h1]').textContent = qd.get('moved') ? 'your call has moved.' : 'your call is booked.';
      var p = doc.createElement('p'); p.className = 'lead'; p.textContent = b.local; dn.appendChild(p);
      if (b.local !== b.dubai) { var p2 = doc.createElement('p'); p2.className = 'micro'; p2.textContent = b.dubai + ' in Dubai'; dn.appendChild(p2); }
      var p3 = doc.createElement('p'); p3.textContent = b.channelLabel + '. 30 minutes.'; dn.appendChild(p3);
      var row = doc.createElement('div'); row.className = 'btn-row';
      var a1 = doc.createElement('a'); a1.className = 'btn btn-primary'; a1.textContent = 'Add to calendar'; a1.href = '/api/booking/ics?id=' + encodeURIComponent(did) + '&token=' + encodeURIComponent(dt); row.appendChild(a1);
      var a2 = doc.createElement('a'); a2.className = 'btn btn-secondary'; a2.textContent = 'Change or cancel'; a2.href = '/api/booking/manage?id=' + encodeURIComponent(did) + '&token=' + encodeURIComponent(dt); row.appendChild(a2);
      dn.appendChild(row);
    }).catch(function () { dn.innerHTML = ''; $('[data-done-h1]').textContent = 'we could not open this booking.'; var p = doc.createElement('p'); p.className = 'lead'; p.textContent = 'The link may be incomplete or out of date. Use the link in your confirmation email, or book a new time.'; dn.appendChild(p); var a = doc.createElement('a'); a.className = 'btn btn-primary'; a.textContent = 'Book a Call'; a.href = route('book/'); dn.appendChild(a); });
  }

  // scroll story
  var steps2 = $$('.story-step');
  if (steps2.length && 'IntersectionObserver' in window) {
    var links = $$('.story-rail a');
    function mark(key) { steps2.forEach(function (s) { s.classList.toggle('on', s.getAttribute('data-story') === key); }); links.forEach(function (a) { a.classList.toggle('on', a.getAttribute('data-story') === key); if (a.classList.contains('on')) a.setAttribute('aria-current', 'true'); else a.removeAttribute('aria-current'); }); }
    mark(steps2[0].getAttribute('data-story'));
    var io = new IntersectionObserver(function (es) { es.forEach(function (en) { if (en.isIntersecting) mark(en.target.getAttribute('data-story')); }); }, { rootMargin: '-35% 0px -55% 0px', threshold: 0 });
    steps2.forEach(function (s) { io.observe(s); });
  }

  // insights filter (no-JS shows everything)
  var chips = $$('.chip');
  if (chips.length) chips.forEach(function (c) {
    c.addEventListener('click', function () {
      var cat = c.getAttribute('data-cat');
      chips.forEach(function (x) { var on = x === c; x.classList.toggle('is-on', on); x.setAttribute('aria-pressed', String(on)); });
      $$('.art-wrap').forEach(function (w) { w.hidden = !(cat === 'ALL' || w.getAttribute('data-cat') === cat); });
    });
  });

  // print
  var pr = $('[data-print]'); if (pr) pr.addEventListener('click', function () { window.print(); });
})();
