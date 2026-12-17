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
          h('div', { class: 'row' }, [h('h3', { text: c.name }), badge(c.status, c.status === 'active' ? 'ok' : ''), badge(s.health, s.health === 'on track' ? 'ok' : (s.health === 'watch' ? '' : 'warn'))]),
          h('p', { class: 'muted small', text: 'Workspace ' + c.slug }),
          h('div', { class: 'grid g4', style: 'margin-top:8px;grid-template-columns:repeat(2,1fr)' }, [
            stat(s.new_this_month, 'new leads this month'), stat(s.contacts, 'contacts'), stat(s.overdue_tasks, 'overdue tasks'), stat(s.posts_in_review, 'posts to review')])]);
      });
      var tot = d.clients.reduce(function (a, c) { a.leads += c.summary.new_this_month; a.over += c.summary.overdue_tasks; a.rev += c.summary.posts_in_review; return a; }, { leads: 0, over: 0, rev: 0 });
      app.replaceChildren(shell([h('div', { class: 'row' }, [h('h1', { text: 'Clients' }), h('span', { class: 'muted', text: d.clients.length + ' workspaces. Each client has its own separate database.' })]),
        h('div', { class: 'grid g4', style: 'margin:16px 0' }, [h('div', { class: 'card' }, stat(tot.leads, 'new leads this month, all clients')), h('div', { class: 'card' }, stat(tot.over, 'overdue tasks, all clients')), h('div', { class: 'card' }, stat(tot.rev, 'posts waiting for review'))]),
        h('div', { class: 'grid g3' }, cards.concat([add]))]));
    }).catch(function (e) { toast(e.message, true); });
  }
  function stat(n, label) { return h('div', {}, [h('div', { class: 'stat', text: String(n) }), h('div', { class: 'lbl', text: label })]); }

  // ---------- client ----------
  var TABS = ['overview', 'crm', 'tasks', 'blog', 'reports', 'settings'];
  function clientView(id, tab, extra) {
    api('GET', '/clients/' + id).then(function (d) {
      var nav = h('nav', { class: 'tabs', 'aria-label': 'Client sections' }, TABS.map(function (t) { return h('a', { href: '#/c/' + id + '/' + t, text: t === 'crm' ? 'CRM' : t[0].toUpperCase() + t.slice(1), 'aria-current': t === tab ? 'page' : null }); }));
      var body = h('div'); var head = h('div', { class: 'row' }, [h('h1', { text: d.client.name }), badge(d.client.status, d.client.status === 'active' ? 'ok' : ''), badge(d.summary.health, d.summary.health === 'on track' ? 'ok' : 'warn'), h('a', { href: '#/', class: 'right small', text: 'All clients' })]);
      app.replaceChildren(shell([head, nav, body], d.client.name));
      var ctx = { id: id, data: d, body: body, extra: extra };
      ({ overview: overview, crm: crm, tasks: tasks, blog: blog, reports: reports, settings: settings }[tab] || overview)(ctx);
    }).catch(function (e) { toast(e.message, true); location.hash = '#/'; });
  }
  function overview(c) {
    var s = c.data.summary;
    Promise.all([api('GET', '/clients/' + c.id + '/attention'), api('GET', '/clients/' + c.id + '/activity')]).then(function (r) {
      var a = r[0];
      function list(title, items, fmt) { return h('div', { class: 'card' }, [h('h3', { text: title }), items.length ? h('ul', {}, items.map(function (i) { return h('li', { text: fmt(i) }); })) : h('p', { class: 'muted small', text: 'Nothing here.' })]); }
      c.body.replaceChildren(
        h('div', { class: 'grid g4' }, [['new leads this month', s.new_this_month], ['contacts', s.contacts], ['open pipeline', money(s.open_pipeline_value)], ['open tasks', s.open_tasks], ['posts published', s.posts_published], ['posts in review', s.posts_in_review]].map(function (x) { return h('div', { class: 'card' }, stat(x[1], x[0])); })),
        h('h2', { style: 'margin-top:24px', text: 'Needs your attention' }),
        h('div', { class: 'grid g2' }, [
          list(queueLabel(a, 'overdue_tasks', 'Overdue tasks'), a.overdue_tasks, function (t) { return t.title + ' (due ' + fmtD(t.due_at) + ')'; }),
          list(queueLabel(a, 'stale_leads', 'Leads not touched for 7 days'), a.stale_leads, function (t) { return t.name + ' (' + t.stage + ')'; }),
          list(queueLabel(a, 'posts_in_review', 'Posts waiting for review'), a.posts_in_review, function (t) { return t.title; }),
          list('Going live in the next 7 days', a.posts_next_7_days, function (t) { return t.title + ' on ' + fmtDT(t.publish_at); })]),
        h('h2', { style: 'margin-top:24px', text: 'Recent activity' }),
        h('div', { class: 'card' }, r[1].activity.length ? h('table', {}, [h('tbody', {}, r[1].activity.slice(0, 25).map(function (x) { return h('tr', {}, [h('td', { class: 'small muted', text: fmtDT(x.created_at) }), h('td', { text: x.kind }), h('td', { text: x.detail || '' })]); }))]) : h('p', { class: 'muted', text: 'No activity yet.' })));
    });
  }

  function queueLabel(a, key, title) {
    var count = a.totals[key], shown = a[key].length;
    return title + (shown < count ? ' (showing ' + shown + ' of ' + count + ')' : ' (' + count + ')');
  }
  function pageQuery(c) {
    var match = /^page-([1-9][0-9]{0,9})$/.exec(c.extra || '');
    return '?limit=50&page=' + (match ? match[1] : 1);
  }
  function pager(c, tab, d) {
    var root = '#/c/' + c.id + '/' + tab;
    function url(page) { return root + (page > 1 ? '/page-' + page : ''); }
    if (c.extra && c.body.isConnected && location.hash !== url(d.page)) {
      history.replaceState(null, '', url(d.page));
    }
    c.extra = d.page > 1 ? 'page-' + d.page : undefined;
    var label = tab === 'crm' ? 'contacts' : tab === 'blog' ? 'posts' : 'tasks';
    return h('nav', { class: 'row', 'aria-label': 'Browse ' + label }, [
      d.page > 1 ? h('a', { href: url(d.page - 1), text: 'Previous' }) : null,
      h('p', { class: 'small', text: d.total + ' ' + (d.total === 1 ? label.slice(0, -1) : label) + ' · Page ' + d.page + ' of ' + d.pages }),
      d.page < d.pages ? h('a', { href: url(d.page + 1), text: 'Next' }) : null
    ]);
  }
  function firstPage(c, tab) {
    if (c.extra) location.hash = '#/c/' + c.id + '/' + tab;
    else clientView(c.id, tab);
  }

  // ---------- CRM ----------
  function crm(c) {
    var base = '/clients/' + c.id;
    api('GET', base + '/contacts' + pageQuery(c)).then(function (d) {
      var by = {}; d.stages.forEach(function (s) { by[s] = []; }); d.contacts.forEach(function (x) { (by[x.stage] || (by[x.stage] = [])).push(x); });
      var n = h('input', { required: true, maxlength: 120 }), em = h('input', { type: 'email' }), ph = h('input'), co = h('input'), val = h('input', { type: 'number', min: 0, max: 1e9, value: 0 }), src = h('input', { value: 'manual' });
      var add = h('form', { class: 'card noprint', onsubmit: function (ev) { ev.preventDefault(); api('POST', base + '/contacts', { name: n.value, email: em.value, phone: ph.value, company: co.value, value: val.value, source: src.value }).then(function () { toast('Contact added'); firstPage(c, 'crm'); }).catch(function (e) { toast(e.message, true); }); } },
        [h('h3', { text: 'Add a contact' }), h('div', { class: 'grid g4' }, [field('Name', n), field('Email', em), field('Phone', ph), field('Company', co), field('Deal value (AED)', val), field('Source', src)]), h('p', {}, h('button', { type: 'submit', text: 'Add contact' }))]);
      var board = h('div', { class: 'board' }, d.stages.map(function (s) {
        return h('div', { class: 'col' }, [h('h3', { text: s + ' (' + (d.pages > 1 ? by[s].length + ' of ' : '') + (d.stage_counts[s] || 0) + ')' })].concat(by[s].map(function (x) {
          return h('button', { class: 'lead', onclick: function () { contactDialog(c, x.id); } }, [h('b', { text: x.name }), h('span', { class: 'small muted', text: [x.company, x.value ? money(x.value) : ''].filter(Boolean).join(' | ') })]);
        })));
      }));
      c.body.replaceChildren(h('h2', { text: 'Pipeline' }), pager(c, 'crm', d), board, h('div', { style: 'margin-top:16px' }, add));
    });
  }
  function contactDialog(c, cid) {
    var base = '/clients/' + c.id + '/contacts/' + cid;
    api('GET', base).then(function (d) {
      var x = d.contact, dlg = h('dialog'), stage = select(META.stages, x.stage), note = h('textarea', { placeholder: 'Add a note', maxlength: 2000 }), tt = h('input', { placeholder: 'New task for this contact' }), td = h('input', { type: 'date' });
      var val = h('input', { type: 'number', min: 0, max: 1e9, required: true, value: x.value });
      var notes = h('div'), linked = h('div'), saved = false;
      function showLists() {
        notes.replaceChildren(x.notes.length ? h('ul', {}, x.notes.map(function (n) {
          return h('li', { text: fmtDT(n.created_at) + ': ' + n.body });
        })) : h('p', { class: 'muted small', text: 'No notes yet.' }));
        linked.replaceChildren(x.tasks.length ? h('ul', {}, x.tasks.map(function (t) {
          return h('li', { text: (t.done_at ? 'Done: ' : '') + t.title + (t.due_at ? ' (due ' + fmtD(t.due_at) + ')' : '') });
        })) : h('p', { class: 'muted small', text: 'No tasks.' }));
      }
      function drafts() { return note.value || tt.value || td.value; }
      function closeEditor() {
        if ((drafts() || stage.value !== x.stage || val.value !== String(x.value)) && !confirm('Discard unsaved contact edits?')) return;
        dlg.close();
        if (saved) firstPage(c, 'crm');
      }
      dlg.addEventListener('cancel', function (ev) { ev.preventDefault(); if (!dlg.hasAttribute('aria-busy')) closeEditor(); });
      function action(label, style, fn) {
        return h('button', { text: label, class: style, onclick: act(function () {
          if (fn === save && !val.reportValidity()) return;
          dlg.setAttribute('aria-busy', 'true');
          var controls = dlg.querySelectorAll('button, input, select, textarea');
          controls.forEach(function (el) { el.disabled = true; });
          return Promise.resolve().then(fn).finally(function () {
            dlg.removeAttribute('aria-busy');
            controls.forEach(function (el) { el.disabled = false; });
          });
        }) });
      }
      function save() {
        return api('PATCH', base, { stage: stage.value, value: val.value }).then(function (r) {
          x = r.contact; val.value = x.value; saved = true; showLists();
          if (!drafts()) closeEditor();
          toast(drafts() ? 'Deal saved. Add your pending note or task separately.' : 'Saved');
        });
      }
      function addNote() {
        return api('POST', base + '/notes', { body: note.value }).then(function (r) {
          x.notes = r.contact.notes; note.value = ''; saved = true; showLists();
        });
      }
      function addTask() {
        return api('POST', '/clients/' + c.id + '/tasks', { title: tt.value, contact_id: cid, due_at: td.value ? td.value + 'T09:00:00+04:00' : null }).then(function (r) {
          x.tasks.unshift(r.task); tt.value = ''; td.value = ''; saved = true; showLists();
        });
      }
      function remove() {
        if (!confirm('Delete this contact and its notes? Linked tasks (' + x.tasks.length + ') will stay in Tasks without a contact. Unsaved edits will be discarded.')) return;
        return api('DELETE', base).then(function () { dlg.close(); clientView(c.id, 'crm', c.extra); });
      }
      showLists();
      dlg.append(h('h2', { text: x.name }), h('p', { class: 'muted small', text: [x.email, x.phone, x.company, 'source: ' + x.source].filter(Boolean).join(' | ') }),
        h('div', { class: 'grid g2' }, [field('Stage', stage), field('Deal value (AED)', val)]),
        h('p', {}, action('Save', '', save)),
        h('h3', { text: 'Notes' }), notes, note, h('p', {}, action('Add note', 'sec', addNote)),
        h('h3', { text: 'Tasks' }), linked, h('div', { class: 'row' }, [tt, td, action('Add task', 'sec', addTask)]),
        h('div', { class: 'row', style: 'margin-top:16px' }, [h('button', { class: 'sec', onclick: closeEditor, text: 'Close' }), action('Delete contact', 'danger right', remove)]));
      dlg.addEventListener('close', function () { dlg.remove(); }); document.body.appendChild(dlg); dlg.showModal();
    }).catch(function (e) { toast(e.message, true); });
  }

  // ---------- tasks ----------
  function tasks(c) {
    var base = '/clients/' + c.id + '/tasks';
    api('GET', base + pageQuery(c)).then(function (d) {
      var t = h('input', { required: true, maxlength: 200 }), due = h('input', { type: 'date' });
      var form = h('form', { class: 'card noprint', onsubmit: function (ev) { ev.preventDefault(); api('POST', base, { title: t.value, due_at: due.value ? due.value + 'T09:00:00+04:00' : null }).then(function () { clientView(c.id, 'tasks', c.extra); }).catch(function (e) { toast(e.message, true); }); } }, [h('h3', { text: 'New task' }), h('div', { class: 'grid g2' }, [field('Task', t), field('Due date', due)]), h('p', {}, h('button', { type: 'submit', text: 'Add task' }))]);
      var rows = d.tasks.map(function (x) {
        var over = !x.done_at && x.due_at && x.due_at < Date.now();
        return h('tr', {}, [h('td', {}, h('input', { type: 'checkbox', 'aria-label': 'Done: ' + x.title, checked: !!x.done_at, onchange: act(function (ev) { return api('PATCH', base + '/' + x.id, { done: ev.target.checked }).then(function () {
          clientView(c.id, 'tasks', c.extra);
        }).catch(function (err) {
          ev.target.checked = !!x.done_at;
          throw err;
        }); }) })), h('td', { text: x.title }), h('td', { text: x.contact_name || '' }), h('td', {}, [h('span', { text: fmtD(x.due_at) }), over ? badge('overdue', 'warn') : null]), h('td', {}, h('button', { class: 'sec', onclick: act(function () { return api('DELETE', base + '/' + x.id).then(function () { clientView(c.id, 'tasks', c.extra); }); }), text: 'Delete' }))]);
      });
      c.body.replaceChildren(pager(c, 'tasks', d), h('div', { class: 'card' }, rows.length ? h('table', {}, [h('thead', {}, h('tr', {}, ['Done', 'Task', 'Contact', 'Due', ''].map(function (x) { return h('th', { text: x }); }))), h('tbody', {}, rows)]) : h('p', { class: 'muted', text: 'No tasks yet.' })), h('div', { style: 'margin-top:16px' }, form));
    });
  }

  // ---------- blog ----------
  function blog(c) {
    var base = '/clients/' + c.id + '/posts';
    if (c.extra && !c.extra.startsWith('page-')) return postEditor(c, c.extra);
    api('GET', base + pageQuery(c)).then(function (d) {
      var t = h('input', { required: true, maxlength: 160 });
      var form = h('form', { class: 'row noprint', onsubmit: function (ev) { ev.preventDefault(); api('POST', base, { title: t.value }).then(function (r) { location.hash = '#/c/' + c.id + '/blog/' + r.id; }).catch(function (e) { toast(e.message, true); }); } }, [h('div', { class: 'grow' }, field('New post title', t)), h('button', { type: 'submit', text: 'Create draft' })]);
      var rows = d.posts.map(function (p) { return h('tr', {}, [h('td', {}, h('a', { href: '#/c/' + c.id + '/blog/' + p.id, text: p.title })), h('td', {}, badge(p.status, p.status === 'published' ? 'ok' : '')), h('td', { class: 'small muted', text: p.status === 'scheduled' ? fmtDT(p.publish_at) : (p.published_at ? fmtD(p.published_at) : fmtD(p.updated_at)) }), h('td', { class: 'small muted', text: '/' + p.slug })]); });
      c.body.replaceChildren(form, pager(c, 'blog', d), h('div', { class: 'card', style: 'margin-top:16px' }, rows.length ? h('table', {}, [h('thead', {}, h('tr', {}, ['Title', 'Status', 'Date', 'Address'].map(function (x) { return h('th', { text: x }); }))), h('tbody', {}, rows)]) : h('p', { class: 'muted', text: 'No posts yet.' })),
        h('p', { class: 'muted small', text: 'Published posts appear at /api/public/' + c.data.client.slug + '/posts for the client website to read.' }));
    });
  }
  function postEditor(c, pid) {
    var base = '/clients/' + c.id + '/posts/' + pid;
    api('GET', base).then(function (d) {
      var p = d.post, title = h('input', { value: p.title, maxlength: 160 }), slug = h('input', { value: p.slug }), ex = h('input', { value: p.excerpt || '', maxlength: 300 }), bd = h('textarea', { style: 'min-height:320px', value: p.body });
      var seoT = h('input', { value: p.seo_title || '', maxlength: 120 }), seoD = h('input', { value: p.seo_desc || '', maxlength: 200 }), st = select(META.post_statuses, p.status), when = h('input', { type: 'datetime-local', value: toLocalInput(p.publish_at) });
      var preview = h('div', { class: 'card' }); preview.innerHTML = d.html; // server-rendered from an escaping markdown subset
      function save(status) {
        var b = { title: title.value, slug: slug.value, excerpt: ex.value, body: bd.value, seo_title: seoT.value, seo_desc: seoD.value };
        if (status) { b.status = status; if (status === 'scheduled') b.publish_at = fromLocalInput(when.value); }
        return api('PATCH', base, b).then(function () { toast('Saved'); postEditor(c, pid); });
      }
      c.body.replaceChildren(h('p', {}, h('a', { href: '#/c/' + c.id + '/blog', text: 'Back to posts' })), h('div', { class: 'grid g2' }, [
        h('div', { class: 'card' }, [h('h2', { text: 'Edit post' }), field('Title', title), field('Web address', slug), field('Short summary', ex), field('Body (markdown: # heading, **bold**, - list, [text](https://link))', bd), h('div', { class: 'grid g2' }, [field('Search title', seoT), field('Search description', seoD)]),
          h('div', { class: 'row', style: 'margin-top:12px' }, [h('button', { onclick: act(function () { return save(); }), text: 'Save' }), h('span', { class: 'muted small', text: 'Status: ' + p.status })])]),
        h('div', {}, [h('div', { class: 'card' }, [h('h3', { text: 'Workflow' }), h('div', { class: 'row' }, [h('button', { class: 'sec', onclick: act(function () { return save('draft'); }), text: 'Draft' }), h('button', { class: 'sec', onclick: act(function () { return save('review'); }), text: 'Send to review' }), h('button', { onclick: act(function () { return save('published'); }), text: 'Publish now' }), h('button', { class: 'sec', onclick: act(function () { return save('archived'); }), text: 'Archive' })]),
          h('div', { class: 'row', style: 'margin-top:12px' }, [h('div', { class: 'grow' }, field('Schedule for (Dubai time)', when)), h('button', { class: 'sec', onclick: act(function () { return save('scheduled'); }), text: 'Schedule' })])]),
          h('h3', { style: 'margin:16px 0 8px', text: 'Preview (saved version)' }), preview,
          h('p', {}, h('button', { class: 'danger', onclick: act(function () { if (!confirm('Delete this post?')) return; return api('DELETE', base).then(function () { location.hash = '#/c/' + c.id + '/blog'; }); }), text: 'Delete post' }))])]));
    }).catch(function (e) { toast(e.message, true); });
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
          h('section', {}, [h('h2', { text: 'Where leads came from' }), L.by_source.length ? tbl(['Source', 'Leads'], L.by_source.map(function (x) { return [x.source, x.n]; })) : h('p', { class: 'muted', text: 'No new leads this month.' })]),
          h('section', {}, [h('h2', { text: 'Pipeline today' }), tbl(['Stage', 'Contacts', 'Value'], L.pipeline_now.map(function (x) { return [x.stage, x.n, money(x.value)]; }))]),
          h('section', {}, [h('h2', { text: 'Content published' }), r.content.published.length ? tbl(['Title', 'Date'], r.content.published.map(function (x) { return [x.title, fmtD(x.published_at)]; })) : h('p', { class: 'muted', text: 'No posts published this month.' })]),
          h('section', {}, [h('h2', { text: 'Next steps' }), (function () { var a = r.attention, items = [];
            Object.keys(a.totals).forEach(function (key) {
              if (a.totals[key] > a[key].length) items.push(queueLabel(a, key, key.replace(/_/g, ' ')));
            });
             a.overdue_tasks.forEach(function (t) { items.push('Overdue: ' + t.title); }); a.stale_leads.forEach(function (t) { items.push('Follow up with ' + t.name); }); a.posts_in_review.forEach(function (t) { items.push('Review post: ' + t.title); }); a.posts_next_7_days.forEach(function (t) { items.push('Going live ' + fmtD(t.publish_at) + ': ' + t.title); }); return items.length ? h('ul', {}, items.map(function (i) { return h('li', { text: i }); })) : h('p', { class: 'muted', text: 'Nothing is waiting. Work is on track.' }); })()])]),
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
    if (p[0] === 'c' && /^[a-f0-9]{32}$/.test(p[1] || '')) return clientView(p[1], TABS.indexOf(p[2]) >= 0 ? p[2] : 'overview', p[3]);
    location.hash = '#/';
  }
  window.addEventListener('hashchange', function () { if (META) render(); });
  render();
})();
