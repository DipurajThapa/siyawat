// Owner panel: content (pages, articles, media, redirects), newsletter and site health. Plain JavaScript. Text is always set with textContent.
(function () {
  'use strict';
  var SW = window.SW, h = SW.h, api = SW.api, act = SW.act, toast = SW.toast, field = SW.field, select = SW.select, badge = SW.badge, fmtD = SW.fmtD, fmtDT = SW.fmtDT;
  function base(c) { return '/clients/' + c.id; }
  function table(head, rows) { return h('table', {}, [h('thead', {}, h('tr', {}, head.map(function (x) { return h('th', { text: x }); }))), h('tbody', {}, rows)]); }
  function dialog(content, onClose) { var d = h('dialog'); d.append.apply(d, content); d.addEventListener('close', function () { d.remove(); if (onClose) onClose(); }); document.body.appendChild(d); d.showModal(); return d; }
  function counter(input, min, max) { var s = h('span', { class: 'small muted' }); function upd() { var n = input.value.length; s.textContent = n + ' characters' + (n > max ? ' (too long)' : (n && n < min ? ' (short)' : '')); } input.addEventListener('input', upd); upd(); return s; }
  function sub(c) { return h('nav', { class: 'tabs', 'aria-label': 'Content sections' }, [['posts', 'Articles and pages'], ['media', 'Media'], ['redirects', 'Redirects and links']].map(function (t) { var cur = (c.extra || 'posts') === t[0] || (t[0] === 'posts' && c.extra === 'edit'); return h('a', { href: '#/c/' + c.id + '/content/' + t[0], text: t[1], 'aria-current': cur ? 'page' : null }); })); }

  SW.tabs.content = function (c) {
    var sec = c.extra || 'posts';
    var body = h('div'); c.body.replaceChildren(sub(c), body);
    var cc = { id: c.id, data: c.data, body: body, extra: c.extra, extra2: c.extra2 };
    if (sec === 'edit') return editor(cc, c.extra2);
    if (sec === 'media') return mediaView(cc);
    if (sec === 'redirects') return redirectsView(cc);
    return postList(cc);
  };

  function postList(c) {
    var q = h('input', { type: 'search', placeholder: 'Search title or text', 'aria-label': 'Search content' }), kind = select(['', 'post', 'page'], ''), status = select([''].concat(SW.meta().post_statuses), '');
    kind.firstChild.textContent = 'Articles and pages'; kind.setAttribute('aria-label', 'Type'); status.firstChild.textContent = 'Any status'; status.setAttribute('aria-label', 'Status');
    var list = h('div'), t = h('input', { required: true, maxlength: 160, placeholder: 'Title' }), k = select(['post', 'page'], 'post');
    function load(offset = 0) {
      var p = ['limit=50', 'offset=' + offset]; if (q.value) p.push('q=' + encodeURIComponent(q.value)); if (kind.value) p.push('kind=' + kind.value); if (status.value) p.push('status=' + status.value);
      api('GET', base(c) + '/posts?' + p.join('&')).then(function (d) {
        list.replaceChildren(SW.pager(d.total, offset, load) || '', h('div', { class: 'card' }, d.posts.length ? table(['Title', 'Type', 'Status', 'Date', 'Address'], d.posts.map(function (x) { return h('tr', {}, [h('td', {}, h('a', { href: '#/c/' + c.id + '/content/edit/' + x.id, text: x.title })), h('td', { text: x.kind }), h('td', {}, badge(x.status, x.status === 'published' ? 'ok' : '')), h('td', { class: 'small muted', text: x.status === 'scheduled' ? fmtDT(x.publish_at) : fmtD(x.published_at || x.updated_at) }), h('td', { class: 'small muted', text: (x.kind === 'page' ? '/' : '/insights/') + x.slug })]); })) : h('p', { class: 'muted', text: 'Nothing here yet.' })));
      }).catch(function (e) { toast(e.message, true); });
    }
    [kind, status].forEach(function (s) { s.addEventListener('change', function () { load(); }); }); q.addEventListener('keydown', function (ev) { if (ev.key === 'Enter') load(); });
    c.body.replaceChildren(h('div', { class: 'row noprint' }, [q, kind, status]),
      h('form', { class: 'row noprint', style: 'margin:12px 0', onsubmit: function (ev) { ev.preventDefault(); api('POST', base(c) + '/posts', { title: t.value, kind: k.value }).then(function (r) { location.hash = '#/c/' + c.id + '/content/edit/' + r.id; }).catch(function (e) { toast(e.message, true); }); } }, [h('div', { class: 'grow' }, field('New title', t)), field('Type', k), h('button', { type: 'submit', text: 'Create draft' })]), list,
      h('p', { class: 'muted small', text: c.data.client.home ? 'Articles appear on your site under /insights/ and pages at their own address. Pages and articles that already exist in the site build always win over a clashing address.' : 'Published items are available to the client website at /api/public/' + c.data.client.slug + '/posts.' }));
    load();
  }

  function insertAt(ta, before, after, ph) { var s = ta.selectionStart, e = ta.selectionEnd, sel = ta.value.slice(s, e) || ph || ''; ta.value = ta.value.slice(0, s) + before + sel + (after || '') + ta.value.slice(e); ta.focus(); ta.selectionStart = s + before.length; ta.selectionEnd = s + before.length + sel.length; }
  function editor(c, pid) {
    var b = base(c) + '/posts/' + pid;
    Promise.all([api('GET', b), api('GET', base(c) + '/posts/' + pid + '/revisions'), api('GET', base(c) + '/media')]).then(function (r) {
      var d = r[0], p = d.post, revs = r[1].revisions, media = r[2].media;
      var f = { title: h('input', { value: p.title, maxlength: 160 }), slug: h('input', { value: p.slug }), kind: select(['post', 'page'], p.kind), cat: h('input', { value: p.category || '', maxlength: 40 }), tags: h('input', { value: (p.tags || []).join(', ') }), ex: h('input', { value: p.excerpt || '', maxlength: 300 }), body: h('textarea', { style: 'min-height:340px', value: p.body }),
        seoT: h('input', { value: p.seo_title || '', maxlength: 120 }), seoD: h('input', { value: p.seo_desc || '', maxlength: 200 }), canon: h('input', { value: p.canonical || '', placeholder: 'https://' }), noindex: h('input', { type: 'checkbox', checked: !!p.noindex }), og: select([''].concat(media.map(function (m) { return m.url; })), p.og_image || ''),
        when: h('input', { type: 'datetime-local', value: SW.toLocalInput(p.publish_at) }) };
      if (p.og_image && f.og.value !== p.og_image) { f.og.appendChild(h('option', { value: p.og_image, text: p.og_image })); f.og.value = p.og_image; }
      var preview = h('div', { class: 'card' }); preview.innerHTML = d.html; // server-rendered from an escaping markdown subset
      function save(status) {
        var x = { title: f.title.value, slug: f.slug.value, kind: f.kind.value, category: f.cat.value, tags: f.tags.value, excerpt: f.ex.value, body: f.body.value, seo_title: f.seoT.value, seo_desc: f.seoD.value, canonical: f.canon.value, noindex: f.noindex.checked, og_image: f.og.value };
        if (status) { x.status = status; if (status === 'scheduled') x.publish_at = SW.fromLocalInput(f.when.value); }
        return api('PATCH', b, x).then(function () { toast(status ? 'Status: ' + status : 'Saved'); SW.open(c.id, 'content', 'edit', pid); });
      }
      var tools = h('div', { class: 'row noprint' }, [['Bold', '**', '**', 'bold text'], ['Italic', '*', '*', 'italic text'], ['Heading', '## ', '', 'Heading'], ['List', '- ', '', 'List item'], ['Link', '[', '](https://)', 'link text']].map(function (t) { return h('button', { type: 'button', class: 'sec', onclick: function () { insertAt(f.body, t[1], t[2], t[3]); }, text: t[0] }); }).concat([h('button', { type: 'button', class: 'sec', onclick: function () { imagePicker(c, media, function (m) { insertAt(f.body, '![' + m.alt + '](' + m.url + ')', '', ''); }); }, text: 'Image' })]));
      var chk = d.checks, live = p.status === 'published' ? (p.kind === 'page' ? '/' : '/insights/') + p.slug + '/' : null;
      c.body.replaceChildren(h('p', {}, h('a', { href: '#/c/' + c.id + '/content/posts', text: 'Back to content' })), h('div', { class: 'grid g2' }, [
        h('div', { class: 'card' }, [h('div', { class: 'row' }, [h('h2', { text: 'Edit' }), badge(p.status, p.status === 'published' ? 'ok' : ''), h('span', { class: 'small muted', text: d.reading_minutes + ' min read' })]),
          field('Title', f.title), h('div', { class: 'grid g2' }, [field('Web address', f.slug), field('Type', f.kind), field('Category', f.cat), field('Tags (comma separated)', f.tags)]), field('Short summary', f.ex), tools, field('Body (markdown: ## heading, **bold**, - list, [text](/page/) or [text](https://link))', f.body),
          h('h3', { style: 'margin-top:12px', text: 'Search and sharing' }), field('Search title', f.seoT), h('div', {}, counter(f.seoT, 20, 65)), field('Search description', f.seoD), h('div', {}, counter(f.seoD, 70, 160)), field('Canonical address (only if this copies another page)', f.canon), field('Share image', f.og),
          h('label', { class: 'row' }, [f.noindex, h('span', { text: 'Hide from search engines and the sitemap' })]),
          h('div', { class: 'row', style: 'margin-top:12px' }, [h('button', { onclick: act(function () { return save(); }), text: 'Save' }), live ? h('a', { class: 'btn sec', href: live, target: '_blank', rel: 'noopener', text: 'Open live page' }) : null])]),
        h('div', {}, [
          h('div', { class: 'card' }, [h('h3', { text: 'Publishing' }), h('div', { class: 'row' }, [h('button', { class: 'sec', onclick: act(function () { return save('draft'); }), text: 'Draft' }), h('button', { class: 'sec', onclick: act(function () { return save('review'); }), text: 'Send to review' }), h('button', { onclick: act(function () { return save('published'); }), text: 'Publish now' }), h('button', { class: 'sec', onclick: act(function () { return save('archived'); }), text: 'Unpublish and archive' })]),
            h('div', { class: 'row', style: 'margin-top:12px' }, [h('div', { class: 'grow' }, field('Schedule for (Dubai time)', f.when)), h('button', { class: 'sec', onclick: act(function () { return save('scheduled'); }), text: 'Schedule' })])]),
          h('div', { class: 'card', style: 'margin-top:12px' }, [h('h3', { text: 'Checks' }), chk.blockers.length ? h('ul', {}, chk.blockers.map(function (x) { return h('li', {}, [badge('must fix', 'warn'), ' ' + x]); })) : null, chk.warnings.length ? h('ul', {}, chk.warnings.map(function (x) { return h('li', { class: 'small', text: x }); })) : h('p', { class: 'small muted', text: chk.blockers.length ? '' : 'No problems found.' })]),
          h('h3', { style: 'margin:16px 0 8px', text: 'Preview (saved version)' }), preview,
          h('div', { class: 'card', style: 'margin-top:12px' }, [h('h3', { text: 'Earlier versions' }), revs.length ? h('ul', {}, revs.slice(0, 12).map(function (v) { return h('li', { class: 'small' }, [fmtDT(v.saved_at) + (v.note ? ' (' + v.note + ')' : '') + ' ', h('button', { class: 'sec', style: 'min-height:0;padding:2px 8px', onclick: act(function () { if (!confirm('Replace the current text with this version?')) return; return api('POST', b + '/revisions/' + v.id + '/restore', {}).then(function () { toast('Restored'); SW.open(c.id, 'content', 'edit', pid); }); }), text: 'Restore' })]); })) : h('p', { class: 'small muted', text: 'No earlier versions.' })]),
          h('p', {}, h('button', { class: 'danger', onclick: act(function () { if (!confirm('Delete this item and its history?')) return; return api('DELETE', b).then(function () { location.hash = '#/c/' + c.id + '/content/posts'; }); }), text: 'Delete' }))])]));
    }).catch(function (e) { toast(e.message, true); });
  }
  function imagePicker(c, media, pick) {
    var dlg = dialog([h('h2', { text: 'Insert an image' }), media.length ? h('div', { class: 'grid g4' }, media.map(function (m) { return h('button', { class: 'sec', style: 'text-align:left;min-height:0', onclick: function () { dlg.close(); pick(m); }, text: m.alt }); })) : h('p', { class: 'muted', text: 'No images yet. Upload one under Media first.' }), h('p', {}, h('button', { class: 'sec', onclick: function () { dlg.close(); }, text: 'Close' }))]);
  }

  // ---------- media: images are resized in the browser so the server needs no image library ----------
  function resize(file, maxW) {
    return createImageBitmap(file).then(function (bmp) {
      var w = Math.min(bmp.width, maxW), hgt = Math.round(bmp.height * w / bmp.width), cv = document.createElement('canvas'); cv.width = w; cv.height = hgt; cv.getContext('2d').drawImage(bmp, 0, 0, w, hgt);
      return new Promise(function (ok, bad) { cv.toBlob(function (bl) { bl ? ok({ blob: bl, w: w, h: hgt }) : bad(new Error('This image could not be read.')); }, 'image/webp', 0.82); });
    });
  }
  function mediaView(c) {
    api('GET', base(c) + '/media').then(function (d) {
      var f = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif' }), alt = h('input', { maxlength: 200, placeholder: 'Describe the image for people who cannot see it' });
      c.body.replaceChildren(h('div', { class: 'card noprint' }, [h('h3', { text: 'Add an image' }), h('p', { class: 'small muted', text: 'Large images are resized to 1600 pixels wide and saved as WebP in your browser. SVG files are not accepted.' }), h('div', { class: 'grid g2' }, [field('Image', f), field('Alt text (required)', alt)]),
        h('p', {}, h('button', { onclick: act(function () { var file = f.files[0]; if (!file) throw new Error('Choose an image first.'); if (!alt.value.trim()) throw new Error('Describe the image in the alt text.'); return resize(file, 1600).then(function (r) { var u = '/api/owner' + base(c) + '/media?alt=' + encodeURIComponent(alt.value) + '&width=' + r.w + '&height=' + r.h + '&name=' + encodeURIComponent(file.name.slice(0, 100)); return fetch(u, { method: 'POST', credentials: 'same-origin', headers: { 'X-Workspace': '1', 'Content-Type': 'image/webp' }, body: r.blob }).then(function (x) { return x.json().then(function (j) { if (!x.ok) throw new Error(j.error || 'Upload failed.'); toast('Image added'); mediaView(c); }); }); }); }), text: 'Upload' }))]),
        h('div', { class: 'card', style: 'margin-top:16px' }, d.media.length ? table(['Image', 'Alt text', 'Size', 'Address', ''], d.media.map(function (m) { return h('tr', {}, [h('td', {}, h('img', { src: m.url, alt: m.alt, width: 64, loading: 'lazy' })), h('td', { text: m.alt }), h('td', { class: 'small muted', text: Math.round(m.bytes / 1024) + ' KB' + (m.width ? ', ' + m.width + 'x' + m.height : '') }), h('td', { class: 'small', text: m.url }), h('td', {}, h('button', { class: 'sec', onclick: act(function () { return api('DELETE', base(c) + '/media/' + m.id).then(function () { mediaView(c); }); }), text: 'Delete' }))]); })) : h('p', { class: 'muted', text: 'No images yet.' })));
    }).catch(function (e) { toast(e.message, true); });
  }

  // ---------- redirects and link check ----------
  function redirectsView(c) {
    api('GET', base(c) + '/redirects').then(function (d) {
      var from = h('input', { placeholder: '/old-address', required: true }), to = h('input', { placeholder: '/new-address/ or https://...', required: true }), code = select(['301', '302'], '301'), out = h('div');
      c.body.replaceChildren(h('form', { class: 'card noprint', onsubmit: function (ev) { ev.preventDefault(); api('POST', base(c) + '/redirects', { from_path: from.value, to_path: to.value, code: Number(code.value) }).then(function () { toast('Redirect saved'); redirectsView(c); }).catch(function (e) { toast(e.message, true); }); } }, [h('h3', { text: 'Add a redirect' }), h('div', { class: 'grid g3' }, [field('From', from), field('To', to), field('Type (301 is permanent)', code)]), h('p', {}, h('button', { type: 'submit', text: 'Save redirect' }))]),
        h('div', { class: 'card', style: 'margin-top:16px' }, d.redirects.length ? table(['From', 'To', 'Type', ''], d.redirects.map(function (x) { return h('tr', {}, [h('td', { text: x.from_path }), h('td', { text: x.to_path }), h('td', { text: String(x.code) }), h('td', {}, h('button', { class: 'sec', onclick: act(function () { return api('DELETE', base(c) + '/redirects/' + encodeURIComponent(x.from_path)).then(function () { redirectsView(c); }); }), text: 'Remove' }))]); })) : h('p', { class: 'muted', text: 'No redirects. Renaming a published address creates one automatically.' })),
        h('div', { class: 'card', style: 'margin-top:16px' }, [h('h3', { text: 'Link check' }), h('p', { class: 'small muted', text: 'Looks for internal links in published, scheduled and in-review content that lead nowhere.' }), h('button', { class: 'sec', onclick: act(function () { return api('GET', base(c) + '/links/check').then(function (r) { out.replaceChildren(r.broken.length ? h('ul', {}, r.broken.map(function (x) { return h('li', {}, [badge('broken', 'warn'), ' ' + x.link + ' in ', h('a', { href: '#/c/' + c.id + '/content/edit/' + x.post_id, text: x.title })]); })) : h('p', { text: 'No broken internal links found.' })); }); }), text: 'Check links' }), out]));
    }).catch(function (e) { toast(e.message, true); });
  }

  // ---------- newsletter (home workspace only) ----------
  SW.tabs.newsletter = function (c) {
    api('GET', base(c) + '/newsletter').then(function (d) {
      var s = d.stats, subj = h('input', { maxlength: 200 }), body = h('textarea', { style: 'min-height:200px' }), out = h('div'), conf = h('input', { placeholder: 'Type SEND to confirm' });
      c.body.replaceChildren(h('div', { class: 'grid g4' }, [['subscribers', s.total], ['newsletter active', s.newsletter_active], ['marketing agreed', s.marketing_active], ['not yet confirmed', s.pending]].map(function (x) { return h('div', { class: 'card' }, SW.stat(x[1], x[0])); })),
        h('div', { class: 'grid g2', style: 'margin-top:16px' }, [
          h('div', { class: 'card' }, [h('h2', { text: 'Write a newsletter' }), field('Subject', subj), field('Text (an unsubscribe link and your address are added automatically)', body),
            h('div', { class: 'row', style: 'margin-top:8px' }, [h('button', { class: 'sec', onclick: act(function () { return api('POST', base(c) + '/newsletter/broadcast', { subject: subj.value, body: body.value, dryRun: true }).then(function (r) { out.replaceChildren(h('p', { text: 'Dry run: this would reach ' + r.recipients + ' confirmed subscribers. Nothing was sent. Sample: ' + r.sample.join(', ') })); }); }), text: 'Dry run (sends nothing)' })]),
            d.approved ? h('div', { class: 'row', style: 'margin-top:12px' }, [h('div', { class: 'grow' }, conf), h('button', { class: 'danger', onclick: act(function () { return api('POST', base(c) + '/newsletter/broadcast', { subject: subj.value, body: body.value, dryRun: false, confirm: conf.value }).then(function (r) { out.replaceChildren(h('p', { text: 'Queued for ' + r.recipients + ' subscribers.' })); }); }), text: 'Send to all' })]) : h('p', { class: 'small muted', text: 'Sending is switched off on this server. Set BROADCAST_APPROVED=1 when you have approved a send.' }), out]),
          h('div', { class: 'card' }, [h('h2', { text: 'Earlier sends' }), d.recent.length ? table(['Subject', 'Recipients', 'When'], d.recent.map(function (x) { return h('tr', {}, [h('td', { text: x.subject }), h('td', { text: x.recipients }), h('td', { class: 'small', text: fmtDT(x.created_at) })]); })) : h('p', { class: 'muted', text: 'Nothing sent yet.' }),
            h('p', { class: 'small muted', text: 'Subscribers sign up and confirm on the website. Their consent records live in the main database and cannot be edited here.' }),
            h('button', { class: 'sec', onclick: act(function () { return api('GET', base(c) + '/newsletter/subscribers').then(function (r) { var a = h('a', { href: URL.createObjectURL(new Blob(['email,newsletter,marketing,confirmed\n' + r.subscribers.map(function (x) { var e = String(x.email); if (/^[=+\-@]/.test(e)) e = "'" + e; return '"' + e.replace(/"/g, '""') + '",' + x.newsletter_active + ',' + x.marketing_active + ',' + (x.confirmed_at ? 'yes' : 'no'); }).join('\n')], { type: 'text/csv' })), download: 'subscribers.csv' }); document.body.appendChild(a); a.click(); a.remove(); }); }), text: 'Download subscriber list' })])]));
    }).catch(function (e) { toast(e.message, true); });
  };

  // ---------- site health (home workspace only) ----------
  SW.tabs.health = function (c) {
    api('GET', base(c) + '/health').then(function (d) {
      function card(title, ok, lines) { return h('div', { class: 'card' }, [h('div', { class: 'row' }, [h('h3', { text: title }), badge(ok ? 'ok' : 'attention', ok ? 'ok' : 'warn')]), h('ul', { class: 'small' }, lines.map(function (l) { return h('li', { text: l }); }))]); }
      var e = d.email, sy = d.sync;
      c.body.replaceChildren(h('div', { class: 'grid g2' }, [
        card('Email', e.configured && e.failed === 0, ['Mode: ' + e.mode + (e.configured ? '' : ' (not configured, so nothing is delivered)'), e.queued + ' waiting to send', e.failed + ' failed'].concat(e.last_errors.map(function (x) { return 'Failed ' + x.type + ': ' + x.last_error; }))),
        card('Website to CRM sync', sy.unsynced_leads === 0 && sy.unsynced_bookings === 0, [sy.unsynced_leads + ' leads and ' + sy.unsynced_bookings + ' bookings waiting to be copied in', 'Runs after each enquiry and booking, and again every 30 seconds.']),
        card('Webhook (for n8n or similar)', d.webhook.configured, [d.webhook.configured ? 'Signed lead.created events are queued and retried.' : 'Not set. Add LEAD_WEBHOOK_URL on the server to send each new lead to n8n or another tool.']),
        card('Free integrations', true, [d.ics, d.whatsapp, 'Email is sent over your own SMTP account.']),
        card('Newsletter sending', true, [d.broadcast_approved ? 'Approved on this server.' : 'Off until BROADCAST_APPROVED=1 is set. Dry runs always work.'])]),
        h('p', {}, h('button', { class: 'sec', onclick: act(function () { return api('POST', base(c) + '/sync', {}).then(function (r) { toast('Synced: ' + r.leads + ' leads, ' + r.bookings + ' bookings'); SW.tabs.health(c); }); }), text: 'Run the sync now' })));
    }).catch(function (e) { toast(e.message, true); });
  };
})();
