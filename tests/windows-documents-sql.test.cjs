/* eslint-disable @typescript-eslint/no-require-imports -- Runs the isolated SQL fixture only. */
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
let PGlite;
try { ({ PGlite } = require(process.env.PGLITE_MODULE || '@electric-sql/pglite')); } catch {}
const read = file => fs.readFileSync(path.resolve(__dirname, '../supabase', file + '.sql'), 'utf8');

test('Windows linking, protected uploads, notification delivery and access revocation in isolated PostgreSQL', {
  skip: PGlite ? false : 'Provide the optional PGLITE_MODULE for isolated integration tests.',
}, async () => {
  const db = new PGlite();
  try {
    await db.exec(read('tests/team_identity_notifications_fixture'));
    await db.exec(`alter table storage.objects add column name text, add column metadata jsonb, add column owner_id text;
      alter table public.categories add column order_index bigint;
      alter table public.files add column created_at timestamptz default now();
      alter table public.schedules add column schedule_type text, add column is_todo boolean default false,
        add column is_notice boolean default false, add column absence_type text, add column is_urgent boolean default false,
        alter column start_time type text using start_time::text, alter column end_time type text using end_time::text;`);
    for (const file of ['20260803_device_access_setup','20260803_approved_device_data_access','20260807_activity_history',
      '20260821_kiosk_approval_handoff','20261112_schedule_team_details']) await db.exec(read('migrations/' + file));
    await db.exec(read('tests/team_identity_notifications_seed'));
    for (const file of ['20261113_team_identity_notifications','20261113_team_responsibility','20261113_team_chat_notices',
      '20261113_admin_team_participants','20261125090000_private_portal_documents_ocr','20261125093000_important_schedule_sharing',
      '20261229010000_portal_daily_work','20261229040000_windows_documents']) await db.exec(read('migrations/' + file));
    await db.exec(read('migrations/20261229040000_windows_documents'));
    await db.exec(read('tests/document_push_fixture'));
    const push = read('migrations/20261229040500_document_push').replace('create extension if not exists pg_net with schema extensions;', '');
    await db.exec(push);
    await db.exec(push);
    await db.exec(read('tests/windows_documents'));
    await db.exec(read('tests/document_push'));
    await db.exec(read('migrations/20261229041500_portal_release_notes'));
    await db.exec(read('migrations/20261229041500_portal_release_notes'));
    await db.exec(read('tests/portal_release_notes'));
  } finally { await db.close(); }
});
