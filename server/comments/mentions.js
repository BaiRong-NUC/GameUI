import { canReadUpdate } from '../projects/update-inbox.js';

export function notifyMentionedMembers(s, release, board, sender, body, job, created) {
  if (
    !body.includes('@') ||
    !release.items.some((item) => item.kind === 'board' && item.id === board)
  )
    return;
  const members = s.all(
    `SELECT m.uid,u.name,u.admin,m.role,l.uid lead FROM documents d JOIN members m USING(pid)
     JOIN users u ON u.id=m.uid LEFT JOIN project_leads l USING(pid,uid)
     WHERE d.id=? AND u.removed=0 ORDER BY length(u.name) DESC`,
    release.doc
  );
  const recipients = new Set();
  // A longer display name can contain a shorter name and spaces. Consume the full mention first.
  for (let i = body.indexOf('@'); i !== -1; i = body.indexOf('@', i + 1)) {
    if (i && /[\w@]/u.test(body[i - 1])) continue;
    const rest = body.slice(i + 1);
    const member = members.find(
      ({ name }) => rest.startsWith(name) && /^(?:$|[\s\p{P}\p{S}])/u.test(rest.slice(name.length))
    );
    if (!member) continue;
    i += member.name.length;
    if (
      member.uid !== sender &&
      canReadUpdate(release.confirmed, member.admin, member.lead, member.role)
    )
      recipients.add(member.uid);
  }
  if (!recipients.size) return;
  s.run(
    'INSERT INTO design_updates(job,sender,release,created) VALUES(?,?,?,?)',
    job,
    sender,
    release.id,
    created
  );
  s.run('INSERT INTO board_notifications(job,board,note) VALUES(?,?,?)', job, board, body);
  for (const uid of recipients)
    s.run('INSERT INTO design_recipients(job,uid) VALUES(?,?)', job, uid);
}
