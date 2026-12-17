// Owner panel: CRM tabs (leads, deals, organizations, tasks, automation). Plain JavaScript. Text is always set with textContent.
(function () {
  'use strict';
  var SW = window.SW, h = SW.h, api = SW.api, act = SW.act, toast = SW.toast, field = SW.field, select = SW.select, badge = SW.badge, fmtD = SW.fmtD, fmtDT = SW.fmtDT, money = SW.money;
  var DEAL_STAGES = ['qualification', 'meeting', 'proposal', 'negotiation', 'won', 'lost'];
  var KINDS = ['note', 'call', 'email', 'whatsapp', 'meeting', 'comment'];
  var settingsCache = {};
  function base(c) { return '/clients/' + c.id; }
  function getSettings(c) { return api('GET', base(c) + '/settings').then(function (r) { settingsCache[c.id] = r.settings; return r.settings; }); }
  function table(head, rows) { return h('table', {}, [h('thead', {}, h('tr', {}, head.map(function (x) { return h('th', { text: x }); }))), h('tbody', {}, rows)]); }
  function slaBadge(x) { if (x.sla_state === 'breached') return badge('reply late', 'warn'); if (x.sla_state === 'open' && x.stage === 'new') return badge('reply due ' + fmtDT(x.sla_due_at)); return null; }
  function dialog(content, onClose) { var d = h('dialog'); d.append.apply(d, content); d.addEventListener('close', function () { d.remove(); if (onClose) onClose(); }); document.body.appendChild(d); d.showModal(); return d; }
  function qs(o) { return Object.keys(o).filter(function (k) { return o[k]; }).map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(o[k]); }).join('&'); }
  function waLink(phone) { var d = String(phone || '').replace(/[^\d]/g, ''); return d.length >= 8 ? 'https://wa.me/' + d : null; }
  function customInputs(defs, values) {
    var map = {}, nodes = (defs || []).map(function (f) {
      var i = f.type === 'select' ? select([''].concat(f.options), values[f.key] || '') : h('input', { type: f.type === 'number' ? 'number' : 'text', value: values[f.key] == null ? '' : values[f.key] }); map[f.key] = i; return field(f.label, i);
    });
    return { nodes: nodes, read: function () { var o = {}; Object.keys(map).forEach(function (k) { o[k] = map[k].value; }); return o; } };
  }

  // ---------- leads ----------
  var viewState = {};
  SW.tabs.leads = function (c) {
    var st = viewState[c.id] || (viewState[c.id] = { filters: {}, mode: 'list', sort: 'updated_at', dir: 'desc' });
    Promise.all([getSettings(c), api('GET', base(c) + '/views')]).then(function (r) {
      var cfg = r[0], views = r[1].views.filter(function (v) { return v.entity === 'leads'; });
      var search = h('input', { type: 'search', placeholder: 'Search name, email, company, phone', value: st.filters.q || '', 'aria-label': 'Search leads' });
      function sel(key, label, opts) { var s = select([''].concat(opts), st.filters[key] || ''); s.setAttribute('aria-label', label); s.firstChild.textContent = label; s.addEventListener('change', function () { st.filters[key] = s.value; reload(); }); return s; }
      var vs = select([''].concat(views.map(function (v) { return v.name; })), ''); vs.firstChild.textContent = 'Saved views'; vs.setAttribute('aria-label', 'Saved views');
      vs.addEventListener('change', function () { var v = views.filter(function (x) { return x.name === vs.value; })[0]; if (v) { st.filters = v.spec.filters || {}; st.mode = v.spec.mode || 'list'; st.sort = v.spec.sort || 'updated_at'; st.dir = v.spec.dir || 'desc'; reload(); } });
      var out = h('div');
      function reload() { st.offset = 0; SW.tabs.leads(c); }
      search.addEventListener('keydown', function (ev) { if (ev.key === 'Enter') { st.filters.q = search.value; reload(); } });
      var tools = h('div', { class: 'row noprint' }, [search, sel('stage', 'Any status', SW.meta().stages), sel('source', 'Any source', cfg.sources), sel('assigned', 'Anyone', cfg.team), sel('lifecycle', 'Any lifecycle', ['lead', 'prospect', 'customer']), sel('sla', 'Any reply state', ['breached', 'due']), vs]);
      var bar = h('div', { class: 'row noprint', style: 'margin-top:8px' }, [
        h('button', { onclick: function () { addLeadDialog(c, cfg); }, text: 'Add lead' }),
        h('button', { class: 'sec', onclick: function () { st.mode = st.mode === 'list' ? 'kanban' : 'list'; reload(); }, text: st.mode === 'list' ? 'Board view' : 'List view' }),
        h('button', { class: 'sec', onclick: act(function () { return SW.ask('Save this view', 'Name').then(function (n) { if (!n) return; return api('POST', base(c) + '/views', { entity: 'leads', name: n, filters: st.filters, sort: st.sort, dir: st.dir, mode: st.mode }).then(function () { toast('View saved'); reload(); }); }); }), text: 'Save view' }),
        h('button', { class: 'sec', onclick: function () { importDialog(c); }, text: 'Import CSV' }),
        h('a', { class: 'btn sec', href: '/api/owner' + base(c) + '/contacts/export', text: 'Export CSV' }),
        h('button', { class: 'sec right', onclick: function () { st.filters = {}; reload(); }, text: 'Clear filters' })]);
      c.body.replaceChildren(tools, bar, out);
      api('GET', base(c) + '/contacts?' + qs(Object.assign({ sort: st.sort, dir: st.dir, limit: 50, offset: st.offset || '0' }, st.filters))).then(function (d) {
        out.replaceChildren(SW.pager(d.total, st.offset || 0, function (offset) { st.offset = offset; SW.tabs.leads(c); }) || '', st.mode === 'kanban' ? leadBoard(c, d.contacts) : leadTable(c, d.contacts, cfg));
      }).catch(function (e) { toast(e.message, true); });
    }).catch(function (e) { toast(e.message, true); });
  };
  function sortHead(c, st, key, label) { return h('th', {}, h('button', { class: 'sec', style: 'min-height:0;padding:0;border:0;font:inherit', onclick: function () { st.dir = st.sort === key && st.dir === 'desc' ? 'asc' : 'desc'; st.sort = key; st.offset = 0; SW.tabs.leads(c); }, text: label + (st.sort === key ? (st.dir === 'asc' ? ' ▲' : ' ▼') : '') })); }
  function leadTable(c, rows, cfg) {
    var st = viewState[c.id];
    if (!rows.length) return h('div', { class: 'card' }, h('p', { class: 'muted', text: 'No leads match. Add one, import a CSV, or clear the filters.' }));
    return h('div', { class: 'card' }, h('table', {}, [h('thead', {}, h('tr', {}, [sortHead(c, st, 'name', 'Name'), sortHead(c, st, 'status', 'Status'), h('th', { text: 'Lifecycle' }), sortHead(c, st, 'source', 'Source'), h('th', { text: 'Owner' }), h('th', { text: 'Reply' }), sortHead(c, st, 'last_touch_at', 'Last touch'), sortHead(c, st, 'value', 'Value')])),
      h('tbody', {}, rows.map(function (x) { return h('tr', {}, [h('td', {}, [h('button', { class: 'sec', style: 'min-height:0;padding:0;border:0;font-weight:700;text-align:left', onclick: function () { leadDialog(c, x.id); }, text: x.name }), h('div', { class: 'small muted', text: [x.organization_name || x.company, x.email].filter(Boolean).join(' | ') })]),
        h('td', {}, badge(x.stage)), h('td', { text: x.lifecycle }), h('td', { class: 'small', text: [x.source, x.campaign].filter(Boolean).join(' / ') }), h('td', { class: 'small', text: x.assigned_to || '' }), h('td', {}, slaBadge(x)), h('td', { class: 'small', text: fmtD(x.last_touch_at) }), h('td', { text: x.value ? money(x.value) : '' })]); }))]));
  }
  function board(cols, cards, onMove) {
    return h('div', { class: 'board' }, cols.map(function (s) {
      var col = h('div', { class: 'col', 'data-stage': s }, [h('h3', { text: s + ' (' + (cards[s] || []).length + ')' })].concat((cards[s] || []).map(function (x) { return x.node; })));
      col.addEventListener('dragover', function (ev) { ev.preventDefault(); });
      col.addEventListener('drop', function (ev) { ev.preventDefault(); var id = ev.dataTransfer.getData('text/plain'); if (id) onMove(id, s); });
      return col;
    }));
  }
  function leadBoard(c, rows) {
    var cols = SW.meta().stages, by = {}; cols.forEach(function (s) { by[s] = []; });
    function move(id, to) { api('PATCH', base(c) + '/contacts/' + id, { stage: to }).then(function () { SW.tabs.leads(c); }).catch(function (e) { toast(e.message, true); }); }
    rows.forEach(function (x) {
      var mv = select(cols, x.stage); mv.setAttribute('aria-label', 'Move ' + x.name + ' to'); mv.addEventListener('change', function () { move(x.id, mv.value); });
      var card = h('div', { class: 'lead', draggable: 'true' }, [h('button', { class: 'sec', style: 'border:0;padding:0;min-height:0;text-align:left', onclick: function () { leadDialog(c, x.id); }, text: x.name }),
        h('span', { class: 'small muted', text: [x.organization_name || x.company, x.source, x.assigned_to].filter(Boolean).join(' | ') }), slaBadge(x), mv]);
      card.addEventListener('dragstart', function (ev) { ev.dataTransfer.setData('text/plain', x.id); });
      (by[x.stage] || (by[x.stage] = [])).push({ node: card });
    });
    return board(cols, by, move);
  }
  function addLeadDialog(c, cfg) {
    var n = h('input', { required: true, maxlength: 120 }), em = h('input', { type: 'email' }), ph = h('input'), co = h('input'), val = h('input', { type: 'number', min: 0, value: 0 }), src = select(cfg.sources, 'manual'), camp = h('input'), as = select([''].concat(cfg.team), ''), msg = h('textarea', { maxlength: 2000, placeholder: 'What did they ask for?' });
    var cf = customInputs(cfg.custom_fields, {});
    var dlg = dialog([h('h2', { text: 'Add a lead' }), h('form', { onsubmit: function (ev) { ev.preventDefault(); api('POST', base(c) + '/contacts', { name: n.value, email: em.value, phone: ph.value, company: co.value, value: val.value, source: src.value, campaign: camp.value, assigned_to: as.value, message: msg.value, custom: cf.read() }).then(function (r) { dlg.close(); toast(r.duplicate ? 'That email already exists. The message was added to the existing lead.' : 'Lead added'); SW.tabs.leads(c); }).catch(function (e) { toast(e.message, true); }); } },
      [h('div', { class: 'grid g2' }, [field('Name', n), field('Email', em), field('Phone', ph), field('Company', co), field('Deal value (AED)', val), field('Source', src), field('Campaign', camp), field('Owner', as)].concat(cf.nodes)), field('Notes', msg),
        h('div', { class: 'row', style: 'margin-top:12px' }, [h('button', { type: 'submit', text: 'Add lead' }), h('button', { type: 'button', class: 'sec', onclick: function () { dlg.close(); }, text: 'Cancel' })])])]);
  }
  function importDialog(c) {
    var f = h('input', { type: 'file', accept: '.csv,text/csv' }), out = h('div');
    var dlg = dialog([h('h2', { text: 'Import leads from CSV' }), h('p', { class: 'small muted', text: 'The first row must name the columns. Name is required. Understood columns: name, email, phone, company, source, campaign, status, value, assigned to, notes. Existing emails are merged, never duplicated. Up to 2000 rows.' }), field('CSV file', f), out,
      h('div', { class: 'row', style: 'margin-top:12px' }, [h('button', { onclick: act(function () { var file = f.files[0]; if (!file) throw new Error('Choose a file first.'); if (file.size > 500000) throw new Error('Keep the file under 500 KB.'); return file.text().then(function (t) { return api('POST', base(c) + '/contacts/import', { csv: t }); }).then(function (r) { out.replaceChildren(h('p', { text: r.created + ' added, ' + r.duplicates + ' merged with existing leads, ' + r.failed + ' skipped.' }), h('ul', {}, r.errors.map(function (e) { return h('li', { class: 'small', text: e }); }))); toast('Import finished'); }); }), text: 'Import' }), h('button', { class: 'sec', onclick: function () { dlg.close(); SW.tabs.leads(c); }, text: 'Close' })])]);
  }
  function leadDialog(c, id, keep) {
    var b = base(c) + '/contacts/' + id;
    Promise.all([api('GET', b), getSettings(c), api('GET', base(c) + '/templates')]).then(function (r) {
      var x = r[0].contact, cfg = r[1], tpls = r[2].templates;
      var f = { name: h('input', { value: x.name }), email: h('input', { type: 'email', value: x.email || '' }), phone: h('input', { value: x.phone || '' }), company: h('input', { value: x.company || '' }), source: select(cfg.sources.indexOf(x.source) < 0 ? [x.source].concat(cfg.sources) : cfg.sources, x.source), campaign: h('input', { value: x.campaign || '' }), assigned: select([''].concat(cfg.team.indexOf(x.assigned_to) < 0 && x.assigned_to ? [x.assigned_to].concat(cfg.team) : cfg.team), x.assigned_to || ''), value: h('input', { type: 'number', min: 0, value: x.value }), status: select(SW.meta().stages, x.stage), consent: h('input', { type: 'checkbox', checked: !!x.consent_marketing }) };
      var cf = customInputs(cfg.custom_fields, x.custom || {});
      var kind = select(KINDS, 'note'), subj = h('input', { placeholder: 'Subject (optional)' }), txt = h('textarea', { maxlength: 4000, placeholder: 'What happened?' }), outc = h('input', { placeholder: 'Outcome (optional)' });
      var tpl = select([''].concat(tpls.map(function (t) { return t.name; })), ''); tpl.firstChild.textContent = 'Email template'; tpl.setAttribute('aria-label', 'Email template');
      var mail = h('div', { class: 'small' });
      tpl.addEventListener('change', function () { var t = tpls.filter(function (z) { return z.name === tpl.value; })[0]; if (!t) return mail.replaceChildren(); api('GET', base(c) + '/templates/' + t.id + '/render?contact=' + id).then(function (m) {
        mail.replaceChildren(m.warning ? h('p', { class: 'badge warn', text: m.warning }) : null, h('p', { class: 'muted', text: 'Subject: ' + m.subject }), h('pre', { style: 'white-space:pre-wrap;font:inherit', text: m.body }),
          m.to ? h('a', { class: 'btn sec', href: 'mailto:' + encodeURIComponent(m.to) + '?subject=' + encodeURIComponent(m.subject) + '&body=' + encodeURIComponent(m.body), onclick: function () { api('POST', b + '/interactions', { kind: 'email', subject: m.subject, body: m.body }).then(function () { toast('Logged on the timeline'); }); }, text: 'Open in email app and log it' }) : h('p', { class: 'small muted', text: 'This lead has no email address.' })); }).catch(function (e) { toast(e.message, true); }); });
      var wa = waLink(x.phone);
      var timeline = h('div');
      function showTimeline(items) { timeline.replaceChildren(items.length ? h('ul', {}, items.map(function (i) { return h('li', {}, [h('b', { text: i.kind + (i.direction ? ' (' + i.direction + ')' : '') + ' ' }), h('span', { class: 'small muted', text: fmtDT(i.created_at) }), i.subject ? h('div', { text: i.subject }) : null, i.body ? h('div', { class: 'small', style: 'white-space:pre-wrap', text: i.body }) : null, i.outcome ? h('div', { class: 'small muted', text: 'Outcome: ' + i.outcome }) : null]); })) : h('p', { class: 'muted small', text: 'Nothing recorded yet.' })); }
      showTimeline(x.interactions);
      var dlg = dialog([h('div', { class: 'row' }, [h('h2', { text: x.name }), badge(x.lifecycle, x.lifecycle === 'customer' ? 'ok' : ''), slaBadge(x)]),
        h('p', { class: 'muted small', text: ['Created ' + fmtD(x.created_at), x.ext_ref ? 'from the website' : null].filter(Boolean).join(' | ') }),
        h('div', { class: 'grid g2' }, [field('Name', f.name), field('Status', f.status), field('Email', f.email), field('Phone', f.phone), field('Company', f.company), field('Owner', f.assigned), field('Source', f.source), field('Campaign', f.campaign), field('Deal value (AED)', f.value)].concat(cf.nodes)),
        h('label', { class: 'row' }, [f.consent, h('span', { text: 'Agreed to marketing email' })]),
        h('div', { class: 'row', style: 'margin-top:8px' }, [h('button', { onclick: act(function () { return api('PATCH', b, { name: f.name.value, stage: f.status.value, email: f.email.value, phone: f.phone.value, company: f.company.value, assigned_to: f.assigned.value, source: f.source.value, campaign: f.campaign.value, value: f.value.value, consent_marketing: f.consent.checked, custom: cf.read() }).then(function () { toast('Saved'); if (!subj.value && !txt.value && !outc.value && !dlg.querySelector('[placeholder="New task"]').value && !dlg.querySelector('input[type=date]').value) { dlg.close(); SW.tabs.leads(c); } }); }), text: 'Save' }),
          wa ? h('a', { class: 'btn sec', href: wa, target: '_blank', rel: 'noopener noreferrer', onclick: function () { api('POST', b + '/interactions', { kind: 'whatsapp', subject: 'Opened a WhatsApp chat', direction: 'out' }).then(function () { toast('Logged on the timeline'); }); }, text: 'WhatsApp' }) : null,
          x.phone ? h('a', { class: 'btn sec', href: 'tel:' + x.phone.replace(/[^\d+]/g, ''), text: 'Call' }) : null,
          h('button', { class: 'sec', onclick: act(function () { return SW.ask('Convert to a deal', 'Deal title (optional)').then(function (t) { return api('POST', b + '/convert', { title: t || undefined }).then(function (r) { toast('Deal created'); dlg.close(); SW.open(c.id, 'deals', r.id); }); }); }), text: 'Convert to deal' })]),
        h('h3', { style: 'margin-top:16px', text: 'Reply from a template' }), tpls.length ? h('div', {}, [tpl, mail]) : h('p', { class: 'small muted', text: 'Add templates under Automation.' }),
        h('h3', { style: 'margin-top:16px', text: 'Timeline' }),
        h('div', { class: 'card' }, [h('div', { class: 'grid g2' }, [field('Type', kind), field('Subject', subj)]), field('Details', txt), field('Outcome', outc), h('p', {}, h('button', { class: 'sec', onclick: act(function () { return api('POST', b + '/interactions', { kind: kind.value, subject: subj.value, body: txt.value, outcome: outc.value }).then(function () { subj.value = ''; txt.value = ''; outc.value = ''; return api('GET', b).then(function (r) { showTimeline(r.contact.interactions); }); }); }), text: 'Add to timeline' }))]),
        timeline,
        h('h3', { text: 'Tasks' }), taskList(c, x.tasks, function () { return api('GET', b).then(function (r) { return r.contact.tasks; }); }, { contact_id: id }),
        h('h3', { text: 'Deals' }), x.deals.length ? h('ul', {}, x.deals.map(function (d) { return h('li', {}, h('a', { href: '#/c/' + c.id + '/deals/' + d.id, onclick: function () { dlg.close(); }, text: d.title + ' (' + d.stage + ', ' + money(d.value) + ')' })); })) : h('p', { class: 'muted small', text: 'No deals yet.' }),
        h('div', { class: 'row', style: 'margin-top:16px' }, [h('button', { class: 'sec', onclick: function () { dlg.close(); }, text: 'Close' }), h('button', { class: 'danger right', onclick: act(function () { if (!confirm('Delete this lead, its timeline and deals? Linked tasks will stay in Tasks.')) return; return api('DELETE', b).then(function () { dlg.close(); SW.tabs.leads(c); }); }), text: 'Delete lead' })])]);
    }).catch(function (e) { toast(e.message, true); });
  }
  function toggleTask(c, task, ev) {
    var checkbox = ev.target;
    return api('PATCH', base(c) + '/tasks/' + task.id, { done: checkbox.checked }).then(function (r) {
      return r.task;
    }).catch(function (err) {
      checkbox.checked = !!task.done_at;
      throw err;
    });
  }
  function taskList(c, tasks, refresh, parent) {
    var t = h('input', { placeholder: 'New task' }), due = h('input', { type: 'date', 'aria-label': 'Task due date' }), list = h('div');
    function render(items) {
      list.replaceChildren(items.length ? h('ul', {}, items.map(function (task) {
        return h('li', {}, [h('input', { type: 'checkbox', 'aria-label': 'Done: ' + task.title,
          checked: !!task.done_at, onchange: act(function (ev) {
            return toggleTask(c, task, ev).then(function (saved) { task.done_at = saved.done_at; });
          }) }), ' ' + task.title + (task.due_at ? ' (due ' + fmtD(task.due_at) + ')' : '')]);
      })) : h('p', { class: 'muted small', text: 'No tasks.' }));
    }
    render(tasks);
    return h('div', {}, [list, h('div', { class: 'row' }, [t, due, h('button', { class: 'sec', onclick: act(function () {
      return api('POST', base(c) + '/tasks', Object.assign({ title: t.value, due_at: due.value ? due.value + 'T09:00:00+04:00' : null }, parent)).then(function () {
        t.value = ''; due.value = '';
        return refresh().then(render);
      });
    }), text: 'Add task' })])]);
  }

  // ---------- deals ----------
  SW.tabs.deals = function (c) {
    if (c.extra) return dealDialogPage(c, c.extra);
    var st = viewState[c.id + 'd'] || (viewState[c.id + 'd'] = { mode: 'kanban', q: '' });
    getSettings(c).then(function (cfg) {
      var search = h('input', { type: 'search', placeholder: 'Search deals', value: st.q, 'aria-label': 'Search deals' }); search.addEventListener('keydown', function (ev) { if (ev.key === 'Enter') { st.q = search.value; st.offset = 0; SW.tabs.deals(c); } });
      var out = h('div');
      c.body.replaceChildren(h('div', { class: 'row noprint' }, [search, h('button', { onclick: function () { addDealDialog(c, cfg); }, text: 'New deal' }), h('button', { class: 'sec', onclick: function () { st.mode = st.mode === 'list' ? 'kanban' : 'list'; SW.tabs.deals(c); }, text: st.mode === 'list' ? 'Board view' : 'List view' }), h('a', { class: 'btn sec right', href: '/api/owner' + base(c) + '/deals/export', text: 'Export CSV' })]), out);
      api('GET', base(c) + '/deals?' + qs({ q: st.q, limit: 50, offset: st.offset || '0' })).then(function (d) {
        function move(id, to) { var lost = to === 'lost' ? SW.ask('Why was it lost?', 'Reason', { options: cfg.lost_reasons }) : Promise.resolve('x'); lost.then(function (reason) { if (!reason) return; return api('PATCH', base(c) + '/deals/' + id, { stage: to, lost_reason: to === 'lost' ? reason : undefined }).then(function () { SW.tabs.deals(c); }); }).catch(function (e) { toast(e.message, true); }); }
        var pages = SW.pager(d.total, st.offset || 0, function (offset) { st.offset = offset; SW.tabs.deals(c); });
        if (st.mode === 'list') return out.replaceChildren(pages || '', h('div', { class: 'card' }, d.deals.length ? table(['Deal', 'Stage', 'Value', 'Contact', 'Organization', 'Expected close'], d.deals.map(function (x) { return h('tr', {}, [h('td', {}, h('a', { href: '#/c/' + c.id + '/deals/' + x.id, text: x.title })), h('td', {}, badge(x.stage, x.stage === 'won' ? 'ok' : '')), h('td', { text: money(x.value) }), h('td', { text: x.contact_name || '' }), h('td', { text: x.organization_name || '' }), h('td', { text: fmtD(x.expected_close) })]); })) : h('p', { class: 'muted', text: 'No deals yet. Convert a qualified lead to start one.' })));
        var by = {}; DEAL_STAGES.forEach(function (s) { by[s] = []; });
        d.deals.forEach(function (x) {
          var mv = select(DEAL_STAGES, x.stage); mv.setAttribute('aria-label', 'Move ' + x.title + ' to'); mv.addEventListener('change', function () { move(x.id, mv.value); });
          var card = h('div', { class: 'lead', draggable: 'true' }, [h('a', { href: '#/c/' + c.id + '/deals/' + x.id, text: x.title }), h('span', { class: 'small muted', text: [x.contact_name, money(x.value)].filter(Boolean).join(' | ') }), mv]);
          card.addEventListener('dragstart', function (ev) { ev.dataTransfer.setData('text/plain', x.id); }); by[x.stage].push({ node: card });
        });
        out.replaceChildren(pages || '', board(DEAL_STAGES, by, move));
      }).catch(function (e) { toast(e.message, true); });
    });
  };
  function addDealDialog(c, cfg) {
    var t = h('input', { required: true, maxlength: 160 }), v = h('input', { type: 'number', min: 0, value: 0 }), cl = h('input', { type: 'date' }), as = select([''].concat(cfg.team), '');
    var dlg = dialog([h('h2', { text: 'New deal' }), h('form', { onsubmit: function (ev) { ev.preventDefault(); api('POST', base(c) + '/deals', { title: t.value, value: v.value, expected_close: cl.value || null, assigned_to: as.value }).then(function (r) { dlg.close(); SW.open(c.id, 'deals', r.id); }).catch(function (e) { toast(e.message, true); }); } },
      [h('div', { class: 'grid g2' }, [field('Title', t), field('Value (AED)', v), field('Expected close', cl), field('Owner', as)]), h('p', { class: 'small muted', text: 'To attach a deal to a person, use Convert to deal on the lead.' }), h('div', { class: 'row' }, [h('button', { type: 'submit', text: 'Create' }), h('button', { type: 'button', class: 'sec', onclick: function () { dlg.close(); }, text: 'Cancel' })])])]);
  }
  function dealDialogPage(c, id) {
    var b = base(c) + '/deals/' + id;
    Promise.all([api('GET', b), getSettings(c)]).then(function (r) {
      var x = r[0].deal, cfg = r[1], stage = select(DEAL_STAGES, x.stage), title = h('input', { value: x.title }), val = h('input', { type: 'number', min: 0, value: x.value }), prob = h('input', { type: 'number', min: 0, max: 100, value: x.probability }), cl = h('input', { type: 'date', value: x.expected_close ? new Date(x.expected_close + 4 * 3600e3).toISOString().slice(0, 10) : '' }), as = select([''].concat(cfg.team), x.assigned_to || '');
      var cf = customInputs(cfg.custom_fields, x.custom || {});
      var kind = select(KINDS, 'note'), txt = h('textarea', { placeholder: 'What happened?' });
      function save() {
        var payload = { title: title.value, value: val.value, probability: prob.value, expected_close: cl.value ? cl.value + 'T12:00:00+04:00' : null, assigned_to: as.value, custom: cf.read() };
        if (stage.value === x.stage) return api('PATCH', b, payload).then(function (r) { x = r.deal; toast('Saved'); if (!txt.value && !c.body.querySelector('[placeholder="New task"]').value && !c.body.querySelector('input[aria-label="Task due date"]').value) SW.open(c.id, 'deals', id); });
        var need = stage.value === 'lost' ? SW.ask('Why was it lost?', 'Reason', { options: cfg.lost_reasons }) : Promise.resolve('x');
        return need.then(function (reason) { if (!reason) return; payload.stage = stage.value; if (stage.value === 'lost') payload.lost_reason = reason; return api('PATCH', b, payload).then(function (r) { x = r.deal; toast('Saved'); if (!txt.value && !c.body.querySelector('[placeholder="New task"]').value && !c.body.querySelector('input[aria-label="Task due date"]').value) SW.open(c.id, 'deals', id); }); });
      }
      var timeline = h('div');
      function showTimeline(items) { timeline.replaceChildren(items.length ? h('ul', {}, items.map(function (i) { return h('li', {}, [h('b', { text: i.kind + ' ' }), h('span', { class: 'small muted', text: fmtDT(i.created_at) }), i.subject ? h('div', { text: i.subject }) : null, i.body ? h('div', { class: 'small', style: 'white-space:pre-wrap', text: i.body }) : null]); })) : h('p', { class: 'muted small', text: 'Nothing recorded yet.' })); }
      showTimeline(x.interactions);
      c.body.replaceChildren(h('p', {}, h('a', { href: '#/c/' + c.id + '/deals', text: 'Back to deals' })), h('div', { class: 'grid g2' }, [
        h('div', { class: 'card' }, [h('div', { class: 'row' }, [h('h2', { text: x.title }), badge(x.stage, x.stage === 'won' ? 'ok' : '')]), h('p', { class: 'small muted', text: [x.contact_name, x.organization_name].filter(Boolean).join(' | ') }),
          h('div', { class: 'grid g2' }, [field('Title', title), field('Stage', stage), field('Value (AED)', val), field('Chance of winning (%)', prob), field('Expected close', cl), field('Owner', as)].concat(cf.nodes)), x.lost_reason ? h('p', { class: 'small', text: 'Lost reason: ' + x.lost_reason }) : null,
          h('div', { class: 'row', style: 'margin-top:8px' }, [h('button', { onclick: act(save), text: 'Save' }), h('button', { class: 'danger right', onclick: act(function () { if (!confirm('Delete this deal and its history?')) return; return api('DELETE', b).then(function () { location.hash = '#/c/' + c.id + '/deals'; }); }), text: 'Delete deal' })]),
          h('h3', { style: 'margin-top:16px', text: 'Tasks' }), taskList(c, x.tasks, function () { return api('GET', b).then(function (r) { return r.deal.tasks; }); }, { deal_id: id })]),
        h('div', { class: 'card' }, [h('h3', { text: 'Timeline' }), h('div', { class: 'grid g2' }, [field('Type', kind)]), field('Details', txt), h('p', {}, h('button', { class: 'sec', onclick: act(function () { return api('POST', b + '/interactions', { kind: kind.value, body: txt.value }).then(function () { txt.value = ''; return api('GET', b).then(function (r) { showTimeline(r.deal.interactions); }); }); }), text: 'Add to timeline' })),
          timeline])]));
    }).catch(function (e) { toast(e.message, true); });
  }

  // ---------- organizations ----------
  SW.tabs.orgs = function (c) {
    api('GET', base(c) + '/orgs').then(function (d) {
      var n = h('input', { required: true, maxlength: 120 }), web = h('input'), ind = h('input'), city = h('input');
      var form = h('form', { class: 'card noprint', onsubmit: function (ev) { ev.preventDefault(); api('POST', base(c) + '/orgs', { name: n.value, website: web.value, industry: ind.value, city: city.value }).then(function () { toast('Organization added'); SW.tabs.orgs(c); }).catch(function (e) { toast(e.message, true); }); } }, [h('h3', { text: 'Add an organization' }), h('div', { class: 'grid g4' }, [field('Name', n), field('Website', web), field('Industry', ind), field('City', city)]), h('p', {}, h('button', { type: 'submit', text: 'Add' }))]);
      c.body.replaceChildren(h('div', { class: 'card' }, d.orgs.length ? table(['Organization', 'Industry', 'City', 'Contacts', 'Deals'], d.orgs.map(function (o) { return h('tr', {}, [h('td', {}, h('button', { class: 'sec', style: 'border:0;padding:0;min-height:0;font-weight:700', onclick: function () { orgDialog(c, o.id); }, text: o.name })), h('td', { text: o.industry || '' }), h('td', { text: o.city || '' }), h('td', { text: o.contacts }), h('td', { text: o.deals })]); })) : h('p', { class: 'muted', text: 'No organizations yet. They are created automatically from the company on each lead.' })), h('div', { style: 'margin-top:16px' }, form));
    });
  };
  function orgDialog(c, id) {
    var b = base(c) + '/orgs/' + id;
    api('GET', b).then(function (d) {
      var o = d.org, f = { name: h('input', { value: o.name }), website: h('input', { value: o.website || '' }), industry: h('input', { value: o.industry || '' }), size: h('input', { value: o.size || '' }), city: h('input', { value: o.city || '' }), notes: h('textarea', { value: o.notes || '' }) };
      var dlg = dialog([h('h2', { text: o.name }), h('div', { class: 'grid g2' }, [field('Name', f.name), field('Website', f.website), field('Industry', f.industry), field('Size', f.size), field('City', f.city)]), field('Notes', f.notes),
        h('h3', { text: 'People' }), d.contacts.length ? h('ul', {}, d.contacts.map(function (x) { return h('li', { text: x.name + ' (' + x.stage + ')' }); })) : h('p', { class: 'muted small', text: 'None.' }),
        h('h3', { text: 'Deals' }), d.deals.length ? h('ul', {}, d.deals.map(function (x) { return h('li', {}, h('a', { href: '#/c/' + c.id + '/deals/' + x.id, onclick: function () { dlg.close(); }, text: x.title + ' (' + x.stage + ', ' + money(x.value) + ')' })); })) : h('p', { class: 'muted small', text: 'None.' }),
        h('div', { class: 'row', style: 'margin-top:12px' }, [h('button', { onclick: act(function () { return api('PATCH', b, { name: f.name.value, website: f.website.value, industry: f.industry.value, size: f.size.value, city: f.city.value, notes: f.notes.value }).then(function () { dlg.close(); SW.tabs.orgs(c); toast('Saved'); }); }), text: 'Save' }), h('button', { class: 'sec', onclick: function () { dlg.close(); }, text: 'Close' }),
          h('button', { class: 'danger right', onclick: act(function () { if (!confirm('Delete this organization? People and deals stay, without the link.')) return; return api('DELETE', b).then(function () { dlg.close(); SW.tabs.orgs(c); }); }), text: 'Delete' })])]);
    }).catch(function (e) { toast(e.message, true); });
  }

  // ---------- tasks ----------
  SW.tabs.tasks = function (c) {
    var openOnly = c.extra !== 'all', b = base(c) + '/tasks';
    Promise.all([api('GET', b + '?limit=50&offset=' + (c.taskOffset || 0) + (openOnly ? '&open=1' : '')), getSettings(c)]).then(function (r) {
      var d = r[0], cfg = r[1], t = h('input', { required: true, maxlength: 200 }), due = h('input', { type: 'date' }), pr = select(['low', 'medium', 'high'], 'medium'), as = select([''].concat(cfg.team), '');
      var form = h('form', { class: 'card noprint', onsubmit: function (ev) { ev.preventDefault(); api('POST', b, { title: t.value, due_at: due.value ? due.value + 'T09:00:00+04:00' : null, priority: pr.value, assigned_to: as.value }).then(function () { SW.tabs.tasks(c); }).catch(function (e) { toast(e.message, true); }); } }, [h('h3', { text: 'New task' }), h('div', { class: 'grid g4' }, [field('Task', t), field('Due date', due), field('Priority', pr), field('Owner', as)]), h('p', {}, h('button', { type: 'submit', text: 'Add task' }))]);
      var rows = d.tasks.map(function (x) {
        var over = !x.done_at && x.due_at && x.due_at < Date.now();
        return h('tr', {}, [h('td', {}, h('input', { type: 'checkbox', 'aria-label': 'Done: ' + x.title, checked: !!x.done_at, onchange: act(function (ev) { return toggleTask(c, x, ev).then(function () { SW.tabs.tasks(c); }); }) })), h('td', { text: x.title }), h('td', { class: 'small', text: [x.contact_name, x.deal_title].filter(Boolean).join(' | ') }), h('td', { class: 'small', text: x.assigned_to || '' }), h('td', {}, badge(x.priority, x.priority === 'high' ? 'warn' : '')), h('td', {}, [h('span', { text: fmtD(x.due_at) }), over ? badge('overdue', 'warn') : null]), h('td', {}, h('button', { class: 'sec', onclick: act(function () { return api('DELETE', b + '/' + x.id).then(function () { SW.tabs.tasks(c); }); }), text: 'Delete' }))]);
      });
      c.body.replaceChildren(SW.pager(d.total, c.taskOffset || 0, function (offset) { c.taskOffset = offset; SW.tabs.tasks(c); }) || '', h('p', { class: 'noprint' }, h('a', { href: '#/c/' + c.id + '/tasks' + (openOnly ? '/all' : ''), text: openOnly ? 'Show completed tasks too' : 'Show open tasks only' })), h('div', { class: 'card' }, rows.length ? table(['Done', 'Task', 'Linked to', 'Owner', 'Priority', 'Due', ''], rows) : h('p', { class: 'muted', text: 'No tasks.' })), h('div', { style: 'margin-top:16px' }, form));
    });
  };

  // ---------- automation and settings ----------
  SW.tabs.automation = function (c) {
    Promise.all([getSettings(c), api('GET', base(c) + '/templates')]).then(function (r) {
      var s = r[0], tpls = r[1].templates;
      function lines(a) { return (a || []).join('\n'); }
      var f = { sla: h('input', { type: 'number', min: 1, max: 720, value: s.sla_hours }), stale: h('input', { type: 'number', min: 1, max: 90, value: s.stale_days }), prop: h('input', { type: 'number', min: 1, max: 60, value: s.proposal_followup_days }),
        assign: select(['none', 'round_robin', 'least_open'], s.assignment), team: h('textarea', { value: lines(s.team) }), sources: h('textarea', { value: lines(s.sources) }), lost: h('textarea', { value: lines(s.lost_reasons) }), onb: h('textarea', { value: lines(s.onboarding_tasks) }),
        cf: h('textarea', { value: (s.custom_fields || []).map(function (x) { return x.label + '|' + x.type + (x.options.length ? '|' + x.options.join(',') : ''); }).join('\n') }) };
      var split = function (t) { return t.value.split('\n').map(function (x) { return x.trim(); }).filter(Boolean); };
      var result = h('div');
      c.body.replaceChildren(h('div', { class: 'grid g2' }, [
        h('div', { class: 'card' }, [h('h2', { text: 'Follow-up rules and defaults' }), h('div', { class: 'grid g2' }, [field('Reply within (hours)', f.sla), field('Lead is stale after (days)', f.stale), field('Proposal follow-up after (days)', f.prop), field('Assign new leads', f.assign)]),
          field('Team members (one per line)', f.team), field('Lead sources (one per line)', f.sources), field('Reasons a deal is lost (one per line)', f.lost), field('Onboarding checklist when a deal is won (one per line)', f.onb), field('Custom fields (label|text, number or select|option,option)', f.cf),
          h('p', {}, h('button', { onclick: act(function () { var cfs = split(f.cf).map(function (l) { var p = l.split('|'); return { label: p[0], type: p[1] || 'text', options: (p[2] || '').split(',').map(function (z) { return z.trim(); }).filter(Boolean) }; }); return api('PATCH', base(c) + '/settings', { sla_hours: f.sla.value, stale_days: f.stale.value, proposal_followup_days: f.prop.value, assignment: f.assign.value, team: split(f.team), sources: split(f.sources), lost_reasons: split(f.lost), onboarding_tasks: split(f.onb), custom_fields: cfs }).then(function () { toast('Saved'); SW.tabs.automation(c); }); }), text: 'Save settings' }))]),
        h('div', {}, [h('div', { class: 'card' }, [h('h2', { text: 'What runs by itself' }), h('ul', { class: 'small' }, [
          h('li', { text: 'A new enquiry creates a lead, a "Reply to" task due at the reply time, and an owner if assignment is on.' }), h('li', { text: 'Leads past the reply time are marked late and shown on the overview.' }), h('li', { text: 'Leads with no contact for the stale period get one follow-up task per week.' }), h('li', { text: 'A deal moved to Proposal creates a follow-up task. A won deal creates the onboarding checklist.' }), h('li', { text: 'Scheduled articles publish on time. Tasks overdue by 3 days turn high priority.' }), h('li', { text: 'Nothing here emails a lead. You send every message yourself, so consent and wording stay in your hands.' })]),
          h('p', {}, h('button', { class: 'sec', onclick: act(function () { return api('POST', base(c) + '/rules/run', {}).then(function (r) { result.replaceChildren(h('p', { class: 'small', text: r.sla_breached + ' marked late, ' + r.stale_tasks + ' follow-up tasks created, ' + r.escalated + ' tasks raised to high priority.' })); }); }), text: 'Run the rules now' })), result]),
          h('div', { class: 'card', style: 'margin-top:16px' }, [h('h2', { text: 'Email templates' }), tpls.length ? h('ul', {}, tpls.map(function (t) { return h('li', {}, [h('button', { class: 'sec', style: 'border:0;padding:0;min-height:0;font-weight:700', onclick: function () { tplDialog(c, t); }, text: t.name })]); })) : h('p', { class: 'small muted', text: 'No templates yet. Placeholders: {{first_name}}, {{name}}, {{company}}, {{sender}}.' }), h('button', { class: 'sec', onclick: function () { tplDialog(c, null); }, text: 'New template' })])])]));
    }).catch(function (e) { toast(e.message, true); });
  };
  function tplDialog(c, t) {
    var n = h('input', { value: t ? t.name : '' }), s = h('input', { value: t ? t.subject : '' }), body = h('textarea', { value: t ? t.body : '', style: 'min-height:200px' });
    var dlg = dialog([h('h2', { text: t ? 'Edit template' : 'New template' }), field('Name', n), field('Subject', s), field('Text ({{first_name}}, {{name}}, {{company}}, {{sender}})', body),
      h('div', { class: 'row', style: 'margin-top:12px' }, [h('button', { onclick: act(function () { return (t ? api('PATCH', base(c) + '/templates/' + t.id, { name: n.value, subject: s.value, body: body.value }) : api('POST', base(c) + '/templates', { name: n.value, subject: s.value, body: body.value })).then(function () { dlg.close(); SW.tabs.automation(c); }); }), text: 'Save' }), h('button', { class: 'sec', onclick: function () { dlg.close(); }, text: 'Cancel' }),
        t ? h('button', { class: 'danger right', onclick: act(function () { return api('DELETE', base(c) + '/templates/' + t.id).then(function () { dlg.close(); SW.tabs.automation(c); }); }), text: 'Delete' }) : null])]);
  }
})();
