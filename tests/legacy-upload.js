import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

// Existing clients can still send a package and review it in the workbench.
export async function uploadLegacy(page, first, archive, source) {
  const dialog = page.getByRole('dialog');
  assert.ok(await dialog.getByRole('button', { name: 'Photoshop 交付包' }).isDisabled());
  await dialog.getByRole('button', { name: '取消' }).click();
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
