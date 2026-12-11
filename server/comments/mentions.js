export function notifyCommentMembers(s, release, board, sender, body, job, created, replyTo) {
  if (
    replyTo === undefined &&
    (!body.includes('@') ||
      !release.items.some((item) => item.kind === 'board' && item.id === board))
  )
    return;
  const members = s.all(
    `SELECT m.uid,u.name FROM documents d JOIN members m USING(pid)
     JOIN users u ON u.id=m.uid
     WHERE d.id=? AND u.removed=0 ORDER BY length(u.name) DESC`,
    release.doc
  );
  const recipients = new Set();
  if (replyTo !== sender && members.some(({ uid }) => uid === replyTo)) recipients.add(replyTo);
  // A longer display name can contain a shorter name and spaces. Consume the full mention first.
  for (let i = body.indexOf('@'); i !== -1; i = body.indexOf('@', i + 1)) {
    if (i && /[\w@]/u.test(body[i - 1])) continue;
    const rest = body.slice(i + 1);
    const member = members.find(
      ({ name }) => rest.startsWith(name) && /^(?:$|[\s\p{P}\p{S}])/u.test(rest.slice(name.length))
    );
    if (!member) continue;
    i += member.name.length;
    if (member.uid !== sender) recipients.add(member.uid);
  }
  if (!recipients.size) return;
  sendCommentNotification(s, release, board, sender, body, job, created, recipients);
}

export function sendCommentNotification(s, release, board, sender, body, job, created, recipients) {
  s.run(
    'INSERT INTO design_updates(job,sender,release,created) VALUES(?,?,?,?) ON CONFLICT(job) DO NOTHING',
    job,
    sender,
    release.id,
    created
  );
  s.run(
    `INSERT INTO board_notifications(job,board,note) VALUES(?,?,?)
    ON CONFLICT(job) DO UPDATE SET note=excluded.note`,
    job,
    board,
    body
  );
  let sent = 0;
  for (const uid of recipients) {
    sent += s.run(
      'INSERT INTO design_recipients(job,uid) VALUES(?,?) ON CONFLICT(uid,job) DO NOTHING',
      job,
      uid
    ).changes;
  }
  return sent;
}
