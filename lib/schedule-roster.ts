type Member = { id: string; display_name: string; active?: boolean };
type People = { owner_name?: string | null; owner_member_id?: string | null; attendee_names?: string[]; attendee_member_ids?: string[] };

const compact = (name: string) => name.normalize('NFKC').replace(/[\s\u200b-\u200d\ufeff()[\]{}<>〈〉「」【】·,./:_\-–—]+/gu, '');

// Device names, handles, access permissions and historical assignments are independent.
export const isDepartmentHead = (name: string) => /과장(?:님)?(?:직책)?$/u.test(compact(name));
export const canChooseForSchedule = (member: Member) => member.active !== false && !isDepartmentHead(member.display_name);

export function filterScheduleSuggestions(names: string[], members: Member[], schedules: People[]) {
  const heads = members.filter(person => isDepartmentHead(person.display_name));
  const ids = new Set(heads.map(person => person.id));
  const excluded = new Set(heads.map(person => compact(person.display_name).replace(/과장(?:님)?(?:직책)?$/u, '')));
  // Legacy owner-name snapshots can predate the administrator's rename.
  for (const row of schedules) {
    if (row.owner_member_id && ids.has(row.owner_member_id) && row.owner_name) excluded.add(compact(row.owner_name));
    if (row.attendee_member_ids?.length === 1 && ids.has(row.attendee_member_ids[0]) && row.attendee_names?.length === 1) {
      excluded.add(compact(row.attendee_names[0]));
    }
  }
  const eligible = new Set(members.filter(canChooseForSchedule).map(member => compact(member.display_name)));
  return names.filter(name => !isDepartmentHead(name) && (!excluded.has(compact(name)) || eligible.has(compact(name))));
}
