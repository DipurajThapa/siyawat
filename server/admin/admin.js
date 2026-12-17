// Owner panel. Plain JavaScript, no inline handlers, no innerHTML for data (text is always set with textContent).
(function () {
  'use strict';
  var app = document.getElementById('app'), META = null, DUBAI = 'Asia/Dubai';
  var $ = function (s, r) { return (r || document).querySelector(s); };
  function h(tag, attrs, kids) {
    var e = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k]; if (v == null || v === false) return;
      if (k === 'class') e.className = v; else if (k === 'style') e.style.cssText = v; else if (k === 'text') e.textContent = v; else if (k.slice(0, 2) === 'on') e.addEventListener(k.slice(2), v); else if (k === 'value') e.value = v; else e.setAttribute(k, v === true ? '' : v);
    });
    [].concat(kids == null ? [] : kids).forEach(function (c) { if (c == null || c === false) return; e.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c); });
    return e;
  }
  function toast(msg, err) { var host = $('dialog[open]') || document.body; var box = $('.toasts', host) || host.appendChild(h('div', { class: 'toasts' })); var t = h('div', { class: 'toast' + (err ? ' err' : ''), role: err ? 'alert' : 'status', text: msg }); box.appendChild(t); setTimeout(function () { t.remove(); }, err ? 6000 : 2500); }
  function api(method, path, body) {
    var o = { method: method, headers: { 'X-Workspace': '1' }, credentials: 'same-origin' };
    if (body !== undefined) { o.headers['Content-Type'] = 'application/json'; o.body = JSON.stringify(body); }
    return fetch('/api/owner' + path, o).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (r.status === 401 && path !== '/login' && path !== '/me') { META = null; render(); throw new Error('Sign in required.'); }
        if (!r.ok) throw new Error(j.error || 'Request failed.'); return j;
      });
    });
  }
  function act(fn) { return function (ev) { var b = ev && ev.currentTarget; if (b) b.disabled = true; Promise.resolve().then(function () { return fn(ev); }).catch(function (e) { toast(e.message, true); }).then(function () { if (b) b.disabled = false; }); }; }
  var fmtD = function (t) { return t ? new Date(t).toLocaleDateString('en-GB', { timeZone: DUBAI, day: 'numeric', month: 'short', year: 'numeric' }) : ''; };
  var fmtDT = function (t) { return t ? new Date(t).toLocaleString('en-GB', { timeZone: DUBAI, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : ''; };
  var money = function (n) { return 'AED ' + Number(n || 0).toLocaleString('en'); };
  var toLocalInput = function (t) { return t ? new Date(t + 4 * 3600e3).toISOString().slice(0, 16) : ''; };
  var fromLocalInput = function (v) { return v ? Date.parse(v + ':00Z') - 4 * 3600e3 : null; };
  function field(label, input) { var id = 'f' + Math.random().toString(36).slice(2, 8); input.id = id; return h('div', {}, [h('label', { for: id, text: label }), input]); }
  function select(opts, val) { var s = h('select'); opts.forEach(function (o) { var op = h('option', { value: o, text: o }); if (o === val) op.selected = true; s.appendChild(op); }); return s; }
  function badge(t, cls) { return h('span', { class: 'badge ' + (cls || ''), text: t }); }

  // ---------- shell ----------
  function shell(content, crumb) {
    return h('div', {}, [
      h('header.top'.split('.')[0], { class: 'top' }, [h('a', { href: '#/', class: 'brand', text: 'Siyawat' }), h('span', { class: 'tag', text: 'OWNER PANEL' }), crumb ? h('span', { class: 'muted', text: crumb }) : null,
        h('a', { href: '#/audit', class: 'right small', text: 'Activity log' }), h('button', { class: 'sec', style: 'color:#fff;border-color:#fff;min-height:32px;padding:4px 12px', onclick: act(function () { return api('POST', '/logout', {}).then(function () { META = null; render(); }); }), text: 'Sign out' })]),
      h('main', {}, content)]);
  }
  function loginView() {
    var pw = h('input', { type: 'password', autocomplete: 'current-password', required: true }), err = h('p', { class: 'small', role: 'alert', style: 'color:#B3261E' });
    var f = h('form', { class: 'login', onsubmit: function (ev) { ev.preventDefault(); api('POST', '/login', { secret: pw.value }).then(function () { return api('GET', '/me'); }).then(function (m) { META = m; render(); }).catch(function (e) { err.textContent = e.message; }); } },
      [h('h1', { text: 'Owner panel' }), h('p', { class: 'muted', text: 'Sign in to manage your clients.' }), field('Password', pw), err, h('p', {}, h('button', { type: 'submit', text: 'Sign in' }))]);
    app.replaceChildren(f); pw.focus();
  }

  // ---------- clients ----------
  function clientsView() {
    api('GET', '/clients').then(function (d) {
      var name = h('input', { required: true, maxlength: 120 }), web = h('input', { placeholder: 'https://', maxlength: 120 });
      var add = h('form', { class: 'card', onsubmit: function (ev) { ev.preventDefault(); api('POST', '/clients', { name: name.value, website: web.value }).then(function (r) { location.hash = '#/c/' + r.client.id + '/overview'; }).catch(function (e) { toast(e.message, true); }); } },
        [h('h2', { text: 'Add a client' }), field('Client name', name), field('Website (optional)', web), h('p', {}, h('button', { type: 'submit', text: 'Create client workspace' }))]);
      var cards = d.clients.map(function (c) {
        var s = c.summary;
        return h('a', { href: '#/c/' + c.id + '/overview', class: 'card', style: 'text-decoration:none;color:inherit' }, [
          h('div', { class: 'row' }, [h('h3', { text: c.name }), c.home ? badge('your site', 'ok') : null, badge(c.status, c.status === 'active' ? 'ok' : ''), badge(s.health, s.health === 'on track' ? 'ok' : (s.health === 'watch' ? '' : 'warn'))]),
          h('p', { class: 'muted small', text: 'Workspace ' + c.slug }),
          h('div', { class: 'grid g4', style: 'margin-top:8px;grid-template-columns:repeat(2,1fr)' }, [
            stat(s.new_this_month, 'new leads this month'), stat(s.open_deals, 'open deals'), stat(s.overdue_tasks + s.sla_breached, 'need action'), stat(s.posts_in_review, 'posts to review')])]);
      });
      var tot = d.clients.reduce(function (a, c) { a.leads += c.summary.new_this_month; a.over += c.summary.overdue_tasks; a.rev += c.summary.posts_in_review; return a; }, { leads: 0, over: 0, rev: 0 });
      app.replaceChildren(shell([h('div', { class: 'row' }, [h('h1', { text: 'Clients' }), h('span', { class: 'muted', text: d.clients.length + ' workspaces. Each client has its own separate database.' })]),
        h('div', { class: 'grid g4', style: 'margin:16px 0' }, [h('div', { class: 'card' }, stat(tot.leads, 'new leads this month, all clients')), h('div', { class: 'card' }, stat(tot.over, 'overdue tasks, all clients')), h('div', { class: 'card' }, stat(tot.rev, 'posts waiting for review'))]),
        h('div', { class: 'grid g3' }, cards.concat([add]))]));
    }).catch(function (e) { toast(e.message, true); });
  }
  function stat(n, label) { return h('div', {}, [h('div', { class: 'stat', text: String(n) }), h('div', { class: 'lbl', text: label })]); }

  // ---------- client ----------
  var TAB_LABEL = { overview: 'Overview', leads: 'Leads', deals: 'Deals', orgs: 'Organizations', tasks: 'Tasks', content: 'Content', newsletter: 'Newsletter', reports: 'Reports', automation: 'Automation', health: 'Site health', settings: 'Settings' };
  function tabsFor(client) { var t = ['overview', 'leads', 'deals', 'orgs', 'tasks', 'content']; if (client.home) t.push('newsletter'); t.push('reports', 'automation'); if (client.home) t.push('health'); t.push('settings'); return t; }
  function pager(total, offset, reload) {
    var size = 50;
    if (offset && offset >= total) { reload(Math.max(0, Math.floor((total - 1) / size) * size)); return null; }
    return h('nav', { class: 'row', 'aria-label': 'Pagination' }, [
      offset ? h('button', { class: 'sec', text: 'Previous', onclick: function () { reload(offset - size); } }) : null,
      h('span', { class: 'small', text: total ? (offset + 1) + '–' + Math.min(offset + size, total) + ' of ' + total : '0 results' }),
      offset + size < total ? h('button', { class: 'sec', text: 'Next', onclick: function () { reload(offset + size); } }) : null
    ]);
  }
  var SW = window.SW = { tabs: {}, h: h, api: api, act: act, toast: toast, field: field, select: select, badge: badge, stat: stat, fmtD: fmtD, fmtDT: fmtDT, money: money, toLocalInput: toLocalInput, fromLocalInput: fromLocalInput, meta: function () { return META; }, open: function (id, tab, extra, extra2) { var t = '#/c/' + id + '/' + tab + (extra ? '/' + extra : '') + (extra2 ? '/' + extra2 : ''); if (location.hash === t) clientView(id, tab, extra, extra2); else location.hash = t; }, ask: ask, pager: pager };
  function ask(title, label, opts) {
    return new Promise(function (resolve) {
      var dlg = h('dialog'), inp = opts && opts.options ? select(opts.options, '') : h('input', { maxlength: 200 });
      dlg.append(h('h2', { text: title }), field(label, inp), h('div', { class: 'row', style: 'margin-top:12px' }, [h('button', { onclick: function () { dlg.close(inp.value || ''); }, text: 'Continue' }), h('button', { class: 'sec', onclick: function () { dlg.close(''); }, text: 'Cancel' })]));
      dlg.addEventListener('close', function () { var v = dlg.returnValue; dlg.remove(); resolve(v || ''); }); document.body.appendChild(dlg); dlg.showModal();
    });
  }
  function clientView(id, tab, extra, extra2) {
    api('GET', '/clients/' + id).then(function (d) {
      var TABS = tabsFor(d.client); if (TABS.indexOf(tab) < 0) tab = 'overview';
      var nav = h('nav', { class: 'tabs', 'aria-label': 'Client sections' }, TABS.map(function (t) { return h('a', { href: '#/c/' + id + '/' + t, text: TAB_LABEL[t], 'aria-current': t === tab ? 'page' : null }); }));
      var body = h('div'); var head = h('div', { class: 'row' }, [h('h1', { text: d.client.name }), badge(d.client.status, d.client.status === 'active' ? 'ok' : ''), badge(d.summary.health, d.summary.health === 'on track' ? 'ok' : 'warn'), h('a', { href: '#/', class: 'right small', text: 'All clients' })]);
      app.replaceChildren(shell([head, nav, body], d.client.name));
      var ctx = { id: id, data: d, body: body, extra: extra, extra2: extra2, tab: tab };
      ({ overview: overview, reports: reports, settings: settings }[tab] || SW.tabs[tab] || overview)(ctx);
    }).catch(function (e) { toast(e.message, true); location.hash = '#/'; });
  }
  function overview(c) {
    var s = c.data.summary;
    Promise.all([api('GET', '/clients/' + c.id + '/attention'), api('GET', '/clients/' + c.id + '/activity')]).then(function (r) {
      var a = r[0];
      function list(title, items, fmt) { return h('div', { class: 'card' }, [h('h3', { text: title }), items.length ? h('ul', {}, items.map(function (i) { return h('li', { text: fmt(i) }); })) : h('p', { class: 'muted small', text: 'Nothing here.' })]); }
      c.body.replaceChildren(
        h('div', { class: 'grid g4' }, [['new leads this month', s.new_this_month], ['contacts', s.contacts], ['open pipeline', money(s.open_pipeline_value)], ['weighted pipeline', money(s.weighted_pipeline_value)], ['open tasks', s.open_tasks], ['posts published', s.posts_published], ['posts in review', s.posts_in_review]].map(function (x) { return h('div', { class: 'card' }, stat(x[1], x[0])); })),
        h('h2', { style: 'margin-top:24px', text: 'Needs your attention' }),
        h('div', { class: 'grid g2' }, [
          list('Overdue tasks' + (a.totals.overdue_tasks > 20 ? ' (showing 20 of ' + a.totals.overdue_tasks + ')' : ''), a.overdue_tasks, function (t) { return t.title + ' (due ' + fmtD(t.due_at) + ')'; }),
          list('Leads past the reply time' + (a.totals.sla_breached > 20 ? ' (showing 20 of ' + a.totals.sla_breached + ')' : ''), a.sla_breached, function (t) { return t.name + ' (reply was due ' + fmtDT(t.sla_due_at) + ')'; }),
          list('Leads not touched recently' + (a.totals.stale_leads > 20 ? ' (showing 20 of ' + a.totals.stale_leads + ')' : ''), a.stale_leads, function (t) { return t.name + ' (' + t.stage + ')'; }),
          list('Deals with no recent activity' + (a.totals.stuck_deals > 20 ? ' (showing 20 of ' + a.totals.stuck_deals + ')' : ''), a.stuck_deals, function (t) { return t.title + ' (' + t.stage + ')'; }),
          list('Posts waiting for review' + (a.totals.posts_in_review > 20 ? ' (showing 20 of ' + a.totals.posts_in_review + ')' : ''), a.posts_in_review, function (t) { return t.title; }),
          list('Going live in the next 7 days', a.posts_next_7_days, function (t) { return t.title + ' on ' + fmtDT(t.publish_at); })]),
        h('h2', { style: 'margin-top:24px', text: 'Recent activity' }),
        h('div', { class: 'card' }, r[1].activity.length ? h('table', {}, [h('tbody', {}, r[1].activity.slice(0, 25).map(function (x) { return h('tr', {}, [h('td', { class: 'small muted', text: fmtDT(x.created_at) }), h('td', { text: x.kind }), h('td', { text: x.detail || '' })]); }))]) : h('p', { class: 'muted', text: 'No activity yet.' })));
    });
  }

  // ---------- reports ----------
  function reports(c) {
    var month = (c.extra && /^\d{4}-\d{2}$/.test(c.extra)) ? c.extra : META.month, base = '/clients/' + c.id;
    api('GET', base + '/report?month=' + month).then(function (d) {
      var r = d.report, L = r.leads, m = h('input', { type: 'month', value: month, 'aria-label': 'Report month' });
      var mm = h('input', { required: true, placeholder: 'e.g. Qualified leads' }), mv = h('input', { type: 'number', step: 'any', required: true }), mt = h('input', { type: 'number', step: 'any' });
      var delta = L.new - L.previous_month;
      function tbl(head, rows) { return h('table', {}, [h('thead', {}, h('tr', {}, head.map(function (x) { return h('th', { text: x }); }))), h('tbody', {}, rows.map(function (row) { return h('tr', {}, row.map(function (v) { return h('td', { text: String(v) }); })); }))]); }
      c.body.replaceChildren(
        h('div', { class: 'row noprint' }, [m, h('button', { class: 'sec', onclick: function () { location.hash = '#/c/' + c.id + '/reports/' + m.value; }, text: 'Show month' }), h('button', { onclick: function () { window.print(); }, text: 'Print or save as PDF' })]),
        h('div', { class: 'report' }, [
          h('h1', { text: d.client.name + ': progress report for ' + month }), h('p', { class: 'muted', text: 'Prepared by Siyawat Consultancy on ' + fmtD(r.generated_at) }),
          h('div', { class: 'grid g4', style: 'margin-top:16px' }, [['new leads', L.new], ['change vs last month', (delta >= 0 ? '+' : '') + delta], ['deals won', L.won_in_month.count], ['won value', money(L.won_in_month.value)], ['tasks completed', r.work.tasks_completed], ['posts published', r.content.published.length]].map(function (x) { return h('div', { class: 'card' }, stat(x[1], x[0])); })),
          h('section', {}, [h('h2', { text: 'Goals and results' }), r.kpis.length ? h('div', {}, r.kpis.map(function (k) { return h('div', { class: 'card', style: 'margin-bottom:8px' }, [h('div', { class: 'row' }, [h('b', { text: k.metric }), h('span', { class: 'right', text: k.value + (k.target != null ? ' of ' + k.target : '') + (k.attainment != null ? ' (' + k.attainment + '%)' : '') })]), k.attainment != null ? h('div', { class: 'bar' }, h('i', { style: 'width:' + Math.min(100, k.attainment) + '%' })) : null]); })) : h('p', { class: 'muted', text: 'No goals recorded for this month.' })]),
          h('section', {}, [h('h2', { text: 'From enquiry to client' }), tbl(['Step', 'People', 'Share of new leads'], L.funnel.map(function (x) { return [x.step, x.n, x.pct == null ? '' : x.pct + '%']; })), r.response.avg_first_response_hours != null ? h('p', { class: 'small muted', text: 'Average time to first reply: ' + r.response.avg_first_response_hours + ' hours.' }) : null]),
          h('section', {}, [h('h2', { text: 'Where leads came from' }), L.by_source.length ? tbl(['Source', 'Leads', 'Deals', 'Won'], L.by_source.map(function (x) { return [x.source, x.n, x.deals, x.won]; })) : h('p', { class: 'muted', text: 'No new leads this month.' }), L.by_campaign.length ? tbl(['Campaign', 'Leads'], L.by_campaign.map(function (x) { return [x.campaign, x.leads]; })) : null]),
          h('section', {}, [h('h2', { text: 'Pipeline today' }), tbl(['Deal stage', 'Deals', 'Value', 'Weighted value'], L.pipeline_now.map(function (x) { return [x.stage, x.n, money(x.value), money(Math.round(x.weighted))]; }))]),
          h('section', {}, [h('h2', { text: 'Content published' }), r.content.published.length ? tbl(['Title', 'Date'], r.content.published.map(function (x) { return [x.title, fmtD(x.published_at)]; })) : h('p', { class: 'muted', text: 'No posts published this month.' })]),
          h('section', {}, [h('h2', { text: 'Next steps' }), (function () { var a = r.attention, items = []; Object.keys(a.totals).forEach(function (key) { if (a.totals[key] > 20) items.push(key.replace(/_/g, ' ') + ' (showing 20 of ' + a.totals[key] + ')'); }); a.overdue_tasks.forEach(function (t) { items.push('Overdue: ' + t.title); }); a.stale_leads.forEach(function (t) { items.push('Follow up with ' + t.name); }); a.sla_breached.forEach(function (t) { items.push('Reply to ' + t.name + ' (reply time passed)'); }); a.stuck_deals.forEach(function (t) { items.push('Move the deal forward: ' + t.title); }); a.posts_in_review.forEach(function (t) { items.push('Review post: ' + t.title); }); a.posts_next_7_days.forEach(function (t) { items.push('Going live ' + fmtD(t.publish_at) + ': ' + t.title); }); return items.length ? h('ul', {}, items.map(function (i) { return h('li', { text: i }); })) : h('p', { class: 'muted', text: 'Nothing is waiting. Work is on track.' }); })()])]),
        h('form', { class: 'card noprint', style: 'margin-top:24px', onsubmit: function (ev) { ev.preventDefault(); api('PUT', base + '/kpis', { period: month, metric: mm.value, value: mv.value, target: mt.value }).then(function () { toast('Saved'); reports(c); }).catch(function (e) { toast(e.message, true); }); } },
          [h('h3', { text: 'Record a goal result for ' + month }), h('div', { class: 'grid g4' }, [field('Metric', mm), field('Result', mv), field('Target', mt)]), h('p', {}, h('button', { type: 'submit', text: 'Save result' }))]));
    }).catch(function (e) { toast(e.message, true); });
  }

  // ---------- settings ----------
  function settings(c) {
    var base = '/clients/' + c.id, cl = c.data.client, pr = c.data.profile;
    var keys = [['website', 'Website'], ['contact_name', 'Client contact name'], ['contact_email', 'Client contact email'], ['contact_phone', 'Client contact phone'], ['industry', 'Industry'], ['plan', 'Package or plan'], ['start_date', 'Start date'], ['goals', 'Goals'], ['notes', 'Private notes']];
    var inputs = {}, name = h('input', { value: cl.name }), st = select(META.client_statuses, cl.status);
    var f = h('div', { class: 'card' }, [h('h2', { text: 'Client details' }), h('div', { class: 'grid g2' }, [field('Client name', name), field('Status', st)])].concat(keys.map(function (k) { var i = (k[0] === 'goals' || k[0] === 'notes') ? h('textarea', { value: pr[k[0]] || '' }) : h('input', { value: pr[k[0]] || '' }); inputs[k[0]] = i; return field(k[1], i); }), [h('p', {}, h('button', { onclick: act(function () { var b = { name: name.value, status: st.value }; keys.forEach(function (k) { b[k[0]] = inputs[k[0]].value; }); return api('PATCH', base, b).then(function () { toast('Saved'); clientView(c.id, 'settings'); }); }), text: 'Save details' }))]));
    var keyOut = h('p', { class: 'small', style: 'word-break:break-all' });
    var integ = h('div', { class: 'card' }, [h('h2', { text: 'Connect the client website' }), h('p', { class: 'small', text: 'Blog feed (public): /api/public/' + cl.slug + '/posts. Lead intake (server to server): POST /api/public/' + cl.slug + '/lead with header X-Ingest-Key.' }), h('p', { class: 'small muted', text: cl.has_ingest_key ? 'A lead key exists. Creating a new one stops the old one.' : 'No lead key yet.' }),
      h('button', { class: 'sec', onclick: act(function () { return api('POST', base + '/ingest-key', {}).then(function (r) { keyOut.textContent = 'New key (shown once): ' + r.ingest_key; }); }), text: 'Create new lead key' }), keyOut]);
    var conf = h('input', { placeholder: 'Type ' + cl.slug + ' to confirm' });
    var danger = h('div', { class: 'card' }, [h('h2', { text: 'Export and delete' }), h('p', { class: 'small muted', text: 'Export downloads everything stored for this client as one file. Deleting removes this client\'s separate database permanently.' }),
      h('div', { class: 'row' }, [h('button', { class: 'sec', onclick: act(function () { return api('GET', base + '/export').then(function (d) { var a = h('a', { href: URL.createObjectURL(new Blob([JSON.stringify(d, null, 2)], { type: 'application/json' })), download: cl.slug + '-export.json' }); document.body.appendChild(a); a.click(); a.remove(); }); }), text: 'Export all data' })]),
      h('div', { class: 'row', style: 'margin-top:12px' }, [h('div', { class: 'grow' }, conf), h('button', { class: 'danger', onclick: act(function () { return api('DELETE', base, { confirm: conf.value }).then(function () { toast('Client deleted'); location.hash = '#/'; }); }), text: 'Delete client' })])]);
    c.body.replaceChildren(h('div', { class: 'grid g2' }, [f, h('div', { class: 'grid' }, [integ, danger])]));
  }

  function auditView() {
    api('GET', '/audit').then(function (d) {
      app.replaceChildren(shell([h('h1', { text: 'Activity log' }), h('p', { class: 'muted', text: 'Every sign-in, client change, export and deletion.' }), h('div', { class: 'card' }, h('table', {}, [h('thead', {}, h('tr', {}, ['When', 'Action', 'Client', 'Detail'].map(function (x) { return h('th', { text: x }); }))), h('tbody', {}, d.audit.map(function (a) { return h('tr', {}, [h('td', { class: 'small', text: fmtDT(a.at) }), h('td', { text: a.action }), h('td', { class: 'small muted', text: a.client_id ? a.client_id.slice(0, 8) : '' }), h('td', { text: a.detail || '' })]); }))]))]));
    });
  }

  function render() {
    if (!META) return api('GET', '/me').then(function (m) { META = m; render(); }, loginView);
    var p = (location.hash || '#/').slice(1).split('/').filter(Boolean);
    if (!p.length) return clientsView();
    if (p[0] === 'audit') return auditView();
    if (p[0] === 'c' && /^[a-f0-9]{32}$/.test(p[1] || '')) return clientView(p[1], p[2] || 'overview', p[3], p[4]);
    location.hash = '#/';
  }
  window.addEventListener('hashchange', function () { if (META) render(); });
  setTimeout(render, 0);
})();
