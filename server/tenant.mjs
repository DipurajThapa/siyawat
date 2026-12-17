// Per-client database schema and versioned migrations. Version 1 was the first release; version 2 adds the full CRM and CMS model.
import { rid, now } from './core.mjs';
import { mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';

export const SCHEMA_V1 = `
CREATE TABLE profile(k TEXT PRIMARY KEY,v TEXT);
CREATE TABLE contacts(id TEXT PRIMARY KEY,name TEXT NOT NULL,email TEXT,phone TEXT,company TEXT,source TEXT NOT NULL DEFAULT 'manual',stage TEXT NOT NULL DEFAULT 'new',value INTEGER NOT NULL DEFAULT 0,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,last_touch_at INTEGER NOT NULL);
CREATE INDEX contacts_stage ON contacts(stage);
CREATE TABLE notes(id TEXT PRIMARY KEY,contact_id TEXT NOT NULL,body TEXT NOT NULL,created_at INTEGER NOT NULL);
CREATE TABLE tasks(id TEXT PRIMARY KEY,contact_id TEXT,title TEXT NOT NULL,due_at INTEGER,done_at INTEGER,created_at INTEGER NOT NULL);
CREATE TABLE activity(id TEXT PRIMARY KEY,kind TEXT NOT NULL,ref TEXT,detail TEXT,created_at INTEGER NOT NULL);
CREATE INDEX activity_time ON activity(created_at);
CREATE TABLE posts(id TEXT PRIMARY KEY,title TEXT NOT NULL,slug TEXT UNIQUE NOT NULL,excerpt TEXT,body TEXT NOT NULL DEFAULT '',status TEXT NOT NULL DEFAULT 'draft',publish_at INTEGER,published_at INTEGER,seo_title TEXT,seo_desc TEXT,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);
CREATE TABLE kpis(id TEXT PRIMARY KEY,period TEXT NOT NULL,metric TEXT NOT NULL,value REAL NOT NULL,target REAL,updated_at INTEGER NOT NULL,UNIQUE(period,metric));`;

const V2 = `
CREATE TABLE organizations(id TEXT PRIMARY KEY,name TEXT NOT NULL,website TEXT,industry TEXT,size TEXT,city TEXT,notes TEXT,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);
CREATE UNIQUE INDEX organizations_name ON organizations(lower(name));
ALTER TABLE contacts ADD COLUMN organization_id TEXT;
ALTER TABLE contacts ADD COLUMN assigned_to TEXT;
ALTER TABLE contacts ADD COLUMN campaign TEXT;
ALTER TABLE contacts ADD COLUMN medium TEXT;
ALTER TABLE contacts ADD COLUMN ext_ref TEXT;
ALTER TABLE contacts ADD COLUMN custom TEXT;
ALTER TABLE contacts ADD COLUMN consent_marketing INTEGER NOT NULL DEFAULT 0;
ALTER TABLE contacts ADD COLUMN first_response_at INTEGER;
ALTER TABLE contacts ADD COLUMN sla_due_at INTEGER;
ALTER TABLE contacts ADD COLUMN sla_state TEXT NOT NULL DEFAULT 'open';
CREATE UNIQUE INDEX contacts_ext ON contacts(ext_ref) WHERE ext_ref IS NOT NULL;
CREATE INDEX contacts_email ON contacts(lower(email));
CREATE INDEX contacts_org ON contacts(organization_id);
CREATE TABLE deals(id TEXT PRIMARY KEY,title TEXT NOT NULL,contact_id TEXT,organization_id TEXT,stage TEXT NOT NULL DEFAULT 'qualification',value INTEGER NOT NULL DEFAULT 0,probability INTEGER NOT NULL DEFAULT 20,expected_close INTEGER,lost_reason TEXT,source TEXT,campaign TEXT,assigned_to TEXT,custom TEXT,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,last_touch_at INTEGER NOT NULL,closed_at INTEGER);
CREATE INDEX deals_stage ON deals(stage);
CREATE INDEX deals_contact ON deals(contact_id);
CREATE TABLE interactions(id TEXT PRIMARY KEY,contact_id TEXT,deal_id TEXT,kind TEXT NOT NULL,direction TEXT,subject TEXT,body TEXT,outcome TEXT,duration_min INTEGER,created_at INTEGER NOT NULL);
CREATE INDEX interactions_contact ON interactions(contact_id,created_at);
CREATE INDEX interactions_deal ON interactions(deal_id,created_at);
INSERT INTO interactions(id,contact_id,kind,body,created_at) SELECT id,contact_id,'note',body,created_at FROM notes;
DROP TABLE notes;
ALTER TABLE tasks ADD COLUMN deal_id TEXT;
ALTER TABLE tasks ADD COLUMN priority TEXT NOT NULL DEFAULT 'medium';
ALTER TABLE tasks ADD COLUMN assigned_to TEXT;
ALTER TABLE tasks ADD COLUMN description TEXT;
ALTER TABLE tasks ADD COLUMN auto_key TEXT;
CREATE UNIQUE INDEX tasks_auto ON tasks(auto_key) WHERE auto_key IS NOT NULL;
CREATE TABLE views(id TEXT PRIMARY KEY,entity TEXT NOT NULL,name TEXT NOT NULL,spec TEXT NOT NULL,pinned INTEGER NOT NULL DEFAULT 0,created_at INTEGER NOT NULL);
CREATE TABLE templates(id TEXT PRIMARY KEY,name TEXT NOT NULL,subject TEXT NOT NULL,body TEXT NOT NULL,updated_at INTEGER NOT NULL);
CREATE TABLE settings(k TEXT PRIMARY KEY,v TEXT NOT NULL);
ALTER TABLE posts ADD COLUMN kind TEXT NOT NULL DEFAULT 'post';
ALTER TABLE posts ADD COLUMN category TEXT;
ALTER TABLE posts ADD COLUMN tags TEXT;
ALTER TABLE posts ADD COLUMN og_image TEXT;
ALTER TABLE posts ADD COLUMN canonical TEXT;
ALTER TABLE posts ADD COLUMN noindex INTEGER NOT NULL DEFAULT 0;
CREATE TABLE post_revisions(id TEXT PRIMARY KEY,post_id TEXT NOT NULL,title TEXT NOT NULL,body TEXT NOT NULL,note TEXT,saved_at INTEGER NOT NULL);
CREATE INDEX revisions_post ON post_revisions(post_id,saved_at);
CREATE TABLE redirects(from_path TEXT PRIMARY KEY,to_path TEXT NOT NULL,code INTEGER NOT NULL DEFAULT 301,created_at INTEGER NOT NULL);
CREATE TABLE media(id TEXT PRIMARY KEY,ext TEXT NOT NULL,mime TEXT NOT NULL,bytes INTEGER NOT NULL,width INTEGER,height INTEGER,alt TEXT NOT NULL,name TEXT,created_at INTEGER NOT NULL);`;

/** Version 1 pipeline stages became lead statuses plus real deals. Rows at proposal, won or lost get a deal so no history is lost. */
function splitOldStages(h) {
  const t = now();
  for (const c of h.prepare("SELECT * FROM contacts WHERE stage IN ('proposal','won','lost')").all()) {
    let org = null;
    if (c.company) { org = h.prepare('SELECT id FROM organizations WHERE lower(name)=lower(?)').get(c.company)?.id; if (!org) { org = rid(); h.prepare('INSERT INTO organizations(id,name,created_at,updated_at) VALUES(?,?,?,?)').run(org, c.company, t, t); } }
    const closed = c.stage === 'proposal' ? null : c.updated_at;
    h.prepare('INSERT INTO deals(id,title,contact_id,organization_id,stage,value,probability,source,created_at,updated_at,last_touch_at,closed_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(rid(), (c.company || c.name) + ' deal', c.id, org, c.stage, c.value, { proposal: 60, won: 100, lost: 0 }[c.stage], c.source, c.created_at, c.updated_at, c.last_touch_at, closed);
    h.prepare("UPDATE contacts SET stage='converted',organization_id=? WHERE id=?").run(org, c.id);
  }
  h.exec("UPDATE contacts SET sla_state='met' WHERE stage!='new'");
}
export function migrateTenant(h, cid, dataDir) {
  const ver = () => h.prepare('PRAGMA user_version').get().user_version;
  const step = (to, fn) => { h.exec('BEGIN'); try { fn(); h.exec(`PRAGMA user_version=${to}`); h.exec('COMMIT'); } catch (e) { h.exec('ROLLBACK'); throw e; } };
  const had = ver();
  if (ver() < 1) step(1, () => { h.exec(SCHEMA_V1); h.prepare("INSERT INTO profile(k,v) VALUES('tenant_id',?)").run(cid); });
  if (ver() < 2) {
    if (had >= 1) {
    const dir = join(dataDir, 'migrations'); mkdirSync(dir, { recursive: true, mode: 0o700 });
    try { h.exec(`VACUUM INTO '${join(dir, `${cid}-before-v2-${Date.now()}.sqlite`).replace(/'/g, "''")}'`); } catch {} // safety copy of existing data before the change
    }
    step(2, () => { h.exec(V2); splitOldStages(h); });
  }
}
