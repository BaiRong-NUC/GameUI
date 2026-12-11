import { installMemberDirectory } from './member-directory.js';
import { installProjectLibrary } from '../projects/library.js';
import { installProjectCreation } from '../projects/projects.js';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { digest, reject, text } from '../infra/storage.js';

import { installNameRequests } from './name-requests.js';
import { installMembers } from './members.js';

const roles = ['designer', 'developer', 'viewer'];
function pluginRoute(req) {
  if (req.method === 'PATCH' || req.method === 'DELETE')
    return /^\/projects\/\d+\/groups\/\d+$/.test(req.path);
  if (req.method === 'GET')
    return (
      ['/projects', '/session', '/import-jobs', '/changes'].includes(req.path) ||
      /^\/projects\/\d+\/(documents|groups)$/.test(req.path)
    );
  return (
    req.method === 'POST' &&
    (req.path === '/logout' ||
      req.path === '/projects' ||
      /^\/projects\/\d+\/(groups|design-updates|photoshop\/(targets|removals))$/.test(req.path) ||
      (req.body?.format === 'plugin' && /^\/projects\/\d+\/import\/jobs$/.test(req.path)))
  );
}
export const capabilities = {
  owner: [
    'preview',
    'slice',
    'source',
    'upload',
    'confirm',
    'invite',
    'comment',
    'notify',
    'rename'
  ],
  designer: ['preview', 'slice', 'source', 'upload', 'confirm', 'comment', 'notify'],
  developer: ['preview', 'slice', 'comment', 'notify'],
  viewer: ['preview', 'comment']
};
function passwordHash(password) {
  if (typeof password !== 'string' || !password.length) reject(400, '请输入密码');
  const salt = randomBytes(16).toString('hex');
  return salt + '.' + scryptSync(password, salt, 64).toString('hex');
}
function validPassword(password, stored) {
  if (typeof password !== 'string' || !password.length) return false;
  const [salt, hash] = stored.split('.');
  return timingSafeEqual(scryptSync(password, salt, 64), Buffer.from(hash, 'hex'));
}
export function installAuth(app, s) {
  const cookie = {
    httpOnly: true,
    sameSite: 'strict',
    secure: process.env.GAMEUI_HTTPS === '1',
    path: '/'
  };
  const week = 7 * 86400000;
  function issueSession(uid, namespace = '') {
    const token = randomBytes(32).toString('hex');
    s.run('DELETE FROM sessions WHERE expires<?', Date.now());
    s.run('INSERT INTO sessions VALUES(?,?,?)', digest(namespace + token), uid, Date.now() + week);
    return token;
  }
  const session = (res, uid) => {
    const token = issueSession(uid);
    res.cookie('gameui_session', token, { ...cookie, maxAge: week });
  };
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const bearer = req.get('Authorization');
    const nativeLogin =
      req.method === 'POST' && req.path === '/photoshop/login' && req.is('application/json');
    if (bearer && !pluginRoute(req)) reject(403, '插件会话仅可用于素材投递');
    if (
      !['GET', 'HEAD', 'OPTIONS'].includes(req.method) &&
      !bearer &&
      !nativeLogin &&
      req.headers.origin &&
      ![`http://${req.get('host')}`, `https://${req.get('host')}`].includes(req.headers.origin)
    )
      reject(403, '请求来源无效');
    const value = bearer
      ? /^Bearer ([a-f0-9]{64})$/.exec(bearer)?.[1]
      : /\bgameui_session=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
    if (value) {
      req.token = digest((bearer ? 'photoshop:' : '') + value);
      req.user = s.one(
        'SELECT u.id,u.name,u.admin FROM sessions t JOIN users u ON t.uid=u.id WHERE t.token=? AND t.expires>? AND u.removed=0',
        req.token,
        Date.now()
      );
    }
    if (bearer && !req.user) reject(401, '插件登录已过期，请重新登录');
    next();
  });
  app.get('/api/session', (req, res) =>
    res.json({ user: req.user || null, setup: !s.one('SELECT id FROM users LIMIT 1') })
  );
  app.post('/api/setup', (req, res) => {
    const id = s.transaction(() => {
      if (s.one('SELECT id FROM users LIMIT 1')) reject(409, '管理员已建立');
      return s.insert(
        'INSERT INTO users(name,hash,admin) VALUES(?,?,1)',
        text(req.body.name, '账号'),
        passwordHash(req.body.password)
      );
    });
    session(res, id);
    res.json({ id });
  });
  const attempts = new Map();
  function authenticate(req) {
    const key = req.ip,
      since = Date.now() - 60000;
    for (const [k, v] of attempts) if (v.start < since) attempts.delete(k);
    const bucket = attempts.get(key) || { start: Date.now(), count: 0 };
    if (++bucket.count > 25) reject(429, '尝试过于频繁，请稍后再试');
    attempts.set(key, bucket);
    const user = s.one(
      'SELECT * FROM users WHERE name=? AND removed=0',
      text(req.body.name, '账号')
    );
    if (!user || !validPassword(req.body.password, user.hash)) reject(401, '账号或密码有误');
    return user.id;
  }
  app.post('/api/login', (req, res) => {
    session(res, authenticate(req));
    res.json({ ok: true });
  });
  app.post('/api/photoshop/login', (req, res) => {
    if (!req.is('application/json')) reject(400, '登录格式无效');
    res.json({ token: issueSession(authenticate(req), 'photoshop:') });
  });
  function registerAccount(data, existingMessage) {
    const name = text(data?.name, '账号');
    const existing = s.one('SELECT removed FROM users WHERE name=?', name);
    if (existing)
      reject(409, existing.removed ? '该账号名已停用，请使用其他名称' : existingMessage);
    return s.insert('INSERT INTO users(name,hash) VALUES(?,?)', name, passwordHash(data.password));
  }
  const invite = (token) => {
    const row = s.one(
      'SELECT i.*,p.name FROM invites i JOIN projects p ON p.id=i.pid WHERE token=? AND used=0 AND expires>?',
      digest(token),
      Date.now()
    );
    if (!row) reject(404, '邀请已使用或过期');
    return row;
  };
  app.get('/api/invites/:token', (req, res) => {
    const { name, role } = invite(req.params.token);
    res.json({ name, role });
  });
  app.post('/api/invites/:token/accept', (req, res) => {
    const joined = s.transaction(() => {
      const i = invite(req.params.token);
      let uid = req.user?.id;
      if (req.body?.mode === 'login') uid = authenticate(req);
      if (!uid) uid = registerAccount(req.body, '该账号已存在，请先登录再接受邀请');
      if (s.one('SELECT role FROM members WHERE pid=? AND uid=?', i.pid, uid))
        reject(409, '账号已在本项目，请由管理员在成员管理中修改角色');
      s.run('INSERT INTO members VALUES(?,?,?)', i.pid, uid, i.role);
      s.run('UPDATE invites SET used=1 WHERE token=?', i.token);
      return { uid, project: i.pid };
    });
    session(res, joined.uid);
    res.json({ project: joined.project });
  });
  const workspaceInvite = (token) => {
    const row = s.one(
      'SELECT token,expires FROM workspace_invites WHERE token=? AND expires>?',
      digest(token),
      Date.now()
    );
    if (!row) reject(404, '工作台邀请已使用或过期');
    return row;
  };
  app.get('/api/workspace-invites/:token', (req, res) => {
    res.json({ expires: workspaceInvite(req.params.token).expires });
  });
  app.post('/api/workspace-invites/:token/accept', (req, res) => {
    const id = s.transaction(() => {
      const invitation = workspaceInvite(req.params.token);
      if (req.user) reject(409, '请先退出当前账号，再注册新账号');
      const id = registerAccount(req.body, '该账号已存在');
      s.run('DELETE FROM workspace_invites WHERE token=?', invitation.token);
      return id;
    });
    session(res, id);
    res.status(201).json({ id });
  });
  app.use('/api', (req, res, next) => {
    if (!req.user) reject(401, '请先登录');
    next();
  });
  app.post('/api/logout', (req, res) => {
    s.run('DELETE FROM sessions WHERE token=?', req.token);
    res.clearCookie('gameui_session', cookie);
    res.json({ ok: true });
  });
  app.put('/api/settings/members/:uid/password', (req, res) => {
    if (!req.user.admin) reject(403, '只有工作台管理员可以重置密码');
    const { uid } = req.params;
    s.transaction(() => {
      if (!s.one('SELECT id FROM users WHERE id=? AND removed=0', uid))
        reject(404, '账号不存在或已移除');
      s.run('UPDATE users SET hash=? WHERE id=?', passwordHash(req.body?.password), uid);
      s.run('DELETE FROM sessions WHERE uid=? AND token<>?', uid, req.token);
    });
    res.json({ ok: true });
  });
  app.post('/api/workspace-invites', (req, res) => {
    if (!req.user.admin) reject(403, '只有工作台管理员可以邀请注册');
    const token = randomBytes(32).toString('hex');
    s.run(
      'INSERT INTO workspace_invites(token,expires) VALUES(?,?)',
      digest(token),
      Date.now() + week
    );
    res.status(201).json({ token });
  });
  const access = projectAccess(s);
  installProjectLibrary(app, s, access, capabilities);
  installMemberDirectory(app, s);
  installNameRequests(app, s);
  installProjectCreation(app, s);
  app.post('/api/projects/:pid/invites', (req, res) => {
    access(req, req.params.pid, 'invite');
    const role = req.body.role;
    if (!roles.includes(role)) reject(400, '邀请角色无效');
    const token = randomBytes(32).toString('hex');
    s.run(
      'INSERT INTO invites(token,pid,role,expires) VALUES(?,?,?,?)',
      digest(token),
      req.params.pid,
      role,
      Date.now() + week
    );
    res.status(201).json({ token });
  });
  installMembers(app, s, access, roles);
  return access;
}

export function projectAccess(s) {
  return function access(req, pid, action = 'preview') {
    if (!s.one('SELECT id FROM projects WHERE id=?', pid)) reject(404, '项目不存在');
    const role = req.user.admin
      ? 'owner'
      : s.one(
          `SELECT CASE WHEN l.uid IS NULL THEN m.role ELSE 'owner' END role
          FROM members m LEFT JOIN project_leads l USING(pid,uid) WHERE m.pid=? AND m.uid=?`,
          pid,
          req.user.id
        )?.role;
    if (!capabilities[role]?.includes(action)) reject(403, '当前角色没有此操作权限');
    return role;
  };
}
