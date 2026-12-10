import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

// Exercise the compatibility importer for older clients without adding an upload entry to the web UI.
export async function openLegacyImport(page, mode = 'version') {
  await page.locator('.file-pane').waitFor({ state: 'attached' });
  await page.evaluate(async (mode) => {
    const { api } = await import('/shared/ui.js');
    const { importDelivery } = await import('/imports/import-delivery.js');
    const query = new URLSearchParams(location.search);
    const pid = Number(query.get('project'));
    const project = (await api('/projects')).find((p) => p.id === pid);
    const docs = await api(`/projects/${pid}/documents`);
    const doc = mode === 'new' ? null : docs.find((d) => d.id === Number(query.get('doc')));
    const version = Number(query.get('version'));
    const base = doc?.releases.find((r) => r.id === version) ?? doc?.releases[0];
    const groups = await api(`/projects/${pid}/groups`);
    importDelivery(project, doc, undefined, base, {
      groups: groups.filter((g) => g.canDelete),
      editDraft: mode === 'draft'
    });
  }, mode);
}

// Existing clients can still send a package and review it in the workbench.
export async function uploadLegacy(page, first, archive, source) {
  await page.locator('.file-pane').waitFor({ state: 'attached' });
  const url = new URL(page.url());
  const endpoint = new URL(`/api/projects/${url.searchParams.get('project')}`, url);
  const docs = await (await page.request.get(endpoint + '/documents')).json();
  const doc = docs.find((item) => item.id === Number(url.searchParams.get('doc'))) ?? docs[0];
  const base = !first && doc.releases[0];
  const name = typeof archive === 'string' ? path.basename(archive) : '交付.zip';
  const ticketResponse = await page.request.post(endpoint + '/import/jobs', {
    data: {
      format: 'package',
      name,
      ...(base && { doc: doc.id, base: base.id, head: base.id, revision: base.revision })
    }
  });
  assert.ok(ticketResponse.ok(), await ticketResponse.text());
  const ticket = await ticketResponse.json();
  await page.evaluate(
    async ({ id, name }) => {
      const { beginUpload } = await import('/imports/job-status.js');
      const task = beginUpload(name);
      task.bind(id);
      task.finish();
    },
    { id: ticket.id, name }
  );
  const response = await page.request.post(new URL(`/transfer/${ticket.id}/upload`, url).href, {
    headers: { 'X-Upload-Ticket': ticket.token },
    multipart: {
      archive: {
        name,
        mimeType: 'application/zip',
        buffer: typeof archive === 'string' ? await fs.readFile(archive) : Buffer.from(archive)
      },
      ...(source && {
        source: {
          name: path.basename(source),
          mimeType: 'application/octet-stream',
          buffer: await fs.readFile(source)
        }
      })
    }
  });
  assert.equal(response.status(), 202, await response.text());
}
